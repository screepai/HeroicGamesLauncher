import EventEmitter from 'node:events'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GameInfo, GameSettings, RpcClient } from 'common/types'

const mockPowerSaveStart = jest.fn()
const mockPowerSaveStop = jest.fn()
const mockShowDialog = jest.fn()
const mockRegisterHotkey = jest.fn()
const mockUnregisterHotkey = jest.fn()
const mockRecordReadingSession = jest.fn()
const mockStartActiveSession = jest.fn()
const mockEndActiveSession = jest.fn()
const mockLogWriterClose = jest.fn()
const mockSendFrontendMessage = jest.fn()
const mockTsStoreMap = new Map<string, unknown>()
const mockGameLaunch = jest.fn()

let mockGameInfo: GameInfo
let mockGameSettings: GameSettings

jest.mock('electron', () => ({
  app: {
    exit: jest.fn(),
    getPath: () => tmpdir(),
    getAppPath: () => tmpdir(),
    getVersion: () => '2.0.0-test',
    isPackaged: false
  },
  powerSaveBlocker: {
    start: (...args: unknown[]) => mockPowerSaveStart(...args),
    stop: (...args: unknown[]) => mockPowerSaveStop(...args)
  },
  BrowserWindow: { getAllWindows: () => [] },
  Notification: jest.fn(),
  dialog: {
    showMessageBox: (...args: unknown[]) => mockMessageBox(...args)
  },
  shell: { openExternal: jest.fn(), showItemInFolder: jest.fn() }
}))

jest.mock('backend/ipc', () => ({
  sendFrontendMessage: (...args: unknown[]) => mockSendFrontendMessage(...args)
}))

jest.mock('backend/dialog/dialog', () => ({
  notify: jest.fn(),
  showDialogBoxModalAuto: (...args: unknown[]) => mockShowDialog(...args)
}))

jest.mock('backend/logger', () => ({
  LogPrefix: { Backend: 'Backend' },
  logDebug: jest.fn(),
  logInfo: jest.fn(),
  logWarning: jest.fn(),
  logError: jest.fn(),
  createGameLogWriter: () =>
    Promise.resolve({
      logInfo: jest.fn(),
      logWarning: jest.fn(),
      logError: jest.fn(),
      writeString: jest.fn(),
      close: () => mockLogWriterClose()
    }),
  getRunnerLogWriter: () => ({
    logInfo: jest.fn(),
    writeString: jest.fn()
  })
}))

jest.mock('backend/config', () => ({
  GlobalConfig: {
    get: () => ({
      getSettings: () => ({
        minimizeOnLaunch: false,
        noTrayIcon: true,
        disablePlaytimeSync: true,
        discordRPC: true,
        enableVndbIntegration: false,
        useVndbDiscordRichPresence: false
      })
    })
  }
}))

jest.mock('backend/screenshots', () => ({
  registerScreenshotHotkey: (...args: unknown[]) => mockRegisterHotkey(...args),
  unregisterScreenshotHotkey: (...args: unknown[]) =>
    mockUnregisterHotkey(...args)
}))

jest.mock('backend/reading_log', () => ({
  recordReadingSession: (...args: unknown[]) =>
    mockRecordReadingSession(...args),
  getReadingSessions: () => []
}))

const mockUnsubscribeSession = jest.fn()
jest.mock('backend/reading_log/sessionTracker', () => ({
  startActiveSession: (...args: unknown[]) => mockStartActiveSession(...args),
  endActiveSession: (...args: unknown[]) => mockEndActiveSession(...args),
  getActiveSessionState: () => null,
  getActiveElapsedMs: () => 0,
  onActiveSessionChange: () => mockUnsubscribeSession
}))

jest.mock('backend/constants/key_value_stores', () => ({
  tsStore: {
    has: (k: string) => mockTsStoreMap.has(k),
    get: (k: string, fallback?: unknown) =>
      mockTsStoreMap.has(k) ? mockTsStoreMap.get(k) : fallback,
    set: (k: string, v: unknown) => {
      mockTsStoreMap.set(k, v)
    }
  },
  configStore: {
    get: (_k: string, fallback?: unknown) => fallback
  }
}))

let mockShorekeeperOn = false
let mockIsWindows = false
const mockSyncSaves = jest.fn()
const mockPrepareSmartDrive = jest.fn()
const mockSettleSmartDrive = jest.fn()
const mockCloseSmartDriveGame = jest.fn()
const mockForgetSmartDriveSaves = jest.fn()
const mockMessageBox = jest.fn()

jest.mock('backend/constants/environment', () => {
  const actual = jest.requireActual<
    typeof import('backend/constants/environment')
  >('backend/constants/environment')
  return Object.defineProperty({ ...actual }, 'isWindows', {
    get: () => mockIsWindows
  })
})

jest.mock('backend/shorekeeper/client', () => ({
  getShorekeeperConfig: () => ({
    enabled: mockShorekeeperOn,
    autoSyncSaves: mockShorekeeperOn
  })
}))

jest.mock('backend/shorekeeper/saves', () => ({
  syncShorekeeperSaves: (...args: unknown[]) => mockSyncSaves(...args)
}))

jest.mock('backend/shorekeeper/smartDrive', () => ({
  closeSmartDriveGame: (...args: unknown[]) => mockCloseSmartDriveGame(...args),
  forgetSmartDriveSaves: (...args: unknown[]) =>
    mockForgetSmartDriveSaves(...args),
  prepareSmartDrive: (...args: unknown[]) => mockPrepareSmartDrive(...args),
  settleSmartDrive: (...args: unknown[]) => mockSettleSmartDrive(...args),
  toSmartDrivePath: (_appName: string, path: string) => path
}))

jest.mock('backend/shorekeeper/sync', () => ({
  syncShorekeeperMetadata: jest.fn()
}))

jest.mock('backend/shorekeeper/walkthroughHub', () => ({
  initNowPlayingSync: jest.fn(),
  reportNowPlayingRoute: jest.fn()
}))

jest.mock('backend/vndb', () => ({
  getVndbGameMatch: () => null
}))

jest.mock('backend/recent_games/recent_games', () => ({
  addRecentGame: jest.fn()
}))

jest.mock('backend/main_window', () => ({
  getMainWindow: () => null
}))

jest.mock('backend/online_monitor', () => ({
  isOnline: () => mockShorekeeperOn,
  onConnectivityChange: jest.fn()
}))

jest.mock('backend/storeManagers', () => ({
  libraryManagerMap: {
    sideload: {
      getGame: () => ({
        getGameInfo: () => mockGameInfo,
        getSettings: async () => mockGameSettings,
        isNative: () => true,
        launch: (...args: unknown[]) => mockGameLaunch(...args)
      })
    }
  }
}))

// Controllable mock Discord RPC client to test idempotency & ready-after-destroy
const mockDiscordInstances: Array<{
  emitter: EventEmitter
  login: jest.Mock
  destroy: jest.Mock
  setActivity: jest.Mock
  clearActivity: jest.Mock
}> = []

jest.mock('@xhayper/discord-rpc', () => ({
  Client: class MockDiscordClient {
    emitter = new EventEmitter()
    login = jest.fn()
    destroy = jest.fn()
    setActivity = jest.fn(() => Promise.resolve({}))
    clearActivity = jest.fn(() => Promise.resolve({}))
    user: {
      setActivity: jest.Mock
      clearActivity: jest.Mock
    }

    constructor() {
      this.user = {
        setActivity: this.setActivity,
        clearActivity: this.clearActivity
      }
      mockDiscordInstances.push(this)
    }

    on(event: string, listener: (...args: unknown[]) => void) {
      this.emitter.on(event, listener)
      return this
    }

    emit(event: string, ...args: unknown[]) {
      return this.emitter.emit(event, ...args)
    }
  }
}))

import {
  isGameRunning,
  resetGameRuntimeForTest,
  withGameOperation
} from '../gameRuntime'
import { launchEventCallback } from '../launcher'
import { registerLaunchRpcClient, runLaunchSession } from '../launchSession'
import { constructAndUpdateRPC } from '../utils'

describe('launchSession, launchEventCallback cleanup, and Discord RPC safety', () => {
  let workDir = ''

  beforeEach(async () => {
    resetGameRuntimeForTest()
    mockPowerSaveStart.mockReset().mockReturnValue(0)
    mockPowerSaveStop.mockClear()
    mockShowDialog.mockClear()
    mockRegisterHotkey.mockClear()
    mockUnregisterHotkey.mockClear()
    mockRecordReadingSession.mockClear()
    mockStartActiveSession.mockClear()
    mockEndActiveSession.mockReset().mockReturnValue({ activeMs: 120_000 })
    mockLogWriterClose.mockClear()
    mockSendFrontendMessage.mockClear()
    mockTsStoreMap.clear()
    mockGameLaunch.mockReset()
    mockShorekeeperOn = false
    mockIsWindows = false
    mockSyncSaves.mockReset().mockResolvedValue({ status: 'up-to-date' })
    mockPrepareSmartDrive.mockReset().mockResolvedValue('share')
    mockSettleSmartDrive.mockReset().mockResolvedValue(true)
    mockCloseSmartDriveGame.mockClear()
    mockForgetSmartDriveSaves.mockReset()
    mockMessageBox.mockReset()
    mockUnsubscribeSession.mockClear()
    mockDiscordInstances.length = 0

    workDir = await mkdtemp(join(tmpdir(), 'heroic-launch-session-'))
    await mkdir(workDir, { recursive: true })

    mockGameInfo = {
      app_name: 'vn-launch',
      runner: 'sideload',
      title: 'Launch Test VN',
      is_installed: true,
      isVisualNovel: true,
      install: {
        platform: 'linux',
        is_dlc: false,
        install_path: workDir,
        executable: join(workDir, 'game.sh')
      }
    } as GameInfo

    mockGameSettings = {
      beforeLaunchScriptPath: '',
      afterLaunchScriptPath: '',
      autoSyncSaves: false,
      verboseLogs: true,
      savesPath: ''
    } as unknown as GameSettings
  })

  afterEach(async () => {
    resetGameRuntimeForTest()
    await rm(workDir, { recursive: true, force: true })
  })

  it('refuses launch with clear error and sends done once when an operation lock is held', async () => {
    await withGameOperation('vn-launch', 'Removing local cache', async () => {
      const result = await launchEventCallback({
        appName: 'vn-launch',
        runner: 'sideload'
      })

      expect(result.status).toBe('error')
      expect(result.error).toMatch(
        /Removing local cache is already in progress/
      )
      expect(mockShowDialog).toHaveBeenCalledTimes(1)
      expect(mockGameLaunch).not.toHaveBeenCalled()
      expect(mockPowerSaveStart).not.toHaveBeenCalled()
      expect(mockRegisterHotkey).not.toHaveBeenCalled()

      const doneCalls = mockSendFrontendMessage.mock.calls.filter(
        ([ch, payload]) =>
          ch === 'gameStatusUpdate' &&
          (payload as { status?: string })?.status === 'done'
      )
      expect(doneCalls).toHaveLength(1)
    })
  })

  it('waits for the smart drive between closing a game and syncing its saves', async () => {
    mockShorekeeperOn = true
    const steps: string[] = []
    mockGameLaunch.mockImplementation(() => {
      steps.push('play')
      return Promise.resolve(true)
    })
    mockCloseSmartDriveGame.mockImplementation(() => steps.push('close'))
    mockSettleSmartDrive.mockImplementation(() => {
      steps.push('settle')
      return Promise.resolve(true)
    })
    mockSyncSaves.mockImplementation(() => {
      steps.push('sync')
      return Promise.resolve({ status: 'up-to-date' })
    })
    mockSendFrontendMessage.mockImplementation(
      (channel: string, payload?: { status?: string }) => {
        if (channel === 'gameStatusUpdate' && payload?.status !== 'launching') {
          steps.push(payload?.status ?? '')
        }
      }
    )
    const launch = () =>
      launchEventCallback({ appName: 'vn-launch', runner: 'sideload' })

    await launch()
    // The game page shows the sync while it waits for the drive.
    expect(steps.filter((step) => step !== 'playing')).toEqual([
      'close',
      'sync',
      'play',
      'close',
      'syncing-saves',
      'settle',
      'sync',
      'done'
    ])
    mockSendFrontendMessage.mockReset()

    // Closing offline must not leave the game marked as running.
    steps.length = 0
    mockShorekeeperOn = false
    await launch()
    expect(steps).toEqual(['close', 'play', 'close'])

    // Locale Emulator may exit before the game does, so it stays marked.
    steps.length = 0
    mockIsWindows = true
    mockGameSettings.jpLocale = true
    await launch()
    expect(steps).toEqual(['close', 'play'])
  })

  it('launches with possibly older saves only when the user says so', async () => {
    mockShorekeeperOn = true
    mockPrepareSmartDrive.mockResolvedValue('blocked')
    mockForgetSmartDriveSaves.mockImplementation(() =>
      mockPrepareSmartDrive.mockResolvedValue('share')
    )
    mockGameLaunch.mockResolvedValue(true)
    const launch = () =>
      launchEventCallback({ appName: 'vn-launch', runner: 'sideload' })

    mockMessageBox.mockResolvedValue({ response: 0 })
    expect((await launch()).status).toBe('error')
    expect(mockForgetSmartDriveSaves).not.toHaveBeenCalled()
    expect(mockGameLaunch).not.toHaveBeenCalled()
    expect(mockStartActiveSession).not.toHaveBeenCalled()

    mockMessageBox.mockResolvedValue({ response: 1 })
    mockSyncSaves.mockClear()
    mockGameLaunch.mockImplementation(() => {
      // The sync refused earlier runs again now that it is allowed to.
      expect(mockSyncSaves).toHaveBeenCalledTimes(2)
      return Promise.resolve(true)
    })
    await launch()
    expect(mockGameLaunch).toHaveBeenCalledTimes(1)
  })

  it('B1: missing before-launch script aborts with visible error, stops blocker/RPC/hotkey, sends done once, and leaves no leak', async () => {
    mockGameSettings.beforeLaunchScriptPath = join(
      workDir,
      'does-not-exist-before.sh'
    )

    // Simulate an RPC client registered during the session
    const rpcDestroy = jest.fn()
    mockRegisterHotkey.mockImplementation(() => {
      registerLaunchRpcClient('vn-launch', { destroy: rpcDestroy })
    })

    const result = await launchEventCallback({
      appName: 'vn-launch',
      runner: 'sideload'
    })

    expect(result.status).toBe('error')
    expect(result.error).toBeTruthy()
    expect(mockShowDialog).toHaveBeenCalledTimes(1)
    expect(mockGameLaunch).not.toHaveBeenCalled()

    // Blocker started with ID 0 and stopped once
    expect(mockPowerSaveStart).toHaveBeenCalledTimes(1)
    expect(mockPowerSaveStop).toHaveBeenCalledTimes(1)
    expect(mockPowerSaveStop).toHaveBeenCalledWith(0)

    // Hotkey unregistered, RPC destroyed, log writer closed
    expect(mockUnregisterHotkey).toHaveBeenCalledTimes(1)
    expect(rpcDestroy).toHaveBeenCalledTimes(1)
    expect(mockLogWriterClose).toHaveBeenCalledTimes(1)

    // Session was never started so playtime is not recorded
    expect(mockStartActiveSession).not.toHaveBeenCalled()
    expect(mockRecordReadingSession).not.toHaveBeenCalled()

    // Done status sent exactly once and runtime state cleared
    const doneCalls = mockSendFrontendMessage.mock.calls.filter(
      ([ch, payload]) =>
        ch === 'gameStatusUpdate' &&
        (payload as { status?: string })?.status === 'done'
    )
    expect(doneCalls).toHaveLength(1)
    expect(isGameRunning('vn-launch')).toBe(false)
  })

  it('B1: failing (non-zero exit) before-launch script aborts launch and cleans up', async () => {
    if (process.platform === 'win32') return

    const failingScript = join(workDir, 'fail-before.sh')
    await writeFile(failingScript, '#!/bin/sh\nexit 7\n')
    await chmod(failingScript, 0o755)
    mockGameSettings.beforeLaunchScriptPath = failingScript

    const result = await launchEventCallback({
      appName: 'vn-launch',
      runner: 'sideload'
    })

    expect(result.status).toBe('error')
    expect(result.error).toMatch(/exited with code 7/)
    expect(mockShowDialog).toHaveBeenCalledTimes(1)
    expect(mockGameLaunch).not.toHaveBeenCalled()
    expect(mockPowerSaveStop).toHaveBeenCalledTimes(1)
    expect(mockUnregisterHotkey).toHaveBeenCalledTimes(1)
    expect(isGameRunning('vn-launch')).toBe(false)

    const doneCalls = mockSendFrontendMessage.mock.calls.filter(
      ([ch, payload]) =>
        ch === 'gameStatusUpdate' &&
        (payload as { status?: string })?.status === 'done'
    )
    expect(doneCalls).toHaveLength(1)
  })

  it('B2: after-launch script failure still ends reading session, saves playtime once, stops blocker/RPC, and sends done once', async () => {
    mockGameSettings.afterLaunchScriptPath = join(
      workDir,
      'missing-after-launch.sh'
    )
    const rpcDestroy = jest.fn()
    mockGameLaunch.mockImplementation(async () => {
      registerLaunchRpcClient('vn-launch', { destroy: rpcDestroy })
      return true
    })

    const result = await launchEventCallback({
      appName: 'vn-launch',
      runner: 'sideload'
    })

    expect(result.status).toBe('done')
    expect(mockStartActiveSession).toHaveBeenCalledTimes(1)
    expect(mockEndActiveSession).toHaveBeenCalledTimes(1)
    expect(mockRecordReadingSession).toHaveBeenCalledTimes(1)
    expect(mockTsStoreMap.get('vn-launch.totalPlayed')).toBe(2)
    expect(mockTsStoreMap.has('vn-launch.lastPlayed')).toBe(true)

    expect(mockPowerSaveStop).toHaveBeenCalledTimes(1)
    expect(mockUnregisterHotkey).toHaveBeenCalledTimes(1)
    expect(rpcDestroy).toHaveBeenCalledTimes(1)
    expect(mockLogWriterClose).toHaveBeenCalledTimes(1)

    const doneCalls = mockSendFrontendMessage.mock.calls.filter(
      ([ch, payload]) =>
        ch === 'gameStatusUpdate' &&
        (payload as { status?: string })?.status === 'done'
    )
    expect(doneCalls).toHaveLength(1)
    expect(isGameRunning('vn-launch')).toBe(false)
  })

  it('runLaunchSession invokes each cleanup at most once even when body finishes normally', async () => {
    const emitStatus = jest.fn()
    const stopBlocker = jest.fn()
    const showErrorDialog = jest.fn()
    const hotkeyOff = jest.fn()
    const rpcDestroy = jest.fn()
    const finishSession = jest.fn(() => 'saved')
    const closeLog = jest.fn()

    const res = await runLaunchSession(
      {
        appName: 'direct-app',
        runner: 'sideload',
        title: 'Direct App',
        deps: {
          sendGameStatusUpdate: emitStatus,
          stopPowerSaveBlocker: stopBlocker,
          showErrorDialog,
          getOperation: () => null
        }
      },
      async (session) => {
        session.registerHotkeyCleanup(hotkeyOff)
        session.setPowerSaveBlocker(42)
        session.registerLogWriter({ close: closeLog })
        const rpc: RpcClient = { destroy: rpcDestroy }
        session.registerRpcClient(rpc)
        session.registerReadingSessionFinisher(finishSession)

        // Call cleanups early on happy path
        session.unregisterHotkey()
        session.stopPowerSaveBlocker()
        expect(session.finishReadingSession()).toBe('saved')
        await session.closeLogWriter()
        session.sendDone()
        return { status: 'done' }
      }
    )

    expect(res).toEqual({ status: 'done' })
    expect(hotkeyOff).toHaveBeenCalledTimes(1)
    expect(stopBlocker).toHaveBeenCalledTimes(1)
    expect(stopBlocker).toHaveBeenCalledWith(42)
    expect(rpcDestroy).toHaveBeenCalledTimes(1)
    expect(finishSession).toHaveBeenCalledTimes(1)
    expect(closeLog).toHaveBeenCalledTimes(1)
    expect(emitStatus).toHaveBeenCalledTimes(1)
    expect(emitStatus).toHaveBeenCalledWith({
      appName: 'direct-app',
      runner: 'sideload',
      status: 'done'
    })
  })

  it('B8: Discord RPC destroy is idempotent and ready handler does not arm timers after destroy', async () => {
    jest.useFakeTimers()
    try {
      const setIntervalSpy = jest.spyOn(global, 'setInterval')
      const rpc = constructAndUpdateRPC(mockGameInfo)
      expect(mockDiscordInstances).toHaveLength(1)
      const client = mockDiscordInstances[0]

      // Destroy twice before ready fires
      rpc.destroy()
      rpc.destroy()

      expect(client.destroy).toHaveBeenCalledTimes(1)
      expect(mockUnsubscribeSession).toHaveBeenCalledTimes(1)

      // Late 'ready' event after destroy must NOT set activity or arm intervals
      client.emitter.emit('ready')
      await Promise.resolve()
      await Promise.resolve()

      expect(client.setActivity).not.toHaveBeenCalled()
      expect(setIntervalSpy).not.toHaveBeenCalled()
      setIntervalSpy.mockRestore()
    } finally {
      jest.useRealTimers()
    }
  })

  it('B8: Discord RPC ready handler does not arm timers if destroyed while updateActivity is awaiting', async () => {
    jest.useFakeTimers()
    try {
      const setIntervalSpy = jest.spyOn(global, 'setInterval')
      const rpc = constructAndUpdateRPC(mockGameInfo)
      const client = mockDiscordInstances[0]

      let resolveSetActivity!: () => void
      client.setActivity.mockImplementation(
        () =>
          new Promise<Record<string, never>>((resolve) => {
            resolveSetActivity = () => resolve({})
          })
      )

      client.emitter.emit('ready')
      await Promise.resolve()

      // Destroy while updateActivity is still awaiting setActivity
      rpc.destroy()
      resolveSetActivity()
      await Promise.resolve()
      await Promise.resolve()

      expect(setIntervalSpy).not.toHaveBeenCalled()
      expect(client.destroy).toHaveBeenCalledTimes(1)
      setIntervalSpy.mockRestore()
    } finally {
      jest.useRealTimers()
    }
  })

  it('B8: thrown error mid-launch after RPC registration still cleans up RPC, blocker, hotkey, session, and sends done once', async () => {
    const rpc = constructAndUpdateRPC(mockGameInfo)
    const client = mockDiscordInstances[0]
    mockGameLaunch.mockImplementation(async () => {
      registerLaunchRpcClient('vn-launch', rpc)
      throw new Error('simulated prepareLaunch / runner failure')
    })

    const result = await launchEventCallback({
      appName: 'vn-launch',
      runner: 'sideload'
    })

    expect(result.status).toBe('error')
    expect(result.error).toMatch(/simulated prepareLaunch/)
    expect(client.destroy).toHaveBeenCalledTimes(1)
    expect(mockPowerSaveStop).toHaveBeenCalledTimes(1)
    expect(mockUnregisterHotkey).toHaveBeenCalledTimes(1)
    expect(mockEndActiveSession).toHaveBeenCalledTimes(1)
    expect(mockRecordReadingSession).toHaveBeenCalledTimes(1)

    const doneCalls = mockSendFrontendMessage.mock.calls.filter(
      ([ch, payload]) =>
        ch === 'gameStatusUpdate' &&
        (payload as { status?: string })?.status === 'done'
    )
    expect(doneCalls).toHaveLength(1)
    expect(isGameRunning('vn-launch')).toBe(false)
  })
})
