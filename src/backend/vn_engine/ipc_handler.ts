import { dirname } from 'node:path'
import { addHandler } from 'backend/ipc'
import { libraryManagerMap } from 'backend/storeManagers'
import type { Runner } from 'common/types'
import { detectVnEngine, getVnEngineForGame } from './detect'

addHandler(
  'vnEngine.detectForGame',
  async (_event, appName: string, runner: Runner) => {
    try {
      const gameInfo = libraryManagerMap[runner]?.getGame(appName).getGameInfo()
      if (!gameInfo) {
        return { engine: null, isVnEngine: false }
      }
      return await getVnEngineForGame(gameInfo)
    } catch {
      return { engine: null, isVnEngine: false }
    }
  }
)

addHandler('vnEngine.detectForPath', async (_event, executablePath: string) => {
  const trimmed = executablePath?.trim()
  if (!trimmed) {
    return { engine: null, isVnEngine: false }
  }
  return detectVnEngine({
    folder: dirname(trimmed),
    executable: trimmed
  })
})
