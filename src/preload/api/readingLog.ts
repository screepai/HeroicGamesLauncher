import { makeHandlerInvoker } from '../ipc'

export const readingLog = {
  getSummary: makeHandlerInvoker('readingLog.getSummary'),
  getSessions: makeHandlerInvoker('readingLog.getSessions'),
  addManualSession: makeHandlerInvoker('readingLog.addManualSession'),
  deleteSession: makeHandlerInvoker('readingLog.deleteSession')
}
