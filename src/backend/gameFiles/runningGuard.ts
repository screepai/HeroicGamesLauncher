import type { GameInfo } from 'common/types'
import {
  isGameRunning as isRuntimeGameRunning,
  resetGameRuntimeForTest,
  withGameOperation,
  type GameOperationContext
} from 'backend/gameRuntime'

/**
 * Delegates to the single backend game runtime registry.
 */
export function isGameRunning(appName: string, game?: GameInfo): boolean {
  return isRuntimeGameRunning(appName, game?.shorekeeper?.id)
}

export async function withGameFileOperation<T>(
  appName: string,
  label: string,
  fn: (ctx: GameOperationContext) => Promise<T>,
  options?: {
    game?: GameInfo
    isRunningCheck?: (appName: string, game?: GameInfo) => boolean
    lockToken?: symbol
  }
): Promise<T> {
  const checkRunning = options?.isRunningCheck ?? isGameRunning
  if (checkRunning(appName, options?.game)) {
    throw new Error('Cannot modify game files while the game is running')
  }
  return withGameOperation(appName, label, fn, {
    title: options?.game?.title,
    aliasIds: options?.game?.shorekeeper?.id,
    lockToken: options?.lockToken
  })
}

export function resetRunningGamesForTest(): void {
  resetGameRuntimeForTest()
}
