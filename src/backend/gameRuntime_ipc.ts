import { addHandler } from 'backend/ipc'
import { getGameRuntimeState } from './gameRuntime'

addHandler('gameRuntime.get', (_event, appName: string) =>
  getGameRuntimeState(appName)
)
