import { addHandler } from 'backend/ipc'
import {
  deleteReadingSession,
  getReadingSessions,
  getReadingSummary,
  recordReadingSession
} from './index'
import {
  getActiveSessionState,
  setSessionPaused,
  toggleSessionPaused
} from './sessionTracker'

addHandler('readingLog.getSummary', () => getReadingSummary())

addHandler('readingLog.getSessions', (_event, options) =>
  getReadingSessions(options)
)

addHandler('readingLog.addManualSession', (_event, args) => {
  const endedAt = args.endedAt ? new Date(args.endedAt) : new Date()
  const startedAt = new Date(
    endedAt.getTime() - Math.max(1, Math.round(args.durationMinutes)) * 60_000
  )
  const session = recordReadingSession({
    appName: args.appName,
    runner: args.runner,
    title: args.title,
    vndbId: args.vndbId,
    startedAt,
    endedAt
  })
  void import('backend/shorekeeper/sync')
    .then(({ scheduleShorekeeperMetadataSync }) =>
      scheduleShorekeeperMetadataSync()
    )
    .catch(() => undefined)
  return session
})

addHandler('readingLog.deleteSession', (_event, sessionId) =>
  deleteReadingSession(sessionId)
)

addHandler('readingLog.getActiveSession', () => getActiveSessionState())

addHandler('readingLog.togglePause', () => toggleSessionPaused())

addHandler('readingLog.setPaused', (_event, paused) =>
  setSessionPaused(Boolean(paused), 'manual')
)
