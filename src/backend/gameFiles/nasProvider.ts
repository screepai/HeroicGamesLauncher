import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import { lstat, mkdir, readdir, realpath, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as WebReadableStream } from 'node:stream/web'
import type { GameInfo, Runner } from 'common/types'
import type {
  GameFileEntry,
  GameFileOp,
  GameFilesHistoryResponse,
  GameFilesListResponse,
  GameFilesOpResponse,
  GameFilesProgress,
  GameFilesProvider
} from 'common/types/gameFiles'
import { sendFrontendMessage } from 'backend/ipc'
import {
  getShorekeeperConfig,
  shorekeeperFetch
} from 'backend/shorekeeper/client'
import {
  isPathInsideOrEqual,
  joinRelPath,
  naturalCompareNames,
  normalizePathKey,
  normalizeRelPath,
  resolveRealRoot,
  resolveSafePath,
  validateSingleSegment
} from './pathSafety'
import { isGameRunning, withGameFileOperation } from './runningGuard'

const YIELD_EVERY = 64

const sendGameFilesProgress = sendFrontendMessage as unknown as (
  channel: 'gameFiles.progress',
  progress: GameFilesProgress
) => boolean

function yieldToEventLoop(): Promise<void> {
  return new Promise((done) => setImmediate(done))
}

function formatError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function createOpId(): string {
  return `${Date.now()}-${randomUUID().slice(0, 8)}`
}

async function hashFileWithSize(
  filePath: string
): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256')
  let size = 0
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buf.length
      hash.update(buf)
    })
    stream.on('end', () => resolve())
    stream.on('error', reject)
  })
  return { size, sha256: hash.digest('hex') }
}

export interface NasCopyInOpDetails {
  op: GameFileOp
  destRelDir: string
  writtenFiles: string[]
  createdDirs: string[]
}

interface ServerHistoryOp extends GameFileOp {
  destRelDir?: string
  writtenFiles?: string[]
  createdDirs?: string[]
}

interface PlannedNasFile {
  srcAbs: string
  relPath: string
  size: number
}

interface NasCopyPlan {
  dirsToCreate: string[]
  filesToUpload: PlannedNasFile[]
}

export interface NasGameFilesProviderOptions {
  appName: string
  runner: Runner
  gameId: string
  relativePath?: string
  gameInfo?: GameInfo
  smbMountPath?: string
  emitProgress?: (progress: GameFilesProgress) => void
  isRunningCheck?: (appName: string, gameInfo?: GameInfo) => boolean
  fetchFn?: typeof shorekeeperFetch
}

function toPublicOp(raw: ServerHistoryOp): GameFileOp {
  return {
    id: raw.id,
    kind: raw.kind,
    at: raw.at,
    summary: raw.summary,
    undoable: Boolean(raw.undoable),
    undone: Boolean(raw.undone)
  }
}

export class NasGameFilesProvider implements GameFilesProvider {
  private readonly appName: string
  private readonly runner: Runner
  private readonly gameId: string
  private readonly relativePath: string
  private readonly gameInfo?: GameInfo
  private readonly smbMountPath?: string
  private readonly emitProgress: (progress: GameFilesProgress) => void
  private readonly isRunningCheck: (
    appName: string,
    gameInfo?: GameInfo
  ) => boolean
  private readonly fetchFn: typeof shorekeeperFetch

  constructor(options: NasGameFilesProviderOptions) {
    this.appName = options.appName
    this.runner = options.runner
    this.gameId = options.gameId
    this.relativePath =
      options.relativePath ?? options.gameInfo?.shorekeeper?.relativePath ?? ''
    this.gameInfo = options.gameInfo
    this.smbMountPath = options.smbMountPath
    this.emitProgress =
      options.emitProgress ??
      ((progress) => {
        sendGameFilesProgress('gameFiles.progress', progress)
      })
    this.isRunningCheck = options.isRunningCheck ?? isGameRunning
    this.fetchFn = options.fetchFn ?? shorekeeperFetch
  }

  private get encodedGameId(): string {
    return encodeURIComponent(this.gameId)
  }

  private runGuardedMutation(
    label: string,
    fn: () => Promise<GameFilesOpResponse>
  ): Promise<GameFilesOpResponse> {
    return withGameFileOperation(this.appName, label, fn, {
      game: this.gameInfo,
      isRunningCheck: this.isRunningCheck
    }).catch((error) => ({ ok: false, error: formatError(error) }))
  }

  private safeEmitProgress(progress: GameFilesProgress): void {
    try {
      this.emitProgress({ ...progress, source: 'nas' })
    } catch {
      // Ignore frontend notification failures.
    }
  }

  private async requestJson<T>(
    endpoint: string,
    init: RequestInit = {}
  ): Promise<T> {
    const response = await this.fetchFn(endpoint, init)
    const text = await response.text()
    let parsed: unknown = null
    if (text) {
      try {
        parsed = JSON.parse(text)
      } catch {
        parsed = text
      }
    }
    if (!response.ok) {
      const message =
        typeof parsed === 'object' &&
        parsed !== null &&
        'error' in parsed &&
        typeof (parsed as { error: unknown }).error === 'string'
          ? (parsed as { error: string }).error
          : `Shorekeeper HTTP ${response.status}`
      throw new Error(message)
    }
    return parsed as T
  }

  private extractOp(payload: unknown): GameFileOp {
    if (
      payload &&
      typeof payload === 'object' &&
      'op' in payload &&
      (payload as { op?: unknown }).op
    ) {
      return toPublicOp((payload as { op: ServerHistoryOp }).op)
    }
    return toPublicOp(payload as ServerHistoryOp)
  }

  async list(relDir: string): Promise<GameFilesListResponse> {
    try {
      const normalized = normalizeRelPath(relDir, { allowEmpty: true })
      const query = normalized ? `?dir=${encodeURIComponent(normalized)}` : ''
      const data = await this.requestJson<{
        relDir: string
        entries: GameFileEntry[]
        truncated: boolean
      }>(`/api/games/${this.encodedGameId}/files${query}`)

      return {
        ok: true,
        relDir: data.relDir ?? normalized,
        entries: Array.isArray(data.entries) ? data.entries : [],
        truncated: Boolean(data.truncated)
      }
    } catch (error) {
      return { ok: false, error: formatError(error) }
    }
  }

  async copyIn(
    sourcePaths: string[],
    destRelDir: string
  ): Promise<GameFilesOpResponse> {
    return this.runGuardedMutation('Copying NAS game files', async () => {
      if (!Array.isArray(sourcePaths) || sourcePaths.length === 0) {
        return { ok: false, error: 'No source paths provided' }
      }

      let normalizedDestRelDir: string
      try {
        normalizedDestRelDir = normalizeRelPath(destRelDir, {
          allowEmpty: true
        })
      } catch (error) {
        return { ok: false, error: formatError(error) }
      }

      let plan: NasCopyPlan
      try {
        plan = await this.buildCopyPlan(sourcePaths, normalizedDestRelDir)
      } catch (error) {
        return { ok: false, error: formatError(error) }
      }

      const opId = createOpId()
      const total = plan.filesToUpload.length
      let done = 0

      this.safeEmitProgress({
        appName: this.appName,
        source: 'nas',
        opId,
        done: 0,
        total,
        current: ''
      })

      try {
        const stagedFiles: Array<{
          relPath: string
          size: number
          sha256: string
        }> = []

        for (const file of plan.filesToUpload) {
          const displayPath = joinRelPath(normalizedDestRelDir, file.relPath)
          this.safeEmitProgress({
            appName: this.appName,
            source: 'nas',
            opId,
            done,
            total,
            current: displayPath
          })

          const { size, sha256 } = await hashFileWithSize(file.srcAbs)
          const endpoint = `/api/games/${this.encodedGameId}/files/staging?op=${encodeURIComponent(opId)}&path=${encodeURIComponent(file.relPath)}`

          const stream = createReadStream(file.srcAbs)
          try {
            const webStream = Readable.toWeb(stream)
            const init = {
              method: 'PUT',
              headers: {
                'Content-Type': 'application/octet-stream',
                'Content-Length': String(size)
              },
              body: webStream as unknown as BodyInit,
              duplex: 'half'
            } as RequestInit

            const stageRes = await this.requestJson<{
              ok?: boolean
              sha256?: string
            }>(endpoint, init)

            if (
              stageRes &&
              typeof stageRes.sha256 === 'string' &&
              stageRes.sha256.toLowerCase() !== sha256
            ) {
              throw new Error(
                `Uploaded file hash mismatch for ${file.relPath}; aborting commit`
              )
            }
          } finally {
            if (!stream.destroyed) {
              stream.destroy()
            }
          }

          stagedFiles.push({
            relPath: file.relPath,
            size,
            sha256
          })
          done += 1
        }

        this.safeEmitProgress({
          appName: this.appName,
          source: 'nas',
          opId,
          done: total,
          total,
          current: ''
        })

        const commitPayload = {
          opId,
          destRelDir: normalizedDestRelDir,
          files: stagedFiles,
          dirs: plan.dirsToCreate
        }

        const rawOp = await this.requestJson<unknown>(
          `/api/games/${this.encodedGameId}/files/commit`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(commitPayload)
          }
        )

        return { ok: true, op: this.extractOp(rawOp) }
      } catch (error) {
        return { ok: false, error: formatError(error) }
      }
    })
  }

  async move(fromRel: string, toRelDir: string): Promise<GameFilesOpResponse> {
    return this.runGuardedMutation('Moving NAS game files', async () => {
      try {
        const normalizedFrom = normalizeRelPath(fromRel, { allowEmpty: false })
        const normalizedToDir = normalizeRelPath(toRelDir, { allowEmpty: true })
        const rawOp = await this.requestJson<unknown>(
          `/api/games/${this.encodedGameId}/files/move`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              fromRel: normalizedFrom,
              toRelDir: normalizedToDir
            })
          }
        )
        return { ok: true, op: this.extractOp(rawOp) }
      } catch (error) {
        return { ok: false, error: formatError(error) }
      }
    })
  }

  async rename(rel: string, newName: string): Promise<GameFilesOpResponse> {
    return this.runGuardedMutation('Renaming NAS game files', async () => {
      try {
        const normalizedRel = normalizeRelPath(rel, { allowEmpty: false })
        const validatedName = validateSingleSegment(newName, true)
        const rawOp = await this.requestJson<unknown>(
          `/api/games/${this.encodedGameId}/files/rename`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              rel: normalizedRel,
              newName: validatedName
            })
          }
        )
        return { ok: true, op: this.extractOp(rawOp) }
      } catch (error) {
        return { ok: false, error: formatError(error) }
      }
    })
  }

  async createFolder(
    relDir: string,
    name: string
  ): Promise<GameFilesOpResponse> {
    return this.runGuardedMutation('Creating NAS game folder', async () => {
      try {
        const normalizedDir = normalizeRelPath(relDir, { allowEmpty: true })
        const validatedName = validateSingleSegment(name, true)
        const rawOp = await this.requestJson<unknown>(
          `/api/games/${this.encodedGameId}/files/mkdir`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              relDir: normalizedDir,
              name: validatedName
            })
          }
        )
        return { ok: true, op: this.extractOp(rawOp) }
      } catch (error) {
        return { ok: false, error: formatError(error) }
      }
    })
  }

  async undo(opId: string): Promise<GameFilesOpResponse> {
    return this.runGuardedMutation(
      'Undoing NAS game file operation',
      async () => {
        try {
          const rawOp = await this.requestJson<unknown>(
            `/api/games/${this.encodedGameId}/files/undo`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ opId })
            }
          )
          return { ok: true, op: this.extractOp(rawOp) }
        } catch (error) {
          return { ok: false, error: formatError(error) }
        }
      }
    )
  }

  async history(): Promise<GameFilesHistoryResponse> {
    try {
      const data = await this.requestJson<{ ops: ServerHistoryOp[] }>(
        `/api/games/${this.encodedGameId}/files/history`
      )
      const ops = Array.isArray(data.ops) ? data.ops.map(toPublicOp) : []
      return { ok: true, ops }
    } catch (error) {
      return { ok: false, error: formatError(error) }
    }
  }

  async getCopyInOpDetails(
    opId: string
  ): Promise<
    { ok: true; details: NasCopyInOpDetails } | { ok: false; error: string }
  > {
    try {
      const data = await this.requestJson<{ ops: ServerHistoryOp[] }>(
        `/api/games/${this.encodedGameId}/files/history`
      )
      const ops = Array.isArray(data.ops) ? data.ops : []
      const match = ops.find((entry) => entry.id === opId)
      if (!match) {
        return { ok: false, error: `Operation not found: ${opId}` }
      }
      if (match.kind !== 'copy-in') {
        return {
          ok: false,
          error: `Only copy-in operations can be applied to the local copy (got "${match.kind}")`
        }
      }
      if (match.undone) {
        return {
          ok: false,
          error: `Cannot apply undone operation "${match.summary}" (${match.id}) to the local copy`
        }
      }

      const destRelDir = normalizeRelPath(match.destRelDir ?? '', {
        allowEmpty: true
      })
      const writtenFiles = Array.isArray(match.writtenFiles)
        ? match.writtenFiles.map((p) =>
            normalizeRelPath(p, { allowEmpty: false })
          )
        : []
      const createdDirs = Array.isArray(match.createdDirs)
        ? match.createdDirs.map((p) =>
            normalizeRelPath(p, { allowEmpty: false })
          )
        : []

      return {
        ok: true,
        details: {
          op: toPublicOp(match),
          destRelDir,
          writtenFiles,
          createdDirs
        }
      }
    } catch (error) {
      return { ok: false, error: formatError(error) }
    }
  }

  async downloadRawFile(relPath: string, destAbsPath: string): Promise<void> {
    const normalized = normalizeRelPath(relPath, { allowEmpty: false })
    const response = await this.fetchFn(
      `/api/games/${this.encodedGameId}/files/raw?path=${encodeURIComponent(normalized)}`
    )
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      let message = `Failed to download ${normalized} (${response.status})`
      if (text) {
        try {
          const parsed = JSON.parse(text) as { error?: unknown }
          if (typeof parsed?.error === 'string') {
            message = parsed.error
          }
        } catch {
          // Keep default message.
        }
      }
      throw new Error(message)
    }

    await mkdir(dirname(destAbsPath), { recursive: true })
    if (response.body) {
      const nodeStream = Readable.fromWeb(
        response.body as unknown as WebReadableStream
      )
      await pipeline(nodeStream, createWriteStream(destAbsPath))
      return
    }
    const buf = Buffer.from(await response.arrayBuffer())
    await writeFile(destAbsPath, buf)
  }

  async resolveSmbPath(
    relPath: string
  ): Promise<{ ok: true; absPath: string } | { ok: false; error: string }> {
    let normalized: string
    try {
      normalized = normalizeRelPath(relPath, { allowEmpty: true })
    } catch (error) {
      return { ok: false, error: formatError(error) }
    }

    const smbMount = (
      this.smbMountPath !== undefined
        ? this.smbMountPath
        : getShorekeeperConfig().smbMountPath
    ).trim()

    if (!smbMount || !this.relativePath) {
      return { ok: false, error: 'Open the NAS share to browse it' }
    }

    const relParts = this.relativePath
      .replace(/\\/g, '/')
      .split('/')
      .filter(Boolean)
    const gameRootOnSmb = join(smbMount, ...relParts)
    if (!existsSync(gameRootOnSmb)) {
      return { ok: false, error: 'Open the NAS share to browse it' }
    }

    let realSmbRoot: string
    try {
      realSmbRoot = await resolveRealRoot(gameRootOnSmb)
    } catch {
      return { ok: false, error: 'Open the NAS share to browse it' }
    }

    try {
      const resolved = await resolveSafePath(realSmbRoot, normalized, {
        allowEmpty: true,
        mustExist: true,
        caseInsensitive: true
      })
      return { ok: true, absPath: resolved.absPath }
    } catch (error) {
      const msg = formatError(error)
      if (msg.startsWith('Path does not exist:')) {
        return { ok: false, error: 'Open the NAS share to browse it' }
      }
      return { ok: false, error: msg }
    }
  }

  private async resolveSmbDestRealPath(
    destRelDir: string
  ): Promise<string | null> {
    const smbMount = (
      this.smbMountPath !== undefined
        ? this.smbMountPath
        : getShorekeeperConfig().smbMountPath
    ).trim()
    if (!smbMount || !this.relativePath) {
      return null
    }

    const relParts = this.relativePath
      .replace(/\\/g, '/')
      .split('/')
      .filter(Boolean)
    const destParts = destRelDir ? destRelDir.split('/') : []
    const candidate = join(smbMount, ...relParts, ...destParts)
    try {
      return await realpath(candidate)
    } catch {
      return null
    }
  }

  private async buildCopyPlan(
    sourcePaths: string[],
    destRelDir: string
  ): Promise<NasCopyPlan> {
    const dirsToCreate: string[] = []
    const seenDirKeys = new Set<string>()
    const filesToUpload: PlannedNasFile[] = []
    const seenFileKeys = new Set<string>()
    let visited = 0

    const smbDestReal = await this.resolveSmbDestRealPath(destRelDir)

    const walkSource = async (
      srcAbs: string,
      parentRel: string,
      entryName: string
    ): Promise<void> => {
      visited += 1
      if (visited % YIELD_EVERY === 0) {
        await yieldToEventLoop()
      }

      const validName = validateSingleSegment(entryName, true)
      const srcStat = await lstat(srcAbs)
      if (srcStat.isSymbolicLink()) {
        throw new Error(`Refusing to copy symlink source: ${srcAbs}`)
      }

      const targetRel = joinRelPath(parentRel, validName)
      const targetKey = normalizePathKey(targetRel, true)

      if (srcStat.isDirectory()) {
        if (smbDestReal) {
          const realSrc = await realpath(srcAbs)
          if (isPathInsideOrEqual(realSrc, smbDestReal, true)) {
            throw new Error(
              `Cannot copy folder "${srcAbs}" into itself or its descendant`
            )
          }
        }

        if (!seenDirKeys.has(targetKey)) {
          seenDirKeys.add(targetKey)
          dirsToCreate.push(targetRel)
        }

        const children = await readdir(srcAbs)
        children.sort(naturalCompareNames)
        for (const childName of children) {
          await walkSource(join(srcAbs, childName), targetRel, childName)
        }
        return
      }

      if (!srcStat.isFile()) {
        throw new Error(`Unsupported source file type: ${srcAbs}`)
      }

      if (seenFileKeys.has(targetKey)) {
        throw new Error(
          `Multiple sources target the same destination path: ${targetRel}`
        )
      }
      seenFileKeys.add(targetKey)
      filesToUpload.push({
        srcAbs,
        relPath: targetRel,
        size: srcStat.size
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
      await walkSource(rawSource, '', entryName)
    }

    return { dirsToCreate, filesToUpload }
  }
}
