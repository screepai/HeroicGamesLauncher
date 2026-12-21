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
  removeLocalCache: makeHandlerInvoker('shorekeeper.removeLocalCache'),
  detectSaveFolder: makeHandlerInvoker('shorekeeper.detectSaveFolder'),
  syncSaves: makeHandlerInvoker('shorekeeper.syncSaves'),
  refreshReviewedFolders: makeHandlerInvoker('shorekeeper.refreshReviewedFolders'),
  finishFolderReview: makeHandlerInvoker('shorekeeper.finishFolderReview'),
  uploadArchive: makeHandlerInvoker('shorekeeper.uploadArchive'),
  extractOnServer: makeHandlerInvoker('shorekeeper.extractOnServer'),
  pushLocalGame: makeHandlerInvoker('shorekeeper.pushLocalGame'),
  openSaveBackupsFolder: makeHandlerInvoker('shorekeeper.openSaveBackupsFolder'),
  listBackups: makeHandlerInvoker('shorekeeper.listBackups'),
  uploadBackup: makeHandlerInvoker('shorekeeper.uploadBackup'),
  downloadBackup: makeHandlerInvoker('shorekeeper.downloadBackup'),
  deleteBackup: makeHandlerInvoker('shorekeeper.deleteBackup'),
  getGameStatus: makeHandlerInvoker('shorekeeper.getGameStatus'),
  getOffloadCandidates: makeHandlerInvoker('shorekeeper.getOffloadCandidates'),
  getSaveFolderInfo: makeHandlerInvoker('shorekeeper.getSaveFolderInfo'),
  getPhoneLink: makeHandlerInvoker('shorekeeper.getPhoneLink'),
  offloadGame: makeHandlerInvoker('shorekeeper.offloadGame'),
  onOffloadProgress: frontendListenerSlot('shorekeeper.offloadProgress'),
  getVndbListAvailability: makeHandlerInvoker('shorekeeper.getVndbListAvailability'),
  onTransferProgress: frontendListenerSlot('shorekeeperTransferProgress')
}
