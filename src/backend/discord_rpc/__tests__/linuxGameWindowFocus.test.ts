import type * as WindowTitle from '../windowTitle'
import type * as SessionTracker from '../../reading_log/sessionTracker'

interface FakeProcess {
  cmdline?: string
  exe?: string
  cwd?: string
  environ?: string
}
interface FakeWindow {
  pid?: number
  title: string
}

const mockProcesses = new Map<number, FakeProcess>()
let mockTool: 'hyprctl' | 'kdotool' | 'xdotool' = 'hyprctl'
let mockWindows: FakeWindow[] = []
let mockActive: FakeWindow | null = null

function mockRun(command: string, args: string[]): string {
  if (command !== mockTool) {
    throw new Error('not available')
  }
  if (command === 'hyprctl') {
    return JSON.stringify(
      args[0] === 'clients' ? mockWindows : (mockActive ?? {})
    )
  }
  const value = args[1] === 'getwindowpid' ? mockActive?.pid : mockActive?.title
  if (value === undefined) {
    throw new Error('no such window')
  }
  return String(value)
}

jest.mock('node:child_process', () => ({
  execFile: (
    command: string,
    args: string[],
    _options: unknown,
    callback: (error: Error | null, result?: { stdout: string }) => void
  ) => {
    try {
      callback(null, { stdout: mockRun(command, args) })
    } catch (error) {
      callback(error as Error)
    }
  }
}))

jest.mock('node:fs/promises', () => {
  // eslint-disable-next-line @typescript-eslint/require-await
  const read = async (path: string) => {
    const [, , pid, entry] = path.split('/')
    const value = mockProcesses.get(Number(pid))?.[entry as keyof FakeProcess]
    if (value === undefined) {
      throw new Error('EACCES')
    }
    return value
  }
  return { readFile: read, readlink: read }
})

jest.mock('backend/constants/environment', () => ({
  isLinux: true,
  isWindows: false
}))

jest.mock('backend/ipc', () => ({ sendFrontendMessage: jest.fn() }))

jest.mock('backend/config', () => ({
  GlobalConfig: {
    get: () => ({ getSettings: () => ({ autoPausePlaytimeOnUnfocus: true }) })
  }
}))

const PROTON_LOADER =
  '/home/u/.config/heroic/tools/proton/Proton-GE-Proton10-34/files/bin/wine64-preloader'

// Happy Weekend from a NAS mount, as seen on Hyprland: Proton runs it from S:,
// and the title is the chapter, not the game.
const game: FakeWindow = { pid: 20260, title: '【Hinata Mizugame 09】' }
const discord: FakeWindow = { pid: 6299, title: '• Discord | @Atri' }
const happyWeekend = {
  appName: 'sk-happy-weekend-cea2f8500d',
  installDir: '/mnt/vn/Happy Weekend',
  knownTitles: ['Happy Weekend', 'ハッピーウィークエンド']
}
const gameProcess: FakeProcess = {
  cmdline: 'S:\\Happy Weekend\\game.exe' + ' '.repeat(40) + '\0',
  exe: PROTON_LOADER,
  cwd: '/mnt/vn/Happy Weekend',
  environ:
    'PWD=/mnt/vn/Happy Weekend\0HEROIC_APP_NAME=sk-happy-weekend-cea2f8500d\0GAMEID=umu-0\0'
}
const unidentifiableProcess: FakeProcess = {
  cmdline: 'S:\\Happy Weekend\\game.exe\0',
  exe: PROTON_LOADER
}

let windowTitle: typeof WindowTitle
let tracker: typeof SessionTracker

beforeEach(() => {
  jest.useFakeTimers()
  // the module remembers the window tool and the game's process
  jest.resetModules()
  windowTitle = jest.requireActual('../windowTitle')
  tracker = jest.requireActual('../../reading_log/sessionTracker')

  mockTool = 'hyprctl'
  mockWindows = [game, discord]
  mockActive = game
  mockProcesses.clear()
  mockProcesses.set(20260, gameProcess)
  mockProcesses.set(6299, {
    cmdline: '/usr/bin/equibop\0',
    exe: '/usr/bin/equibop',
    cwd: '/home/u',
    environ: 'PWD=/home/u\0'
  })
})

afterEach(() => {
  tracker.endActiveSession()
  jest.useRealTimers()
})

describe.each(['hyprctl', 'kdotool', 'xdotool'] as const)(
  'game window focus through %s',
  (tool) => {
    beforeEach(() => {
      mockTool = tool
    })

    it('recognises a Proton game on a drive other than Z:', async () => {
      await expect(windowTitle.isGameWindowFocused(happyWeekend)).resolves.toBe(
        true
      )
    })

    it.each(['cwd', 'environ'] as const)(
      'recognises it by its %s alone',
      async (key) => {
        mockProcesses.set(20260, {
          ...unidentifiableProcess,
          [key]: gameProcess[key]
        })
        await expect(
          windowTitle.isGameWindowFocused(happyWeekend)
        ).resolves.toBe(true)
      }
    )

    it('reports unfocused when another window is active', async () => {
      await windowTitle.isGameWindowFocused(happyWeekend)
      mockActive = discord
      await expect(windowTitle.isGameWindowFocused(happyWeekend)).resolves.toBe(
        false
      )
    })

    it('is not fooled by a browser tab named after the game', async () => {
      await windowTitle.isGameWindowFocused(happyWeekend)
      mockActive = { pid: 6299, title: 'Happy Weekend - walkthrough' }
      await expect(windowTitle.isGameWindowFocused(happyWeekend)).resolves.toBe(
        false
      )
    })

    it('answers unknown when no window can be tied to the game', async () => {
      mockProcesses.set(20260, unidentifiableProcess)
      for (const active of [game, discord]) {
        mockActive = active
        await expect(
          windowTitle.isGameWindowFocused(happyWeekend)
        ).resolves.toBeNull()
      }
    })

    it('still falls back to a matching title', async () => {
      mockProcesses.clear()
      mockActive = { pid: 20260, title: 'Happy Weekend' }
      await expect(windowTitle.isGameWindowFocused(happyWeekend)).resolves.toBe(
        true
      )
    })
  }
)

it('treats an empty Hyprland workspace as unfocused', async () => {
  mockActive = null
  await expect(windowTitle.isGameWindowFocused(happyWeekend)).resolves.toBe(
    false
  )
})

it("reads the game's title when it runs from another drive", async () => {
  await expect(
    windowTitle.getGameWindowTitle(happyWeekend.installDir)
  ).resolves.toBe('【Hinata Mizugame 09】')
})

describe('reading timer with the real window check', () => {
  const start = () =>
    tracker.startActiveSession({
      ...happyWeekend,
      runner: 'sideload',
      title: 'Happy Weekend',
      storedTotalMinutes: 1557
    })
  const state = () => tracker.getActiveSessionState()

  it('keeps counting while the game is focused', async () => {
    start()
    await jest.advanceTimersByTimeAsync(10 * 60_000)
    expect(state()?.paused).toBe(false)
    expect(tracker.endActiveSession()?.activeMs).toBe(10 * 60_000)
  })

  it('pauses on a real unfocus and resumes when the game is back', async () => {
    start()
    await jest.advanceTimersByTimeAsync(20_000)
    mockActive = discord
    await jest.advanceTimersByTimeAsync(20_000)
    expect(state()).toMatchObject({ paused: true, pauseReason: 'unfocused' })
    mockActive = game
    await jest.advanceTimersByTimeAsync(4_000)
    expect(state()?.paused).toBe(false)
  })

  it('never pauses when the game cannot be identified', async () => {
    mockProcesses.set(20260, unidentifiableProcess)
    start()
    await jest.advanceTimersByTimeAsync(60_000)
    mockActive = discord
    await jest.advanceTimersByTimeAsync(60_000)
    expect(state()?.paused).toBe(false)
  })

  it('leaves an automatic pause once the game cannot be identified', async () => {
    start()
    mockActive = discord
    await jest.advanceTimersByTimeAsync(40_000)
    expect(state()?.paused).toBe(true)
    mockProcesses.set(20260, unidentifiableProcess)
    mockActive = game
    await jest.advanceTimersByTimeAsync(4_000)
    expect(state()?.paused).toBe(true)
    await jest.advanceTimersByTimeAsync(12_000)
    expect(state()?.paused).toBe(false)
  })

  it('keeps a manual pause whatever the window check says', async () => {
    start()
    tracker.setSessionPaused(true, 'manual')
    await jest.advanceTimersByTimeAsync(30_000)
    mockProcesses.set(20260, unidentifiableProcess)
    await jest.advanceTimersByTimeAsync(60_000)
    expect(state()).toMatchObject({ paused: true, pauseReason: 'manual' })
  })
})
