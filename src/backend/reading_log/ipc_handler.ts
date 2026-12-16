import { addHandler } from 'backend/ipc'
import {
  deleteReadingSession,
  getReadingSessions,
  getReadingSummary,
  recordReadingSession
} from './index'

addHandler('readingLog.getSummary', () => getReadingSummary())

addHandler('readingLog.getSessions', () => getReadingSessions())

addHandler('readingLog.addManualSession', (_event, args) => {
  const endedAt = args.endedAt ? new Date(args.endedAt) : new Date()
  const startedAt = new Date(
    endedAt.getTime() - Math.max(1, Math.round(args.durationMinutes)) * 60_000
  )
  return recordReadingSession({
    appName: args.appName,
    runner: args.runner,
    title: args.title,
    vndbId: args.vndbId,
    startedAt,
    endedAt
  })
})

addHandler('readingLog.deleteSession', (_event, sessionId) =>
  deleteReadingSession(sessionId)
)
