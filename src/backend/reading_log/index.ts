import { randomUUID } from 'node:crypto'
import type { Runner } from 'common/types'
import type { ReadingSession, ReadingSummary } from 'common/types/readingLog'
import {
  computeReadingSummary,
  formatLocalDateKey,
  mergeReadingSessions
} from 'common/readingStats'
import { getVndbGameMatch } from 'backend/vndb'
import { readingLogStore } from './electronStore'

export function getReadingSessions(): ReadingSession[] {
  return readingLogStore.get('sessions', [])
}

export function getReadingSummary(): ReadingSummary {
  return computeReadingSummary(getReadingSessions())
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

  const sessions = [...getReadingSessions(), session]
  readingLogStore.set('sessions', sessions)
  return session
}

export function deleteReadingSession(sessionId: string): boolean {
  const current = getReadingSessions()
  const filtered = current.filter((session) => session.id !== sessionId)
  if (filtered.length === current.length) {
    return false
  }
  readingLogStore.set('sessions', filtered)
  return true
}

export function importMergedReadingSessions(
  incoming: ReadingSession[]
): ReadingSession[] {
  const merged = mergeReadingSessions(getReadingSessions(), incoming)
  readingLogStore.set('sessions', merged)
  return merged
}
