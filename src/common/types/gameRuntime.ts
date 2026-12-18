export interface GameRuntimeState {
  running: boolean
  operation: string | null
}

export interface GameRuntimeChangedEvent extends GameRuntimeState {
  appName: string
}
