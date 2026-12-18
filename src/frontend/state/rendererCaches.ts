import type { ReadingSession } from 'common/types/readingLog'
import type { VndbGameMatch } from 'common/types/vndb'
import { createRemoteCache } from './remoteCache'

// The match table changes rarely and the backend announces every change.
const MATCHES_TTL_MS = 5 * 60_000
// Sessions have no per-write event, only active-session changes, so keep a
// short lifetime as a safety net for writes made by imports or sync.
const SESSIONS_TTL_MS = 30_000

export const vndbMatchesCache = createRemoteCache<
  Record<string, VndbGameMatch>
>({
  fetch: () => window.api.vndb.getAllGameMatches(),
  ttlMs: MATCHES_TTL_MS,
  subscribe: ({ set }) => {
    window.api.vndb.onMatchesChanged((_event, matches) => set(matches))
  }
})

export const readingSessionsCache = createRemoteCache<ReadingSession[]>({
  fetch: () => window.api.readingLog.getSessions(),
  ttlMs: SESSIONS_TTL_MS,
  subscribe: ({ invalidate }) => {
    window.api.readingLog.onActiveSessionChanged(() => invalidate())
  }
})
