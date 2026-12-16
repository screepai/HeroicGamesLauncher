export type DiscordRpcPrivacyMode =
  | 'public'
  | 'hide-cover'
  | 'title-only'
  | 'hidden'

export type DiscordRpcTitleSource = 'vndb' | 'original' | 'game'

export interface DiscordRpcConfig {
  titleSource: DiscordRpcTitleSource
  detailsTemplate: string
  stateTemplate: string
  largeImageTextTemplate: string
  showVndbButton: boolean
  showElapsedTimer: boolean
  hideNsfwCovers: boolean
  enableWindowTitleParsing: boolean
}

export const DEFAULT_DISCORD_RPC_CONFIG: DiscordRpcConfig = {
  titleSource: 'vndb',
  detailsTemplate: '{routeOrDeveloper}',
  stateTemplate: '{playtimeSummary}',
  largeImageTextTemplate: '{title}',
  showVndbButton: true,
  showElapsedTimer: true,
  hideNsfwCovers: false,
  enableWindowTitleParsing: true
}
