import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'graceful-fs'
import {
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import type { Runner } from 'common/types'
import type {
  ShorekeeperRemoteSaveMeta,
  ShorekeeperSaveSyncResult
} from 'common/types/shorekeeper'
import { isWindows } from 'backend/constants/environment'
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

import { getSaveConflict, settleSmartDrive } from './smartDrive'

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
const MIN_PROFILE_SCAN_SCORE = 95

interface ProfileMatchTokens {
  titleTokens: string[]
  devTokens: string[]
}

function normalizeMatchToken(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s_\-.:!?'’"()[\]【】「」『』・~～]+/g, '')
}

function getProfileMatchTokens(
  appName: string,
  game?: {
    title?: string
    runner?: Runner
    overrides?: { title?: string }
  }
): ProfileMatchTokens {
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
  return { titleTokens, devTokens }
}

function isDevMatch(name: string, devTokens: string[]): boolean {
  const norm = normalizeMatchToken(name)
  if (!norm || norm.length < 3) return false
  return devTokens.some(
    (dev) =>
      norm === dev ||
      (dev.length >= 4 && (norm.includes(dev) || dev.includes(norm)))
  )
}

function scoreProfileFolderName(
  name: string,
  parentMatchedDev: boolean,
  titleTokens: string[]
): number {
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

async function searchProfileSaveFolder(
  roots: string[],
  tokens: ProfileMatchTokens
): Promise<string | null> {
  const { titleTokens, devTokens } = tokens
  if (!titleTokens.length || !roots.length) {
    return null
  }

  let best: { path: string; score: number } | null = null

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
      const directScore = scoreProfileFolderName(entry.name, false, titleTokens)
      if (
        directScore >= MIN_PROFILE_SCAN_SCORE &&
        (!best || directScore > best.score)
      ) {
        best = { path: level1Path, score: directScore }
      }

      // Check 1 level deeper for `<Developer>/<Game>` or `RenPy/<Game>` layouts
      const parentDev = isDevMatch(entry.name, devTokens)
      let subEntries
      try {
        subEntries = await readdir(level1Path, { withFileTypes: true })
      } catch {
        continue
      }
      for (const sub of subEntries) {
        if (!sub.isDirectory() || sub.name.startsWith('.')) continue
        const subScore = scoreProfileFolderName(
          sub.name,
          parentDev,
          titleTokens
        )
        if (
          subScore >= MIN_PROFILE_SCAN_SCORE &&
          (!best || subScore > best.score)
        ) {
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
  savePath?: string
  folderId?: string
}

let saveStateQueue: Promise<void> = Promise.resolve()

function enqueueSaveStateMutation<T>(fn: () => Promise<T>): Promise<T> {
  const run = saveStateQueue.then(fn, fn)
  saveStateQueue = run.then(
    () => undefined,
    () => undefined
  )
  return run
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

async function writeSyncedStateFileAtomic(
  state: Record<string, SaveSyncStateEntry>
): Promise<void> {
  const stateFile = getSaveStateFile()
  const dir = dirname(stateFile)
  await mkdir(dir, { recursive: true })
  const tmpFile = join(dir, `.shorekeeper_save_state.${randomUUID()}.tmp`)
  try {
    await writeFile(tmpFile, JSON.stringify(state, null, 2), 'utf8')
    await rename(tmpFile, stateFile)
  } catch (error) {
    await rm(tmpFile, { force: true }).catch(() => undefined)
    throw error
  }
}

async function writeSyncedState(
  appName: string,
  entry: SaveSyncStateEntry
): Promise<void> {
  await enqueueSaveStateMutation(async () => {
    const current = await readSyncedState()
    current[appName] = entry
    await writeSyncedStateFileAtomic(current)
  })
}

export async function forgetSaveSyncState(ids: string[]): Promise<void> {
  const toRemove = Array.from(new Set(ids.filter(Boolean)))
  if (toRemove.length === 0) {
    return
  }
  await enqueueSaveStateMutation(async () => {
    const stateFile = getSaveStateFile()
    if (!existsSync(stateFile)) {
      return
    }
    const current = await readSyncedState()
    let changed = false
    for (const id of toRemove) {
      if (Object.prototype.hasOwnProperty.call(current, id)) {
        delete current[id]
        changed = true
      }
    }
    if (changed) {
      await writeSyncedStateFileAtomic(current)
    }
  })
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

const recheckedConflicts = new Map<string, string>()
const runningRechecks = new Map<string, Promise<boolean>>()

/**
 * A recorded conflict can settle without this PC: when two PCs play from the
 * same NAS folder, the other one uploads the saves this PC left there. Compare
 * the two copies again and clear the conflict once they match. Never writes to
 * either copy. Resolves true when the conflict is gone.
 */
export function recheckSaveConflict(appName: string): Promise<boolean> {
  const game = sideloadLibraryStore
    .get('games', [])
    .find((g) => g.app_name === appName || g.shorekeeper?.id === appName)
  const saveId = game?.shorekeeper?.id || appName
  let running = runningRechecks.get(saveId)
  if (!running) {
    running = compareConflictCopies(game?.app_name ?? appName, saveId).finally(
      () => runningRechecks.delete(saveId)
    )
    runningRechecks.set(saveId, running)
  }
  return running
}

async function compareConflictCopies(
  appName: string,
  saveId: string
): Promise<boolean> {
  try {
    const state = await readSyncedState()
    const stateKey = state[saveId] ? saveId : appName
    const conflict = state[stateKey]
    if (conflict?.inSync !== false) return false

    // Newer saves may still wait in the smart drive; the folder is old then.
    if (!(await settleSmartDrive(appName, 0))) return false
    const { path } = await getSaveFolderInfo(appName)
    if (!path || !existsSync(path)) return false
    const saveDir = resolve(path)
    const remoteMeta = await fetchShorekeeperSaveMeta(saveId)
    if (!remoteMeta) return false
    const localHash = await hashSaveFolder(saveDir)
    const pair = `${remoteMeta.hash}:${localHash}`
    if (recheckedConflicts.get(saveId) === pair) return false
    const verified = await downloadVerifiedSaveZip(saveId, remoteMeta)
    if (hashSaveZipEntries(verified.entries) !== localHash) {
      recheckedConflicts.set(saveId, `${verified.remoteMeta.hash}:${localHash}`)
      return false
    }

    const folderId = await getFolderId(saveDir)
    return await enqueueSaveStateMutation(async () => {
      const latest = await readSyncedState()
      // A sync that finished meanwhile knows better.
      if (
        JSON.stringify(latest[saveId] ?? latest[appName]) !==
        JSON.stringify(conflict)
      ) {
        return false
      }
      latest[stateKey] = {
        remoteHash: verified.remoteMeta.hash,
        localHash,
        syncedAt: verified.remoteMeta.updatedAt || new Date().toISOString(),
        inSync: true,
        savePath: saveDir,
        ...(folderId ? { folderId } : {})
      }
      await writeSyncedStateFileAtomic(latest)
      return true
    })
  } catch (error) {
    logInfo(
      [`Could not recheck the save conflict of ${appName}:`, String(error)],
      LogPrefix.Backend
    )
    return false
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
  const tokens = getProfileMatchTokens(appName, game)
  const profileMatch = await searchProfileSaveFolder(profileRoots, tokens)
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

  const tokens = isWindows ? getProfileMatchTokens(appName, game) : null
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
      const parentDev = tokens
        ? isDevMatch(entry.name, tokens.devTokens)
        : false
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
        if (
          tokens &&
          !isPathInsideInstall(childPath, gameRoot) &&
          scoreProfileFolderName(sub.name, parentDev, tokens.titleTokens) <= 0
        ) {
          continue
        }
        const childHit = await inspectSaveCandidateDir(childPath, sinceMs)
        if (childHit) {
          foundChild = true
          if (!best || childHit.newestMtimeMs > best.newestMtimeMs) {
            best = { path: childPath, newestMtimeMs: childHit.newestMtimeMs }
          }
        }
      }

      if (!foundChild) {
        if (
          tokens &&
          !isPathInsideInstall(level1, gameRoot) &&
          scoreProfileFolderName(entry.name, false, tokens.titleTokens) <= 0
        ) {
          continue
        }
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

// Saves often sit on the NAS share, where every read waits for the network.
const SAVE_READ_CONCURRENCY = 8

export async function hashSaveFolder(
  folderPath: string,
  knownFiles?: string[]
): Promise<string> {
  const files = [
    ...(knownFiles ?? (await collectFilesSorted(folderPath)))
  ].sort((a, b) => {
    const left = relative(folderPath, a).split(sep).join('/')
    const right = relative(folderPath, b).split(sep).join('/')
    return left < right ? -1 : left > right ? 1 : 0
  })
  const hash = createHash('sha256')
  for (let i = 0; i < files.length; i += SAVE_READ_CONCURRENCY) {
    const batch = files.slice(i, i + SAVE_READ_CONCURRENCY)
    const contents = await Promise.all(batch.map((file) => readFile(file)))
    batch.forEach((file, index) => {
      const rel = relative(folderPath, file).split(sep).join('/')
      hash.update(rel)
      hash.update('\0')
      hash.update(contents[index])
      hash.update('\0')
    })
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

function sha256Buffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

function normalizeSavePathForCompare(targetPath: string): string {
  const resolved = resolve(targetPath)
  return isWindows ? resolved.toLowerCase() : resolved
}

async function getFolderId(dirPath: string): Promise<string | undefined> {
  try {
    const info = await stat(dirPath, { bigint: true })
    return String(info.ino)
  } catch {
    return undefined
  }
}

async function openAndValidateSaveZip(zipBuffer: Buffer): Promise<{
  zip: import('adm-zip')
  entries: Array<{ rel: string; data: Buffer }>
}> {
  const { default: AdmZip } = await import('adm-zip')
  const zip = new AdmZip(zipBuffer)
  const rawEntries = zip.getEntries()
  const files: Array<{ rel: string; data: Buffer }> = []
  for (const entry of rawEntries) {
    if (entry.isDirectory) {
      continue
    }
    const rel = entry.entryName.replace(/\\/g, '/').replace(/^\/+/, '')
    if (!rel || rel.endsWith('/')) {
      continue
    }
    const data = entry.getData()
    files.push({ rel, data })
  }
  return { zip, entries: files }
}

function hashSaveZipEntries(
  entries: Array<{ rel: string; data: Buffer }>
): string {
  const sorted = [...entries].sort((a, b) =>
    a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0
  )
  const hash = createHash('sha256')
  for (const entry of sorted) {
    hash.update(entry.rel)
    hash.update('\0')
    hash.update(entry.data)
    hash.update('\0')
  }
  return hash.digest('hex')
}

async function downloadVerifiedSaveZip(
  remoteSaveId: string,
  initialMeta: ShorekeeperRemoteSaveMeta,
  override?: ShorekeeperConnectionOverride
): Promise<{
  zip: import('adm-zip')
  entries: Array<{ rel: string; data: Buffer }>
  remoteMeta: ShorekeeperRemoteSaveMeta
}> {
  let activeMeta = initialMeta
  let zipBuffer = await downloadShorekeeperSaveZip(remoteSaveId, override)
  if (sha256Buffer(zipBuffer) !== activeMeta.hash) {
    const refreshedMeta = await fetchShorekeeperSaveMeta(remoteSaveId, override)
    if (!refreshedMeta) {
      throw new Error('Remote save disappeared while verifying download')
    }
    zipBuffer = await downloadShorekeeperSaveZip(remoteSaveId, override)
    if (sha256Buffer(zipBuffer) !== refreshedMeta.hash) {
      throw new Error(
        'Downloaded save archive checksum does not match server metadata'
      )
    }
    activeMeta = refreshedMeta
  }
  const { zip, entries } = await openAndValidateSaveZip(zipBuffer)
  return { zip, entries, remoteMeta: activeMeta }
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
    if (!(await settleSmartDrive(appName, 15_000))) {
      return {
        status: 'error',
        error: getSaveConflict(appName)
          ? 'This PC and the NAS have different saves for this game. Nothing was replaced. Press Play to choose which to use.'
          : 'Cannot confirm that your latest saves left the smart NAS drive. Start the drive and connect to your NAS, then sync again.'
      }
    }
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

    const resolvedSaveDir = resolve(saveDir)
    await mkdir(resolvedSaveDir, { recursive: true })
    const folderId = await getFolderId(resolvedSaveDir)
    const localFiles = await collectFilesSorted(resolvedSaveDir)
    const localEmpty = localFiles.length === 0
    const localHash = await hashSaveFolder(resolvedSaveDir, localFiles)
    const syncedState = await readSyncedState()
    const prev = syncedState[remoteSaveId] ?? syncedState[appName]
    const folderIdentityChanged = Boolean(
      prev?.savePath &&
      (normalizeSavePathForCompare(prev.savePath) !==
        normalizeSavePathForCompare(resolvedSaveDir) ||
        (prev.folderId !== undefined && prev.folderId !== folderId))
    )
    const effectivePrev = folderIdentityChanged ? undefined : prev
    const lastRemoteHash = effectivePrev?.remoteHash ?? ''
    const lastLocalHash = effectivePrev?.localHash ?? ''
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

    const resolveConflictOrIdentical = async (
      conflictRemoteMeta: ShorekeeperRemoteSaveMeta
    ): Promise<ShorekeeperSaveSyncResult> => {
      const verified = await downloadVerifiedSaveZip(
        remoteSaveId,
        conflictRemoteMeta,
        override
      )
      const remoteContentHash = hashSaveZipEntries(verified.entries)
      if (remoteContentHash === localHash) {
        await writeSyncedState(remoteSaveId, {
          remoteHash: verified.remoteMeta.hash,
          localHash,
          syncedAt: verified.remoteMeta.updatedAt || new Date().toISOString(),
          inSync: true,
          savePath: resolvedSaveDir,
          ...(folderId ? { folderId } : {})
        })
        return {
          status: 'up-to-date',
          remoteMeta: verified.remoteMeta
        }
      }
      await writeSyncedState(remoteSaveId, {
        remoteHash: lastRemoteHash,
        localHash: lastLocalHash,
        ...(effectivePrev?.syncedAt
          ? { syncedAt: effectivePrev.syncedAt }
          : {}),
        ...(effectivePrev?.savePath
          ? { savePath: effectivePrev.savePath }
          : {}),
        ...(effectivePrev?.folderId
          ? { folderId: effectivePrev.folderId }
          : {}),
        inSync: false
      })
      return {
        status: 'conflict',
        localHash,
        remoteMeta: verified.remoteMeta
      }
    }

    if (
      resolution === 'auto' &&
      !localEmpty &&
      remoteMeta &&
      localChanged &&
      remoteChanged
    ) {
      return await resolveConflictOrIdentical(remoteMeta)
    }

    if (
      resolution === 'download' ||
      (resolution === 'auto' &&
        remoteMeta &&
        (localEmpty || (remoteChanged && !localChanged)))
    ) {
      if (!remoteMeta) {
        return { status: 'up-to-date' }
      }
      const verified = await downloadVerifiedSaveZip(
        remoteSaveId,
        remoteMeta,
        override
      )
      const backupPath = await createSafetyBackup(appName, resolvedSaveDir)
      verified.zip.extractAllTo(resolvedSaveDir, true)
      const newLocalHash = await hashSaveFolder(resolvedSaveDir)
      const newFolderId = (await getFolderId(resolvedSaveDir)) ?? folderId
      await writeSyncedState(remoteSaveId, {
        remoteHash: verified.remoteMeta.hash,
        localHash: newLocalHash,
        syncedAt: new Date().toISOString(),
        inSync: true,
        savePath: resolvedSaveDir,
        ...(newFolderId ? { folderId: newFolderId } : {})
      })
      logInfo(`Downloaded Shorekeeper saves for ${appName}`, LogPrefix.Backend)
      return {
        status: 'downloaded',
        backupPath,
        remoteMeta: verified.remoteMeta
      }
    }

    if (
      resolution === 'upload' ||
      (resolution === 'auto' && (!remoteMeta || localChanged))
    ) {
      const zipBuffer = await zipFolderToBuffer(resolvedSaveDir)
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
          inSync: true,
          savePath: resolvedSaveDir,
          ...(folderId ? { folderId } : {})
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
            return await resolveConflictOrIdentical(remote)
          }
        }
        throw error
      }
    }

    if (
      remoteMeta &&
      effectivePrev &&
      (effectivePrev.inSync !== true ||
        !effectivePrev.syncedAt ||
        !effectivePrev.savePath ||
        !effectivePrev.folderId)
    ) {
      await writeSyncedState(remoteSaveId, {
        ...effectivePrev,
        syncedAt:
          effectivePrev.syncedAt ||
          remoteMeta.updatedAt ||
          new Date().toISOString(),
        inSync: true,
        savePath: resolvedSaveDir,
        ...(folderId ? { folderId } : {})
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
