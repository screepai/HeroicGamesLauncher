import type { GameInfo } from 'common/types'
import { backendEvents } from 'backend/backend_events'
import { getActiveSessionState } from 'backend/reading_log/sessionTracker'

const runningGameApps = new Set<string>()

backendEvents.on('gameStatusUpdate', ({ appName, status }) => {
  if (status === 'playing' || status === 'launching') {
    runningGameApps.add(appName)
  } else if (status === 'done') {
    runningGameApps.delete(appName)
  }
})

/**
 * Reuses the same running-game detection as `backend/reading_log/sessionTracker`
 * and `backend/shorekeeper/offload`.
 */
export function isGameRunning(appName: string, game?: GameInfo): boolean {
  const skId = game?.shorekeeper?.id
  if (runningGameApps.has(appName) || (skId && runningGameApps.has(skId))) {
    return true
  }

  const activeSession = getActiveSessionState()
  if (!activeSession) {
    return false
  }

  return (
    activeSession.appName === appName ||
    Boolean(skId && activeSession.appName === skId)
  )
}

export function resetRunningGamesForTest(): void {
  runningGameApps.clear()
}
