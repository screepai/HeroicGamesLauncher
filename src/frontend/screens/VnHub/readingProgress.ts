import type {
  ReadingGameSummary,
  VndbUserListEntryItem
} from 'common/types/readingLog'
import type { VndbGameMatch } from 'common/types/vndb'

export const PROGRESS_VISIBLE_CAP = 12
const CURRENT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000
const LABEL_PLAYING = 1

export interface PlaytimeInfo {
  totalPlayed?: number
  lastPlayed?: string
}

export interface ReadingProgressRow {
  key: string
  title: string
  playedMinutes: number
  lengthMinutes: number | null
  finished: boolean
  finishedDate: string | null
  current: boolean
  lastActivity: number
}

function toTime(value: string | undefined | null): number {
  if (!value) return 0
  const time = new Date(value).getTime()
  return Number.isNaN(time) ? 0 : time
}

/**
 * Merge reading-log sessions with Heroic's full playtime and the owner's VNDB
 * list into the rows shown in the Reading progress panel.
 */
export function buildReadingProgressRows(
  byGame: ReadingGameSummary[],
  matches: Record<string, VndbGameMatch>,
  listEntries: VndbUserListEntryItem[],
  getPlaytime: (appName: string) => PlaytimeInfo | undefined,
  now: number = Date.now()
): ReadingProgressRow[] {
  const listByVndbId = new Map(listEntries.map((entry) => [entry.id, entry]))
  const sessionsByKey = new Map(byGame.map((entry) => [entry.key, entry]))
  const keys = new Set<string>(sessionsByKey.keys())
  for (const [key, match] of Object.entries(matches)) {
    if (match?.vndbId) keys.add(key)
  }

  const rows: ReadingProgressRow[] = []
  for (const key of keys) {
    const session = sessionsByKey.get(key)
    const match = matches[key]
    const appName = session?.appName ?? match?.appName
    if (!appName) continue
    const playtime = getPlaytime(appName)
    const playedMinutes = Math.max(
      session?.totalMinutes ?? 0,
      playtime?.totalPlayed ?? 0
    )
    const listEntry = match?.vndbId ? listByVndbId.get(match.vndbId) : undefined
    const finished = !!listEntry?.finished || !!listEntry?.labelIds.includes(2)
    if (!session && playedMinutes <= 0 && !finished) continue

    const lastActivity = Math.max(
      toTime(session?.lastReadAt),
      toTime(playtime?.lastPlayed)
    )
    const current =
      !!listEntry?.labelIds.includes(LABEL_PLAYING) ||
      (!!session && now - toTime(session.lastReadAt) <= CURRENT_WINDOW_MS)

    rows.push({
      key,
      title: match?.vndbTitle || session?.title || match?.title || appName,
      playedMinutes,
      lengthMinutes: match?.lengthMinutes ?? null,
      finished,
      finishedDate: listEntry?.finished ?? null,
      current: current && !finished,
      lastActivity
    })
  }

  return rows.sort((a, b) => {
    if (a.finished !== b.finished) return a.finished ? 1 : -1
    if (a.current !== b.current) return a.current ? -1 : 1
    return b.lastActivity - a.lastActivity
  })
}

export function capRows<T>(rows: T[], showAll: boolean): T[] {
  return showAll ? rows : rows.slice(0, PROGRESS_VISIBLE_CAP)
}
