import { GameInfo, Runner } from 'common/types'
import { create } from 'zustand'
import { confirmStoreStatus } from './StoreStatusWarning'

interface InstallGameModalState {
  isOpen: boolean
  appName?: string
  runner?: Runner
  gameInfo: GameInfo | null
  action?: 'install' | 'import'
  sideloadTitle?: string
  sideloadDefaultPath?: string
}

export const useInstallGameModal = create<InstallGameModalState>()(() => ({
  isOpen: false,
  gameInfo: null,
  action: 'install'
}))

interface OpenInstallGameModalParams {
  appName: string
  runner: Runner
  gameInfo: GameInfo | null
  action?: 'install' | 'import'
  sideloadTitle?: string
  sideloadDefaultPath?: string
}
export const openInstallGameModal = async ({
  appName,
  runner,
  gameInfo,
  action = 'install',
  sideloadTitle,
  sideloadDefaultPath
}: OpenInstallGameModalParams) => {
  // Imports skip the abandoned warning
  if (action === 'install' && !(await confirmStoreStatus(gameInfo))) return
  useInstallGameModal.setState({
    isOpen: true,
    appName,
    runner,
    gameInfo,
    action,
    sideloadTitle,
    sideloadDefaultPath
  })
}

export const closeInstallGameModal = () => {
  useInstallGameModal.setState({
    isOpen: false,
    sideloadTitle: undefined,
    sideloadDefaultPath: undefined
  })
}
