import { addHandler } from 'backend/ipc'
import {
  hasStoredShorekeeperToken,
  setStoredShorekeeperToken,
  testShorekeeperConnection
} from './client'
import {
  installShorekeeperGameLocally,
  switchShorekeeperGameToNasDirect
} from './install'
import { detectVnSaveFolder, syncShorekeeperSaves } from './saves'
import { runFullShorekeeperSync } from './sync'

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

addHandler('shorekeeper.detectSaveFolder', async (_event, appName) =>
  detectVnSaveFolder(appName)
)

addHandler('shorekeeper.syncSaves', async (_event, args) =>
  syncShorekeeperSaves(args.appName, {
    saveFolderOverride: args.saveFolderOverride,
    resolution: args.resolution
  })
)
