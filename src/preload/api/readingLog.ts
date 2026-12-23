import { frontendListenerSlot, makeHandlerInvoker } from '../ipc'

export const readingLog = {
  getSummary: makeHandlerInvoker('readingLog.getSummary'),
  getSessions: makeHandlerInvoker('readingLog.getSessions'),
  addManualSession: makeHandlerInvoker('readingLog.addManualSession'),
  deleteSession: makeHandlerInvoker('readingLog.deleteSession'),
  getActiveSession: makeHandlerInvoker('readingLog.getActiveSession'),
  togglePause: makeHandlerInvoker('readingLog.togglePause'),
  setPaused: makeHandlerInvoker('readingLog.setPaused'),
  onActiveSessionChanged: frontendListenerSlot('activeReadingSessionChanged'),
  onSessionsChanged: frontendListenerSlot('readingSessionsChanged')
}
