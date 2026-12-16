import type { GameInfo } from './types'
import {
  DEFAULT_DISCORD_RPC_CONFIG,
  type DiscordRpcConfig,
  type DiscordRpcPrivacyMode
} from './types/discordRpc'
import type { VndbGameMatch } from './types/vndb'

export const DISCORD_RPC_PLACEHOLDER_IMAGE =
  'https://github.com/screepai/HeroicGamesLauncher/blob/main/public/imagekey.png?raw=true'

const VNDB_LENGTH_LABELS: Record<number, string> = {
  1: 'Very short (<2h)',
  2: 'Short (2-10h)',
  3: 'Medium (10-30h)',
  4: 'Long (30-50h)',
  5: 'Very long (>50h)'
}

export interface DiscordActivityButton {
  label: string
  url: string
}

export interface DiscordActivityPayload {
  name: string
  type: number
  startTimestamp?: number
  details?: string
  state?: string
  statusDisplayType: number
  largeImageKey: string
  largeImageText: string
  buttons?: DiscordActivityButton[]
}

export interface BuildDiscordActivityInput {
  gameInfo: Pick<
    GameInfo,
    | 'title'
    | 'art_icon'
    | 'art_square'
    | 'isVisualNovel'
    | 'install'
    | 'overrides'
  >
  vndbMatch?: VndbGameMatch | null
  config?: Partial<DiscordRpcConfig>
  privacy?: DiscordRpcPrivacyMode
  route?: string | null
  startedAt: number
  totalPlayedMinutes: number
  sessionPlayedMinutes: number
}

export function mergeDiscordRpcConfig(
  config?: Partial<DiscordRpcConfig>
): DiscordRpcConfig {
  return {
    ...DEFAULT_DISCORD_RPC_CONFIG,
    ...(config ?? {})
  }
}

export function formatDurationForRpc(mins: number): string {
  const safeMins = Math.max(0, Math.floor(mins))
  const h = Math.floor(safeMins / 60)
  const m = safeMins % 60

  if (h === 0) {
    return `${m}m`
  }

  if (m === 0) {
    return `${h}h`
  }

  return `${h}h${m}m`
}

export function formatInstallDateForRpc(
  installedAt: string | undefined
): string | undefined {
  if (!installedAt) {
    return undefined
  }

  const installedDate = new Date(installedAt)
  if (Number.isNaN(installedDate.getTime())) {
    return undefined
  }

  return new Intl.DateTimeFormat('en-US', {
    day: 'numeric',
    month: 'short',
    year: 'numeric'
  }).format(installedDate)
}

export function formatPlaytimeSinceInstallForRpc(
  mins: number,
  installedAt: string | undefined
): string {
  const playedFor = `Played for ${formatDurationForRpc(mins)}`
  const installDate = formatInstallDateForRpc(installedAt)

  if (!installDate) {
    return playedFor
  }

  return `${playedFor} since ${installDate}`
}

export function getVndbDevelopersSummary(match?: VndbGameMatch | null): string {
  const developers = match?.developers?.filter(Boolean) ?? []
  if (!developers.length) {
    return ''
  }
  const visible = developers.slice(0, 2).join(', ')
  return developers.length <= 2
    ? visible
    : `${visible} +${developers.length - 2}`
}

export function getVndbTargetId(match?: VndbGameMatch | null): string | null {
  return (
    match?.mainVndbId ??
    match?.mainRelation?.id ??
    match?.releaseVns?.[0]?.id ??
    match?.vndbId ??
    null
  )
}

export function isVndbCoverNsfw(match?: VndbGameMatch | null): boolean {
  if (!match) {
    return false
  }
  return (match.imageSexual ?? 0) >= 1 || (match.imageViolence ?? 0) >= 1
}

function resolveTitle(
  gameTitle: string,
  vndbMatch: VndbGameMatch | null | undefined,
  titleSource: DiscordRpcConfig['titleSource']
): string {
  if (!vndbMatch) {
    return gameTitle
  }
  if (titleSource === 'game') {
    return gameTitle
  }
  if (titleSource === 'original') {
    return vndbMatch.originalTitle || vndbMatch.vndbTitle || gameTitle
  }
  return vndbMatch.vndbTitle || gameTitle
}

function clampDiscordField(value: string): string | undefined {
  const cleaned = value
    .replace(/\s*[•|—-]\s*(?=[•|—-]\s*|$)/g, ' ')
    .replace(/^\s*[•|—-]+\s*/, '')
    .replace(/\s*[•|—-]+\s*$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim()

  if (!cleaned) {
    return undefined
  }

  const trimmed = cleaned.length > 128 ? `${cleaned.slice(0, 125)}...` : cleaned
  return trimmed.length >= 2 ? trimmed : `${trimmed} `
}

function formatProgressForRpc(
  totalPlayedMinutes: number,
  match?: VndbGameMatch | null
): string {
  const lengthMinutes = match?.lengthMinutes
  if (!lengthMinutes || lengthMinutes <= 0) {
    return ''
  }
  const percent = Math.min(
    100,
    Math.round((Math.max(0, totalPlayedMinutes) / lengthMinutes) * 100)
  )
  return `${percent}%`
}

function formatRatingForRpc(match?: VndbGameMatch | null): string {
  const raw = match?.rating ?? match?.average
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return ''
  }
  return `${(raw / 10).toFixed(2)}/10`
}

function formatLengthForRpc(match?: VndbGameMatch | null): string {
  if (match?.lengthMinutes && match.lengthMinutes > 0) {
    return formatDurationForRpc(match.lengthMinutes)
  }
  if (match?.length && match.length in VNDB_LENGTH_LABELS) {
    return VNDB_LENGTH_LABELS[match.length]
  }
  return ''
}

export function renderDiscordTemplate(
  template: string,
  tokens: Record<string, string>
): string | undefined {
  if (!template.trim()) {
    return undefined
  }
  const rendered = template.replace(
    /\{([a-zA-Z0-9_]+)\}/g,
    (_match, key: string) => {
      return tokens[key] ?? ''
    }
  )
  return clampDiscordField(rendered)
}

export function buildDiscordActivity(
  input: BuildDiscordActivityInput
): DiscordActivityPayload | null {
  const privacy: DiscordRpcPrivacyMode =
    input.privacy ?? input.gameInfo.overrides?.discordPrivacy ?? 'public'

  if (privacy === 'hidden') {
    return null
  }

  const config = mergeDiscordRpcConfig(input.config)
  const gameTitle = input.gameInfo.overrides?.title || input.gameInfo.title
  const vndbMatch = input.vndbMatch ?? null
  const title = resolveTitle(gameTitle, vndbMatch, config.titleSource)

  const coverUrl =
    input.gameInfo.overrides?.art_square ||
    input.gameInfo.art_icon ||
    input.gameInfo.art_square ||
    vndbMatch?.imageUrl ||
    ''

  const shouldHideCover =
    privacy === 'hide-cover' ||
    privacy === 'title-only' ||
    (config.hideNsfwCovers && isVndbCoverNsfw(vndbMatch))

  const hasValidCover = !shouldHideCover && coverUrl.startsWith('http')
  const largeImageKey = hasValidCover ? coverUrl : DISCORD_RPC_PLACEHOLDER_IMAGE

  if (privacy === 'title-only') {
    return {
      name: title,
      type: 0,
      ...(config.showElapsedTimer ? { startTimestamp: input.startedAt } : {}),
      statusDisplayType: 0,
      largeImageKey: DISCORD_RPC_PLACEHOLDER_IMAGE,
      largeImageText: title
    }
  }

  const developer = getVndbDevelopersSummary(vndbMatch)
  const route = config.enableWindowTitleParsing
    ? (input.route?.trim() ?? '')
    : ''
  const totalPlayed = formatDurationForRpc(input.totalPlayedMinutes)
  const sessionPlayed = formatDurationForRpc(input.sessionPlayedMinutes)
  const playtimeSummary = formatPlaytimeSinceInstallForRpc(
    input.totalPlayedMinutes,
    input.gameInfo.install?.installed_at
  )
  const progress = formatProgressForRpc(input.totalPlayedMinutes, vndbMatch)
  const rating = formatRatingForRpc(vndbMatch)
  const length = formatLengthForRpc(vndbMatch)

  const tokens: Record<string, string> = {
    title,
    developer,
    route,
    chapter: route,
    routeOrDeveloper: route || developer,
    totalPlayed,
    sessionPlayed,
    playtimeSummary,
    progress,
    rating,
    length
  }

  const details = renderDiscordTemplate(config.detailsTemplate, tokens)
  const state = renderDiscordTemplate(config.stateTemplate, tokens)
  const largeImageText =
    (hasValidCover
      ? renderDiscordTemplate(config.largeImageTextTemplate, tokens)
      : undefined) ?? (hasValidCover ? title : 'Heroic Games Launcher')

  const vndbId = config.showVndbButton ? getVndbTargetId(vndbMatch) : null
  const buttons: DiscordActivityButton[] | undefined = vndbId
    ? [{ label: 'View on VNDB', url: `https://vndb.org/${vndbId}` }]
    : undefined

  return {
    name: title,
    type: 0,
    ...(config.showElapsedTimer ? { startTimestamp: input.startedAt } : {}),
    ...(details ? { details } : {}),
    ...(state ? { state } : {}),
    statusDisplayType: 0,
    largeImageKey,
    largeImageText,
    ...(buttons ? { buttons } : {})
  }
}
