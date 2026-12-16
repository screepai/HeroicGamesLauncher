import { frontendListenerSlot, makeHandlerInvoker } from '../ipc'

export const screenshots = {
  list: makeHandlerInvoker('screenshots.list'),
  readDataUrl: makeHandlerInvoker('screenshots.readDataUrl'),
  capture: makeHandlerInvoker('screenshots.capture'),
  saveEdited: makeHandlerInvoker('screenshots.saveEdited'),
  copyToClipboard: makeHandlerInvoker('screenshots.copyToClipboard'),
  delete: makeHandlerInvoker('screenshots.delete'),
  openFolder: makeHandlerInvoker('screenshots.openFolder'),
  onCaptured: frontendListenerSlot('screenshotCaptured')
}
