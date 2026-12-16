import {
  buildDiscordActivity,
  DISCORD_RPC_PLACEHOLDER_IMAGE,
  formatDurationForRpc,
  formatPlaytimeSinceInstallForRpc,
  isVndbCoverNsfw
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
})
