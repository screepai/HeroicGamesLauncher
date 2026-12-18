import {
  describeSaveSource,
  formatRelativeTime,
  middleEllipsis
} from '../shorekeeperStatusFormat'

const NOW = Date.parse('2026-12-18T12:00:00Z')

describe('formatRelativeTime', () => {
  it('formats minutes and hours in the past', () => {
    expect(formatRelativeTime('2026-12-18T11:55:00Z', 'en', NOW)).toMatch(
      /5 min/
    )
    expect(formatRelativeTime('2026-12-18T10:00:00Z', 'en', NOW)).toMatch(
      /2 hr/
    )
  })

  it('follows the locale', () => {
    expect(formatRelativeTime('2026-12-18T10:00:00Z', 'ja', NOW)).toMatch(
      /2\s?時間前/
    )
  })

  it('returns null for missing or invalid dates', () => {
    expect(formatRelativeTime(undefined, 'en', NOW)).toBeNull()
    expect(formatRelativeTime('not a date', 'en', NOW)).toBeNull()
  })
})

describe('middleEllipsis', () => {
  it('leaves short paths alone', () => {
    expect(middleEllipsis('C:\\Saves\\Game', 44)).toBe('C:\\Saves\\Game')
  })

  it('keeps both ends of a long path within the limit', () => {
    const path =
      'C:\\Users\\someone\\AppData\\LocalLow\\Some Studio\\A Very Long Game Title\\save'
    const short = middleEllipsis(path, 40)
    expect(short).toHaveLength(40)
    expect(short.startsWith('C:\\Users')).toBe(true)
    expect(short.endsWith('\\save')).toBe(true)
    expect(short).toContain('…')
  })
})

describe('describeSaveSource', () => {
  const t = (
    _key: string,
    fallback: string,
    options?: Record<string, unknown>
  ) =>
    fallback.replace(/{{(\w+)}}/g, (_m, name: string) =>
      String(options?.[name] as string)
    )

  it('names every source', () => {
    expect(describeSaveSource('user', null, t).label).toBe('Set by you')
    expect(describeSaveSource('confirmed', null, t).label).toBe(
      'Confirmed after play'
    )
    expect(describeSaveSource('engine-exact', 'Ren’Py', t).label).toBe(
      'Ren’Py save rule'
    )
    expect(describeSaveSource('engine', 'KiriKiri', t).label).toBe(
      'Usual KiriKiri folder'
    )
    expect(describeSaveSource('generic', null, t).label).toBe(
      'Common save folder'
    )
    expect(describeSaveSource('profile-scan', null, t).label).toBe(
      'Found in AppData'
    )
  })

  it('falls back to a generic engine word', () => {
    expect(describeSaveSource('engine', null, t).label).toBe(
      'Usual Engine folder'
    )
  })
})
