import AdmZip from 'adm-zip'
import { createHash } from 'node:crypto'
import { existsSync } from 'graceful-fs'
import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type {
  ShorekeeperRemoteSaveMeta,
  ShorekeeperSaveSyncResult
} from 'common/types/shorekeeper'
import { appFolder } from 'backend/constants/paths'
import { GameConfig } from 'backend/game_config'
import { logError, logInfo, LogPrefix } from 'backend/logger'
import { libraryStore as sideloadLibraryStore } from 'backend/storeManagers/sideload/electronStores'
import {
  downloadShorekeeperSaveZip,
  fetchShorekeeperSaveMeta,
  getShorekeeperConfig,
  ShorekeeperHttpError,
  uploadShorekeeperSaveZip,
  type ShorekeeperConnectionOverride
} from './client'

const COMMON_VN_SAVE_SUBDIRS = [
  'savedata',
  'save',
  'saves',
  'UserData',
  'userdata',
  'data/save',
  'data/savedata',
  'game/saves',
  'SaveData'
]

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

interface SaveSyncStateEntry {
  remoteHash: string
  localHash: string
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

export async function detectVnSaveFolder(
  appName: string
): Promise<string | null> {
  const settings = await GameConfig.get(appName).getSettings()
  if (
    settings?.shorekeeperSavePath &&
    existsSync(settings.shorekeeperSavePath)
  ) {
    return settings.shorekeeperSavePath
  }

  const games = sideloadLibraryStore.get('games', [])
  const game = games.find((g) => g.app_name === appName)
  const gameRoot = game?.install.install_path || game?.folder_name
  if (gameRoot && existsSync(gameRoot)) {
    for (const sub of COMMON_VN_SAVE_SUBDIRS) {
      const candidate = join(gameRoot, ...sub.split('/'))
      if (existsSync(candidate)) {
        return candidate
      }
    }
  }

  return settings?.shorekeeperSavePath || null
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
  },
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperSaveSyncResult> {
  try {
    const saveDir =
      options?.saveFolderOverride || (await detectVnSaveFolder(appName))
    if (!saveDir) {
      return {
        status: 'no-save-folder',
        message: 'No save folder detected for this visual novel.'
      }
    }

    await mkdir(saveDir, { recursive: true })
    const localFiles = await collectFilesSorted(saveDir)
    const localEmpty = localFiles.length === 0
    const localHash = await hashSaveFolder(saveDir)
    const syncedState = await readSyncedState()
    const prev = syncedState[appName]
    const lastRemoteHash = prev?.remoteHash ?? ''
    const lastLocalHash = prev?.localHash ?? ''
    const remoteMeta = await fetchShorekeeperSaveMeta(appName, override)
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
      const zipBuffer = await downloadShorekeeperSaveZip(appName, override)
      const zip = new AdmZip(zipBuffer)
      zip.extractAllTo(saveDir, true)
      const newLocalHash = await hashSaveFolder(saveDir)
      await writeSyncedState(appName, {
        remoteHash: remoteMeta.hash,
        localHash: newLocalHash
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
          appName,
          zipBuffer,
          {
            baseHash: lastRemoteHash || undefined,
            force: resolution === 'upload'
          },
          override
        )
        await writeSyncedState(appName, {
          remoteHash: uploadedMeta.hash,
          localHash
        })
        logInfo(`Uploaded Shorekeeper saves for ${appName}`, LogPrefix.Backend)
        return { status: 'uploaded', remoteMeta: uploadedMeta }
      } catch (error) {
        if (error instanceof ShorekeeperHttpError && error.status === 409) {
          const remote = (
            error.body as { remote?: ShorekeeperRemoteSaveMeta } | undefined
          )?.remote
          if (remote) {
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
