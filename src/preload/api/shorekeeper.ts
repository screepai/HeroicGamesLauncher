import { webUtils } from 'electron'
import { frontendListenerSlot, makeHandlerInvoker } from '../ipc'

export const shorekeeper = {
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  cancelTransfer: makeHandlerInvoker('shorekeeper.cancelTransfer'),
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
  openSaveBackupsFolder: makeHandlerInvoker('shorekeeper.openSaveBackupsFolder'),
  onTransferProgress: frontendListenerSlot('shorekeeperTransferProgress')
}
