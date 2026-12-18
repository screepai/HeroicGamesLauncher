import type { Runner } from 'common/types'
import { handleNonAvailableGames } from './constants'

/**
 * Library cards ask the backend whether an installed game is still on disk
 * each time they mount, which is about one round trip per card while the grid
 * scrolls. The answer only changes when the game's install state or the
 * library changes, so cards share a short-lived answer per game and the state
 * handlers call `invalidateGameAvailability` when something does change.
 */
const AVAILABILITY_TTL_MS = 60_000

const answers = new Map<string, { available: boolean; at: number }>()
const inFlight = new Map<string, Promise<boolean>>()
// Bumped on invalidation so an answer that was already being fetched cannot
// repopulate the cache with data from before the change.
let generation = 0

const keyOf = (appName: string, runner: Runner) => `${runner}_${appName}`

export function getGameAvailability(
  appName: string,
  runner: Runner,
  signal?: AbortSignal,
  now: () => number = Date.now
): Promise<boolean> {
  const key = keyOf(appName, runner)
  const cached = answers.get(key)
  if (cached && now() - cached.at < AVAILABILITY_TTL_MS) {
    return Promise.resolve(cached.available)
  }
  const running = inFlight.get(key)
  if (running) return running

  const started = generation
  const request = handleNonAvailableGames(appName, runner, signal)
    .then((available) => {
      if (started === generation) {
        answers.set(key, { available, at: now() })
      }
      return available
    })
    .finally(() => {
      if (inFlight.get(key) === request) inFlight.delete(key)
    })
  inFlight.set(key, request)
  return request
}

/** Forget one game's answer, or every answer when no game is given. */
export function invalidateGameAvailability(appName?: string) {
  generation += 1
  inFlight.clear()
  if (appName === undefined) {
    answers.clear()
    return
  }
  for (const key of answers.keys()) {
    if (key.endsWith(`_${appName}`)) answers.delete(key)
  }
}
