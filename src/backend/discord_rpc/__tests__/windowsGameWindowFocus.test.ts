import type * as WindowTitle from '../windowTitle'
import type * as SessionTracker from '../../reading_log/sessionTracker'

interface FakeWindow {
  /** Empty when the process can't be read, e.g. it runs as administrator */
  path: string
  title: string
}

let mockWindows: FakeWindow[] = []
let mockActive: FakeWindow | null = null
let mockScriptFails = false

// Answers like the PowerShell script: active window, whether the game has a
// window elsewhere, and the active window's title
function mockForegroundInfo(dir: string): string {
  const inGameDir = ({ path }: FakeWindow) =>
    Boolean(dir && path.toLowerCase().startsWith(dir.toLowerCase()))
  const known =
    !(mockActive && inGameDir(mockActive)) && mockWindows.some(inGameDir)
  return [
    'OK',
    mockActive?.path ?? '',
    known ? '1' : '0',
    mockActive?.title ?? ''
  ].join('\t')
}

jest.mock('node:child_process', () => ({
  execFile: (
    _command: string,
    _args: string[],
    options: { env: Record<string, string> },
    callback: (error: Error | null, result?: { stdout: string }) => void
  ) => {
    if (mockScriptFails) {
      callback(new Error('timeout'))
    } else {
      callback(null, {
        stdout: mockForegroundInfo(options.env.HEROIC_GAME_DIR)
      })
    }
  }
}))

jest.mock('backend/constants/environment', () => ({
  isLinux: false,
  isWindows: true
}))

jest.mock('backend/ipc', () => ({ sendFrontendMessage: jest.fn() }))

jest.mock('backend/config', () => ({
  GlobalConfig: {
    get: () => ({ getSettings: () => ({ autoPausePlaytimeOnUnfocus: true }) })
  }
}))

const game = {
  path: 'S:\\Happy Weekend\\game.exe',
  title: '【Hinata Mizugame 09】'
}
const adminGame = { ...game, path: '' }
const discord = {
  path: 'C:\\Users\\u\\AppData\\Local\\Discord\\Discord.exe',
  title: '• Discord | @Atri'
}
const happyWeekend = {
  appName: 'happy-weekend',
  installDir: 'S:/Happy Weekend/',
  knownTitles: ['Happy Weekend']
}

let windowTitle: typeof WindowTitle
let tracker: typeof SessionTracker

beforeEach(() => {
  jest.useFakeTimers()
  jest.resetModules()
  windowTitle = jest.requireActual('../windowTitle')
  tracker = jest.requireActual('../../reading_log/sessionTracker')
  mockWindows = [game, discord]
  mockActive = game
  mockScriptFails = false
})

afterEach(() => {
  tracker.endActiveSession()
  jest.useRealTimers()
})

describe('game window focus on Windows', () => {
  const focused = () => windowTitle.isGameWindowFocused(happyWeekend)

  it('recognises the game by its folder', async () => {
    await expect(focused()).resolves.toBe(true)
  })

  it('reports unfocused when another window is active', async () => {
    mockActive = discord
    await expect(focused()).resolves.toBe(false)
  })

  it('is not fooled by a browser tab named after the game', async () => {
    mockActive = { ...discord, title: 'Happy Weekend\twalkthrough' }
    await expect(focused()).resolves.toBe(false)
    mockWindows = [discord]
    await expect(focused()).resolves.toBe(true)
  })

  it('answers unknown when no window can be tied to the game', async () => {
    mockWindows = [adminGame, discord]
    for (const active of [adminGame, discord, null]) {
      mockActive = active
      await expect(focused()).resolves.toBeNull()
    }
  })

  it('still falls back to a matching title', async () => {
    mockActive = { path: '', title: 'Happy Weekend' }
    mockWindows = [mockActive]
    await expect(focused()).resolves.toBe(true)
  })

  it('treats no active window as unfocused only if the game is known', async () => {
    mockActive = null
    await expect(focused()).resolves.toBe(false)
    mockWindows = [discord]
    await expect(focused()).resolves.toBeNull()
  })

  it('answers unknown when the check fails', async () => {
    mockScriptFails = true
    await expect(focused()).resolves.toBeNull()
  })
})

describe('reading timer with the real Windows check', () => {
  const start = () =>
    tracker.startActiveSession({
      ...happyWeekend,
      runner: 'sideload',
      title: 'Happy Weekend',
      storedTotalMinutes: 1557
    })
  const state = () => tracker.getActiveSessionState()

  it('pauses on a real unfocus and resumes when the game is back', async () => {
    start()
    await jest.advanceTimersByTimeAsync(60_000)
    expect(state()?.paused).toBe(false)
    mockActive = discord
    await jest.advanceTimersByTimeAsync(20_000)
    expect(state()).toMatchObject({ paused: true, pauseReason: 'unfocused' })
    mockActive = game
    await jest.advanceTimersByTimeAsync(4_000)
    expect(state()?.paused).toBe(false)
  })

  it('never pauses when the game cannot be identified', async () => {
    mockWindows = [adminGame, discord]
    mockActive = adminGame
    start()
    await jest.advanceTimersByTimeAsync(60_000)
    mockActive = discord
    await jest.advanceTimersByTimeAsync(60_000)
    expect(state()?.paused).toBe(false)
  })

  it('keeps a manual pause whatever the window check says', async () => {
    start()
    tracker.setSessionPaused(true, 'manual')
    await jest.advanceTimersByTimeAsync(30_000)
    mockWindows = [adminGame, discord]
    mockActive = adminGame
    await jest.advanceTimersByTimeAsync(60_000)
    expect(state()).toMatchObject({ paused: true, pauseReason: 'manual' })
  })
})
