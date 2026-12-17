// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import type { GameInfo } from './types'
import {
  DEFAULT_DISCORD_RPC_CONFIG,
  type DiscordRpcConfig,
  type DiscordRpcCustomButton,
  type DiscordRpcPrivacyMode,
  type DiscordRpcTimerMode
} from './types/discordRpc'
import type { VndbGameMatch } from './types/vndb'

export const DISCORD_RPC_PLACEHOLDER_IMAGE =
  'https://github.com/screepai/HeroicGamesLauncher/blob/main/public/imagekey.png?raw=true'

export interface DiscordRpcTokenDescriptor {
  token: string
  description: string
  sample: string
}

export const DISCORD_RPC_TOKENS: readonly DiscordRpcTokenDescriptor[] = [
  {
    token: 'title',
    description: 'Resolved display title (VNDB, original, or game title)',
    sample: 'Senren＊Banka'
  },
  {
    token: 'romanized',
    description: 'Romanized VNDB title (falls back to game title)',
    sample: 'Senren＊Banka'
  },
  {
    token: 'original',
    description: 'Original (Japanese) VNDB title',
    sample: '千恋＊万花'
  },
  {
    token: 'developer',
    description: 'VNDB developer summary',
    sample: 'Yuzusoft'
  },
  {
    token: 'route',
    description: 'Current route or chapter detected from the game window title',
    sample: 'Murasame Route'
  },
  {
    token: 'chapter',
    description: 'Alias for {route}',
    sample: 'Murasame Route'
  },
  {
    token: 'routeOrDeveloper',
    description: 'Current route if detected, otherwise the developer',
    sample: 'Murasame Route'
  },
  {
    token: 'totalPlayed',
    description: 'Total time played for this game',
    sample: '35h11m'
  },
  {
    token: 'sessionPlayed',
    description: 'Time played in the current session',
    sample: '1h20m'
  },
  {
    token: 'today',
    description: 'Time played today for this game',
    sample: '1h20m'
  },
  {
    token: 'playtimeSummary',
    description: 'Total playtime with install date summary',
    sample: 'Played for 35h11m since Jan 2, 2026'
  },
  {
    token: 'progress',
    description:
      'Estimated completion percentage vs. VNDB length (hidden at 100%+)',
    sample: '78%'
  },
  {
    token: 'length',
    description: 'VNDB estimated reading length',
    sample: '45h'
  },
  {
    token: 'rating',
    description: 'VNDB community rating out of 10',
    sample: '8.30/10'
  },
  {
    token: 'status',
    description:
      "User's VNDB list status (Playing, Finished, Stalled, Dropped, Wishlist)",
    sample: 'Playing'
  },
  {
    token: 'engine',
    description: 'Detected visual novel engine',
    sample: 'SiglusEngine'
  },
  {
    token: 'year',
    description: 'Release year from VNDB',
    sample: '2016'
  },
  {
    token: 'vndb',
    description: 'VNDB page URL for this visual novel',
    sample: 'https://vndb.org/v19073'
  }
]

const VNDB_LENGTH_LABELS: Record<number, string> = {
  1: 'Very short (<2h)',
  2: 'Short (2-10h)',
  3: 'Medium (10-30h)',
  4: 'Long (30-50h)',
  5: 'Very long (>50h)'
}

const TEMPLATE_SEPARATORS = [' - ', ' — ', '•', '·', '|', '・'] as const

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
  smallImageKey?: string
  smallImageText?: string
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
  now?: number
  totalPlayedMinutes: number
  sessionPlayedMinutes: number
  todayPlayedMinutes?: number | null
  status?: string | null
  engine?: string | null
  paused?: boolean
}

export function mergeDiscordRpcConfig(
  config?: Partial<DiscordRpcConfig>
): DiscordRpcConfig {
  return {
    ...DEFAULT_DISCORD_RPC_CONFIG,
    ...(config ?? {})
  }
}

export function resolveDiscordTimerMode(
  config: Pick<DiscordRpcConfig, 'timerMode' | 'showElapsedTimer'>
): DiscordRpcTimerMode {
  if (
    config.timerMode === 'session' ||
    config.timerMode === 'total' ||
    config.timerMode === 'off'
  ) {
    return config.timerMode
  }
  return config.showElapsedTimer ? 'session' : 'off'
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
  const cleaned = value.replace(/\s{2,}/g, ' ').trim()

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
  const safePlayed = Math.max(0, totalPlayedMinutes)
  if (safePlayed >= lengthMinutes) {
    return ''
  }
  const percent = Math.floor((safePlayed / lengthMinutes) * 100)
  if (percent >= 100) {
    return ''
  }
  return `${percent}%`
}

function formatYearForRpc(match?: VndbGameMatch | null): string {
  const released = match?.released?.trim()
  if (!released) {
    return ''
  }
  const yearMatch = /^(\d{4})/.exec(released)
  return yearMatch ? yearMatch[1] : ''
}

function capitalizeStatus(status?: string | null): string {
  const trimmed = status?.trim()
  if (!trimmed) {
    return ''
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1)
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

function splitTemplateSegments(
  template: string
): Array<{ sep: string; segment: string }> {
  const out: Array<{ sep: string; segment: string }> = []
  let sep = ''
  let rest = template

  while (true) {
    let bestIndex = -1
    let bestSep = ''
    for (const candidate of TEMPLATE_SEPARATORS) {
      const idx = rest.indexOf(candidate)
      if (idx !== -1 && (bestIndex === -1 || idx < bestIndex)) {
        bestIndex = idx
        bestSep = candidate
      }
    }
    if (bestIndex === -1) {
      out.push({ sep, segment: rest })
      return out
    }
    out.push({ sep, segment: rest.slice(0, bestIndex) })
    sep = bestSep
    rest = rest.slice(bestIndex + bestSep.length)
  }
}

function fillTemplateSegment(
  segment: string,
  tokens: Record<string, string>
): string | null {
  let out = ''
  let known = 0
  let filled = 0
  let rest = segment

  while (true) {
    const open = rest.indexOf('{')
    if (open === -1) {
      out += rest
      break
    }
    out += rest.slice(0, open)
    const after = rest.slice(open + 1)
    const close = after.indexOf('}')
    if (close === -1) {
      out += rest.slice(open)
      break
    }
    const key = after.slice(0, close)
    if (Object.prototype.hasOwnProperty.call(tokens, key)) {
      const value = tokens[key]
      known += 1
      if (value.length > 0) {
        filled += 1
      }
      out += value
    } else {
      out += rest.slice(open, open + close + 2)
    }
    rest = after.slice(close + 1)
  }

  const normalized = out.trim().split(/\s+/).filter(Boolean).join(' ')
  if (!normalized || (known > 0 && filled === 0)) {
    return null
  }
  return normalized
}

function fillDiscordTemplate(
  template: string,
  tokens: Record<string, string>
): string {
  if (!template.trim()) {
    return ''
  }

  let out = ''
  for (const { sep, segment } of splitTemplateSegments(template)) {
    const text = fillTemplateSegment(segment, tokens)
    if (!text) {
      continue
    }
    if (out.length > 0) {
      out += sep === '・' ? '・' : ` ${sep.trim()} `
    }
    out += text
  }
  return out
}

export function renderDiscordTemplate(
  template: string,
  tokens: Record<string, string>
): string | undefined {
  const filled = fillDiscordTemplate(template, tokens)
  return clampDiscordField(filled)
}

function resolveDiscordButtons(
  customButtons: DiscordRpcCustomButton[] | undefined,
  tokens: Record<string, string>,
  showVndbButton: boolean,
  vndbId: string | null
): DiscordActivityButton[] | undefined {
  const validCustom: DiscordActivityButton[] = []
  for (const button of customButtons ?? []) {
    if (validCustom.length >= 2) {
      break
    }
    const rawLabel = fillDiscordTemplate(button.label ?? '', tokens)
    const label = Array.from(rawLabel).slice(0, 32).join('').trim()
    const url = fillDiscordTemplate(button.url ?? '', tokens).replace(
      /\s+/g,
      ''
    )
    const isHttpUrl = url.startsWith('https://') || url.startsWith('http://')
    if (label && isHttpUrl) {
      validCustom.push({ label, url })
    }
  }

  if (validCustom.length > 0) {
    return validCustom
  }

  if (showVndbButton && vndbId) {
    return [{ label: 'View on VNDB', url: `https://vndb.org/${vndbId}` }]
  }

  return undefined
}

function resolveSmallIcon(
  smallIcon: string,
  smallTextTemplate: string,
  tokens: Record<string, string>
): { smallImageKey?: string; smallImageText?: string } {
  const trimmedIcon = smallIcon.trim()
  if (!trimmedIcon) {
    return {}
  }

  let smallImageKey: string | undefined
  if (trimmedIcon === 'app') {
    smallImageKey = DISCORD_RPC_PLACEHOLDER_IMAGE
  } else if (
    trimmedIcon.startsWith('https://') ||
    trimmedIcon.startsWith('http://')
  ) {
    smallImageKey = trimmedIcon
  } else {
    return {}
  }

  const trimmedTextTemplate = smallTextTemplate.trim()
  const smallImageText =
    trimmedIcon === 'app' && !trimmedTextTemplate
      ? 'Heroic'
      : renderDiscordTemplate(smallTextTemplate, tokens)

  return {
    smallImageKey,
    ...(smallImageText ? { smallImageText } : {})
  }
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
  const timerMode = resolveDiscordTimerMode(config)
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
      ...(timerMode !== 'off' && !input.paused
        ? { startTimestamp: input.startedAt }
        : {}),
      ...(input.paused ? { state: 'Paused' } : {}),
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
  const today =
    typeof input.todayPlayedMinutes === 'number' &&
    Number.isFinite(input.todayPlayedMinutes) &&
    input.todayPlayedMinutes > 0
      ? formatDurationForRpc(input.todayPlayedMinutes)
      : ''
  const playtimeSummary = formatPlaytimeSinceInstallForRpc(
    input.totalPlayedMinutes,
    input.gameInfo.install?.installed_at
  )
  const progress = formatProgressForRpc(input.totalPlayedMinutes, vndbMatch)
  const rating = formatRatingForRpc(vndbMatch)
  const length = formatLengthForRpc(vndbMatch)
  const status = capitalizeStatus(input.status)
  const engine = input.engine?.trim() ?? ''
  const year = formatYearForRpc(vndbMatch)
  const original = vndbMatch?.originalTitle?.trim() ?? ''
  const romanized = vndbMatch?.vndbTitle?.trim() || gameTitle
  const targetVndbId = getVndbTargetId(vndbMatch)
  const vndb = targetVndbId ? `https://vndb.org/${targetVndbId}` : ''

  const tokens: Record<string, string> = {
    title,
    romanized,
    original,
    developer,
    route,
    chapter: route,
    routeOrDeveloper: route || developer,
    totalPlayed,
    sessionPlayed,
    today,
    playtimeSummary,
    progress,
    rating,
    length,
    status,
    engine,
    year,
    vndb
  }

  const name = renderDiscordTemplate(config.nameTemplate, tokens) ?? title
  const details = renderDiscordTemplate(config.detailsTemplate, tokens)
  const rawState = renderDiscordTemplate(config.stateTemplate, tokens)
  const state = input.paused
    ? clampDiscordField(rawState ? `Paused • ${rawState}` : 'Paused')
    : rawState
  const largeImageText =
    (hasValidCover
      ? renderDiscordTemplate(config.largeImageTextTemplate, tokens)
      : undefined) ?? (hasValidCover ? title : 'Heroic Games Launcher')

  const smallIconFields = resolveSmallIcon(
    config.smallIcon,
    config.smallTextTemplate,
    tokens
  )

  const buttons = resolveDiscordButtons(
    config.buttons,
    tokens,
    config.showVndbButton,
    targetVndbId
  )

  const now = input.now ?? Date.now()
  let startTimestamp: number | undefined
  if (!input.paused) {
    if (timerMode === 'total') {
      startTimestamp = now - Math.max(0, input.totalPlayedMinutes) * 60_000
    } else if (timerMode === 'session') {
      startTimestamp = input.startedAt
    }
  }

  return {
    name,
    type: 0,
    ...(startTimestamp !== undefined ? { startTimestamp } : {}),
    ...(details ? { details } : {}),
    ...(state ? { state } : {}),
    statusDisplayType: 0,
    largeImageKey,
    largeImageText,
    ...smallIconFields,
    ...(buttons ? { buttons } : {})
  }
}
