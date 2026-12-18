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
  ShorekeeperSaveFolderLocation
} from 'common/types/shorekeeper'
import { isWindows } from 'backend/constants/environment'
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

function normalizeForContainment(pathValue: string): string {
  const resolved = resolve(pathValue)
  return isWindows ? resolved.toLowerCase() : resolved
}

function isPathInsideOrEqual(parentDir: string, targetDir: string): boolean {
  const trimmedParent = parentDir.trim()
  const trimmedTarget = targetDir.trim()
  if (!trimmedParent || !trimmedTarget) {
    return false
  }
  const rel = relative(
    normalizeForContainment(trimmedParent),
    normalizeForContainment(trimmedTarget)
  )
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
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

function isIgnoredJunkPath(relativePath: string): boolean {
  const segments = relativePath.split('/').filter(Boolean)
  for (const seg of segments) {
    if (seg.startsWith('.')) {
      return true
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

async function collectLocalManifestMap(
  rootDir: string,
  ignoredSaveRelPrefixLower: string | null
): Promise<Map<string, number>> {
  const resolvedRoot = resolve(rootDir)
  const files = new Map<string, number>()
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
        continue
      }
      const fullPath = join(currentDir, entry.name)
      const rel = normalizePosixRelPath(
        relative(resolvedRoot, fullPath).split(sep).join('/')
      )
      if (
        !rel ||
        isIgnoredJunkPath(rel) ||
        isInsideIgnoredPrefix(rel, ignoredSaveRelPrefixLower)
      ) {
        continue
      }
      if (entry.isDirectory()) {
        stack.push(fullPath)
      } else if (entry.isFile()) {
        const info = await stat(fullPath)
        files.set(rel, info.size)
      }
    }
  }

  return files
}

async function verifyLocalAgainstManifest(
  localDir: string,
  manifest: ShorekeeperGameManifest,
  saveFolder: string | null
): Promise<string | null> {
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

  const localFiles = await collectLocalManifestMap(
    localDir,
    ignoredSaveRelPrefixLower
  )
  const remoteFiles = new Map<string, number>()
  for (const file of manifest.files) {
    const rel = normalizePosixRelPath(file.relativePath)
    if (
      !rel ||
      isIgnoredJunkPath(rel) ||
      isInsideIgnoredPrefix(rel, ignoredSaveRelPrefixLower)
    ) {
      continue
    }
    remoteFiles.set(rel, file.size)
  }

  if (localFiles.size === 0) {
    return 'No verifiable game files found in local folder'
  }
  if (remoteFiles.size === 0) {
    return 'Shorekeeper manifest contains no verifiable game files'
  }

  const missingOnRemote: string[] = []
  const sizeMismatches: string[] = []
  const extraOnRemote: string[] = []

  for (const [relPath, localSize] of localFiles) {
    const remoteSize = remoteFiles.get(relPath)
    if (remoteSize === undefined) {
      missingOnRemote.push(relPath)
    } else if (remoteSize !== localSize) {
      sizeMismatches.push(
        `${relPath} (local ${localSize} B vs remote ${remoteSize} B)`
      )
    }
  }

  for (const relPath of remoteFiles.keys()) {
    if (!localFiles.has(relPath)) {
      extraOnRemote.push(relPath)
    }
  }

  const issues: string[] = []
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

  if (issues.length > 0) {
    return `Manifest verification failed: ${issues.join('; ')}`
  }
  return null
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
    if (cfg.smbMountPath && isPathInsideOrEqual(cfg.smbMountPath, localDir)) {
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

export async function offloadGame(
  appName: string,
  override?: ShorekeeperConnectionOverride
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

        try {
          if (!initialGame) {
            return failOffload(
              appName,
              'preflight',
              'Game not found in local library'
            )
          }

          if (isGameCurrentlyRunning(appName, initialGame)) {
            return failOffload(
              appName,
              'preflight',
              'Cannot offload a game while it is currently running'
            )
          }

          if (
            initialGame.shorekeeper?.mode === 'nas-direct' ||
            initialGame.shorekeeper?.mode === 'remote'
          ) {
            return failOffload(
              appName,
              'preflight',
              'Game is already offloaded to Shorekeeper'
            )
          }

          const localDir = resolveLocalInstallDir(initialGame)
          if (!localDir) {
            return failOffload(
              appName,
              'preflight',
              'Local game folder path is unknown'
            )
          }

          const cfg = getShorekeeperConfig()
          if (
            cfg.smbMountPath &&
            isPathInsideOrEqual(cfg.smbMountPath, localDir)
          ) {
            return failOffload(
              appName,
              'preflight',
              'Refusing to offload files inside the Shorekeeper NAS share mount'
            )
          }

          let localDirStat
          try {
            localDirStat = await stat(localDir)
          } catch {
            localDirStat = null
          }
          if (!localDirStat?.isDirectory()) {
            return failOffload(
              appName,
              'preflight',
              'Local game folder does not exist'
            )
          }

          // Step (a): Upload to Shorekeeper if not already cached on NAS
          let currentGame = initialGame
          if (currentGame.shorekeeper?.mode !== 'cached') {
            setLabel('Uploading to Shorekeeper')
            emitOffloadProgress({
              appName,
              step: 'uploading',
              percent: 0,
              message: 'Uploading game to Shorekeeper...'
            })

            const pushResult = await pushLocalGameToShorekeeper(
              { appName, removeLocalAfterUpload: false },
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
              }
            )

            if (signal.aborted || pushResult.status === 'cancelled') {
              return failOffload(appName, 'uploading', 'Offload cancelled')
            }

            if (pushResult.status !== 'done') {
              return failOffload(
                appName,
                'uploading',
                pushResult.error || 'Failed to upload game to Shorekeeper'
              )
            }

            // Ensure sideload entry reflects shorekeeper mode 'cached' just like push flow
            const refreshed = sideloadLibraryStore
              .get('games', [])
              .find((g) => g.app_name === appName)
            if (!refreshed) {
              return failOffload(
                appName,
                'uploading',
                'Game was removed from library during upload'
              )
            }
            currentGame = refreshed
            if (currentGame.shorekeeper?.mode !== 'cached' && pushResult.game) {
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
          }

          if (signal.aborted) {
            return failOffload(appName, 'verifying', 'Offload cancelled')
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
            return failOffload(
              appName,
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
            manifest = await fetchShorekeeperManifest(skId, override, signal)
          } catch (error) {
            if (signal.aborted) {
              return failOffload(appName, 'verifying', 'Offload cancelled')
            }
            const message =
              error instanceof Error ? error.message : String(error)
            return failOffload(
              appName,
              'verifying',
              `Failed to fetch Shorekeeper manifest: ${message}`
            )
          }

          let verifyError: string | null
          try {
            verifyError = await verifyLocalAgainstManifest(
              localDir,
              manifest,
              detectedSaveFolder
            )
          } catch (error) {
            const message =
              error instanceof Error ? error.message : String(error)
            return failOffload(
              appName,
              'verifying',
              `Failed to inspect local files for verification: ${message}`
            )
          }

          if (verifyError) {
            return failOffload(appName, 'verifying', verifyError)
          }

          if (signal.aborted) {
            return failOffload(appName, 'syncing-saves', 'Offload cancelled')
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
            return failOffload(
              appName,
              'syncing-saves',
              saveSyncResult.error || 'Failed to sync saves with Shorekeeper'
            )
          }

          if (saveSyncResult.status === 'conflict') {
            return failOffload(
              appName,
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
              return failOffload(
                appName,
                'backing-up-saves',
                'Offload cancelled'
              )
            }

            setLabel('Backing up local saves')
            emitOffloadProgress({
              appName,
              step: 'backing-up-saves',
              message: 'Creating verified backup of local save folder...'
            })

            try {
              const stamp = new Date().toISOString().replace(/[:.]/g, '-')
              const backupDest = join(
                getSafetyBackupDir(appName),
                `offload-${stamp}`
              )
              await copyDirectoryRecursive(effectiveSaveFolder, backupDest)
              const [sourceHash, backupHash] = await Promise.all([
                hashSaveFolder(effectiveSaveFolder),
                hashSaveFolder(backupDest)
              ])
              if (!sourceHash || sourceHash !== backupHash) {
                return failOffload(
                  appName,
                  'backing-up-saves',
                  'Save folder safety backup verification failed (hash mismatch)'
                )
              }
            } catch (error) {
              const message =
                error instanceof Error ? error.message : String(error)
              return failOffload(
                appName,
                'backing-up-saves',
                `Failed to back up save folder: ${message}`
              )
            }
          }

          if (signal.aborted) {
            return failOffload(appName, 'removing-local', 'Offload cancelled')
          }

          // Re-check running state right before the destructive step
          if (isGameCurrentlyRunning(appName, currentGame)) {
            return failOffload(
              appName,
              'removing-local',
              'Cannot remove local files while the game is currently running'
            )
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
            lockToken: token
          })
          if (removeResult.status !== 'done' || !removeResult.mode) {
            return failOffload(
              appName,
              'removing-local',
              removeResult.error || 'Failed to remove local cache folder'
            )
          }

          dirSizeCache.delete(resolve(localDir))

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
          return failOffload(appName, 'error', message)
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
