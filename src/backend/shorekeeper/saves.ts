import { createHash } from 'node:crypto'
import { existsSync } from 'graceful-fs'
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type {
  ShorekeeperRemoteSaveMeta,
  ShorekeeperSaveSyncResult
} from 'common/types/shorekeeper'
import { appFolder } from 'backend/constants/paths'
import { GameConfig } from 'backend/game_config'
import { logError, logInfo, LogPrefix } from 'backend/logger'
import { libraryStore as sideloadLibraryStore } from 'backend/storeManagers/sideload/electronStores'
import { getVnEngineForGame } from 'backend/vn_engine/detect'
import { getVndbGameMatch } from 'backend/vndb'
import {
  downloadShorekeeperSaveZip,
  fetchShorekeeperSaveMeta,
  getShorekeeperConfig,
  ShorekeeperHttpError,
  uploadShorekeeperSaveZip,
  type ShorekeeperConnectionOverride
} from './client'
import {
  getConfirmedSaveLocation,
  getEngineSaveCandidates,
  getProfileSearchRoots,
  isExistingDirectory,
  isPathInsideInstall,
  setConfirmedSaveLocation,
  type SaveFolderInfo,
  type SaveFolderSource
} from './saveLocations'

export type { SaveFolderInfo, SaveFolderSource } from './saveLocations'

const IGNORED_PROFILE_DIRS = new Set([
  'microsoft',
  'windows',
  'intel',
  'nvidia',
  'amd',
  'google',
  'mozilla',
  'discord',
  'steam',
  'valve',
  'heroic',
  'temp',
  'tmp',
  'cache',
  'code cache',
  'gpucache',
  'd3dscache',
  'shadercache',
  'shader',
  'dxvk',
  'vkd3d',
  'mesa',
  'fontconfig',
  'thumbnails',
  'crashpad',
  'crashdumps',
  'logs',
  'packages',
  'programs',
  'application data',
  'local settings',
  'recent',
  'start menu',
  'desktop',
  'downloads',
  'music',
  'pictures',
  'videos',
  'my music',
  'my pictures',
  'my videos',
  'wine',
  'electron',
  'chromium',
  'edge',
  'opera',
  'vivaldi',
  'brave',
  'obs-studio',
  'vscode',
  'code',
  'jetbrains',
  'claude',
  'anthropic',
  'gemini',
  'tailscale'
])

const MAX_DISCOVERED_SAVE_BYTES = 100 * 1024 * 1024
const MAX_DISCOVERED_SAVE_FILES = 500

function normalizeMatchToken(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s_\-.:!?'’"()[\]【】「」『』・~～]+/g, '')
}

async function searchProfileSaveFolder(
  roots: string[],
  titleTokens: string[],
  devTokens: string[]
): Promise<string | null> {
  if (!titleTokens.length || !roots.length) {
    return null
  }

  let best: { path: string; score: number } | null = null
  const scoreName = (name: string, parentMatchedDev: boolean): number => {
    const norm = normalizeMatchToken(name)
    if (
      !norm ||
      norm.length < 3 ||
      IGNORED_PROFILE_DIRS.has(name.toLowerCase())
    ) {
      return 0
    }
    let bestScore = 0
    for (const token of titleTokens) {
      if (norm === token) {
        bestScore = Math.max(bestScore, 100)
      } else if (
        token.length >= 4 &&
        (norm.includes(token) || (norm.length >= 4 && token.includes(norm)))
      ) {
        bestScore = Math.max(bestScore, 70)
      }
    }
    if (bestScore > 0 && parentMatchedDev) {
      bestScore += 25
    }
    return bestScore
  }

  const isDevMatch = (name: string): boolean => {
    const norm = normalizeMatchToken(name)
    if (!norm || norm.length < 3) return false
    return devTokens.some(
      (dev) =>
        norm === dev ||
        (dev.length >= 4 && (norm.includes(dev) || dev.includes(norm)))
    )
  }

  for (const root of roots) {
    let entries
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      if (IGNORED_PROFILE_DIRS.has(entry.name.toLowerCase())) continue

      const level1Path = join(root, entry.name)
      const directScore = scoreName(entry.name, false)
      if (directScore > 0 && (!best || directScore > best.score)) {
        best = { path: level1Path, score: directScore }
      }

      // Check 1 level deeper for `<Developer>/<Game>` or `RenPy/<Game>` layouts
      const parentDev = isDevMatch(entry.name)
      let subEntries
      try {
        subEntries = await readdir(level1Path, { withFileTypes: true })
      } catch {
        continue
      }
      for (const sub of subEntries) {
        if (!sub.isDirectory() || sub.name.startsWith('.')) continue
        const subScore = scoreName(sub.name, parentDev)
        if (subScore > 0 && (!best || subScore > best.score)) {
          best = { path: join(level1Path, sub.name), score: subScore }
        }
      }
    }
  }

  return best?.path ?? null
}

function getSaveStateFile(): string {
  return join(appFolder, 'shorekeeper_save_state.json')
}

export function getSafetyBackupRootDir(): string {
  const configured = getShorekeeperConfig().saveBackupDir
  return configured || join(appFolder, 'shorekeeper_save_backups')
}

export function getSafetyBackupDir(appName?: string): string {
  const root = getSafetyBackupRootDir()
  if (!appName) return root
  const safe = appName.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 80) || 'game'
  return join(root, safe)
}

export interface SaveSyncStateEntry {
  remoteHash: string
  localHash: string
  syncedAt?: string
  inSync?: boolean
}

async function readSyncedState(): Promise<Record<string, SaveSyncStateEntry>> {
  const path = getSaveStateFile()
  if (!existsSync(path)) {
    return {}
  }
  try {
    return JSON.parse(await readFile(path, 'utf8')) as Record<
      string,
      SaveSyncStateEntry
    >
  } catch {
    return {}
  }
}

async function writeSyncedState(
  appName: string,
  entry: SaveSyncStateEntry
): Promise<void> {
  const current = await readSyncedState()
  current[appName] = entry
  await mkdir(appFolder, { recursive: true })
  await writeFile(getSaveStateFile(), JSON.stringify(current, null, 2), 'utf8')
}

export async function getRecordedSaveSyncStatus(
  appName: string
): Promise<{ savesSyncedAt?: string; savesInSync: boolean | null }> {
  const games = sideloadLibraryStore.get('games', [])
  const game = games.find(
    (g) => g.app_name === appName || g.shorekeeper?.id === appName
  )
  const remoteSaveId = game?.shorekeeper?.id || appName
  const syncedState = await readSyncedState()
  const entry = syncedState[remoteSaveId] ?? syncedState[appName]
  if (!entry) {
    return { savesInSync: null }
  }
  const savesInSync =
    typeof entry.inSync === 'boolean'
      ? entry.inSync
      : Boolean(entry.remoteHash && entry.localHash)
  return {
    ...(entry.syncedAt ? { savesSyncedAt: entry.syncedAt } : {}),
    savesInSync
  }
}

export async function getSaveFolderInfo(
  appName: string
): Promise<SaveFolderInfo> {
  const settings = await GameConfig.get(appName).getSettings()
  const games = sideloadLibraryStore.get('games', [])
  const game = games.find((g) => g.app_name === appName)
  const gameRoot = game?.install?.install_path || game?.folder_name

  let engine: string | null = null
  if (game || gameRoot) {
    try {
      const engineInput =
        game && game.install?.install_path
          ? game
          : gameRoot
            ? {
                install: {
                  ...(game?.install ?? { is_dlc: false }),
                  install_path: gameRoot
                }
              }
            : game
      const detected = await getVnEngineForGame(engineInput)
      engine = detected.engine
    } catch {
      engine = null
    }
  }

  const buildResult = (
    path: string | null,
    source: SaveFolderSource
  ): SaveFolderInfo => ({
    path,
    source,
    engine,
    insideInstall: isPathInsideInstall(path, gameRoot)
  })

  if (
    settings?.shorekeeperSavePath &&
    existsSync(settings.shorekeeperSavePath)
  ) {
    return buildResult(settings.shorekeeperSavePath, 'user')
  }

  const confirmed = getConfirmedSaveLocation(appName)
  if (confirmed && (await isExistingDirectory(confirmed.path))) {
    return buildResult(confirmed.path, 'confirmed')
  }

  const profileRoots = getProfileSearchRoots(settings?.winePrefix)
  if (gameRoot && existsSync(gameRoot)) {
    const candidates = await getEngineSaveCandidates(
      gameRoot,
      engine,
      profileRoots
    )
    if (candidates.length > 0) {
      const best = candidates[0]
      const source: SaveFolderSource =
        best.confidence === 'exact'
          ? 'engine-exact'
          : best.confidence === 'engine'
            ? 'engine'
            : 'generic'
      return buildResult(best.path, source)
    }
  }

  // Fallback: scan Windows AppData/Documents or the game's Wine/Proton prefix
  // for `<Game>` or `<Developer>/<Game>` save directories.
  const vndbMatch = getVndbGameMatch(appName, game?.runner ?? 'sideload')
  const titleTokens = Array.from(
    new Set(
      [
        game?.title,
        game?.overrides?.title,
        vndbMatch?.vndbTitle,
        vndbMatch?.originalTitle,
        ...(vndbMatch?.aliases ?? [])
      ]
        .filter((t): t is string => Boolean(t?.trim()))
        .map(normalizeMatchToken)
        .filter((t) => t.length >= 3)
    )
  )
  const devTokens = Array.from(
    new Set(
      (vndbMatch?.developers ?? [])
        .filter((d): d is string => Boolean(d?.trim()))
        .map(normalizeMatchToken)
        .filter((d) => d.length >= 3)
    )
  )
  const profileMatch = await searchProfileSaveFolder(
    profileRoots,
    titleTokens,
    devTokens
  )
  if (profileMatch) {
    return buildResult(profileMatch, 'profile-scan')
  }

  if (settings?.shorekeeperSavePath) {
    return buildResult(settings.shorekeeperSavePath, 'user')
  }

  return buildResult(null, null)
}

export async function detectVnSaveFolder(
  appName: string
): Promise<string | null> {
  const info = await getSaveFolderInfo(appName)
  return info.path
}

async function inspectSaveCandidateDir(
  dirPath: string,
  sinceMs: number
): Promise<{
  newestMtimeMs: number
  fileCount: number
  totalBytes: number
} | null> {
  let fileCount = 0
  let totalBytes = 0
  let newestMtimeMs = 0

  async function walk(current: string, depth: number): Promise<boolean> {
    let entries
    try {
      entries = await readdir(current, { withFileTypes: true })
    } catch {
      return false
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue
      const full = join(current, entry.name)
      if (entry.isDirectory()) {
        if (IGNORED_PROFILE_DIRS.has(entry.name.toLowerCase())) continue
        if (depth < 2) {
          const ok = await walk(full, depth + 1)
          if (!ok) return false
        }
      } else if (entry.isFile()) {
        fileCount++
        if (fileCount > MAX_DISCOVERED_SAVE_FILES) return false
        try {
          const info = await stat(full)
          totalBytes += info.size
          if (totalBytes > MAX_DISCOVERED_SAVE_BYTES) return false
          if (info.mtimeMs > newestMtimeMs) {
            newestMtimeMs = info.mtimeMs
          }
        } catch {
          // ignore unreadable entry
        }
      }
    }
    return true
  }

  const withinBounds = await walk(dirPath, 0)
  if (!withinBounds || fileCount === 0 || newestMtimeMs < sinceMs) {
    return null
  }
  return { newestMtimeMs, fileCount, totalBytes }
}

/**
 * Post-session fallback: scans the game folder's subdirectories and the user
 * profile / Wine prefix for a small save-like folder that actually received
 * writes during the just-finished session.
 */
export async function discoverModifiedSaveFolder(
  appName: string,
  sessionStartedAt: number,
  extraRoots?: string[]
): Promise<string | null> {
  const sinceMs = sessionStartedAt - 2_000
  const settings = await GameConfig.get(appName).getSettings()
  const games = sideloadLibraryStore.get('games', [])
  const game = games.find((g) => g.app_name === appName)
  const gameRoot = game?.install.install_path || game?.folder_name

  const roots = extraRoots?.length
    ? extraRoots.filter((dir) => existsSync(dir))
    : [
        ...(gameRoot && existsSync(gameRoot) ? [gameRoot] : []),
        ...getProfileSearchRoots(settings?.winePrefix)
      ]

  let best: { path: string; newestMtimeMs: number } | null = null

  for (const root of roots) {
    let entries
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      if (IGNORED_PROFILE_DIRS.has(entry.name.toLowerCase())) continue

      const level1 = join(root, entry.name)
      let subEntries
      try {
        subEntries = await readdir(level1, { withFileTypes: true })
      } catch {
        continue
      }

      // Prefer a deeper `<Developer>/<Game>` leaf folder if one was modified.
      let foundChild = false
      for (const sub of subEntries) {
        if (!sub.isDirectory() || sub.name.startsWith('.')) continue
        if (IGNORED_PROFILE_DIRS.has(sub.name.toLowerCase())) continue
        const childPath = join(level1, sub.name)
        const childHit = await inspectSaveCandidateDir(childPath, sinceMs)
        if (childHit) {
          foundChild = true
          if (!best || childHit.newestMtimeMs > best.newestMtimeMs) {
            best = { path: childPath, newestMtimeMs: childHit.newestMtimeMs }
          }
        }
      }

      if (!foundChild) {
        const directHit = await inspectSaveCandidateDir(level1, sinceMs)
        if (
          directHit &&
          (!best || directHit.newestMtimeMs > best.newestMtimeMs)
        ) {
          best = { path: level1, newestMtimeMs: directHit.newestMtimeMs }
        }
      }
    }
  }

  if (best?.path) {
    setConfirmedSaveLocation(appName, best.path, 'discovered')
  }

  return best?.path ?? null
}

async function collectFilesSorted(
  rootDir: string,
  currentDir = rootDir
): Promise<string[]> {
  if (!existsSync(currentDir)) {
    return []
  }
  const entries = await readdir(currentDir, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const full = join(currentDir, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await collectFilesSorted(rootDir, full)))
    } else if (entry.isFile()) {
      files.push(full)
    }
  }
  return files.sort()
}

export async function hashSaveFolder(folderPath: string): Promise<string> {
  const files = await collectFilesSorted(folderPath)
  const hash = createHash('sha256')
  for (const file of files) {
    const rel = relative(folderPath, file).split(sep).join('/')
    hash.update(rel)
    hash.update('\0')
    hash.update(await readFile(file))
    hash.update('\0')
  }
  return hash.digest('hex')
}

async function zipFolderToBuffer(folderPath: string): Promise<Buffer> {
  const { default: AdmZip } = await import('adm-zip')
  const zip = new AdmZip()
  const files = await collectFilesSorted(folderPath)
  for (const file of files) {
    const rel = relative(folderPath, file).split(sep).join('/')
    zip.addFile(rel, await readFile(file))
  }
  return zip.toBuffer()
}

async function createSafetyBackup(
  appName: string,
  saveDir: string
): Promise<string | undefined> {
  if (!existsSync(saveDir)) {
    return undefined
  }
  const files = await collectFilesSorted(saveDir)
  if (!files.length) {
    return undefined
  }
  const backupDir = getSafetyBackupDir(appName)
  await mkdir(backupDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const backupPath = join(backupDir, `pre-sync-${stamp}.zip`)
  await writeFile(backupPath, await zipFolderToBuffer(saveDir))
  return backupPath
}

export async function syncShorekeeperSaves(
  appName: string,
  options?: {
    saveFolderOverride?: string
    resolution?: 'auto' | 'upload' | 'download'
    sessionStartedAt?: number
  },
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperSaveSyncResult> {
  try {
    let discoveredSavePath: string | undefined
    const detectedInfo = options?.saveFolderOverride
      ? null
      : await getSaveFolderInfo(appName)
    let saveDir = options?.saveFolderOverride || detectedInfo?.path || null
    if (!saveDir && typeof options?.sessionStartedAt === 'number') {
      const discovered = await discoverModifiedSaveFolder(
        appName,
        options.sessionStartedAt
      )
      if (discovered) {
        saveDir = discovered
        discoveredSavePath = discovered
        logInfo(
          `Auto-discovered Shorekeeper save folder for ${appName}: ${discovered}`,
          LogPrefix.Backend
        )
      }
    }
    if (!saveDir) {
      return {
        status: 'no-save-folder',
        message: 'No save folder detected for this visual novel.'
      }
    }

    const games = sideloadLibraryStore.get('games', [])
    const game = games.find((g) => g.app_name === appName)
    // Key remote saves by canonical Shorekeeper ID when present so a local VN
    // pushed from one PC (random app_name) shares the exact save slot with
    // another PC that synced it from Shorekeeper (app_name === shorekeeper.id).
    const remoteSaveId = game?.shorekeeper?.id || appName

    await mkdir(saveDir, { recursive: true })
    const localFiles = await collectFilesSorted(saveDir)
    const localEmpty = localFiles.length === 0
    const localHash = await hashSaveFolder(saveDir)
    const syncedState = await readSyncedState()
    const prev = syncedState[remoteSaveId] ?? syncedState[appName]
    const lastRemoteHash = prev?.remoteHash ?? ''
    const lastLocalHash = prev?.localHash ?? ''
    const remoteMeta = await fetchShorekeeperSaveMeta(remoteSaveId, override)
    const resolution = options?.resolution ?? 'auto'

    const localChanged = lastLocalHash
      ? localHash !== lastLocalHash
      : !localEmpty
    const remoteChanged = Boolean(
      remoteMeta?.hash && remoteMeta.hash !== lastRemoteHash
    )

    if (resolution === 'auto' && !remoteMeta && localEmpty) {
      return { status: 'up-to-date' }
    }

    if (resolution === 'auto' && remoteMeta && localChanged && remoteChanged) {
      await writeSyncedState(remoteSaveId, {
        remoteHash: lastRemoteHash,
        localHash: lastLocalHash,
        ...(prev?.syncedAt ? { syncedAt: prev.syncedAt } : {}),
        inSync: false
      })
      return {
        status: 'conflict',
        localHash,
        remoteMeta
      }
    }

    if (
      resolution === 'download' ||
      (resolution === 'auto' && remoteMeta && remoteChanged && !localChanged)
    ) {
      if (!remoteMeta) {
        return { status: 'up-to-date' }
      }
      const backupPath = await createSafetyBackup(appName, saveDir)
      const zipBuffer = await downloadShorekeeperSaveZip(remoteSaveId, override)
      const { default: AdmZip } = await import('adm-zip')
      const zip = new AdmZip(zipBuffer)
      zip.extractAllTo(saveDir, true)
      const newLocalHash = await hashSaveFolder(saveDir)
      await writeSyncedState(remoteSaveId, {
        remoteHash: remoteMeta.hash,
        localHash: newLocalHash,
        syncedAt: new Date().toISOString(),
        inSync: true
      })
      logInfo(`Downloaded Shorekeeper saves for ${appName}`, LogPrefix.Backend)
      return { status: 'downloaded', backupPath, remoteMeta }
    }

    if (
      resolution === 'upload' ||
      (resolution === 'auto' && (!remoteMeta || localChanged))
    ) {
      const zipBuffer = await zipFolderToBuffer(saveDir)
      try {
        const uploadedMeta = await uploadShorekeeperSaveZip(
          remoteSaveId,
          zipBuffer,
          {
            baseHash: lastRemoteHash || undefined,
            force: resolution === 'upload'
          },
          override
        )
        await writeSyncedState(remoteSaveId, {
          remoteHash: uploadedMeta.hash,
          localHash,
          syncedAt: uploadedMeta.updatedAt || new Date().toISOString(),
          inSync: true
        })
        if (
          localChanged &&
          !options?.saveFolderOverride &&
          !discoveredSavePath &&
          detectedInfo?.source !== 'user' &&
          (typeof options?.sessionStartedAt === 'number' ||
            Boolean(lastLocalHash))
        ) {
          setConfirmedSaveLocation(appName, saveDir, 'sync')
        }
        logInfo(`Uploaded Shorekeeper saves for ${appName}`, LogPrefix.Backend)
        return {
          status: 'uploaded',
          remoteMeta: uploadedMeta,
          ...(discoveredSavePath ? { discoveredSavePath } : {})
        }
      } catch (error) {
        if (error instanceof ShorekeeperHttpError && error.status === 409) {
          const remote = (
            error.body as { remote?: ShorekeeperRemoteSaveMeta } | undefined
          )?.remote
          if (remote) {
            await writeSyncedState(remoteSaveId, {
              remoteHash: lastRemoteHash,
              localHash: lastLocalHash,
              ...(prev?.syncedAt ? { syncedAt: prev.syncedAt } : {}),
              inSync: false
            })
            return {
              status: 'conflict',
              localHash,
              remoteMeta: remote
            }
          }
        }
        throw error
      }
    }

    if (remoteMeta && prev && (prev.inSync !== true || !prev.syncedAt)) {
      await writeSyncedState(remoteSaveId, {
        ...prev,
        syncedAt:
          prev.syncedAt || remoteMeta.updatedAt || new Date().toISOString(),
        inSync: true
      })
    }

    return { status: 'up-to-date', remoteMeta: remoteMeta ?? undefined }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logError(
      ['Shorekeeper save sync failed:', appName, message],
      LogPrefix.Backend
    )
    return { status: 'error', error: message }
  }
}
