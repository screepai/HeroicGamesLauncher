import {
  buildVnWrappedActivity,
  buildVnWrappedSummary,
  computeReadingSummary,
  computeVndbProgress,
  mergeReadingSessions
} from '../readingStats'
import type { ReadingSession } from '../types/readingLog'

function makeSession(overrides: Partial<ReadingSession>): ReadingSession {
  return {
    id: overrides.id ?? 's1',
    appName: overrides.appName ?? 'vn1',
    runner: overrides.runner ?? 'sideload',
    title: overrides.title ?? 'White Album 2',
    startedAt: overrides.startedAt ?? '2026-12-15T10:00:00.000Z',
    endedAt: overrides.endedAt ?? '2026-12-15T11:00:00.000Z',
    durationMinutes: overrides.durationMinutes ?? 60,
    localDate: overrides.localDate ?? '2026-12-15'
  }
}

describe('common/readingStats', () => {
  it('computes current streak, longest streak, and totals accurately', () => {
    const sessions: ReadingSession[] = [
      makeSession({ id: '1', localDate: '2026-12-01', durationMinutes: 30 }),
      makeSession({ id: '2', localDate: '2026-12-02', durationMinutes: 45 }),
      makeSession({ id: '3', localDate: '2026-12-03', durationMinutes: 60 }),
      makeSession({ id: '4', localDate: '2026-12-04', durationMinutes: 20 }),
      makeSession({ id: '5', localDate: '2026-12-14', durationMinutes: 50 }),
      makeSession({ id: '6', localDate: '2026-12-15', durationMinutes: 90 })
    ]

    // Today is 2026-12-16: reading yesterday keeps the 2-day current streak alive
    const summary = computeReadingSummary(sessions, '2026-12-16')

    expect(summary.totalMinutes).toBe(295)
    expect(summary.activeDays).toBe(6)
    expect(summary.longestStreak).toBe(4)
    expect(summary.currentStreak).toBe(2)
    expect(summary.thisWeekMinutes).toBe(140)
    expect(summary.thisMonthMinutes).toBe(295)
    expect(summary.byGame).toHaveLength(1)
    expect(summary.byGame[0].totalMinutes).toBe(295)
  })

  it('computes VNDB reading progress percentage and remaining minutes', () => {
    expect(computeVndbProgress(600, 1200)).toEqual({
      percent: 50,
      remainingMinutes: 600
    })
    expect(computeVndbProgress(1500, 1200)).toEqual({
      percent: 100,
      remainingMinutes: 0
    })
    expect(computeVndbProgress(100, null)).toBeNull()
  })

  it('merges local and remote reading sessions without duplicating IDs', () => {
    const s1 = makeSession({ id: 'a', durationMinutes: 30 })
    const s2 = makeSession({ id: 'b', durationMinutes: 45 })
    const merged = mergeReadingSessions([s1], [s1, s2])
    expect(merged.map((s) => s.id)).toEqual(['a', 'b'])
  })

  it('builds VN Wrapped recaps scoped by period with ranked top VNs and peak day', () => {
    const sessions: ReadingSession[] = [
      makeSession({
        id: 'old',
        appName: 'clannad',
        title: 'CLANNAD',
        localDate: '2025-11-10',
        durationMinutes: 180
      }),
      makeSession({
        id: 'm1',
        appName: 'wa2',
        title: 'White Album 2',
        localDate: '2026-12-02',
        durationMinutes: 120
      }),
      makeSession({
        id: 'w1',
        appName: 'wa2',
        title: 'White Album 2',
        localDate: '2026-12-15',
        durationMinutes: 90
      }),
      makeSession({
        id: 'w2',
        appName: 'fata',
        title: 'The House in Fata Morgana',
        localDate: '2026-12-16',
        durationMinutes: 60
      })
    ]

    const week = buildVnWrappedSummary(sessions, 'week', '2026-12-16')
    expect(week.totalMinutes).toBe(150)
    expect(week.uniqueVns).toBe(2)
    expect(week.topVns[0]).toMatchObject({
      appName: 'wa2',
      minutes: 90,
      percent: 60
    })
    expect(week.busiestDay).toEqual({ dateKey: '2026-12-15', minutes: 90 })

    const year = buildVnWrappedSummary(sessions, 'year', '2026-12-16')
    expect(year.totalMinutes).toBe(270)
    expect(year.topVns[0].minutes).toBe(210)

    const all = buildVnWrappedSummary(sessions, 'all', '2026-12-16')
    expect(all.totalMinutes).toBe(450)
    expect(all.uniqueVns).toBe(3)
  })
  describe('VN Wrapped activity series', () => {
    const sessions: ReadingSession[] = [
      makeSession({ id: 'a', localDate: '2025-12-20', durationMinutes: 40 }),
      makeSession({ id: 'b', localDate: '2026-01-05', durationMinutes: 30 }),
      makeSession({ id: 'c', localDate: '2026-01-06', durationMinutes: 20 }),
      makeSession({ id: 'd', localDate: '2026-12-02', durationMinutes: 120 }),
      makeSession({ id: 'e', localDate: '2026-12-14', durationMinutes: 50 }),
      makeSession({ id: 'f', localDate: '2026-12-16', durationMinutes: 60 })
    ]

    it('returns the 7 days ending today for the week, flagging today', () => {
      const week = buildVnWrappedSummary(sessions, 'week', '2026-12-16')
      expect(week.activityGranularity).toBe('day')
      expect(week.activity.map((bar) => bar.key)).toEqual([
        '2026-12-10',
        '2026-12-11',
        '2026-12-12',
        '2026-12-13',
        '2026-12-14',
        '2026-12-15',
        '2026-12-16'
      ])
      expect(week.activity.map((bar) => bar.minutes)).toEqual([
        0, 0, 0, 0, 50, 0, 60
      ])
      expect(week.activity.filter((bar) => bar.isCurrent)).toEqual([
        expect.objectContaining({ key: '2026-12-16' })
      ])
    })

    it('crosses month and year boundaries when building the week', () => {
      const bars = buildVnWrappedActivity({}, 'week', '2026-01-03').bars
      expect(bars[0].key).toBe('2025-12-28')
      expect(bars[6].key).toBe('2026-01-03')
    })

    it('returns one bar per day of the current month, including future days', () => {
      const month = buildVnWrappedSummary(sessions, 'month', '2026-12-16')
      expect(month.activity).toHaveLength(31)
      expect(month.activity[0].key).toBe('2026-12-01')
      expect(month.activity[1].minutes).toBe(120)
      expect(month.activity[30].minutes).toBe(0)
      expect(month.activity.findIndex((bar) => bar.isCurrent)).toBe(15)

      const feb = buildVnWrappedActivity({}, 'month', '2026-02-10').bars
      expect(feb).toHaveLength(28)
    })

    it('returns Jan-Dec bars for the year, summing daily minutes per month', () => {
      const year = buildVnWrappedSummary(sessions, 'year', '2026-12-16')
      expect(year.activityGranularity).toBe('month')
      expect(year.activity.map((bar) => bar.key)).toEqual([
        '2026-01',
        '2026-02',
        '2026-03',
        '2026-04',
        '2026-05',
        '2026-06',
        '2026-07',
        '2026-08',
        '2026-09',
        '2026-10',
        '2026-11',
        '2026-12'
      ])
      expect(year.activity[0].minutes).toBe(50)
      expect(year.activity[11].minutes).toBe(230)
      expect(year.activity[11].isCurrent).toBe(true)
    })

    it('returns the trailing 12 months for all-time, ending at the current month', () => {
      const all = buildVnWrappedSummary(sessions, 'all', '2026-03-10')
      expect(all.activity).toHaveLength(12)
      expect(all.activity[0].key).toBe('2025-04')
      expect(all.activity[11].key).toBe('2026-03')
      expect(all.activity[11].isCurrent).toBe(true)

      const lastYear = buildVnWrappedSummary(sessions, 'all', '2026-12-16')
      expect(lastYear.activity[0].key).toBe('2026-01')
      expect(lastYear.activity[0].minutes).toBe(50)
      // Older sessions fall outside the chart but still count in the totals.
      expect(lastYear.totalMinutes).toBe(320)
    })

    it('yields all-zero bars for an empty period', () => {
      const empty = buildVnWrappedSummary([], 'week', '2026-12-16')
      expect(empty.activity).toHaveLength(7)
      expect(empty.activity.every((bar) => bar.minutes === 0)).toBe(true)
    })
  })
})
