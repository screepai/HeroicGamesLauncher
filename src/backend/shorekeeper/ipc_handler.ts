import { cancelTransfer } from './transfers'
import { mkdir } from 'node:fs/promises'
import { addHandler } from 'backend/ipc'
import { openUrlOrFile } from 'backend/utils'
import {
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
  hasStoredShorekeeperToken,
  setStoredShorekeeperToken,
  testShorekeeperConnection
} from './client'
import {
  installShorekeeperGameLocally,
  removeShorekeeperLocalCache,
  switchShorekeeperGameToNasDirect
} from './install'
import { getOffloadCandidates, offloadGame } from './offload'
import {
  detectVnSaveFolder,
  getSafetyBackupDir,
  syncShorekeeperSaves
} from './saves'
import { getShorekeeperGameStatus, runFullShorekeeperSync } from './sync'

addHandler('shorekeeper.hasToken', () => hasStoredShorekeeperToken())

addHandler('shorekeeper.setToken', (_event, token) => {
  setStoredShorekeeperToken(token)
})

addHandler('shorekeeper.testConnection', async (_event, override) =>
  testShorekeeperConnection(override)
)

addHandler('shorekeeper.syncAll', async () => runFullShorekeeperSync())

addHandler('shorekeeper.installLocal', async (_event, appName) =>
  installShorekeeperGameLocally(appName)
)

addHandler('shorekeeper.useNasDirect', (_event, appName) =>
  switchShorekeeperGameToNasDirect(appName)
)

addHandler('shorekeeper.removeLocalCache', async (_event, appName) =>
  removeShorekeeperLocalCache(appName)
)

addHandler('shorekeeper.detectSaveFolder', async (_event, appName) =>
  detectVnSaveFolder(appName)
)

addHandler('shorekeeper.syncSaves', async (_event, args) =>
  syncShorekeeperSaves(args.appName, {
    saveFolderOverride: args.saveFolderOverride,
    resolution: args.resolution
  })
)

addHandler('shorekeeper.uploadArchive', async (_event, args) =>
  uploadArchiveToShorekeeper(args)
)

addHandler('shorekeeper.extractOnServer', async (_event, args) =>
  extractShorekeeperArchiveOnServer(args)
)

addHandler('shorekeeper.pushLocalGame', async (_event, args) =>
  pushLocalGameToShorekeeper(args)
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

addHandler('shorekeeper.getGameStatus', async (_event, appName: string) =>
  getShorekeeperGameStatus(appName)
)

addHandler('shorekeeper.getOffloadCandidates', async () =>
  getOffloadCandidates()
)

addHandler('shorekeeper.offloadGame', async (_event, appName: string) =>
  offloadGame(appName)
)
