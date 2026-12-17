import { buildDiscordActivity } from 'common/discordRpc'
import {
  processBelongsToInstallDir,
  titleMatchesKnownTitles
} from 'backend/discord_rpc/windowTitle'
import { GlobalConfig } from 'backend/config'
import {
  checkActiveSessionFocus,
  endActiveSession,
  getActiveElapsedMs,
  getActiveSessionState,
  setSessionPaused,
  startActiveSession,
  toggleSessionPaused
} from '../sessionTracker'

jest.mock('backend/ipc', () => ({
  sendFrontendMessage: jest.fn()
}))

jest.mock('backend/config', () => ({
  GlobalConfig: {
    get: jest.fn()
  }
}))

describe('reading session pause tracker', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    jest.spyOn(GlobalConfig, 'get').mockReturnValue({
      getSettings: () => ({ autoPausePlaytimeOnUnfocus: true })
    } as ReturnType<typeof GlobalConfig.get>)
    endActiveSession()
  })

  afterEach(() => {
    endActiveSession()
  })

  it('excludes manually paused intervals from active elapsed time', () => {
    const t0 = 1_000_000
    startActiveSession({
      appName: 'sanoba-witch',
      runner: 'sideload',
      title: 'Sanoba Witch',
      installDir: '/mnt/nas/vns/SanobaWitch',
      storedTotalMinutes: 824,
      startedAt: t0
    })

    // 10 minutes reading
    expect(getActiveElapsedMs('sanoba-witch', t0 + 10 * 60_000)).toBe(
      10 * 60_000
    )

    // Pause manually for 30 minutes
    const paused = toggleSessionPaused(t0 + 10 * 60_000)
    expect(paused?.paused).toBe(true)
    expect(paused?.pauseReason).toBe('manual')
    expect(getActiveElapsedMs('sanoba-witch', t0 + 40 * 60_000)).toBe(
      10 * 60_000
    )

    // Resume and read 5 more minutes
    const resumed = toggleSessionPaused(t0 + 40 * 60_000)
    expect(resumed?.paused).toBe(false)
    expect(resumed?.pauseReason).toBeNull()

    const ended = endActiveSession('sanoba-witch', t0 + 45 * 60_000)
    expect(ended?.activeMs).toBe(15 * 60_000)
    expect(getActiveSessionState()).toBeNull()
  })

  it('auto-pauses after unfocus debounce and auto-resumes when the VN regains focus', async () => {
    const t0 = 2_000_000
    startActiveSession({
      appName: 'sanoba-witch',
      runner: 'sideload',
      title: 'Sanoba Witch',
      installDir: '\\\\shorekeeper\\homelab-share\\vns\\SanobaWitch',
      storedTotalMinutes: 100,
      startedAt: t0
    })

    // Within 12s startup grace: unfocused does not trigger pause
    await checkActiveSessionFocus(t0 + 5_000, () => Promise.resolve(false))
    expect(getActiveSessionState()?.paused).toBe(false)

    // First unfocused observation after startup grace starts debounce timer
    await checkActiveSessionFocus(t0 + 15_000, () => Promise.resolve(false))
    expect(getActiveSessionState()?.paused).toBe(false)

    // 5s later (still under 10s debounce): still running
    await checkActiveSessionFocus(t0 + 20_000, () => Promise.resolve(false))
    expect(getActiveSessionState()?.paused).toBe(false)

    // 10s after first unfocused observation: auto-pauses
    await checkActiveSessionFocus(t0 + 25_000, () => Promise.resolve(false))
    expect(getActiveSessionState()?.paused).toBe(true)
    expect(getActiveSessionState()?.pauseReason).toBe('unfocused')

    // Returning focus immediately auto-resumes
    await checkActiveSessionFocus(t0 + 85_000, () => Promise.resolve(true))
    expect(getActiveSessionState()?.paused).toBe(false)
    expect(getActiveSessionState()?.pauseReason).toBeNull()

    // Total active time should exclude the 60s unfocused window
    const ended = endActiveSession('sanoba-witch', t0 + 95_000)
    expect(ended?.activeMs).toBe(35_000)
  })

  it('keeps manual pauses sticky even when the game window regains focus, and respects resume grace', async () => {
    const t0 = 3_000_000
    startActiveSession({
      appName: 'sanoba-witch',
      runner: 'sideload',
      title: 'Sanoba Witch',
      storedTotalMinutes: 0,
      startedAt: t0
    })

    setSessionPaused(true, 'manual', t0 + 20_000)
    await checkActiveSessionFocus(t0 + 30_000, () => Promise.resolve(true))
    expect(getActiveSessionState()?.paused).toBe(true)
    expect(getActiveSessionState()?.pauseReason).toBe('manual')

    // Clicking Resume while Heroic is focused gives 10s grace before unfocus counts
    setSessionPaused(false, 'manual', t0 + 40_000)
    await checkActiveSessionFocus(t0 + 45_000, () => Promise.resolve(false))
    expect(getActiveSessionState()?.paused).toBe(false)
  })

  it('never falsely pauses when focus detection is indeterminate (null)', async () => {
    const t0 = 4_000_000
    startActiveSession({
      appName: 'sanoba-witch',
      runner: 'sideload',
      title: 'Sanoba Witch',
      storedTotalMinutes: 0,
      startedAt: t0
    })

    await checkActiveSessionFocus(t0 + 20_000, () => Promise.resolve(null))
    await checkActiveSessionFocus(t0 + 40_000, () => Promise.resolve(null))
    expect(getActiveSessionState()?.paused).toBe(false)
  })

  it('supports UNC NAS install paths, known-title fallback, and paused Discord RPC payload', () => {
    expect(
      processBelongsToInstallDir(
        '\\\\SHOREKEEPER\\homelab-share\\vns\\SanobaWitch\\SanobaWitch.exe',
        '\\\\shorekeeper\\homelab-share\\vns\\SanobaWitch'
      )
    ).toBe(true)

    expect(
      titleMatchesKnownTitles('Sanoba Witch — Nene Route', ['Sanoba Witch'])
    ).toBe(true)
    expect(titleMatchesKnownTitles('Mozilla Firefox', ['Sanoba Witch'])).toBe(
      false
    )

    const activity = buildDiscordActivity({
      gameInfo: {
        title: 'Sanoba Witch',
        art_square: '',
        isVisualNovel: true,
        install: {}
      },
      startedAt: 1_700_000_000_000,
      totalPlayedMinutes: 824,
      sessionPlayedMinutes: 15,
      paused: true
    })

    expect(activity?.startTimestamp).toBeUndefined()
    expect(activity?.state).toContain('Paused')
  })
})
