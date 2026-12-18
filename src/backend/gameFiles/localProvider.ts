import { randomUUID } from 'node:crypto'
import type { Stats } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  utimes,
  writeFile
} from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import type { GameInfo, Runner } from 'common/types'
import type {
  GameFileEntry,
  GameFileOp,
  GameFileOpKind,
  GameFilesHistoryResponse,
  GameFilesListResponse,
  GameFilesOpResponse,
  GameFilesProgress,
  GameFilesProvider
} from 'common/types/gameFiles'
import { isWindows } from 'backend/constants/environment'
import { userDataPath } from 'backend/constants/paths'
import { sendFrontendMessage } from 'backend/ipc'
import { logError, logWarning, LogPrefix } from 'backend/logger'
import {
  basenameRelPath,
  dirnameRelPath,
  findExistingChildName,
  isInsideShorekeeperNasMount,
  isPathInsideOrEqual,
  joinRelPath,
  naturalCompareNames,
  normalizePathKey,
  pathsConflict,
  resolveRealRoot,
  resolveSafePath,
  validateSingleSegment
} from './pathSafety'
import { isGameRunning, withGameFileOperation } from './runningGuard'

export const MAX_LIST_ENTRIES = 5000
export const DEFAULT_MAX_HISTORY_OPS = 50
const YIELD_EVERY = 64
const MTIME_TOLERANCE_MS = 0.5
const MAX_DIR_SNAPSHOT_ENTRIES = 10_000

const sendGameFilesProgress = sendFrontendMessage as unknown as (
  channel: 'gameFiles.progress',
  progress: GameFilesProgress
) => boolean

const gameLocks = new Map<string, Promise<unknown>>()

function withGameLock<T>(lockKey: string, task: () => Promise<T>): Promise<T> {
  const prev = gameLocks.get(lockKey) ?? Promise.resolve()
  const next = prev.then(task, task)
  const settled = next.then(
    () => undefined,
    () => undefined
  )
  gameLocks.set(lockKey, settled)
  void settled.finally(() => {
    if (gameLocks.get(lockKey) === settled) {
      gameLocks.delete(lockKey)
    }
  })
  return next
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((done) => setImmediate(done))
}

function sanitizeStorageSegment(value: string): string {
  const cleaned = value.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/\.{2,}/g, '_')
  return cleaned || 'unknown'
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

interface FileSnapshot {
  relPath: string
  isDir: boolean
  size: number
  mtimeMs: number
}

interface OverwrittenFileRecord {
  relPath: string
  originalRelPath: string
  backupRelPath: string
  originalMtimeMs: number
}

interface JournalOpRecord {
  id: string
  kind: GameFileOpKind
  at: string
  summary: string
  undone: boolean
  touchedPaths: string[]
  postSnapshots: FileSnapshot[]
  copyIn?: {
    destRelDir: string
    createdDirs: string[]
    createdFiles: string[]
    overwrittenFiles: OverwrittenFileRecord[]
  }
  move?: {
    fromRel: string
    toRel: string
    isDir: boolean
    snapshotTruncated?: boolean
  }
  rename?: {
    fromRel: string
    toRel: string
    isDir: boolean
    snapshotTruncated?: boolean
  }
  createFolder?: {
    relPath: string
  }
}

interface JournalData {
  version: 1
  ops: JournalOpRecord[]
}

export interface LocalGameFilesProviderOptions {
  appName: string
  runner: Runner
  gameRoot: string
  gameInfo?: GameInfo
  backupBaseDir?: string
  caseInsensitive?: boolean
  maxHistoryOps?: number
  smbMountPath?: string
  emitProgress?: (progress: GameFilesProgress) => void
  isRunningCheck?: (appName: string, gameInfo?: GameInfo) => boolean
  copyFileFn?: (src: string, dest: string) => Promise<void>
}

interface PlannedFileCopy {
  srcAbs: string
  destRel: string
  destAbs: string
}

interface CopyPlan {
  dirsToCreate: string[]
  filesToCopy: PlannedFileCopy[]
}

function toPublicOp(record: JournalOpRecord): GameFileOp {
  return {
    id: record.id,
    kind: record.kind,
    at: record.at,
    summary: record.summary,
    undoable: !record.undone,
    undone: record.undone
  }
}

function createOpId(): string {
  return `${Date.now()}-${randomUUID().slice(0, 8)}`
}

export class LocalGameFilesProvider implements GameFilesProvider {
  private readonly appName: string
  private readonly runner: Runner
  private readonly gameRoot: string
  private readonly gameInfo?: GameInfo
  private readonly backupBaseDir: string
  private readonly caseInsensitive: boolean
  private readonly maxHistoryOps: number
  private readonly smbMountPath?: string
  private readonly emitProgress: (progress: GameFilesProgress) => void
  private readonly isRunningCheck: (
    appName: string,
    gameInfo?: GameInfo
  ) => boolean
  private readonly copyFileFn: (src: string, dest: string) => Promise<void>

  constructor(options: LocalGameFilesProviderOptions) {
    this.appName = options.appName
    this.runner = options.runner
    this.gameRoot = options.gameRoot
    this.gameInfo = options.gameInfo
    this.backupBaseDir =
      options.backupBaseDir ?? join(userDataPath, 'game-files-backups')
    this.caseInsensitive = options.caseInsensitive ?? isWindows
    this.maxHistoryOps = Math.max(
      1,
      options.maxHistoryOps ?? DEFAULT_MAX_HISTORY_OPS
    )
    this.smbMountPath = options.smbMountPath
    this.emitProgress =
      options.emitProgress ??
      ((progress) => {
        sendGameFilesProgress('gameFiles.progress', progress)
      })
    this.isRunningCheck = options.isRunningCheck ?? isGameRunning
    this.copyFileFn = options.copyFileFn ?? copyFile
  }

  private getGameStorageDir(): string {
    const dirName = `${sanitizeStorageSegment(this.runner)}_${sanitizeStorageSegment(this.appName)}`
    return join(this.backupBaseDir, dirName)
  }

  private getJournalPath(): string {
    return join(this.getGameStorageDir(), 'journal.json')
  }

  private getOpBackupDir(opId: string): string {
    return join(this.getGameStorageDir(), opId)
  }

  private getLockKey(): string {
    return `${this.runner}:${this.appName}:${this.gameRoot}`
  }

  private async ensureRootReady(requireNotRunning: boolean): Promise<string> {
    if (requireNotRunning && this.isRunningCheck(this.appName, this.gameInfo)) {
      throw new Error('Cannot modify game files while the game is running')
    }
    if (await isInsideShorekeeperNasMount(this.gameRoot, this.smbMountPath)) {
      throw new Error(
        'Game root is inside the Shorekeeper NAS mount; use the NAS provider instead'
      )
    }
    const realRoot = await resolveRealRoot(this.gameRoot)
    if (await isInsideShorekeeperNasMount(realRoot, this.smbMountPath)) {
      throw new Error(
        'Game root is inside the Shorekeeper NAS mount; use the NAS provider instead'
      )
    }
    return realRoot
  }

  async resolveTargetPath(
    relPath: string
  ): Promise<{ ok: true; absPath: string } | { ok: false; error: string }> {
    try {
      const realRoot = await this.ensureRootReady(false)
      const resolved = await resolveSafePath(realRoot, relPath, {
        allowEmpty: true,
        mustExist: true,
        caseInsensitive: this.caseInsensitive
      })
      return { ok: true, absPath: resolved.absPath }
    } catch (error) {
      return { ok: false, error: formatError(error) }
    }
  }

  async list(relDir: string): Promise<GameFilesListResponse> {
    try {
      const realRoot = await this.ensureRootReady(false)
      const resolved = await resolveSafePath(realRoot, relDir, {
        allowEmpty: true,
        mustExist: true,
        caseInsensitive: this.caseInsensitive
      })

      const dirStat = await lstat(resolved.absPath)
      if (dirStat.isSymbolicLink()) {
        return {
          ok: false,
          error: `Refusing to follow symlink directory: ${resolved.relPath}`
        }
      }
      if (!dirStat.isDirectory()) {
        return {
          ok: false,
          error: `Path is not a directory: ${resolved.relPath || '.'}`
        }
      }

      const dirents = await readdir(resolved.absPath, { withFileTypes: true })

      // Classify direct children without following symlinks so we can sort before
      // truncating and avoid statting more than MAX_LIST_ENTRIES entries.
      const classified: Array<{ name: string; isDir: boolean }> = []
      for (let i = 0; i < dirents.length; i += 1) {
        const entry = dirents[i]
        if (i > 0 && i % YIELD_EVERY === 0) {
          await yieldToEventLoop()
        }
        let isDir = false
        if (entry.isSymbolicLink()) {
          isDir = false
        } else if (entry.isDirectory()) {
          isDir = true
        } else if (!entry.isFile()) {
          try {
            const st = await lstat(join(resolved.absPath, entry.name))
            isDir = !st.isSymbolicLink() && st.isDirectory()
          } catch {
            continue
          }
        }
        classified.push({ name: entry.name, isDir })
      }

      classified.sort((a, b) => {
        if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
        return naturalCompareNames(a.name, b.name)
      })

      const truncated = classified.length > MAX_LIST_ENTRIES
      const limited = truncated
        ? classified.slice(0, MAX_LIST_ENTRIES)
        : classified

      const entries: GameFileEntry[] = []
      for (let i = 0; i < limited.length; i += 1) {
        if (i > 0 && i % YIELD_EVERY === 0) {
          await yieldToEventLoop()
        }
        const item = limited[i]
        const absChild = join(resolved.absPath, item.name)
        let st: Stats
        try {
          st = await lstat(absChild)
        } catch {
          continue
        }
        const isSymlink = st.isSymbolicLink()
        const isDir = !isSymlink && st.isDirectory()
        const size = !isSymlink && st.isFile() ? st.size : 0
        entries.push({
          name: item.name,
          relPath: joinRelPath(resolved.relPath, item.name),
          isDir,
          size,
          mtimeMs: st.mtimeMs
        })
      }

      return {
        ok: true,
        relDir: resolved.relPath,
        entries,
        truncated
      }
    } catch (error) {
      return { ok: false, error: formatError(error) }
    }
  }

  private runGuardedMutation(
    label: string,
    fn: () => Promise<GameFilesOpResponse>,
    lockToken?: symbol
  ): Promise<GameFilesOpResponse> {
    return withGameFileOperation(
      this.appName,
      label,
      () => withGameLock(this.getLockKey(), fn),
      {
        game: this.gameInfo,
        isRunningCheck: this.isRunningCheck,
        lockToken
      }
    ).catch((error) => ({ ok: false, error: formatError(error) }))
  }

  async copyIn(
    sourcePaths: string[],
    destRelDir: string,
    options?: { lockToken?: symbol }
  ): Promise<GameFilesOpResponse> {
    return this.runGuardedMutation(
      'Copying game files',
      async () => {
        let realRoot: string
        try {
          realRoot = await this.ensureRootReady(true)
        } catch (error) {
          return { ok: false, error: formatError(error) }
        }

        if (!Array.isArray(sourcePaths) || sourcePaths.length === 0) {
          return { ok: false, error: 'No source paths provided' }
        }

        let destDir: { relPath: string; absPath: string }
        try {
          destDir = await resolveSafePath(realRoot, destRelDir, {
            allowEmpty: true,
            mustExist: true,
            caseInsensitive: this.caseInsensitive
          })
          const destStat = await lstat(destDir.absPath)
          if (destStat.isSymbolicLink() || !destStat.isDirectory()) {
            return {
              ok: false,
              error: `Destination is not a directory: ${destDir.relPath || '.'}`
            }
          }
        } catch (error) {
          return { ok: false, error: formatError(error) }
        }

        let plan: CopyPlan
        try {
          plan = await this.buildCopyPlan(
            realRoot,
            destDir.relPath,
            destDir.absPath,
            sourcePaths
          )
        } catch (error) {
          return { ok: false, error: formatError(error) }
        }

        const opId = createOpId()
        const opBackupDir = this.getOpBackupDir(opId)
        const createdDirs: string[] = []
        const createdFiles: string[] = []
        const overwrittenFiles: OverwrittenFileRecord[] = []
        const total = plan.filesToCopy.length
        let done = 0
        let backupIndex = 0

        this.safeEmitProgress({
          appName: this.appName,
          opId,
          done: 0,
          total,
          current: ''
        })

        try {
          for (let i = 0; i < plan.dirsToCreate.length; i += 1) {
            if (i > 0 && i % YIELD_EVERY === 0) {
              await yieldToEventLoop()
            }
            const dirRel = plan.dirsToCreate[i]
            const dirAbs = join(realRoot, ...dirRel.split('/'))
            const existing = await this.lstatOrNull(dirAbs)
            if (existing) {
              if (existing.isSymbolicLink()) {
                throw new Error(`Refusing to write through symlink: ${dirRel}`)
              }
              if (!existing.isDirectory()) {
                throw new Error(
                  `Cannot overwrite existing file "${dirRel}" with a folder`
                )
              }
              continue
            }
            await mkdir(dirAbs)
            createdDirs.push(dirRel)
          }

          for (let i = 0; i < plan.filesToCopy.length; i += 1) {
            if (i > 0 && i % YIELD_EVERY === 0) {
              await yieldToEventLoop()
            }
            const item = plan.filesToCopy[i]
            this.safeEmitProgress({
              appName: this.appName,
              opId,
              done,
              total,
              current: item.destRel
            })

            // Re-verify parent does not traverse a symlink escaping root.
            const resolvedDest = await resolveSafePath(realRoot, item.destRel, {
              allowEmpty: false,
              mustExist: false,
              caseInsensitive: this.caseInsensitive
            })
            const existing = await this.lstatOrNull(resolvedDest.absPath)

            if (existing) {
              if (existing.isSymbolicLink()) {
                throw new Error(
                  `Refusing to overwrite symlink: ${item.destRel}`
                )
              }
              if (existing.isDirectory()) {
                throw new Error(
                  `Cannot overwrite existing folder "${item.destRel}" with a file`
                )
              }
              const realSrc = await realpath(item.srcAbs)
              const realDest = await realpath(resolvedDest.absPath)
              if (
                normalizePathKey(realSrc, this.caseInsensitive) ===
                normalizePathKey(realDest, this.caseInsensitive)
              ) {
                throw new Error(`Cannot copy file onto itself: ${item.destRel}`)
              }

              const backupRelPath = join(
                String(backupIndex++),
                basenameRelPath(item.destRel)
              )
              const backupAbs = join(opBackupDir, backupRelPath)
              await mkdir(dirname(backupAbs), { recursive: true })
              await copyFile(resolvedDest.absPath, backupAbs)

              // Record before overwriting so rollback restores original even if copyFile fails midway.
              overwrittenFiles.push({
                relPath: item.destRel,
                originalRelPath: item.destRel,
                backupRelPath,
                originalMtimeMs: existing.mtimeMs
              })
            } else {
              // Record before creating so rollback cleans up partial writes on mid-copy failure.
              createdFiles.push(item.destRel)
            }

            await this.copyFileFn(item.srcAbs, resolvedDest.absPath)
            done += 1
          }

          this.safeEmitProgress({
            appName: this.appName,
            opId,
            done: total,
            total,
            current: ''
          })

          // Capture post-op snapshots for tamper detection on undo.
          const postSnapshots: FileSnapshot[] = []
          const touchedFileRels = [
            ...createdFiles,
            ...overwrittenFiles.map((entry) => entry.relPath)
          ]
          for (let i = 0; i < touchedFileRels.length; i += 1) {
            if (i > 0 && i % YIELD_EVERY === 0) {
              await yieldToEventLoop()
            }
            const rel = touchedFileRels[i]
            const st = await lstat(join(realRoot, ...rel.split('/')))
            postSnapshots.push({
              relPath: rel,
              isDir: false,
              size: st.size,
              mtimeMs: st.mtimeMs
            })
          }

          const touchedPaths = Array.from(
            new Set([...createdDirs, ...touchedFileRels])
          )
          const sourceLabels = sourcePaths
            .map((p) => basename(p))
            .filter(Boolean)
          const summary = this.formatCopyInSummary(
            sourceLabels,
            destDir.relPath,
            createdFiles.length,
            overwrittenFiles.length,
            createdDirs.length
          )

          const record: JournalOpRecord = {
            id: opId,
            kind: 'copy-in',
            at: new Date().toISOString(),
            summary,
            undone: false,
            touchedPaths,
            postSnapshots,
            copyIn: {
              destRelDir: destDir.relPath,
              createdDirs,
              createdFiles,
              overwrittenFiles
            }
          }

          await this.appendJournalOp(record)
          return { ok: true, op: toPublicOp(record) }
        } catch (error) {
          await this.rollbackCopyIn(
            realRoot,
            opBackupDir,
            createdDirs,
            createdFiles,
            overwrittenFiles
          )
          return { ok: false, error: formatError(error) }
        }
      },
      options?.lockToken
    )
  }

  async move(fromRel: string, toRelDir: string): Promise<GameFilesOpResponse> {
    return this.runGuardedMutation('Moving game files', async () => {
      try {
        const realRoot = await this.ensureRootReady(true)
        const source = await resolveSafePath(realRoot, fromRel, {
          allowEmpty: false,
          mustExist: true,
          caseInsensitive: this.caseInsensitive
        })
        const targetDir = await resolveSafePath(realRoot, toRelDir, {
          allowEmpty: true,
          mustExist: true,
          caseInsensitive: this.caseInsensitive
        })

        const sourceStat = await lstat(source.absPath)
        if (sourceStat.isSymbolicLink()) {
          return {
            ok: false,
            error: `Refusing to move symlink: ${source.relPath}`
          }
        }
        const targetDirStat = await lstat(targetDir.absPath)
        if (targetDirStat.isSymbolicLink() || !targetDirStat.isDirectory()) {
          return {
            ok: false,
            error: `Destination is not a directory: ${targetDir.relPath || '.'}`
          }
        }

        const name = basenameRelPath(source.relPath)
        const toRel = joinRelPath(targetDir.relPath, name)

        if (
          normalizePathKey(source.relPath, this.caseInsensitive) ===
          normalizePathKey(toRel, this.caseInsensitive)
        ) {
          return {
            ok: false,
            error: `Source and destination are the same: ${source.relPath}`
          }
        }

        if (
          sourceStat.isDirectory() &&
          (normalizePathKey(targetDir.relPath, this.caseInsensitive) ===
            normalizePathKey(source.relPath, this.caseInsensitive) ||
            normalizePathKey(
              targetDir.relPath,
              this.caseInsensitive
            ).startsWith(
              `${normalizePathKey(source.relPath, this.caseInsensitive)}/`
            ))
        ) {
          return {
            ok: false,
            error: `Cannot move folder "${source.relPath}" into itself`
          }
        }

        const existingCollision = await findExistingChildName(
          targetDir.absPath,
          name,
          this.caseInsensitive
        )
        if (existingCollision) {
          return {
            ok: false,
            error: `Target already exists: ${joinRelPath(targetDir.relPath, existingCollision)}`
          }
        }

        const toAbs = join(targetDir.absPath, name)
        await rename(source.absPath, toAbs)

        const { snapshots, truncated } = await this.capturePathSnapshots(
          realRoot,
          toRel,
          sourceStat.isDirectory()
        )

        const record: JournalOpRecord = {
          id: createOpId(),
          kind: 'move',
          at: new Date().toISOString(),
          summary: `Move "${source.relPath}" to "${toRel}"`,
          undone: false,
          touchedPaths: [source.relPath, toRel],
          postSnapshots: snapshots,
          move: {
            fromRel: source.relPath,
            toRel,
            isDir: sourceStat.isDirectory(),
            snapshotTruncated: truncated
          }
        }

        await this.appendJournalOp(record)
        return { ok: true, op: toPublicOp(record) }
      } catch (error) {
        return { ok: false, error: formatError(error) }
      }
    })
  }

  async rename(rel: string, newName: string): Promise<GameFilesOpResponse> {
    return this.runGuardedMutation('Renaming game files', async () => {
      try {
        const realRoot = await this.ensureRootReady(true)
        const source = await resolveSafePath(realRoot, rel, {
          allowEmpty: false,
          mustExist: true,
          caseInsensitive: this.caseInsensitive
        })
        const validatedName = validateSingleSegment(
          newName,
          this.caseInsensitive
        )

        const sourceStat = await lstat(source.absPath)
        if (sourceStat.isSymbolicLink()) {
          return {
            ok: false,
            error: `Refusing to rename symlink: ${source.relPath}`
          }
        }

        const oldName = basenameRelPath(source.relPath)
        if (validatedName === oldName) {
          return {
            ok: false,
            error: `New name is the same as the current name: ${oldName}`
          }
        }

        const parentRel = dirnameRelPath(source.relPath)
        const parentAbs = dirname(source.absPath)
        const toRel = joinRelPath(parentRel, validatedName)
        const toAbs = join(parentAbs, validatedName)

        const isCaseOnlyRename =
          this.caseInsensitive &&
          oldName.toLowerCase() === validatedName.toLowerCase()

        if (!isCaseOnlyRename) {
          const existingCollision = await findExistingChildName(
            parentAbs,
            validatedName,
            this.caseInsensitive
          )
          if (existingCollision) {
            return {
              ok: false,
              error: `Target already exists: ${joinRelPath(parentRel, existingCollision)}`
            }
          }
        }

        await rename(source.absPath, toAbs)

        const { snapshots, truncated } = await this.capturePathSnapshots(
          realRoot,
          toRel,
          sourceStat.isDirectory()
        )

        const record: JournalOpRecord = {
          id: createOpId(),
          kind: 'rename',
          at: new Date().toISOString(),
          summary: `Rename "${source.relPath}" to "${validatedName}"`,
          undone: false,
          touchedPaths: [source.relPath, toRel],
          postSnapshots: snapshots,
          rename: {
            fromRel: source.relPath,
            toRel,
            isDir: sourceStat.isDirectory(),
            snapshotTruncated: truncated
          }
        }

        await this.appendJournalOp(record)
        return { ok: true, op: toPublicOp(record) }
      } catch (error) {
        return { ok: false, error: formatError(error) }
      }
    })
  }

  async createFolder(
    relDir: string,
    name: string
  ): Promise<GameFilesOpResponse> {
    return this.runGuardedMutation('Creating game folder', async () => {
      try {
        const realRoot = await this.ensureRootReady(true)
        const parent = await resolveSafePath(realRoot, relDir, {
          allowEmpty: true,
          mustExist: true,
          caseInsensitive: this.caseInsensitive
        })
        const validatedName = validateSingleSegment(name, this.caseInsensitive)

        const parentStat = await lstat(parent.absPath)
        if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
          return {
            ok: false,
            error: `Parent path is not a directory: ${parent.relPath || '.'}`
          }
        }

        const existingCollision = await findExistingChildName(
          parent.absPath,
          validatedName,
          this.caseInsensitive
        )
        if (existingCollision) {
          return {
            ok: false,
            error: `Target already exists: ${joinRelPath(parent.relPath, existingCollision)}`
          }
        }

        const targetRel = joinRelPath(parent.relPath, validatedName)
        const targetAbs = join(parent.absPath, validatedName)
        await mkdir(targetAbs)

        const st = await lstat(targetAbs)
        const record: JournalOpRecord = {
          id: createOpId(),
          kind: 'create-folder',
          at: new Date().toISOString(),
          summary: `Create folder "${targetRel}"`,
          undone: false,
          touchedPaths: [targetRel],
          postSnapshots: [
            {
              relPath: targetRel,
              isDir: true,
              size: st.size,
              mtimeMs: st.mtimeMs
            }
          ],
          createFolder: {
            relPath: targetRel
          }
        }

        await this.appendJournalOp(record)
        return { ok: true, op: toPublicOp(record) }
      } catch (error) {
        return { ok: false, error: formatError(error) }
      }
    })
  }

  async undo(opId: string): Promise<GameFilesOpResponse> {
    return this.runGuardedMutation('Undoing game file operation', async () => {
      try {
        const realRoot = await this.ensureRootReady(true)
        const journal = await this.readJournal()
        const idx = journal.ops.findIndex((entry) => entry.id === opId)
        if (idx === -1) {
          return { ok: false, error: `Operation not found: ${opId}` }
        }

        const target = journal.ops[idx]
        if (target.undone) {
          return {
            ok: false,
            error: `Operation "${target.summary}" (${target.id}) has already been undone`
          }
        }

        // Ordering check: later not-undone ops with conflicting paths must be undone first.
        for (let i = journal.ops.length - 1; i > idx; i -= 1) {
          const later = journal.ops[i]
          if (later.undone) continue
          const conflicts = target.touchedPaths.some((p1) =>
            later.touchedPaths.some((p2) =>
              pathsConflict(p1, p2, this.caseInsensitive)
            )
          )
          if (conflicts) {
            return {
              ok: false,
              error: `Cannot undo "${target.summary}" (${target.id}) because later operation "${later.summary}" (${later.id}) touched overlapping paths. Undo "${later.summary}" (${later.id}) first.`
            }
          }
        }

        // Verify nothing touched by this op has changed since.
        const changedPaths = await this.verifyUnchangedForUndo(realRoot, target)
        if (changedPaths.length > 0) {
          return {
            ok: false,
            error: `Cannot undo "${target.summary}" because the following path(s) changed since the operation: ${changedPaths.join(', ')}`
          }
        }

        // Perform the reverse mutation.
        await this.executeUndo(realRoot, target)

        target.undone = true
        await this.writeJournal(journal)
        return { ok: true, op: toPublicOp(target) }
      } catch (error) {
        return { ok: false, error: formatError(error) }
      }
    })
  }

  async history(): Promise<GameFilesHistoryResponse> {
    try {
      await this.ensureRootReady(false)
      const journal = await this.readJournal()
      const ops = [...journal.ops].reverse().map(toPublicOp)
      return { ok: true, ops }
    } catch (error) {
      return { ok: false, error: formatError(error) }
    }
  }

  private safeEmitProgress(progress: GameFilesProgress): void {
    try {
      this.emitProgress({ ...progress, source: progress.source ?? 'local' })
    } catch {
      // Ignore frontend notification failures.
    }
  }

  private async lstatOrNull(targetPath: string): Promise<Stats | null> {
    try {
      return await lstat(targetPath)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') return null
      throw error
    }
  }

  private async buildCopyPlan(
    realRoot: string,
    destRelDir: string,
    destAbsDir: string,
    sourcePaths: string[]
  ): Promise<CopyPlan> {
    const dirsToCreate: string[] = []
    const seenDirKeys = new Set<string>()
    const filesToCopy: PlannedFileCopy[] = []
    const seenFileKeys = new Set<string>()
    let visited = 0

    // Maps logical target rel path key -> actual on-disk rel path (resolves case-insensitive matches)
    const dirRelCache = new Map<string, string>()
    dirRelCache.set(
      normalizePathKey(destRelDir, this.caseInsensitive),
      destRelDir
    )

    const resolveMappedChildRel = async (
      parentRel: string,
      segmentName: string
    ): Promise<string> => {
      const parentAbs = parentRel
        ? join(realRoot, ...parentRel.split('/'))
        : realRoot
      const existingName = await findExistingChildName(
        parentAbs,
        segmentName,
        this.caseInsensitive
      )
      const candidateRel = joinRelPath(parentRel, existingName ?? segmentName)
      const candidateKey = normalizePathKey(candidateRel, this.caseInsensitive)
      return dirRelCache.get(candidateKey) ?? candidateRel
    }

    const walkSource = async (
      srcAbs: string,
      targetParentRel: string,
      entryName: string
    ): Promise<void> => {
      visited += 1
      if (visited % YIELD_EVERY === 0) {
        await yieldToEventLoop()
      }

      const validName = validateSingleSegment(entryName, this.caseInsensitive)
      const srcStat = await lstat(srcAbs)
      if (srcStat.isSymbolicLink()) {
        throw new Error(`Refusing to copy symlink source: ${srcAbs}`)
      }

      const mappedRel = await resolveMappedChildRel(targetParentRel, validName)
      const mappedKey = normalizePathKey(mappedRel, this.caseInsensitive)

      // Validate that existing ancestors do not escape root via symlinks.
      const resolvedDest = await resolveSafePath(realRoot, mappedRel, {
        allowEmpty: false,
        mustExist: false,
        allowMissingAncestors: true,
        caseInsensitive: this.caseInsensitive
      })

      if (srcStat.isDirectory()) {
        const realSrc = await realpath(srcAbs)
        if (isPathInsideOrEqual(realSrc, destAbsDir, this.caseInsensitive)) {
          throw new Error(
            `Cannot copy folder "${srcAbs}" into itself or its descendant`
          )
        }

        if (!seenDirKeys.has(mappedKey)) {
          seenDirKeys.add(mappedKey)
          dirsToCreate.push(mappedRel)
        }
        dirRelCache.set(mappedKey, mappedRel)

        const children = await readdir(srcAbs)
        children.sort(naturalCompareNames)
        for (const childName of children) {
          await walkSource(join(srcAbs, childName), mappedRel, childName)
        }
        return
      }

      if (!srcStat.isFile()) {
        throw new Error(`Unsupported source file type: ${srcAbs}`)
      }

      if (seenFileKeys.has(mappedKey)) {
        throw new Error(
          `Multiple sources target the same destination path: ${mappedRel}`
        )
      }
      seenFileKeys.add(mappedKey)
      filesToCopy.push({
        srcAbs,
        destRel: mappedRel,
        destAbs: resolvedDest.absPath
      })
    }

    for (const rawSource of sourcePaths) {
      if (typeof rawSource !== 'string' || !rawSource.trim()) {
        throw new Error('Source path must be a non-empty string')
      }
      if (rawSource.includes('\0')) {
        throw new Error('Source path must not contain NUL characters')
      }
      if (!isAbsolute(rawSource)) {
        throw new Error(`Source path must be absolute: ${rawSource}`)
      }
      const entryName = basename(rawSource)
      await walkSource(rawSource, destRelDir, entryName)
    }

    return { dirsToCreate, filesToCopy }
  }

  private async rollbackCopyIn(
    realRoot: string,
    opBackupDir: string,
    createdDirs: string[],
    createdFiles: string[],
    overwrittenFiles: OverwrittenFileRecord[]
  ): Promise<void> {
    for (const rel of createdFiles) {
      try {
        await rm(join(realRoot, ...rel.split('/')), { force: true })
      } catch (err) {
        logWarning(
          `GameFiles rollback failed removing created file ${rel}: ${formatError(err)}`,
          LogPrefix.Backend
        )
      }
    }

    for (const entry of overwrittenFiles) {
      try {
        const backupAbs = join(opBackupDir, entry.backupRelPath)
        const originalAbs = join(realRoot, ...entry.originalRelPath.split('/'))
        await copyFile(backupAbs, originalAbs)
        const mtimeSec = entry.originalMtimeMs / 1000
        await utimes(originalAbs, mtimeSec, mtimeSec).catch(() => undefined)
      } catch (err) {
        logError(
          `GameFiles rollback failed restoring overwritten file ${entry.originalRelPath}: ${formatError(err)}`,
          LogPrefix.Backend
        )
      }
    }

    for (let i = createdDirs.length - 1; i >= 0; i -= 1) {
      const rel = createdDirs[i]
      try {
        await rmdir(join(realRoot, ...rel.split('/')))
      } catch {
        // Ignore ENOENT or ENOTEMPTY during rollback.
      }
    }

    try {
      await rm(opBackupDir, { recursive: true, force: true })
    } catch {
      // Ignore backup dir cleanup failure.
    }
  }

  private async capturePathSnapshots(
    realRoot: string,
    relPath: string,
    isDir: boolean
  ): Promise<{ snapshots: FileSnapshot[]; truncated: boolean }> {
    const snapshots: FileSnapshot[] = []
    let truncated = false
    const rootAbs = join(realRoot, ...relPath.split('/'))

    if (!isDir) {
      const st = await lstat(rootAbs)
      snapshots.push({
        relPath,
        isDir: false,
        size: st.size,
        mtimeMs: st.mtimeMs
      })
      return { snapshots, truncated }
    }

    const stack: string[] = [relPath]
    let visited = 0
    while (stack.length > 0) {
      const currentRel = stack.pop()!
      visited += 1
      if (visited % YIELD_EVERY === 0) {
        await yieldToEventLoop()
      }
      if (snapshots.length >= MAX_DIR_SNAPSHOT_ENTRIES) {
        truncated = true
        break
      }

      const currentAbs = join(realRoot, ...currentRel.split('/'))
      const st = await lstat(currentAbs)
      if (st.isSymbolicLink()) continue

      snapshots.push({
        relPath: currentRel,
        isDir: st.isDirectory(),
        size: st.isFile() ? st.size : 0,
        mtimeMs: st.mtimeMs
      })

      if (st.isDirectory()) {
        const children = await readdir(currentAbs)
        for (const child of children) {
          stack.push(joinRelPath(currentRel, child))
        }
      }
    }

    return { snapshots, truncated }
  }

  private async verifyUnchangedForUndo(
    realRoot: string,
    record: JournalOpRecord
  ): Promise<string[]> {
    const changed = new Set<string>()

    if (record.kind === 'copy-in' && record.copyIn) {
      const opBackupDir = this.getOpBackupDir(record.id)
      for (const entry of record.copyIn.overwrittenFiles) {
        const backupAbs = join(opBackupDir, entry.backupRelPath)
        const backupStat = await this.lstatOrNull(backupAbs)
        if (!backupStat || !backupStat.isFile()) {
          changed.add(`${entry.relPath} (backup missing)`)
        }
      }

      for (const snap of record.postSnapshots) {
        const abs = join(realRoot, ...snap.relPath.split('/'))
        const current = await this.lstatOrNull(abs)
        if (
          !current ||
          current.isSymbolicLink() ||
          current.isDirectory() !== snap.isDir ||
          current.size !== snap.size ||
          Math.abs(current.mtimeMs - snap.mtimeMs) > MTIME_TOLERANCE_MS
        ) {
          changed.add(snap.relPath)
        }
      }

      return Array.from(changed)
    }

    if (record.kind === 'create-folder' && record.createFolder) {
      const rel = record.createFolder.relPath
      const abs = join(realRoot, ...rel.split('/'))
      const current = await this.lstatOrNull(abs)
      if (!current || current.isSymbolicLink() || !current.isDirectory()) {
        changed.add(rel)
      } else {
        const children = await readdir(abs)
        if (children.length > 0) {
          changed.add(rel)
        }
      }
      return Array.from(changed)
    }

    const movePayload =
      record.kind === 'move'
        ? record.move
        : record.kind === 'rename'
          ? record.rename
          : undefined

    if (movePayload) {
      const { fromRel, toRel, isDir } = movePayload

      // Check destination still matches post-op snapshots.
      const expectedKeys = new Set<string>()
      for (const snap of record.postSnapshots) {
        expectedKeys.add(normalizePathKey(snap.relPath, this.caseInsensitive))
        const abs = join(realRoot, ...snap.relPath.split('/'))
        const current = await this.lstatOrNull(abs)
        if (
          !current ||
          current.isSymbolicLink() ||
          current.isDirectory() !== snap.isDir
        ) {
          changed.add(snap.relPath)
          continue
        }
        if (
          !snap.isDir &&
          (current.size !== snap.size ||
            Math.abs(current.mtimeMs - snap.mtimeMs) > MTIME_TOLERANCE_MS)
        ) {
          changed.add(snap.relPath)
        }
      }

      // If it was a directory move/rename, detect newly added files inside it.
      if (isDir && !movePayload.snapshotTruncated) {
        const toAbs = join(realRoot, ...toRel.split('/'))
        const toStat = await this.lstatOrNull(toAbs)
        if (toStat && toStat.isDirectory() && !toStat.isSymbolicLink()) {
          const stack: string[] = [toRel]
          while (stack.length > 0) {
            const currentRel = stack.pop()!
            if (
              !expectedKeys.has(
                normalizePathKey(currentRel, this.caseInsensitive)
              )
            ) {
              changed.add(currentRel)
              continue
            }
            const currentAbs = join(realRoot, ...currentRel.split('/'))
            const st = await this.lstatOrNull(currentAbs)
            if (st && st.isDirectory() && !st.isSymbolicLink()) {
              const children = await readdir(currentAbs)
              for (const child of children) {
                stack.push(joinRelPath(currentRel, child))
              }
            }
          }
        }
      }

      // Ensure original location is not occupied by something else (allow case-only rename).
      const isCaseOnlyRename =
        record.kind === 'rename' &&
        this.caseInsensitive &&
        normalizePathKey(fromRel, true) === normalizePathKey(toRel, true)

      if (!isCaseOnlyRename) {
        const fromParentRel = dirnameRelPath(fromRel)
        const fromParentAbs = fromParentRel
          ? join(realRoot, ...fromParentRel.split('/'))
          : realRoot
        const fromParentStat = await this.lstatOrNull(fromParentAbs)
        if (
          !fromParentStat ||
          fromParentStat.isSymbolicLink() ||
          !fromParentStat.isDirectory()
        ) {
          changed.add(fromParentRel || '.')
        } else {
          const occupying = await findExistingChildName(
            fromParentAbs,
            basenameRelPath(fromRel),
            this.caseInsensitive
          )
          if (occupying) {
            changed.add(fromRel)
          }
        }
      }

      return Array.from(changed)
    }

    return Array.from(changed)
  }

  private async executeUndo(
    realRoot: string,
    record: JournalOpRecord
  ): Promise<void> {
    if (record.kind === 'copy-in' && record.copyIn) {
      const opBackupDir = this.getOpBackupDir(record.id)

      for (const rel of record.copyIn.createdFiles) {
        const resolved = await resolveSafePath(realRoot, rel, {
          allowEmpty: false,
          mustExist: false,
          caseInsensitive: this.caseInsensitive
        })
        await rm(resolved.absPath, { force: true })
      }

      for (const entry of record.copyIn.overwrittenFiles) {
        const resolved = await resolveSafePath(
          realRoot,
          entry.originalRelPath,
          {
            allowEmpty: false,
            mustExist: false,
            caseInsensitive: this.caseInsensitive
          }
        )
        const backupAbs = join(opBackupDir, entry.backupRelPath)
        await copyFile(backupAbs, resolved.absPath)
        const mtimeSec = entry.originalMtimeMs / 1000
        await utimes(resolved.absPath, mtimeSec, mtimeSec).catch(
          () => undefined
        )
      }

      for (let i = record.copyIn.createdDirs.length - 1; i >= 0; i -= 1) {
        const rel = record.copyIn.createdDirs[i]
        const resolved = await resolveSafePath(realRoot, rel, {
          allowEmpty: false,
          mustExist: false,
          caseInsensitive: this.caseInsensitive
        })
        try {
          await rmdir(resolved.absPath)
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') {
            throw error
          }
        }
      }

      await rm(opBackupDir, { recursive: true, force: true }).catch(
        () => undefined
      )
      return
    }

    if (record.kind === 'create-folder' && record.createFolder) {
      const resolved = await resolveSafePath(
        realRoot,
        record.createFolder.relPath,
        {
          allowEmpty: false,
          mustExist: true,
          caseInsensitive: this.caseInsensitive
        }
      )
      await rmdir(resolved.absPath)
      return
    }

    const movePayload =
      record.kind === 'move'
        ? record.move
        : record.kind === 'rename'
          ? record.rename
          : undefined

    if (movePayload) {
      const resolvedTo = await resolveSafePath(realRoot, movePayload.toRel, {
        allowEmpty: false,
        mustExist: true,
        caseInsensitive: this.caseInsensitive
      })
      const resolvedFrom = await resolveSafePath(
        realRoot,
        movePayload.fromRel,
        {
          allowEmpty: false,
          mustExist: false,
          caseInsensitive: this.caseInsensitive
        }
      )
      await rename(resolvedTo.absPath, resolvedFrom.absPath)
    }
  }

  private async readJournal(): Promise<JournalData> {
    const journalPath = this.getJournalPath()
    let raw: string
    try {
      raw = await readFile(journalPath, 'utf8')
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        return { version: 1, ops: [] }
      }
      throw error
    }

    const parsed = JSON.parse(raw) as Partial<JournalData>
    if (!parsed || !Array.isArray(parsed.ops)) {
      return { version: 1, ops: [] }
    }
    return {
      version: 1,
      ops: parsed.ops
    }
  }

  private async writeJournal(journal: JournalData): Promise<void> {
    const storageDir = this.getGameStorageDir()
    await mkdir(storageDir, { recursive: true })
    const journalPath = this.getJournalPath()
    const tmpPath = `${journalPath}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmpPath, JSON.stringify(journal, null, 2), 'utf8')
    await rename(tmpPath, journalPath)
  }

  private async appendJournalOp(record: JournalOpRecord): Promise<void> {
    const journal = await this.readJournal()
    journal.ops.push(record)

    const evicted: JournalOpRecord[] = []
    while (journal.ops.length > this.maxHistoryOps) {
      const oldest = journal.ops.shift()
      if (oldest) evicted.push(oldest)
    }

    await this.writeJournal(journal)

    for (const oldOp of evicted) {
      await rm(this.getOpBackupDir(oldOp.id), {
        recursive: true,
        force: true
      }).catch(() => undefined)
    }
  }

  private formatCopyInSummary(
    sourceLabels: string[],
    destRelDir: string,
    createdCount: number,
    overwrittenCount: number,
    createdDirCount: number
  ): string {
    const target = destRelDir ? `"${destRelDir}"` : 'game root'
    const label =
      sourceLabels.length === 1
        ? `"${sourceLabels[0]}"`
        : `${sourceLabels.length} items`
    const details: string[] = []
    if (createdCount > 0) details.push(`${createdCount} new`)
    if (overwrittenCount > 0) details.push(`${overwrittenCount} overwritten`)
    if (createdCount === 0 && overwrittenCount === 0 && createdDirCount > 0) {
      details.push(`${createdDirCount} folder(s)`)
    }
    return details.length > 0
      ? `Copy ${label} into ${target} (${details.join(', ')})`
      : `Copy ${label} into ${target}`
  }
}
