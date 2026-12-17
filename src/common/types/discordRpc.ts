export type DiscordRpcPrivacyMode =
  | 'public'
  | 'hide-cover'
  | 'title-only'
  | 'hidden'

export type DiscordRpcTitleSource = 'vndb' | 'original' | 'game'

export type DiscordRpcTimerMode = 'session' | 'total' | 'off'

export interface DiscordRpcCustomButton {
  label: string
  url: string
}

export interface DiscordRpcConfig {
  titleSource: DiscordRpcTitleSource
  nameTemplate: string
  detailsTemplate: string
  stateTemplate: string
  largeImageTextTemplate: string
  smallIcon: string
  smallTextTemplate: string
  showVndbButton: boolean
  buttons: DiscordRpcCustomButton[]
  showElapsedTimer: boolean
  timerMode?: DiscordRpcTimerMode
  hideNsfwCovers: boolean
  enableWindowTitleParsing: boolean
}

export const DEFAULT_DISCORD_RPC_CONFIG: DiscordRpcConfig = {
  titleSource: 'vndb',
  nameTemplate: '{title}',
  detailsTemplate: '{routeOrDeveloper}',
  stateTemplate: '{playtimeSummary}',
  largeImageTextTemplate: '{title}',
  smallIcon: '',
  smallTextTemplate: '',
  showVndbButton: true,
  buttons: [],
  showElapsedTimer: true,
  hideNsfwCovers: false,
  enableWindowTitleParsing: true
}
