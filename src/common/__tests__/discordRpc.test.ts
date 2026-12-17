import {
  buildDiscordActivity,
  DISCORD_RPC_PLACEHOLDER_IMAGE,
  DISCORD_RPC_TOKENS,
  formatDurationForRpc,
  formatPlaytimeSinceInstallForRpc,
  isVndbCoverNsfw,
  renderDiscordTemplate
} from '../discordRpc'
import type { VndbGameMatch } from '../types/vndb'

const baseGame = {
  title: 'Local Title',
  art_square: 'https://example.com/cover.jpg',
  isVisualNovel: true,
  install: { installed_at: '2026-01-02T03:04:05.000Z' }
}

const baseMatch: VndbGameMatch = {
  appName: 'vn1',
  runner: 'sideload',
  title: 'Local Title',
  vndbId: 'v17',
  vndbTitle: 'Ever17',
  originalTitle: 'Ever17 -the out of infinity-',
  imageUrl: 'https://t.vndb.org/cv/ever17.jpg',
  imageSexual: 0,
  imageViolence: 0,
  rating: 85.4,
  length: 4,
  lengthMinutes: 2000,
  developers: ['KID'],
  syncedAt: '2026-01-01T00:00:00.000Z'
}

describe('common/discordRpc', () => {
  it('builds default VNDB activity with route overriding developer', () => {
    const activity = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      route: 'Tsugumi Route',
      startedAt: 1_700_000_000_000,
      totalPlayedMinutes: 500,
      sessionPlayedMinutes: 30
    })

    expect(activity).not.toBeNull()
    expect(activity?.name).toBe('Ever17')
    expect(activity?.details).toBe('Tsugumi Route')
    expect(activity?.state).toBe('Played for 8h20m since Jan 2, 2026')
    expect(activity?.largeImageKey).toBe('https://example.com/cover.jpg')
    expect(activity?.buttons).toEqual([
      { label: 'View on VNDB', url: 'https://vndb.org/v17' }
    ])
  })

  it('supports custom Shiori templates with progress, rating, and original title', () => {
    const activity = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: {
        titleSource: 'original',
        detailsTemplate: '{routeOrDeveloper} • {rating}',
        stateTemplate: '{totalPlayed} ({progress} of {length})',
        showVndbButton: false,
        showElapsedTimer: false
      },
      startedAt: 1_700_000_000_000,
      totalPlayedMinutes: 1000,
      sessionPlayedMinutes: 60
    })

    expect(activity?.name).toBe('Ever17 -the out of infinity-')
    expect(activity?.details).toBe('KID • 8.54/10')
    expect(activity?.state).toBe('16h40m (50% of 33h20m)')
    expect(activity?.buttons).toBeUndefined()
    expect(activity?.startTimestamp).toBeUndefined()
  })

  it('cleans dangling separators when optional tokens are empty', () => {
    const activity = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: {
        detailsTemplate: '{route} • {developer}'
      },
      route: null,
      startedAt: 1000,
      totalPlayedMinutes: 60,
      sessionPlayedMinutes: 10
    })

    expect(activity?.details).toBe('KID')
  })

  it('shows NSFW covers by default and hides them when hideNsfwCovers is enabled', () => {
    const nsfwMatch: VndbGameMatch = { ...baseMatch, imageSexual: 2 }
    expect(isVndbCoverNsfw(nsfwMatch)).toBe(true)

    const defaultActivity = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: nsfwMatch,
      startedAt: 1000,
      totalPlayedMinutes: 10,
      sessionPlayedMinutes: 10
    })
    expect(defaultActivity?.largeImageKey).toBe('https://example.com/cover.jpg')

    const hiddenCoverActivity = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: nsfwMatch,
      config: { hideNsfwCovers: true },
      startedAt: 1000,
      totalPlayedMinutes: 10,
      sessionPlayedMinutes: 10
    })
    expect(hiddenCoverActivity?.largeImageKey).toBe(
      DISCORD_RPC_PLACEHOLDER_IMAGE
    )
  })

  it('enforces per-VN privacy levels', () => {
    expect(
      buildDiscordActivity({
        gameInfo: { ...baseGame, overrides: { discordPrivacy: 'hidden' } },
        vndbMatch: baseMatch,
        startedAt: 1000,
        totalPlayedMinutes: 10,
        sessionPlayedMinutes: 10
      })
    ).toBeNull()

    const titleOnly = buildDiscordActivity({
      gameInfo: { ...baseGame, overrides: { discordPrivacy: 'title-only' } },
      vndbMatch: baseMatch,
      route: 'Secret Route',
      startedAt: 1000,
      totalPlayedMinutes: 120,
      sessionPlayedMinutes: 30
    })
    expect(titleOnly).toEqual({
      name: 'Ever17',
      type: 0,
      startTimestamp: 1000,
      statusDisplayType: 0,
      largeImageKey: DISCORD_RPC_PLACEHOLDER_IMAGE,
      largeImageText: 'Ever17'
    })

    const hideCover = buildDiscordActivity({
      gameInfo: { ...baseGame, overrides: { discordPrivacy: 'hide-cover' } },
      vndbMatch: baseMatch,
      startedAt: 1000,
      totalPlayedMinutes: 120,
      sessionPlayedMinutes: 30
    })
    expect(hideCover?.largeImageKey).toBe(DISCORD_RPC_PLACEHOLDER_IMAGE)
    expect(hideCover?.details).toBe('KID')
  })

  it('formats durations and install dates cleanly', () => {
    expect(formatDurationForRpc(0)).toBe('0m')
    expect(formatDurationForRpc(60)).toBe('1h')
    expect(formatDurationForRpc(125)).toBe('2h5m')
    expect(formatPlaytimeSinceInstallForRpc(45, undefined)).toBe(
      'Played for 45m'
    )
  })

  it('keeps default output snapshot unchanged for existing users', () => {
    const activity = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: { ...baseMatch, released: '2002-08-29' },
      route: 'Tsugumi Route',
      startedAt: 1_700_000_000_000,
      now: 1_700_001_800_000,
      totalPlayedMinutes: 500,
      sessionPlayedMinutes: 30,
      todayPlayedMinutes: 90,
      status: 'playing',
      engine: 'SiglusEngine'
    })

    expect(activity).toEqual({
      name: 'Ever17',
      type: 0,
      startTimestamp: 1_700_000_000_000,
      details: 'Tsugumi Route',
      state: 'Played for 8h20m since Jan 2, 2026',
      statusDisplayType: 0,
      largeImageKey: 'https://example.com/cover.jpg',
      largeImageText: 'Ever17',
      buttons: [{ label: 'View on VNDB', url: 'https://vndb.org/v17' }]
    })
  })

  it('resolves all new Shiori parity tokens and drops unknown/empty ones cleanly', () => {
    const matchWithRelease: VndbGameMatch = {
      ...baseMatch,
      mainVndbId: 'v19073',
      vndbTitle: 'Senren＊Banka',
      originalTitle: '千恋＊万花',
      released: '2016-07-29'
    }

    const activity = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: matchWithRelease,
      config: {
        nameTemplate: '{original}',
        detailsTemplate: '{romanized} · {year} · {status}',
        stateTemplate: '{today}・{engine}',
        largeImageTextTemplate: '{vndb}'
      },
      startedAt: 1_700_000_000_000,
      totalPlayedMinutes: 500,
      sessionPlayedMinutes: 30,
      todayPlayedMinutes: 80,
      status: 'playing',
      engine: 'SiglusEngine'
    })

    expect(activity?.name).toBe('千恋＊万花')
    expect(activity?.details).toBe('Senren＊Banka · 2016 · Playing')
    expect(activity?.state).toBe('1h20m・SiglusEngine')
    expect(activity?.largeImageText).toBe('https://vndb.org/v19073')

    const fallbackActivity = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: null,
      config: {
        detailsTemplate: '{romanized} · {original} · {year} · {status}',
        stateTemplate: '{today}・{engine} - {vndb}'
      },
      startedAt: 1_700_000_000_000,
      totalPlayedMinutes: 60,
      sessionPlayedMinutes: 10
    })

    expect(fallbackActivity?.details).toBe('Local Title')
    expect(fallbackActivity?.state).toBeUndefined()
  })

  it('cleans dangling Shiori separators including ·, ・, - and — without mangling titles', () => {
    const tokens = {
      title: 'Senren＊Banka',
      total: '35h11m',
      reading: 'Reading',
      section: 'Murasame Route',
      progress: ''
    }

    expect(renderDiscordTemplate('{total} · {progress}', tokens)).toBe('35h11m')
    expect(renderDiscordTemplate('{progress} · {total}', tokens)).toBe('35h11m')
    expect(renderDiscordTemplate('{reading}・{section}', tokens)).toBe(
      'Reading・Murasame Route'
    )
    expect(renderDiscordTemplate('{reading}・{progress}', tokens)).toBe(
      'Reading'
    )
    expect(renderDiscordTemplate('{progress}・{section}', tokens)).toBe(
      'Murasame Route'
    )
    expect(renderDiscordTemplate('{title} - {progress}', tokens)).toBe(
      'Senren＊Banka'
    )
    expect(renderDiscordTemplate('{title} — {progress}', tokens)).toBe(
      'Senren＊Banka'
    )
    expect(renderDiscordTemplate('Read: {progress}', tokens)).toBeUndefined()
    expect(renderDiscordTemplate('{progress}', tokens)).toBeUndefined()
    expect(renderDiscordTemplate('Sakura no Uta -Sakura-', tokens)).toBe(
      'Sakura no Uta -Sakura-'
    )
    expect(renderDiscordTemplate('{unknown} here', tokens)).toBe(
      '{unknown} here'
    )
  })

  it('supports timerMode session, total, off, legacy showElapsedTimer, and pause', () => {
    const now = 1_700_010_000_000
    const startedAt = 1_700_009_000_000

    const totalTimer = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: { timerMode: 'total' },
      startedAt,
      now,
      totalPlayedMinutes: 120,
      sessionPlayedMinutes: 15
    })
    expect(totalTimer?.startTimestamp).toBe(now - 120 * 60_000)

    const sessionTimer = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: { timerMode: 'session', showElapsedTimer: false },
      startedAt,
      now,
      totalPlayedMinutes: 120,
      sessionPlayedMinutes: 15
    })
    expect(sessionTimer?.startTimestamp).toBe(startedAt)

    const offTimer = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: { timerMode: 'off', showElapsedTimer: true },
      startedAt,
      now,
      totalPlayedMinutes: 120,
      sessionPlayedMinutes: 15
    })
    expect(offTimer?.startTimestamp).toBeUndefined()

    const legacyOff = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: { showElapsedTimer: false },
      startedAt,
      now,
      totalPlayedMinutes: 120,
      sessionPlayedMinutes: 15
    })
    expect(legacyOff?.startTimestamp).toBeUndefined()

    const pausedTotal = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: { timerMode: 'total' },
      startedAt,
      now,
      totalPlayedMinutes: 120,
      sessionPlayedMinutes: 15,
      paused: true
    })
    expect(pausedTotal?.startTimestamp).toBeUndefined()
  })

  it('validates custom buttons, cuts labels to 32 chars, caps at 2, and falls back to VNDB', () => {
    const customButtons = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: {
        showVndbButton: true,
        buttons: [
          { label: 'Bad URL', url: 'javascript:alert(1)' },
          { label: '', url: 'https://example.com/empty' },
          {
            label: '1234567890123456789012345678901234567890',
            url: 'https://example.com/a b'
          },
          { label: 'VNDB ({title})', url: '{vndb}' },
          { label: 'Third Valid', url: 'https://example.com/third' }
        ]
      },
      startedAt: 1000,
      totalPlayedMinutes: 60,
      sessionPlayedMinutes: 10
    })

    expect(customButtons?.buttons).toEqual([
      {
        label: '12345678901234567890123456789012',
        url: 'https://example.com/ab'
      },
      {
        label: 'VNDB (Ever17)',
        url: 'https://vndb.org/v17'
      }
    ])

    const invalidOnlyFallback = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: {
        showVndbButton: true,
        buttons: [
          { label: 'Bad', url: 'nope' },
          { label: '{engine}', url: 'https://example.com/empty-label' }
        ]
      },
      startedAt: 1000,
      totalPlayedMinutes: 60,
      sessionPlayedMinutes: 10
    })
    expect(invalidOnlyFallback?.buttons).toEqual([
      { label: 'View on VNDB', url: 'https://vndb.org/v17' }
    ])

    const invalidNoFallback = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: {
        showVndbButton: false,
        buttons: [{ label: 'Bad', url: 'nope' }]
      },
      startedAt: 1000,
      totalPlayedMinutes: 60,
      sessionPlayedMinutes: 10
    })
    expect(invalidNoFallback?.buttons).toBeUndefined()
  })

  it('handles smallIcon variants (empty, app default/custom text, https url)', () => {
    const appDefault = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: { smallIcon: 'app', smallTextTemplate: '' },
      startedAt: 1000,
      totalPlayedMinutes: 60,
      sessionPlayedMinutes: 10
    })
    expect(appDefault?.smallImageKey).toBe(DISCORD_RPC_PLACEHOLDER_IMAGE)
    expect(appDefault?.smallImageText).toBe('Heroic')

    const appCustomText = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: { smallIcon: 'app', smallTextTemplate: '{engine}' },
      engine: 'KiriKiri',
      startedAt: 1000,
      totalPlayedMinutes: 60,
      sessionPlayedMinutes: 10
    })
    expect(appCustomText?.smallImageKey).toBe(DISCORD_RPC_PLACEHOLDER_IMAGE)
    expect(appCustomText?.smallImageText).toBe('KiriKiri')

    const customUrl = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: {
        smallIcon: 'https://example.com/icon.png',
        smallTextTemplate: '{status}'
      },
      status: 'finished',
      startedAt: 1000,
      totalPlayedMinutes: 60,
      sessionPlayedMinutes: 10
    })
    expect(customUrl?.smallImageKey).toBe('https://example.com/icon.png')
    expect(customUrl?.smallImageText).toBe('Finished')

    const invalidIcon = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: { smallIcon: 'ftp://bad', smallTextTemplate: 'Ignored' },
      startedAt: 1000,
      totalPlayedMinutes: 60,
      sessionPlayedMinutes: 10
    })
    expect(invalidIcon?.smallImageKey).toBeUndefined()
    expect(invalidIcon?.smallImageText).toBeUndefined()
  })

  it('falls back to resolved title when nameTemplate renders empty', () => {
    const emptyName = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: { nameTemplate: '{engine}' },
      engine: null,
      startedAt: 1000,
      totalPlayedMinutes: 60,
      sessionPlayedMinutes: 10
    })
    expect(emptyName?.name).toBe('Ever17')
  })

  it('hides progress token once played >= VNDB length', () => {
    const atLimit = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch, // lengthMinutes: 2000
      config: { stateTemplate: '{totalPlayed} · {progress}' },
      startedAt: 1000,
      totalPlayedMinutes: 2000,
      sessionPlayedMinutes: 30
    })
    expect(atLimit?.state).toBe('33h20m')

    const overLimit = buildDiscordActivity({
      gameInfo: baseGame,
      vndbMatch: baseMatch,
      config: { stateTemplate: '{totalPlayed} · {progress}' },
      startedAt: 1000,
      totalPlayedMinutes: 2500,
      sessionPlayedMinutes: 30
    })
    expect(overLimit?.state).toBe('41h40m')
  })

  it('does not leak new tokens, buttons, small icon, or total timer in title-only/hidden privacy modes', () => {
    const titleOnly = buildDiscordActivity({
      gameInfo: { ...baseGame, overrides: { discordPrivacy: 'title-only' } },
      vndbMatch: { ...baseMatch, released: '2002-08-29' },
      config: {
        nameTemplate: '{original} · {engine}',
        detailsTemplate: '{status} · {today}',
        stateTemplate: '{year}',
        smallIcon: 'app',
        smallTextTemplate: '{engine}',
        timerMode: 'total',
        buttons: [{ label: 'Secret', url: 'https://example.com' }]
      },
      route: 'Secret Route',
      startedAt: 1_700_000_000_000,
      now: 1_700_010_000_000,
      totalPlayedMinutes: 500,
      sessionPlayedMinutes: 30,
      todayPlayedMinutes: 60,
      status: 'Playing',
      engine: 'SiglusEngine'
    })

    expect(titleOnly).toEqual({
      name: 'Ever17',
      type: 0,
      startTimestamp: 1_700_000_000_000,
      statusDisplayType: 0,
      largeImageKey: DISCORD_RPC_PLACEHOLDER_IMAGE,
      largeImageText: 'Ever17'
    })

    const hidden = buildDiscordActivity({
      gameInfo: { ...baseGame, overrides: { discordPrivacy: 'hidden' } },
      vndbMatch: baseMatch,
      config: {
        smallIcon: 'app',
        buttons: [{ label: 'Secret', url: 'https://example.com' }]
      },
      startedAt: 1000,
      totalPlayedMinutes: 100,
      sessionPlayedMinutes: 10,
      status: 'Playing',
      engine: 'SiglusEngine'
    })
    expect(hidden).toBeNull()
  })

  it('exports DISCORD_RPC_TOKENS with existing and new tokens', () => {
    const names = DISCORD_RPC_TOKENS.map((t) => t.token)
    for (const expected of [
      'title',
      'romanized',
      'original',
      'developer',
      'route',
      'chapter',
      'routeOrDeveloper',
      'totalPlayed',
      'sessionPlayed',
      'today',
      'playtimeSummary',
      'progress',
      'length',
      'rating',
      'status',
      'engine',
      'year',
      'vndb'
    ]) {
      expect(names).toContain(expected)
    }
    for (const item of DISCORD_RPC_TOKENS) {
      expect(item.description.length).toBeGreaterThan(0)
      expect(item.sample.length).toBeGreaterThan(0)
    }
  })
})
