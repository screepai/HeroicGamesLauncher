import { cancelTransfer } from './transfers'
import { lstat, mkdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import type {
  ShorekeeperPushGameOptions,
  ShorekeeperPushGameResult
} from 'common/types/shorekeeper'
import {
  GameBusyError,
  isGameRunning,
  withGameOperation
} from 'backend/gameRuntime'
import { addHandler, sendFrontendMessage } from 'backend/ipc'
import { libraryStore as sideloadLibraryStore } from 'backend/storeManagers/sideload/electronStores'
import { openUrlOrFile } from 'backend/utils'
import {
  finishFolderReview,
  extractShorekeeperArchiveOnServer,
  pushLocalGameToShorekeeper,
  uploadArchiveToShorekeeper
} from './archives'
import {
  deleteShorekeeperBackup,
  downloadBackupFromShorekeeper,
  listShorekeeperBackups,
  uploadBackupToShorekeeper
} from './backups'
import {
  fetchShorekeeperManifest,
  getShorekeeperConfig,
  hasStoredShorekeeperToken,
  setStoredShorekeeperToken,
  testShorekeeperConnection
} from './client'
import {
  installShorekeeperGameLocally,
  removeShorekeeperLocalCache,
  switchShorekeeperGameToNasDirect
} from './install'
import {
  backupInInstallSaves,
  getOffloadCandidates,
  offloadGame
} from './offload'
import {
  detectVnSaveFolder,
  getSafetyBackupDir,
  recheckSaveConflict,
  syncShorekeeperSaves
} from './saves'
import { isNasGameRunning } from './smartDrive'
import {
  getShorekeeperGameStatus,
  refreshLiveCatalog,
  runFullShorekeeperSync,
  scheduleShorekeeperMetadataSync
} from './sync'

addHandler('shorekeeper.hasToken', () => hasStoredShorekeeperToken())

addHandler('shorekeeper.setToken', (_event, token) => {
  setStoredShorekeeperToken(token)
})

addHandler('shorekeeper.testConnection', async (_event, override) =>
  testShorekeeperConnection(override)
)

addHandler('shorekeeper.syncAll', async () => runFullShorekeeperSync())

addHandler('shorekeeper.notifyMetadataChanged', () => {
  scheduleShorekeeperMetadataSync()
})

addHandler('shorekeeper.installLocal', async (_event, appName) =>
  installShorekeeperGameLocally(appName)
)

addHandler('shorekeeper.useNasDirect', (_event, appName) =>
  switchShorekeeperGameToNasDirect(appName)
)

addHandler('shorekeeper.removeLocalCache', async (_event, appName) =>
  guardedRemoveLocalCache(appName)
)

addHandler('shorekeeper.detectSaveFolder', async (_event, appName) =>
  detectVnSaveFolder(appName)
)

addHandler('shorekeeper.syncSaves', async (_event, args) => {
  const game = sideloadLibraryStore
    .get('games', [])
    .find((g) => g.app_name === args.appName)
  // A running game can write in the middle of the copy, or later save over
  // what was just downloaded.
  if (
    isGameRunning(args.appName, game?.shorekeeper?.id) ||
    (await isNasGameRunning(args.appName))
  )
    return {
      status: 'error',
      error: 'Close the game first, then sync its saves.'
    }
  return syncShorekeeperSaves(args.appName, {
    saveFolderOverride: args.saveFolderOverride,
    resolution: args.resolution
  })
})

// One conditional read per batch, even if a catalog event arrived first.
addHandler('shorekeeper.refreshReviewedFolders', async () => {
  await refreshLiveCatalog(AbortSignal.timeout(30000))
})
addHandler('shorekeeper.finishFolderReview', async (_event, args) =>
  finishFolderReview(args)
)

addHandler('shorekeeper.uploadArchive', async (_event, args) =>
  uploadArchiveToShorekeeper(args)
)

addHandler('shorekeeper.extractOnServer', async (_event, args) =>
  extractShorekeeperArchiveOnServer(args)
)

export async function guardedRemoveLocalCache(
  appName: string
): ReturnType<typeof removeShorekeeperLocalCache> {
  const game = sideloadLibraryStore
    .get('games', [])
    .find((g) => g.app_name === appName)
  if (!game?.shorekeeper) return removeShorekeeperLocalCache(appName)
  const localDir =
    game.install.install_path?.trim() ||
    game.folder_name?.trim() ||
    (game.install.executable ? dirname(game.install.executable) : '')
  try {
    let source
    try {
      source = await lstat(localDir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        return removeShorekeeperLocalCache(appName, { onlyIfMissing: true })
      throw error
    }
    if (!game.shorekeeper.isArchive) {
      const result = await offloadGame(appName)
      return result.status === 'done'
        ? { status: 'done', mode: result.mode }
        : { status: 'error', error: result.error }
    }
    const verifiedSource = {
      id: game.shorekeeper.id,
      path: localDir,
      dev: source.dev,
      ino: source.ino
    }
    return await withGameOperation(
      appName,
      'Removing local cache',
      async ({ token }) => {
        const manifest = await fetchShorekeeperManifest(game.shorekeeper!.id)
        if (!manifest.isArchive || !manifest.files.length)
          throw new Error(
            'Archive is no longer available in the Shorekeeper manifest'
          )
        let saveFolder = await detectVnSaveFolder(appName)
        if (getShorekeeperConfig().autoSyncSaves) {
          const result = await syncShorekeeperSaves(appName, {
            resolution: 'auto'
          })
          if (result.status === 'error')
            throw new Error(result.error || 'Failed to sync saves')
          if (result.status === 'conflict')
            throw new Error('Resolve save conflict before removing local copy')
          if (result.status === 'uploaded')
            saveFolder = result.discoveredSavePath ?? saveFolder
        }
        // Unlike offload, nothing here proves the installed files are on the
        // server, so saves in an unknown place would be lost without a trace.
        if (!saveFolder)
          throw new Error(
            'No save folder is known for this game. Pick it on the game page first, so its saves are not lost.'
          )
        await backupInInstallSaves(appName, localDir, saveFolder)
        return removeShorekeeperLocalCache(appName, {
          lockToken: token,
          verifiedSource
        })
      },
      { title: game.title, aliasIds: game.shorekeeper.id }
    )
  } catch (error) {
    return {
      status: 'error',
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function guardedPushLocalGame(
  args: ShorekeeperPushGameOptions
): Promise<ShorekeeperPushGameResult> {
  const game = sideloadLibraryStore
    .get('games', [])
    .find((g) => g.app_name === args.appName)

  if (args.removeLocalAfterUpload) {
    let lastPushResult: ShorekeeperPushGameResult | undefined
    const offloadResult = await offloadGame(args.appName, undefined, {
      folderNameOverride: args.folderNameOverride,
      onPushResult: (res) => {
        lastPushResult = res
      }
    })
    if (offloadResult.status === 'done') {
      return {
        status: 'done',
        game: lastPushResult?.game,
        uploadedFiles: lastPushResult?.uploadedFiles ?? 0,
        skippedFiles: lastPushResult?.skippedFiles ?? 0,
        removedLocal: true,
        mode: offloadResult.mode
      }
    }
    if (lastPushResult?.status === 'cancelled') {
      return { status: 'cancelled' }
    }
    if (!lastPushResult) {
      sendFrontendMessage('shorekeeperTransferProgress', {
        appName: args.appName,
        gameId: game?.shorekeeper?.id ?? '',
        title: game?.title ?? '',
        downloadedBytes: 0,
        totalBytes: 0,
        currentFile: '',
        percent: 0,
        status: 'error',
        error: offloadResult.error
      })
    }
    return { status: 'error', error: offloadResult.error }
  }

  try {
    return await withGameOperation(
      args.appName,
      'Uploading to Shorekeeper',
      () => pushLocalGameToShorekeeper(args),
      {
        title: game?.title,
        aliasIds: game?.shorekeeper?.id
      }
    )
  } catch (error) {
    if (error instanceof GameBusyError) {
      return { status: 'error', error: error.message }
    }
    throw error
  }
}

addHandler('shorekeeper.pushLocalGame', async (_event, args) =>
  guardedPushLocalGame(args)
)

addHandler('shorekeeper.cancelTransfer', (_event, key) => cancelTransfer(key))

addHandler('shorekeeper.openSaveBackupsFolder', async (_event, appName) => {
  const dir = getSafetyBackupDir(appName)
  await mkdir(dir, { recursive: true })
  void openUrlOrFile(dir)
  return dir
})

addHandler('shorekeeper.listBackups', async () => listShorekeeperBackups())

addHandler('shorekeeper.uploadBackup', async (_event, args) =>
  uploadBackupToShorekeeper(args)
)

addHandler('shorekeeper.downloadBackup', async (_event, fileName) =>
  downloadBackupFromShorekeeper(fileName)
)

addHandler('shorekeeper.deleteBackup', async (_event, fileName) =>
  deleteShorekeeperBackup(fileName)
)

addHandler('shorekeeper.getGameStatus', async (_event, appName: string) => {
  const status = await getShorekeeperGameStatus(appName)
  if (status.savesInSync === false) {
    void recheckSaveConflict(appName).then((resolved) => {
      if (resolved) sendFrontendMessage('shorekeeperSaveStatusChanged', appName)
    })
  }
  return status
})

addHandler('shorekeeper.getOffloadCandidates', async () =>
  getOffloadCandidates()
)

addHandler('shorekeeper.offloadGame', async (_event, appName: string) =>
  offloadGame(appName)
)
