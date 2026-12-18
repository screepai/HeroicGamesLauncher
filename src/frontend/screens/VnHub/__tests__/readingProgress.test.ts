import type { ReadingGameSummary } from 'common/types/readingLog'
import type { VndbGameMatch } from 'common/types/vndb'
import {
  buildReadingProgressRows,
  capRows,
  PROGRESS_VISIBLE_CAP
} from '../readingProgress'

const NOW = new Date('2026-12-18T12:00:00Z').getTime()
const day = 86_400_000

function session(
  name: string,
  minutes: number,
  ago: number
): ReadingGameSummary {
  return {
    key: `sideload:${name}`,
    appName: name,
    runner: 'sideload',
    title: name,
    totalMinutes: minutes,
    sessions: 1,
    lastReadAt: new Date(NOW - ago).toISOString()
  }
}
function match(name: string, vndbId: string, length = 1200): VndbGameMatch {
  return {
    appName: name,
    runner: 'sideload',
    title: name,
    vndbId,
    vndbTitle: `${name} VN`,
    lengthMinutes: length,
    syncedAt: ''
  }
}
const noPlaytime = () => undefined

describe('buildReadingProgressRows', () => {
  it('uses the larger of log minutes and Heroic playtime', () => {
    const rows = buildReadingProgressRows(
      [session('a', 29, day)],
      { 'sideload:a': match('a', 'v1') },
      [],
      () => ({ totalPlayed: 500 }),
      NOW
    )
    expect(rows[0].playedMinutes).toBe(500)
    const low = buildReadingProgressRows(
      [session('a', 29, day)],
      {},
      [],
      () => ({ totalPlayed: 10 }),
      NOW
    )
    expect(low[0].playedMinutes).toBe(29)
  })

  it('includes matched games with old playtime but no sessions', () => {
    const rows = buildReadingProgressRows(
      [],
      {
        'sideload:old': match('old', 'v2'),
        'sideload:unplayed': match('unplayed', 'v3')
      },
      [],
      (n) => (n === 'old' ? { totalPlayed: 90 } : undefined),
      NOW
    )
    expect(rows.map((r) => r.key)).toEqual(['sideload:old'])
  })

  it('flags VNDB finished entries by label or date', () => {
    const rows = buildReadingProgressRows(
      [session('a', 10, day), session('b', 10, day)],
      { 'sideload:a': match('a', 'v1'), 'sideload:b': match('b', 'v2') },
      [
        { id: 'v1', title: 'a', labelIds: [2] },
        { id: 'v2', title: 'b', labelIds: [], finished: '2024-05-01' }
      ],
      noPlaytime,
      NOW
    )
    expect(rows.every((r) => r.finished)).toBe(true)
    expect(rows.find((r) => r.key === 'sideload:b')?.finishedDate).toBe(
      '2024-05-01'
    )
  })

  it('orders current, then recent, then finished last', () => {
    const rows = buildReadingProgressRows(
      [
        session('fin', 10, 1 * day),
        session('stale', 10, 60 * day),
        session('older', 10, 90 * day),
        session('cur', 10, 2 * day)
      ],
      {
        'sideload:fin': match('fin', 'v1'),
        'sideload:older': match('older', 'v4')
      },
      [{ id: 'v1', title: 'fin', labelIds: [2] }],
      noPlaytime,
      NOW
    )
    expect(rows.map((r) => r.key)).toEqual([
      'sideload:cur',
      'sideload:stale',
      'sideload:older',
      'sideload:fin'
    ])
  })

  it('treats VNDB Playing label as current', () => {
    const rows = buildReadingProgressRows(
      [session('a', 10, 60 * day), session('b', 10, 30 * day)],
      { 'sideload:a': match('a', 'v1') },
      [{ id: 'v1', title: 'a', labelIds: [1] }],
      noPlaytime,
      NOW
    )
    expect(rows[0].key).toBe('sideload:a')
  })
})

describe('capRows', () => {
  const rows = Array.from({ length: 20 }, (_, i) => i)
  it('caps unless showing all', () => {
    expect(capRows(rows, false)).toHaveLength(PROGRESS_VISIBLE_CAP)
    expect(capRows(rows, true)).toHaveLength(20)
  })
})
