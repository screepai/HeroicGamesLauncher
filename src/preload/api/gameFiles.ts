import { frontendListenerSlot, makeHandlerInvoker } from '../ipc'

export const gameFiles = {
  sources: makeHandlerInvoker('gameFiles.sources'),
  applyToLocal: makeHandlerInvoker('gameFiles.applyToLocal'),
  list: makeHandlerInvoker('gameFiles.list'),
  copyIn: makeHandlerInvoker('gameFiles.copyIn'),
  move: makeHandlerInvoker('gameFiles.move'),
  rename: makeHandlerInvoker('gameFiles.rename'),
  createFolder: makeHandlerInvoker('gameFiles.createFolder'),
  undo: makeHandlerInvoker('gameFiles.undo'),
  history: makeHandlerInvoker('gameFiles.history'),
  openInFileManager: makeHandlerInvoker('gameFiles.openInFileManager'),
  onProgress: frontendListenerSlot('gameFiles.progress')
}
