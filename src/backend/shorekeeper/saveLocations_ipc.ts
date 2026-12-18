import { addHandler } from 'backend/ipc'
import { getSaveFolderInfo } from './saves'

addHandler('shorekeeper.getSaveFolderInfo', async (_event, appName: string) =>
  getSaveFolderInfo(appName)
)
