import type {
  ReadingGameSummary,
  ReadingSession,
  ReadingSummary
} from './types/readingLog'

export function formatLocalDateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function parseDateKeyToUtcDay(dateKey: string): number {
  const [year, month, day] = dateKey.split('-').map(Number)
  return Math.floor(Date.UTC(year, (month || 1) - 1, day || 1) / 86_400_000)
}

export function computeVndbProgress(
  playedMinutes: number,
  lengthMinutes: number | null | undefined
): { percent: number; remainingMinutes: number } | null {
  if (!lengthMinutes || lengthMinutes <= 0) {
    return null
  }
  const safePlayed = Math.max(0, playedMinutes)
  const percent = Math.min(100, Math.round((safePlayed / lengthMinutes) * 100))
  const remainingMinutes = Math.max(0, Math.round(lengthMinutes - safePlayed))
  return { percent, remainingMinutes }
}

export function computeReadingSummary(
  sessions: ReadingSession[],
  todayDateKey: string = formatLocalDateKey(new Date())
): ReadingSummary {
  const dailyMinutes: Record<string, number> = {}
  const byGameMap = new Map<string, ReadingGameSummary>()
  let totalMinutes = 0

  for (const session of sessions) {
    const mins = Math.max(0, Math.round(session.durationMinutes))
    if (mins <= 0) {
      continue
    }
    totalMinutes += mins
    dailyMinutes[session.localDate] =
      (dailyMinutes[session.localDate] ?? 0) + mins

    const key = `${session.runner}:${session.appName}`
    const existing = byGameMap.get(key)
    if (existing) {
      existing.totalMinutes += mins
      existing.sessions += 1
      if (session.endedAt > existing.lastReadAt) {
        existing.lastReadAt = session.endedAt
        existing.title = session.title
      }
      if (!existing.vndbId && session.vndbId) {
        existing.vndbId = session.vndbId
      }
    } else {
      byGameMap.set(key, {
        key,
        appName: session.appName,
        runner: session.runner,
        title: session.title,
        vndbId: session.vndbId,
        totalMinutes: mins,
        sessions: 1,
        lastReadAt: session.endedAt
      })
    }
  }

  const activeDayNumbers = Object.keys(dailyMinutes)
    .map(parseDateKeyToUtcDay)
    .sort((a, b) => a - b)

  let longestStreak = 0
  let run = 0
  let prevDay: number | null = null
  for (const day of activeDayNumbers) {
    if (prevDay !== null && day === prevDay + 1) {
      run += 1
    } else {
      run = 1
    }
    if (run > longestStreak) {
      longestStreak = run
    }
    prevDay = day
  }

  const todayDay = parseDateKeyToUtcDay(todayDateKey)
  const activeDaySet = new Set(activeDayNumbers)
  let currentStreak = 0
  // Streak counts from today if read today, else from yesterday so it doesn't
  // reset mid-day before the user has started reading.
  let cursor = activeDaySet.has(todayDay)
    ? todayDay
    : activeDaySet.has(todayDay - 1)
      ? todayDay - 1
      : null

  while (cursor !== null && activeDaySet.has(cursor)) {
    currentStreak += 1
    cursor -= 1
  }

  const weekStartDay = todayDay - 6
  const monthPrefix = todayDateKey.slice(0, 7)
  let thisWeekMinutes = 0
  let thisMonthMinutes = 0

  for (const [dateKey, mins] of Object.entries(dailyMinutes)) {
    const dayNum = parseDateKeyToUtcDay(dateKey)
    if (dayNum >= weekStartDay && dayNum <= todayDay) {
      thisWeekMinutes += mins
    }
    if (dateKey.startsWith(monthPrefix)) {
      thisMonthMinutes += mins
    }
  }

  const byGame = [...byGameMap.values()].sort((a, b) =>
    b.lastReadAt.localeCompare(a.lastReadAt)
  )

  return {
    totalMinutes,
    totalSessions: sessions.filter((s) => s.durationMinutes > 0).length,
    activeDays: activeDayNumbers.length,
    currentStreak,
    longestStreak,
    thisWeekMinutes,
    thisMonthMinutes,
    dailyMinutes,
    byGame
  }
}

export function mergeReadingSessions(
  localSessions: ReadingSession[],
  remoteSessions: ReadingSession[]
): ReadingSession[] {
  const byId = new Map<string, ReadingSession>()
  for (const session of [...localSessions, ...remoteSessions]) {
    if (!session?.id || typeof session.durationMinutes !== 'number') {
      continue
    }
    const existing = byId.get(session.id)
    if (!existing || session.endedAt > existing.endedAt) {
      byId.set(session.id, session)
    }
  }
  return [...byId.values()].sort((a, b) =>
    a.startedAt.localeCompare(b.startedAt)
  )
}

export type VnWrappedPeriod = 'week' | 'month' | 'year' | 'all'

export interface VnWrappedTopEntry {
  key: string
  appName: string
  runner: ReadingSession['runner']
  title: string
  vndbId?: string
  minutes: number
  percent: number
}

export interface VnWrappedSummary {
  period: VnWrappedPeriod
  periodLabel: string
  totalMinutes: number
  totalSessions: number
  activeDays: number
  uniqueVns: number
  longestStreak: number
  busiestDay: { dateKey: string; minutes: number } | null
  topVns: VnWrappedTopEntry[]
}

export function buildVnWrappedSummary(
  sessions: ReadingSession[],
  period: VnWrappedPeriod,
  todayDateKey: string = formatLocalDateKey(new Date())
): VnWrappedSummary {
  const todayDay = parseDateKeyToUtcDay(todayDateKey)
  const monthPrefix = todayDateKey.slice(0, 7)
  const yearPrefix = todayDateKey.slice(0, 4)

  const filtered = sessions.filter((session) => {
    if (session.durationMinutes <= 0) return false
    if (period === 'all') return true
    if (period === 'year') return session.localDate.startsWith(`${yearPrefix}-`)
    if (period === 'month') return session.localDate.startsWith(monthPrefix)
    const dayNum = parseDateKeyToUtcDay(session.localDate)
    return dayNum >= todayDay - 6 && dayNum <= todayDay
  })

  const summary = computeReadingSummary(filtered, todayDateKey)

  let busiestDay: { dateKey: string; minutes: number } | null = null
  for (const [dateKey, minutes] of Object.entries(summary.dailyMinutes)) {
    if (!busiestDay || minutes > busiestDay.minutes) {
      busiestDay = { dateKey, minutes }
    }
  }

  const topVns: VnWrappedTopEntry[] = [...summary.byGame]
    .sort((a, b) => b.totalMinutes - a.totalMinutes)
    .slice(0, 5)
    .map((game) => ({
      key: game.key,
      appName: game.appName,
      runner: game.runner,
      title: game.title,
      vndbId: game.vndbId,
      minutes: game.totalMinutes,
      percent:
        summary.totalMinutes > 0
          ? Math.round((game.totalMinutes / summary.totalMinutes) * 100)
          : 0
    }))

  const [yr, mo] = todayDateKey.split('-').map(Number)
  const monthLabel = new Date(yr, (mo || 1) - 1, 1).toLocaleDateString(
    'en-US',
    { month: 'long', year: 'numeric' }
  )
  const periodLabel =
    period === 'week'
      ? 'Last 7 Days'
      : period === 'month'
        ? monthLabel
        : period === 'year'
          ? `${yearPrefix} Wrapped`
          : 'All-Time Recap'

  return {
    period,
    periodLabel,
    totalMinutes: summary.totalMinutes,
    totalSessions: summary.totalSessions,
    activeDays: summary.activeDays,
    uniqueVns: summary.byGame.length,
    longestStreak: summary.longestStreak,
    busiestDay,
    topVns
  }
}
