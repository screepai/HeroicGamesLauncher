import { randomUUID } from 'node:crypto'
import type { Runner } from 'common/types'
import type { ReadingSession, ReadingSummary } from 'common/types/readingLog'
import {
  computeReadingSummary,
  formatLocalDateKey,
  mergeReadingSessions
} from 'common/readingStats'
import { sendFrontendMessage } from 'backend/ipc'
import { getVndbGameMatch } from 'backend/vndb'
import { readingLogStore } from './electronStore'

export interface ReadingSessionsQueryOptions {
  /** Inclusive epoch-ms lower bound on session timestamp (endedAt / startedAt). */
  since?: number
  /** Maximum number of most-recent matching sessions to return. */
  limit?: number
}

let cachedSessions: ReadingSession[] | null = null

export function invalidateReadingSessionsCache(): void {
  cachedSessions = null
}

function readAllReadingSessions(): ReadingSession[] {
  if (cachedSessions === null) {
    cachedSessions = readingLogStore.get('sessions', [])
  }
  return cachedSessions
}

function sessionTimestampMs(session: ReadingSession): number {
  const ended = Date.parse(session.endedAt)
  if (Number.isFinite(ended)) {
    return ended
  }
  const started = Date.parse(session.startedAt)
  return Number.isFinite(started) ? started : 0
}

export function getReadingSessions(
  options?: ReadingSessionsQueryOptions
): ReadingSession[] {
  const all = readAllReadingSessions()
  if (
    !options ||
    (options.since === undefined && options.limit === undefined)
  ) {
    return all.slice()
  }

  let result = all
  if (typeof options.since === 'number' && Number.isFinite(options.since)) {
    const sinceMs = options.since
    result = result.filter((session) => sessionTimestampMs(session) >= sinceMs)
  }

  if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
    const limit = Math.max(0, Math.floor(options.limit))
    if (limit === 0) {
      return []
    }
    if (result.length > limit) {
      return [...result]
        .sort((a, b) => sessionTimestampMs(a) - sessionTimestampMs(b))
        .slice(-limit)
    }
  }

  return result === all ? all.slice() : result
}

export function getReadingSummary(): ReadingSummary {
  return computeReadingSummary(readAllReadingSessions())
}

export function recordReadingSession(input: {
  appName: string
  runner: Runner
  title: string
  startedAt: Date
  endedAt: Date
  durationMinutes?: number
  vndbId?: string
}): ReadingSession | null {
  const durationMinutes =
    typeof input.durationMinutes === 'number' &&
    Number.isFinite(input.durationMinutes)
      ? Math.round(input.durationMinutes)
      : Math.round(
          (input.endedAt.getTime() - input.startedAt.getTime()) / 60_000
        )
  if (durationMinutes < 1) {
    return null
  }

  const vndbId =
    input.vndbId ??
    getVndbGameMatch(input.appName, input.runner)?.vndbId ??
    undefined

  const session: ReadingSession = {
    id: randomUUID(),
    appName: input.appName,
    runner: input.runner,
    title: input.title,
    ...(vndbId ? { vndbId } : {}),
    startedAt: input.startedAt.toISOString(),
    endedAt: input.endedAt.toISOString(),
    durationMinutes,
    localDate: formatLocalDateKey(input.endedAt)
  }

  const sessions = [...readAllReadingSessions(), session]
  readingLogStore.set('sessions', sessions)
  cachedSessions = null
  return session
}

export function deleteReadingSession(sessionId: string): boolean {
  const current = readAllReadingSessions()
  const filtered = current.filter((session) => session.id !== sessionId)
  if (filtered.length === current.length) {
    return false
  }
  readingLogStore.set('sessions', filtered)
  cachedSessions = null
  return true
}

export function importMergedReadingSessions(
  incoming: ReadingSession[]
): ReadingSession[] {
  const current = readAllReadingSessions()
  const merged = mergeReadingSessions(current, incoming)
  // Every live metadata pull lands here, usually with nothing new.
  if (JSON.stringify(merged) === JSON.stringify(current)) return merged
  readingLogStore.set('sessions', merged)
  cachedSessions = null
  sendFrontendMessage('readingSessionsChanged')
  return merged
}
