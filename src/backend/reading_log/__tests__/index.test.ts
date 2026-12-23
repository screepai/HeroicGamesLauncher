import type { ReadingSession } from 'common/types/readingLog'

let backingSessions: ReadingSession[] = []
const mockStoreGet = jest.fn((_key: string, fallback: ReadingSession[] = []) =>
  backingSessions.length ? [...backingSessions] : fallback
)
const mockStoreSet = jest.fn((_key: string, value: ReadingSession[]) => {
  backingSessions = [...value]
})

jest.mock('../electronStore', () => ({
  readingLogStore: {
    get: (...args: [string, ReadingSession[]]) => mockStoreGet(...args),
    set: (...args: [string, ReadingSession[]]) => mockStoreSet(...args)
  }
}))

const mockSendFrontendMessage = jest.fn()
jest.mock('backend/ipc', () => ({
  sendFrontendMessage: (...args: unknown[]) => {
    mockSendFrontendMessage(...args)
  }
}))

jest.mock('backend/vndb', () => ({
  getVndbGameMatch: jest.fn(() => null)
}))

import {
  deleteReadingSession,
  getReadingSessions,
  getReadingSummary,
  importMergedReadingSessions,
  invalidateReadingSessionsCache,
  recordReadingSession
} from '../index'

function makeSession(
  id: string,
  endedIso: string,
  durationMinutes = 30
): ReadingSession {
  const endedMs = Date.parse(endedIso)
  const startedIso = new Date(endedMs - durationMinutes * 60_000).toISOString()
  return {
    id,
    appName: 'vn-app',
    runner: 'sideload',
    title: 'Sample VN',
    startedAt: startedIso,
    endedAt: endedIso,
    durationMinutes,
    localDate: endedIso.slice(0, 10)
  }
}

describe('backend/reading_log/index', () => {
  beforeEach(() => {
    backingSessions = [
      makeSession('s1', '2026-01-01T12:00:00.000Z', 20),
      makeSession('s2', '2026-01-10T12:00:00.000Z', 40),
      makeSession('s3', '2026-02-01T12:00:00.000Z', 60)
    ]
    invalidateReadingSessionsCache()
    jest.clearAllMocks()
    mockStoreGet.mockImplementation(
      (_key: string, fallback: ReadingSession[] = []) =>
        backingSessions.length ? [...backingSessions] : fallback
    )
    mockStoreSet.mockImplementation((_key: string, value: ReadingSession[]) => {
      backingSessions = [...value]
    })
  })

  it('memoizes readingLogStore reads across repeated getReadingSessions and getReadingSummary calls', () => {
    const first = getReadingSessions()
    const second = getReadingSessions()
    const summary = getReadingSummary()

    expect(first).toHaveLength(3)
    expect(second).toEqual(first)
    expect(summary.totalMinutes).toBe(120)
    expect(mockStoreGet).toHaveBeenCalledTimes(1)

    // Mutating returned array does not corrupt the memo
    first.pop()
    expect(getReadingSessions()).toHaveLength(3)
  })

  it('invalidates the in-memory memo on record, delete, and import writes', () => {
    expect(getReadingSessions()).toHaveLength(3)
    expect(mockStoreGet).toHaveBeenCalledTimes(1)

    const recorded = recordReadingSession({
      appName: 'vn-app',
      runner: 'sideload',
      title: 'Sample VN',
      startedAt: new Date('2026-02-02T11:00:00.000Z'),
      endedAt: new Date('2026-02-02T12:00:00.000Z')
    })
    expect(recorded).not.toBeNull()
    expect(getReadingSessions()).toHaveLength(4)
    expect(mockStoreGet).toHaveBeenCalledTimes(2)

    expect(deleteReadingSession(recorded!.id)).toBe(true)
    expect(getReadingSessions()).toHaveLength(3)
    expect(mockStoreGet).toHaveBeenCalledTimes(3)

    importMergedReadingSessions([
      makeSession('s4', '2026-02-05T12:00:00.000Z', 25)
    ])
    expect(getReadingSessions()).toHaveLength(4)
    expect(mockStoreGet).toHaveBeenCalledTimes(4)
  })

  it('announces synced sessions only when they change the log', () => {
    importMergedReadingSessions([
      makeSession('s1', '2026-01-01T12:00:00.000Z', 20)
    ])
    expect(mockSendFrontendMessage).not.toHaveBeenCalled()

    importMergedReadingSessions([makeSession('s4', '2026-02-05T12:00:00.000Z')])
    expect(mockSendFrontendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendFrontendMessage).toHaveBeenCalledWith(
      'readingSessionsChanged'
    )
  })

  it('filters by optional { since, limit } while keeping no-arg calls backward compatible', () => {
    const jan10 = Date.parse('2026-01-10T12:00:00.000Z')

    expect(getReadingSessions({ since: jan10 }).map((s) => s.id)).toEqual([
      's2',
      's3'
    ])

    expect(getReadingSessions({ limit: 2 }).map((s) => s.id)).toEqual([
      's2',
      's3'
    ])

    expect(
      getReadingSessions({ since: jan10, limit: 1 }).map((s) => s.id)
    ).toEqual(['s3'])

    expect(getReadingSessions({ limit: 0 })).toEqual([])

    // Backdated session appended out of order still yields true most-recent N on limit
    backingSessions.push(makeSession('s-old', '2025-12-01T12:00:00.000Z', 15))
    invalidateReadingSessionsCache()
    expect(getReadingSessions({ limit: 2 }).map((s) => s.id)).toEqual([
      's2',
      's3'
    ])
  })
})
