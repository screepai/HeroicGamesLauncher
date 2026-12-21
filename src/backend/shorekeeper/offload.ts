import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readdir, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { getVndbTargetId } from 'common/discordRpc'
import type { GameInfo } from 'common/types'
import type {
  ShorekeeperGameManifest,
  ShorekeeperOffloadCandidate,
  ShorekeeperOffloadProgress,
  ShorekeeperOffloadReason,
  ShorekeeperOffloadResult,
  ShorekeeperOffloadStep,
  ShorekeeperPushGameResult,
  ShorekeeperSaveFolderLocation
} from 'common/types/shorekeeper'
import { tsStore } from 'backend/constants/key_value_stores'
import {
  GameBusyError,
  isGameRunning,
  withGameOperation
} from 'backend/gameRuntime'
import { sendFrontendMessage } from 'backend/ipc'
import { logError, logInfo, logWarning, LogPrefix } from 'backend/logger'
import { libraryStore as sideloadLibraryStore } from 'backend/storeManagers/sideload/electronStores'
import { getVndbGameMatch } from 'backend/vndb'
import { getVndbUserLists } from 'backend/vndb/userLists'
import { pushLocalGameToShorekeeper } from './archives'
import {
  fetchShorekeeperManifest,
  getShorekeeperConfig,
  type ShorekeeperConnectionOverride
} from './client'
import { removeShorekeeperLocalCache } from './install'
import { getLocalDeleteBlocker, isPathInsideOrEqual } from './localCopyGuard'
import {
  detectVnSaveFolder,
  getSafetyBackupDir,
  hashSaveFolder,
  syncShorekeeperSaves
} from './saves'
import { updateTransferredGame } from './sync'
import { cancelTransfer } from './transfers'

const VNDB_FINISHED_LABEL_ID = 2
const RECENT_PLAY_EXCLUSION_MS = 7 * 24 * 60 * 60 * 1000
const STALE_PLAY_THRESHOLD_MS = 60 * 24 * 60 * 60 * 1000
const YIELD_EVERY_ENTRIES = 64
const MTIME_TOLERANCE_MS = 2000

const IGNORED_OS_JUNK_NAMES = new Set([
  'thumbs.db',
  'desktop.ini',
  'ehthumbs.db',
  'ehthumbs_vista.db',
  '__macosx',
  'icon\r'
])

interface CachedDirSize {
  mtimeMs: number
  sizeBytes: number
}

const dirSizeCache = new Map<string, CachedDirSize>()

let activeOffload: {
  appName: string
  controller: AbortController
  sealed: boolean
} | null = null

const sendOffloadProgressMessage = sendFrontendMessage as unknown as (
  channel: 'shorekeeper.offloadProgress',
  progress: ShorekeeperOffloadProgress
) => boolean

function emitOffloadProgress(progress: ShorekeeperOffloadProgress): void {
  sendOffloadProgressMessage('shorekeeper.offloadProgress', progress)
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((done) => setImmediate(done))
}

function resolveLocalInstallDir(game: GameInfo): string {
  return (
    game.install?.install_path?.trim() ||
    game.folder_name?.trim() ||
    (game.install?.executable ? dirname(game.install.executable) : '')
  )
}

function classifySaveFolderLocation(
  localDir: string,
  saveFolder: string | null
): ShorekeeperSaveFolderLocation {
  if (!saveFolder?.trim()) {
    return 'unknown'
  }
  if (!isAbsolute(saveFolder.trim())) {
    return 'unknown'
  }
  return isPathInsideOrEqual(localDir, saveFolder)
    ? 'inside-install'
    : 'outside-install'
}

function getLastPlayedIso(appName: string, skId?: string): string | undefined {
  const ids = skId && skId !== appName ? [appName, skId] : [appName]
  let latestIso: string | undefined
  let latestMs = -Infinity

  for (const id of ids) {
    const raw =
      tsStore.get(`${id}.lastPlayed`, '') ||
      (tsStore.raw_store?.[id] as { lastPlayed?: string } | undefined)
        ?.lastPlayed
    if (typeof raw === 'string' && raw.trim()) {
      const parsed = Date.parse(raw)
      if (Number.isFinite(parsed) && parsed > latestMs) {
        latestMs = parsed
        latestIso = raw
      }
    }
  }

  return latestIso
}

function isGameCurrentlyRunning(appName: string, game?: GameInfo): boolean {
  return isGameRunning(appName, game?.shorekeeper?.id)
}

async function computeDirectorySizeBytes(
  rootDir: string,
  options?: { knownMtimeMs?: number; bypassCache?: boolean }
): Promise<number> {
  const resolvedRoot = resolve(rootDir)
  let mtimeMs = options?.knownMtimeMs
  if (mtimeMs === undefined) {
    const rootStat = await stat(resolvedRoot)
    mtimeMs = rootStat.mtimeMs
  }

  if (!options?.bypassCache) {
    const cached = dirSizeCache.get(resolvedRoot)
    if (cached && cached.mtimeMs === mtimeMs) {
      return cached.sizeBytes
    }
  }

  let totalBytes = 0
  let visited = 0
  const stack: string[] = [resolvedRoot]

  while (stack.length > 0) {
    const currentDir = stack.pop()!
    let entries
    try {
      entries = await readdir(currentDir, { withFileTypes: true })
    } catch {
      continue
    }

    for (const entry of entries) {
      visited += 1
      if (visited % YIELD_EVERY_ENTRIES === 0) {
        await yieldToEventLoop()
      }
      if (entry.isSymbolicLink()) {
        continue
      }
      const fullPath = join(currentDir, entry.name)
      if (entry.isDirectory()) {
        stack.push(fullPath)
      } else if (entry.isFile()) {
        try {
          const info = await stat(fullPath)
          totalBytes += info.size
        } catch {
          // Ignore unreadable entries
        }
      }
    }
  }

  dirSizeCache.set(resolvedRoot, { mtimeMs, sizeBytes: totalBytes })
  return totalBytes
}

function normalizePosixRelPath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
}

function isAllowedIgnoredDotSegment(segment: string): boolean {
  const lower = segment.toLowerCase()
  return (
    lower === '.ds_store' ||
    segment.startsWith('.Trash') ||
    lower === '.directory' ||
    segment.startsWith('._') ||
    lower.startsWith('.shorekeeper-') ||
    lower.startsWith('.heroic-')
  )
}

function isIgnoredJunkPath(relativePath: string): boolean {
  const segments = relativePath.split('/').filter(Boolean)
  for (const seg of segments) {
    if (seg.startsWith('.')) {
      if (isAllowedIgnoredDotSegment(seg)) {
        return true
      }
      continue
    }
    if (IGNORED_OS_JUNK_NAMES.has(seg.toLowerCase())) {
      return true
    }
  }
  return false
}

function isInsideIgnoredPrefix(
  relativePath: string,
  ignoredPrefixLower: string | null
): boolean {
  if (!ignoredPrefixLower) {
    return false
  }
  const lower = relativePath.toLowerCase()
  return (
    lower === ignoredPrefixLower || lower.startsWith(`${ignoredPrefixLower}/`)
  )
}

type LocalFileSnapshot = {
  size: number
  mtimeMs: number
  ctimeMs: number
  dev: number
  ino: number
}

async function collectLocalManifestMap(
  rootDir: string,
  ignoredSaveRelPrefixLower: string | null
): Promise<{
  files: Map<string, LocalFileSnapshot>
  hiddenEntries: string[]
}> {
  const resolvedRoot = resolve(rootDir)
  const files = new Map<string, LocalFileSnapshot>()
  const hiddenEntries: string[] = []
  const stack: string[] = [resolvedRoot]
  let visited = 0

  while (stack.length > 0) {
    const currentDir = stack.pop()!
    const entries = await readdir(currentDir, { withFileTypes: true })

    for (const entry of entries) {
      visited += 1
      if (visited % YIELD_EVERY_ENTRIES === 0) {
        await yieldToEventLoop()
      }
      if (entry.isSymbolicLink()) {
        throw new Error(
          `Cannot verify a symbolic link in the local game folder (${entry.name}). Local copy kept.`
        )
      }
      const fullPath = join(currentDir, entry.name)
      const rel = normalizePosixRelPath(
        relative(resolvedRoot, fullPath).split(sep).join('/')
      )
      if (!rel || isInsideIgnoredPrefix(rel, ignoredSaveRelPrefixLower)) {
        continue
      }
      if (isIgnoredJunkPath(rel)) {
        continue
      }
      if (entry.name.startsWith('.')) {
        hiddenEntries.push(rel)
        continue
      }
      if (entry.isDirectory()) {
        stack.push(fullPath)
      } else if (entry.isFile()) {
        const info = await stat(fullPath)
        files.set(rel, {
          size: info.size,
          mtimeMs: info.mtimeMs,
          ctimeMs: info.ctimeMs,
          dev: info.dev,
          ino: info.ino
        })
      }
    }
  }

  return { files, hiddenEntries }
}

async function verifyLocalAgainstManifest(
  localDir: string,
  manifest: ShorekeeperGameManifest,
  saveFolder: string | null,
  signal: AbortSignal
): Promise<string | { unchanged: () => Promise<boolean> }> {
  if (manifest.isArchive) {
    return 'Shorekeeper entry is an archive; extract it on the server before offloading'
  }

  let ignoredSaveRelPrefixLower: string | null = null
  if (
    saveFolder &&
    isAbsolute(saveFolder) &&
    isPathInsideOrEqual(localDir, saveFolder)
  ) {
    const relSave = normalizePosixRelPath(
      relative(resolve(localDir), resolve(saveFolder)).split(sep).join('/')
    ).replace(/\/+$/, '')
    if (relSave) {
      ignoredSaveRelPrefixLower = relSave.toLowerCase()
    }
  }

  const { files: localFiles, hiddenEntries } = await collectLocalManifestMap(
    localDir,
    ignoredSaveRelPrefixLower
  )
  const remoteFiles = new Map<
    string,
    ShorekeeperGameManifest['files'][number]
  >()
  for (const file of manifest.files) {
    const rel = normalizePosixRelPath(file.relativePath)
    if (
      !rel ||
      isIgnoredJunkPath(rel) ||
      isInsideIgnoredPrefix(rel, ignoredSaveRelPrefixLower)
    ) {
      continue
    }
    remoteFiles.set(rel, file)
  }

  const issues: string[] = []
  if (hiddenEntries.length > 0) {
    const sample = hiddenEntries.slice(0, 3).join(', ')
    issues.push(
      `${hiddenEntries.length} hidden file(s)/folder(s) cannot be uploaded or verified (${sample})`
    )
  }

  if (localFiles.size === 0) {
    if (issues.length > 0) {
      return `Manifest verification failed: ${issues.join('; ')}`
    }
    return 'No verifiable game files found in local folder'
  }
  if (remoteFiles.size === 0) {
    return 'Shorekeeper manifest contains no verifiable game files'
  }

  const missingOnRemote: string[] = []
  const sizeMismatches: string[] = []
  const newerLocalFiles: string[] = []
  const extraOnRemote: string[] = []

  for (const [relPath, localFile] of localFiles) {
    const remoteFile = remoteFiles.get(relPath)
    if (remoteFile === undefined) {
      missingOnRemote.push(relPath)
    } else if (remoteFile.size !== localFile.size) {
      sizeMismatches.push(
        `${relPath} (local ${localFile.size} B vs remote ${remoteFile.size} B)`
      )
    } else if (
      typeof remoteFile.mtimeMs !== 'number' ||
      localFile.mtimeMs > remoteFile.mtimeMs + MTIME_TOLERANCE_MS
    ) {
      newerLocalFiles.push(relPath)
    }
  }

  for (const relPath of remoteFiles.keys()) {
    if (!localFiles.has(relPath)) {
      extraOnRemote.push(relPath)
    }
  }

  if (missingOnRemote.length > 0) {
    const sample = missingOnRemote.slice(0, 3).join(', ')
    issues.push(
      `${missingOnRemote.length} file(s) missing on Shorekeeper (${sample})`
    )
  }
  if (extraOnRemote.length > 0) {
    const sample = extraOnRemote.slice(0, 3).join(', ')
    issues.push(
      `${extraOnRemote.length} extra file(s) on Shorekeeper (${sample})`
    )
  }
  if (sizeMismatches.length > 0) {
    const sample = sizeMismatches.slice(0, 3).join(', ')
    issues.push(`${sizeMismatches.length} size mismatch(es) (${sample})`)
  }
  if (newerLocalFiles.length > 0) {
    const sample = newerLocalFiles.slice(0, 3).join(', ')
    issues.push(
      `${newerLocalFiles.length} local file(s) newer than Shorekeeper (${sample})`
    )
  }

  if (issues.length > 0) {
    return `Manifest verification failed: ${issues.join('; ')}`
  }
  // A successful upload can include files skipped on size and mtime.
  // Compare the actual bytes before trusting that decision for removal.
  for (const [relPath, file] of remoteFiles) {
    if (!file.sha256) continue
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(join(localDir, relPath), {
      signal
    })) {
      if (!Buffer.isBuffer(chunk))
        throw new Error('Could not read game file contents')
      hash.update(chunk)
    }
    if (hash.digest('hex') !== file.sha256) {
      return `File contents differ on Shorekeeper (${relPath}). Both copies have been kept.`
    }
  }

  // Save sync and backup run after verification. Refuse cleanup if any
  // non-save file was added, replaced or edited in the meantime.
  return {
    unchanged: async () => {
      const next = await collectLocalManifestMap(
        localDir,
        ignoredSaveRelPrefixLower
      )
      if (next.hiddenEntries.length || next.files.size !== localFiles.size)
        return false
      for (const [rel, file] of localFiles) {
        const now = next.files.get(rel)
        if (
          !now ||
          now.dev !== file.dev ||
          now.ino !== file.ino ||
          now.size !== file.size ||
          now.mtimeMs !== file.mtimeMs ||
          now.ctimeMs !== file.ctimeMs
        )
          return false
      }
      return true
    }
  }
}

async function copyDirectoryRecursive(
  sourceDir: string,
  destDir: string
): Promise<void> {
  await mkdir(destDir, { recursive: true })
  const stack: Array<{ src: string; dst: string }> = [
    { src: sourceDir, dst: destDir }
  ]
  let visited = 0

  while (stack.length > 0) {
    const { src, dst } = stack.pop()!
    const entries = await readdir(src, { withFileTypes: true })
    for (const entry of entries) {
      visited += 1
      if (visited % YIELD_EVERY_ENTRIES === 0) {
        await yieldToEventLoop()
      }
      if (entry.isSymbolicLink()) {
        continue
      }
      const srcPath = join(src, entry.name)
      const dstPath = join(dst, entry.name)
      if (entry.isDirectory()) {
        await mkdir(dstPath, { recursive: true })
        stack.push({ src: srcPath, dst: dstPath })
      } else if (entry.isFile()) {
        await copyFile(srcPath, dstPath)
      }
    }
  }
}

export function clearOffloadSizeCache(): void {
  dirSizeCache.clear()
}

export function cancelOffload(appName?: string): boolean {
  if (!activeOffload || activeOffload.sealed) {
    return false
  }
  if (appName && activeOffload.appName !== appName) {
    return false
  }
  activeOffload.controller.abort(new Error('Offload cancelled'))
  cancelTransfer(activeOffload.appName)
  return true
}

export async function backupInInstallSaves(
  appName: string,
  localDir: string,
  saveFolder: string | null
): Promise<void> {
  if (
    !saveFolder ||
    classifySaveFolderLocation(localDir, saveFolder) === 'outside-install'
  )
    return
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupDest = join(getSafetyBackupDir(appName), `offload-${stamp}`)
  await copyDirectoryRecursive(saveFolder, backupDest)
  const [sourceHash, backupHash] = await Promise.all([
    hashSaveFolder(saveFolder),
    hashSaveFolder(backupDest)
  ])
  if (!sourceHash || sourceHash !== backupHash) {
    throw new Error(
      'Save folder safety backup verification failed (hash mismatch)'
    )
  }
}

export async function getOffloadCandidates(): Promise<
  ShorekeeperOffloadCandidate[]
> {
  const games = sideloadLibraryStore.get('games', [])
  const cfg = getShorekeeperConfig()
  const nowMs = Date.now()

  // Pre-filter local installed VNs before touching VNDB or walking disk
  const eligible: Array<{
    game: GameInfo
    localDir: string
    mtimeMs: number
    lastPlayedAt?: string
    lastPlayedMs: number | null
  }> = []

  for (const game of games) {
    if (!game.is_installed || !game.isVisualNovel) {
      continue
    }
    const mode = game.shorekeeper?.mode
    if (mode === 'nas-direct' || mode === 'remote') {
      continue
    }
    const localDir = resolveLocalInstallDir(game)
    if (!localDir) {
      continue
    }

    let dirStat
    try {
      dirStat = await stat(localDir)
    } catch {
      continue
    }
    if (!dirStat.isDirectory()) {
      continue
    }

    const deleteBlocker = await getLocalDeleteBlocker(localDir, {
      appName: game.app_name,
      smbMountPath: cfg.smbMountPath
    })
    if (deleteBlocker) {
      continue
    }

    const lastPlayedAt = getLastPlayedIso(game.app_name, game.shorekeeper?.id)
    const parsedLastPlayed = lastPlayedAt ? Date.parse(lastPlayedAt) : NaN
    const lastPlayedMs = Number.isFinite(parsedLastPlayed)
      ? parsedLastPlayed
      : null

    // Never recommend offloading games played in the last 7 days
    if (
      lastPlayedMs !== null &&
      nowMs - lastPlayedMs <= RECENT_PLAY_EXCLUSION_MS
    ) {
      continue
    }

    eligible.push({
      game,
      localDir,
      mtimeMs: dirStat.mtimeMs,
      lastPlayedAt,
      lastPlayedMs
    })
  }

  if (eligible.length === 0) {
    return []
  }

  // Fetch VNDB user lists at most once per getOffloadCandidates() call (uses CacheStore)
  const finishedVndbIds = new Set<string>()
  try {
    const vndbLists = await getVndbUserLists()
    for (const entry of vndbLists.entries) {
      if (entry.labelIds.includes(VNDB_FINISHED_LABEL_ID)) {
        finishedVndbIds.add(entry.id)
      }
    }
  } catch (error) {
    logWarning(
      [
        'Failed to check VNDB user lists for offload candidates:',
        String(error)
      ],
      LogPrefix.Backend
    )
  }

  const candidates: ShorekeeperOffloadCandidate[] = []

  for (const item of eligible) {
    const { game, localDir, mtimeMs, lastPlayedAt, lastPlayedMs } = item

    const vndbMatch =
      getVndbGameMatch(game.app_name, game.runner ?? 'sideload') ??
      (game.shorekeeper?.id && game.shorekeeper.id !== game.app_name
        ? getVndbGameMatch(game.shorekeeper.id, 'sideload')
        : null)
    const targetVndbId = getVndbTargetId(vndbMatch)
    const isFinishedOnVndb = Boolean(
      targetVndbId && finishedVndbIds.has(targetVndbId)
    )
    const isNotPlayedRecently =
      lastPlayedMs !== null && nowMs - lastPlayedMs > STALE_PLAY_THRESHOLD_MS

    let reason: ShorekeeperOffloadReason | null = null
    if (isFinishedOnVndb) {
      reason = 'finished-on-vndb'
    } else if (isNotPlayedRecently) {
      reason = 'not-played-recently'
    }

    if (!reason) {
      continue
    }

    const sizeBytes = await computeDirectorySizeBytes(localDir, {
      knownMtimeMs: mtimeMs
    })

    let detectedSaveFolder: string | null = null
    try {
      detectedSaveFolder = await detectVnSaveFolder(game.app_name)
    } catch {
      detectedSaveFolder = null
    }

    const saveFolderLocation = classifySaveFolderLocation(
      localDir,
      detectedSaveFolder
    )

    candidates.push({
      appName: game.app_name,
      title: game.overrides?.title?.trim() || game.title,
      sizeBytes,
      reason,
      onNas: game.shorekeeper?.mode === 'cached',
      saveFolderLocation,
      ...(lastPlayedAt ? { lastPlayedAt } : {})
    })
  }

  candidates.sort((a, b) => {
    if (a.reason !== b.reason) {
      return a.reason === 'finished-on-vndb' ? -1 : 1
    }
    if (b.sizeBytes !== a.sizeBytes) {
      return b.sizeBytes - a.sizeBytes
    }
    return a.title.localeCompare(b.title)
  })

  return candidates
}

function failOffload(
  appName: string,
  step: ShorekeeperOffloadStep,
  error: string
): ShorekeeperOffloadResult {
  logError(
    [`Shorekeeper offload failed for ${appName} at step ${step}:`, error],
    LogPrefix.Backend
  )
  emitOffloadProgress({
    appName,
    step: 'error',
    message: error
  })
  return { status: 'error', step, error }
}

export interface OffloadGameOptions {
  folderNameOverride?: string
  onPushResult?: (result: ShorekeeperPushGameResult) => void
}

export async function offloadGame(
  appName: string,
  override?: ShorekeeperConnectionOverride,
  options?: OffloadGameOptions
): Promise<ShorekeeperOffloadResult> {
  if (activeOffload !== null) {
    const error =
      activeOffload.appName === appName
        ? 'An offload is already running for this game'
        : `Another offload is already running (${activeOffload.appName})`
    return { status: 'error', step: 'preflight', error }
  }

  const initialGames = sideloadLibraryStore.get('games', [])
  const initialGame = initialGames.find((g) => g.app_name === appName)

  try {
    return await withGameOperation(
      appName,
      'Offloading to Shorekeeper',
      async ({ token, setLabel }) => {
        const controller = new AbortController()
        activeOffload = { appName, controller, sealed: false }
        const { signal } = controller
        let pushedTransferActive = false
        let pushedGameId = initialGame?.shorekeeper?.id ?? ''
        const pushedTitle = initialGame?.title ?? ''

        const emitTransferTerminal = (
          status: 'done' | 'error',
          detail?: { error?: string; totalBytes?: number }
        ) => {
          if (!pushedTransferActive) {
            return
          }
          pushedTransferActive = false
          sendFrontendMessage('shorekeeperTransferProgress', {
            appName,
            gameId: pushedGameId,
            title: pushedTitle,
            downloadedBytes: status === 'done' ? (detail?.totalBytes ?? 0) : 0,
            totalBytes: status === 'done' ? (detail?.totalBytes ?? 0) : 0,
            currentFile: '',
            percent: status === 'done' ? 100 : 0,
            status,
            ...(detail?.error ? { error: detail.error } : {})
          })
        }

        const fail = (
          step: ShorekeeperOffloadStep,
          error: string
        ): ShorekeeperOffloadResult => {
          emitTransferTerminal('error', { error })
          return failOffload(appName, step, error)
        }

        try {
          if (!initialGame) {
            return fail('preflight', 'Game not found in local library')
          }

          if (isGameCurrentlyRunning(appName, initialGame)) {
            return fail(
              'preflight',
              'Cannot offload a game while it is currently running'
            )
          }

          if (
            initialGame.shorekeeper?.mode === 'nas-direct' ||
            initialGame.shorekeeper?.mode === 'remote'
          ) {
            return fail('preflight', 'Game is already offloaded to Shorekeeper')
          }

          const localDir = resolveLocalInstallDir(initialGame)
          if (!localDir) {
            return fail('preflight', 'Local game folder path is unknown')
          }

          const cfg = getShorekeeperConfig()
          const preflightBlocker = await getLocalDeleteBlocker(localDir, {
            appName,
            smbMountPath: cfg.smbMountPath
          })
          if (preflightBlocker) {
            return fail('preflight', preflightBlocker)
          }

          let localDirStat
          try {
            localDirStat = await stat(localDir)
          } catch {
            localDirStat = null
          }
          if (!localDirStat?.isDirectory()) {
            return fail('preflight', 'Local game folder does not exist')
          }

          // Step (a): Upload/sync local changes to Shorekeeper (including cached games, except archives)
          let currentGame = initialGame
          if (currentGame.shorekeeper?.isArchive) {
            return fail(
              'verifying',
              'Shorekeeper entry is an archive; extract it on the server before offloading'
            )
          }

          setLabel('Uploading to Shorekeeper')
          emitOffloadProgress({
            appName,
            step: 'uploading',
            percent: 0,
            message: 'Uploading game to Shorekeeper...'
          })

          const pushResult = await pushLocalGameToShorekeeper(
            {
              appName,
              removeLocalAfterUpload: false,
              ...(options?.folderNameOverride
                ? { folderNameOverride: options.folderNameOverride }
                : {})
            },
            override,
            (progress) => {
              if (progress.status === 'uploading') {
                emitOffloadProgress({
                  appName,
                  step: 'uploading',
                  percent: progress.percent,
                  message: progress.currentFile
                    ? `Uploading ${progress.currentFile}...`
                    : 'Uploading game to Shorekeeper...'
                })
              }
            },
            { deferDoneProgress: true, skipAutoSaveSync: true }
          )
          options?.onPushResult?.(pushResult)

          if (signal.aborted || pushResult.status === 'cancelled') {
            return fail('uploading', 'Offload cancelled')
          }

          if (pushResult.status !== 'done') {
            return fail(
              'uploading',
              pushResult.error || 'Failed to upload game to Shorekeeper'
            )
          }

          pushedTransferActive = true
          if (pushResult.game?.id) {
            pushedGameId = pushResult.game.id
          }

          // Ensure sideload entry reflects shorekeeper mode 'cached' just like push flow
          const refreshed = sideloadLibraryStore
            .get('games', [])
            .find((g) => g.app_name === appName)
          if (!refreshed) {
            return fail(
              'uploading',
              'Game was removed from library during upload'
            )
          }
          currentGame = refreshed
          if (
            pushResult.game &&
            (currentGame.shorekeeper?.mode !== 'cached' ||
              currentGame.shorekeeper?.id !== pushResult.game.id)
          ) {
            const uploaded = pushResult.game
            updateTransferredGame(appName, (existing) => ({
              ...existing,
              is_installed: true,
              canRunOffline: true,
              isVisualNovel: true,
              folder_name: localDir,
              install: {
                ...existing.install,
                install_path: localDir
              },
              shorekeeper: {
                id: uploaded.id,
                relativePath: uploaded.relativePath,
                isArchive: false,
                sizeBytes: uploaded.sizeBytes,
                mode: 'cached',
                executableRelPath: uploaded.executableRelPath,
                ...(uploaded.engine !== undefined
                  ? { engine: uploaded.engine }
                  : {}),
                ...(uploaded.isVnEngine !== undefined
                  ? { isVnEngine: uploaded.isVnEngine }
                  : {}),
                lastSyncedAt: new Date().toISOString()
              }
            }))
            currentGame =
              sideloadLibraryStore
                .get('games', [])
                .find((g) => g.app_name === appName) ?? currentGame
          }

          if (signal.aborted) {
            return fail('verifying', 'Offload cancelled')
          }

          // Step (b): Verify local folder against Shorekeeper server manifest
          setLabel('Verifying Shorekeeper files')
          emitOffloadProgress({
            appName,
            step: 'verifying',
            message: 'Verifying files against Shorekeeper manifest...'
          })

          const skId = currentGame.shorekeeper?.id
          if (!skId) {
            return fail(
              'verifying',
              'Game has no Shorekeeper ID to verify against'
            )
          }

          let detectedSaveFolder: string | null = null
          try {
            detectedSaveFolder = await detectVnSaveFolder(appName)
          } catch {
            detectedSaveFolder = null
          }

          let manifest: ShorekeeperGameManifest
          try {
            manifest = await fetchShorekeeperManifest(
              skId,
              override,
              signal,
              true
            )
          } catch (error) {
            if (signal.aborted) {
              return fail('verifying', 'Offload cancelled')
            }
            const message =
              error instanceof Error ? error.message : String(error)
            return fail(
              'verifying',
              `Failed to fetch Shorekeeper manifest: ${message}`
            )
          }

          let verification: Awaited<
            ReturnType<typeof verifyLocalAgainstManifest>
          >
          try {
            verification = await verifyLocalAgainstManifest(
              localDir,
              manifest,
              detectedSaveFolder,
              signal
            )
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error)
            return fail(
              'verifying',
              `Failed to inspect local files for verification: ${message}`
            )
          }

          if (typeof verification === 'string') {
            return fail('verifying', verification)
          }

          if (signal.aborted) {
            return fail('syncing-saves', 'Offload cancelled')
          }

          // Step (c): Sync saves and create verified local safety backup when needed
          setLabel('Syncing saves with Shorekeeper')
          emitOffloadProgress({
            appName,
            step: 'syncing-saves',
            message: 'Syncing saves with Shorekeeper...'
          })

          const saveSyncResult = await syncShorekeeperSaves(
            appName,
            { resolution: 'auto' },
            override
          )

          if (saveSyncResult.status === 'error') {
            return fail(
              'syncing-saves',
              saveSyncResult.error || 'Failed to sync saves with Shorekeeper'
            )
          }

          if (saveSyncResult.status === 'conflict') {
            return fail(
              'syncing-saves',
              'Save conflict with Shorekeeper — resolve the conflict before offloading'
            )
          }

          const effectiveSaveFolder =
            (saveSyncResult.status === 'uploaded'
              ? saveSyncResult.discoveredSavePath
              : undefined) ?? detectedSaveFolder
          const saveLocation = classifySaveFolderLocation(
            localDir,
            effectiveSaveFolder
          )

          if (effectiveSaveFolder && saveLocation !== 'outside-install') {
            if (signal.aborted) {
              return fail('backing-up-saves', 'Offload cancelled')
            }

            setLabel('Backing up local saves')
            emitOffloadProgress({
              appName,
              step: 'backing-up-saves',
              message: 'Creating verified backup of local save folder...'
            })

            try {
              await backupInInstallSaves(appName, localDir, effectiveSaveFolder)
            } catch (error) {
              const message =
                error instanceof Error ? error.message : String(error)
              return fail(
                'backing-up-saves',
                `Failed to back up save folder: ${message}`
              )
            }
          }

          if (signal.aborted) {
            return fail('removing-local', 'Offload cancelled')
          }

          // Re-check running state and local delete safety right before the destructive step
          if (isGameCurrentlyRunning(appName, currentGame)) {
            return fail(
              'removing-local',
              'Cannot remove local files while the game is currently running'
            )
          }

          const preDeleteBlocker = await getLocalDeleteBlocker(localDir, {
            appName,
            smbMountPath: cfg.smbMountPath
          })
          if (preDeleteBlocker) {
            return fail('removing-local', preDeleteBlocker)
          }

          // Step (d): Measure size and remove local copy via removeShorekeeperLocalCache
          const freedBytes = await computeDirectorySizeBytes(localDir, {
            bypassCache: true
          })

          activeOffload.sealed = true
          setLabel('Removing local game files')
          emitOffloadProgress({
            appName,
            step: 'removing-local',
            percent: 95,
            message: 'Removing local game files...'
          })

          const removeResult = await removeShorekeeperLocalCache(appName, {
            lockToken: token,
            verifiedSource: {
              id: skId,
              path: localDir,
              dev: localDirStat.dev,
              ino: localDirStat.ino,
              unchanged: verification.unchanged
            }
          })
          if (removeResult.status !== 'done' || !removeResult.mode) {
            return fail(
              'removing-local',
              removeResult.error || 'Failed to remove local cache folder'
            )
          }

          dirSizeCache.delete(resolve(localDir))

          emitTransferTerminal('done', { totalBytes: freedBytes })
          emitOffloadProgress({
            appName,
            step: 'done',
            percent: 100,
            message: 'Offload complete'
          })

          logInfo(
            `Offloaded "${currentGame.title}" to Shorekeeper (freed ${freedBytes} bytes, mode=${removeResult.mode})`,
            LogPrefix.Backend
          )

          return {
            status: 'done',
            freedBytes,
            mode: removeResult.mode
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return fail('error', message)
        } finally {
          activeOffload = null
        }
      },
      { title: initialGame?.title, aliasIds: initialGame?.shorekeeper?.id }
    )
  } catch (error) {
    if (error instanceof GameBusyError) {
      return failOffload(appName, 'preflight', error.message)
    }
    const message = error instanceof Error ? error.message : String(error)
    return failOffload(appName, 'error', message)
  }
}
