const mockEnsureLocaleEmulator = jest.fn()
const mockGameSettings: Record<string, unknown> = {
  jpLocale: true,
  launcherArgs: ''
}
const mockGlobalSettings = {
  localeEmulatorPath: ''
}
const mockGameConfigSetSetting = jest.fn()
const mockPrepareLaunch = jest.fn()
const mockPrepareWineLaunch = jest.fn()
const mockSetupWrappers = jest.fn()
const mockSetupWrapperEnvVars = jest.fn()
const mockSetupEnvVars = jest.fn()
const mockGetKnownFixesEnvVariables = jest.fn()
const mockCallRunner = jest.fn()
const mockRunWineCommand = jest.fn()
const mockLaunchCleanup = jest.fn()
const mockShowDialogBoxModalAuto = jest.fn()
const mockSendGameStatusUpdate = jest.fn()
const mockAccess = jest.fn()
const mockChmod = jest.fn()

jest.mock('backend/localeEmulator/provision', () => ({
  ensureLocaleEmulator: (...args: unknown[]) =>
    mockEnsureLocaleEmulator(...args)
}))

jest.mock('backend/game_config', () => ({
  GameConfig: {
    get: () => ({
      config: mockGameSettings,
      getSettings: () => Promise.resolve(mockGameSettings),
      setSetting: mockGameConfigSetSetting
    })
  }
}))

jest.mock('backend/config', () => ({
  GlobalConfig: {
    get: () => ({
      getSettings: () => mockGlobalSettings
    })
  }
}))

jest.mock('backend/logger', () => ({
  logInfo: jest.fn(),
  logWarning: jest.fn(),
  LogPrefix: { Backend: 'Backend', Sideload: 'Sideload' }
}))

jest.mock('backend/launcher', () => ({
  callRunner: mockCallRunner,
  getKnownFixesEnvVariables: mockGetKnownFixesEnvVariables,
  launchCleanup: mockLaunchCleanup,
  prepareLaunch: mockPrepareLaunch,
  prepareWineLaunch: mockPrepareWineLaunch,
  runWineCommand: mockRunWineCommand,
  setupEnvVars: mockSetupEnvVars,
  setupWrapperEnvVars: mockSetupWrapperEnvVars,
  setupWrappers: mockSetupWrappers
}))

jest.mock('fs/promises', () => ({
  access: mockAccess,
  chmod: mockChmod
}))

jest.mock('backend/dialog/dialog', () => ({
  showDialogBoxModalAuto: mockShowDialogBoxModalAuto
}))

jest.mock('backend/utils/aborthandler/aborthandler', () => ({
  createAbortController: jest.fn(),
  deleteAbortController: jest.fn()
}))

jest.mock('path', () => jest.requireActual<typeof import('path')>('path').win32)
jest.mock('electron')
jest.mock('backend/utils', () => ({
  sendGameStatusUpdate: mockSendGameStatusUpdate,
  getMigratedExecutablePath: jest.fn()
}))

jest.mock('backend/constants/environment', () => ({
  isLinux: false,
  isMac: false,
  isWindows: true
}))

jest.mock('backend/constants/paths', () => ({
  windowIcon: 'icon.png',
  gamesConfigPath: 'C:\\Heroic\\GamesConfig',
  userDataPath: 'C:\\Heroic\\UserData'
}))

jest.mock('graceful-fs', () => ({
  existsSync: jest.fn(() => false),
  readFileSync: jest.fn(),
  readdirSync: jest.fn(() => []),
  constants: { X_OK: 1 }
}))

jest.mock('backend/ipc', () => ({
  sendFrontendMessage: jest.fn()
}))

jest.mock('backend/shortcuts/shortcuts/shortcuts', () => ({
  addShortcuts: jest.fn()
}))

jest.mock('backend/vn_engine/detect', () => ({
  getVnEngineForGame: jest.fn(),
  isJapaneseEngine: jest.fn()
}))

jest.mock('backend/storeManagers/sideload/games', () => ({
  __esModule: true,
  default: jest.fn()
}))

jest.mock('i18next', () => ({
  __esModule: true,
  default: { t: (_key: string, fallback?: string) => fallback ?? _key },
  t: (_key: string, fallback?: string) => fallback ?? _key
}))

jest.mock('backend/importExport/constants', () => ({
  BACKUP_PATHS: {}
}))

import type { GameInfo } from 'common/types'
import type { Game } from 'common/types/game_manager'
import type LogWriter from 'backend/logger/log_writer'
import { launchGame } from 'backend/storeManagers/storeManagerCommon/games'
import { applyDefaultJpLocale } from 'backend/storeManagers/sideload/library'

const gameInfo: GameInfo = {
  app_name: 'vn-app',
  runner: 'sideload',
  title: 'VN App',
  art_cover: '',
  art_square: '',
  install: {
    executable: 'C:\\Games\\VN\\game.exe',
    install_path: 'C:\\Games\\VN',
    platform: 'Windows'
  },
  is_installed: true,
  canRunOffline: true
}

function makeGame(): Game {
  return {
    getGameInfo: jest.fn(() => gameInfo),
    isNative: jest.fn(() => true)
  } as unknown as Game
}

const logWriter = {
  logError: jest.fn()
} as unknown as LogWriter

describe('Locale Emulator launch and library hooks', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockGlobalSettings.localeEmulatorPath = ''
    mockGameSettings.jpLocale = true
    mockGameSettings.launcherArgs = ''
    mockPrepareLaunch.mockResolvedValue({
      success: true,
      failureReason: undefined,
      rpcClient: undefined,
      mangoHudCommand: undefined,
      gameScopeCommand: undefined,
      gameModeBin: undefined,
      steamRuntime: undefined
    })
    mockSetupWrappers.mockReturnValue([])
    mockSetupWrapperEnvVars.mockReturnValue({})
    mockSetupEnvVars.mockReturnValue({})
    mockGetKnownFixesEnvVariables.mockReturnValue({})
    mockCallRunner.mockResolvedValue({ stdout: '', stderr: '' })
    mockAccess.mockResolvedValue(undefined)
  })

  it('launch hook calls ensureLocaleEmulator({ interactive: true }) and proceeds when ready', async () => {
    mockEnsureLocaleEmulator.mockResolvedValueOnce({
      status: 'ready',
      path: 'C:\\LocaleEmulator\\LEProc.exe',
      source: 'shorekeeper'
    })

    await expect(launchGame(makeGame(), logWriter)).resolves.toBe(true)

    expect(mockEnsureLocaleEmulator).toHaveBeenCalledWith({ interactive: true })
    expect(mockShowDialogBoxModalAuto).not.toHaveBeenCalled()
    expect(mockCallRunner).toHaveBeenCalledWith(
      ['-run', 'C:\\Games\\VN\\game.exe'],
      expect.objectContaining({
        bin: 'LEProc.exe',
        dir: 'C:\\LocaleEmulator'
      }),
      expect.any(Object)
    )
  })

  it('launch hook shows dialog with Shorekeeper hint when Shorekeeper has no copy', async () => {
    mockEnsureLocaleEmulator.mockResolvedValueOnce({
      status: 'unavailable',
      reason: 'shorekeeper-no-copy'
    })

    await expect(launchGame(makeGame(), logWriter)).resolves.toBe(false)

    expect(mockEnsureLocaleEmulator).toHaveBeenCalledWith({ interactive: true })
    expect(mockShowDialogBoxModalAuto).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'ERROR',
        message: expect.stringContaining(
          "Put Locale Emulator in Shorekeeper's tools/locale-emulator folder to set it up automatically."
        )
      })
    )
    expect(mockCallRunner).not.toHaveBeenCalled()
  })

  it('library hook enables jpLocale only when ensureLocaleEmulator({ interactive: false }) returns ready', async () => {
    mockEnsureLocaleEmulator.mockResolvedValueOnce({
      status: 'unavailable',
      reason: 'shorekeeper-no-copy'
    })

    await applyDefaultJpLocale('vn-app')

    expect(mockEnsureLocaleEmulator).toHaveBeenCalledWith({
      interactive: false
    })
    expect(mockGameConfigSetSetting).not.toHaveBeenCalled()

    mockEnsureLocaleEmulator.mockResolvedValueOnce({
      status: 'ready',
      path: 'C:\\LocaleEmulator\\LEProc.exe',
      source: 'shorekeeper'
    })

    await applyDefaultJpLocale('vn-app')

    expect(mockEnsureLocaleEmulator).toHaveBeenLastCalledWith({
      interactive: false
    })
    expect(mockGameConfigSetSetting).toHaveBeenCalledWith('jpLocale', true)
  })
})
