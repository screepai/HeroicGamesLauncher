import { frontendListenerSlot, makeHandlerInvoker } from '../ipc'

export const shorekeeper = {
  hasToken: makeHandlerInvoker('shorekeeper.hasToken'),
  setToken: makeHandlerInvoker('shorekeeper.setToken'),
  testConnection: makeHandlerInvoker('shorekeeper.testConnection'),
  syncAll: makeHandlerInvoker('shorekeeper.syncAll'),
  installLocal: makeHandlerInvoker('shorekeeper.installLocal'),
  useNasDirect: makeHandlerInvoker('shorekeeper.useNasDirect'),
  detectSaveFolder: makeHandlerInvoker('shorekeeper.detectSaveFolder'),
  syncSaves: makeHandlerInvoker('shorekeeper.syncSaves'),
  uploadArchive: makeHandlerInvoker('shorekeeper.uploadArchive'),
  extractOnServer: makeHandlerInvoker('shorekeeper.extractOnServer'),
  pushLocalGame: makeHandlerInvoker('shorekeeper.pushLocalGame'),
  onTransferProgress: frontendListenerSlot('shorekeeperTransferProgress')
}
