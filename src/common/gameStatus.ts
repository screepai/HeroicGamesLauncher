import type { Status } from './types'

// The IPC and UI share Status. Only operations belong in libraryStatus.
// Keep this exhaustive so adding a status requires deciding its lifecycle.
export const gameStatusKind = {
  queued: 'operation',
  installing: 'operation',
  importing: 'operation',
  updating: 'operation',
  uninstalling: 'operation',
  repairing: 'operation',
  moving: 'operation',
  extracting: 'operation',
  'syncing-saves': 'operation',
  winetricks: 'operation',
  redist: 'operation',
  launching: 'operation',
  playing: 'operation',
  done: 'terminal',
  error: 'terminal',
  canceled: 'terminal',
  notAvailable: 'display',
  notSupportedGame: 'display',
  notInstalled: 'display',
  installed: 'display'
} as const satisfies Record<Status, 'operation' | 'terminal' | 'display'>

export function isGameOperation(status: Status) {
  return gameStatusKind[status] === 'operation'
}

// Queue membership and imports block conflicting actions but do not prevent sleep.
export function preventsSleep(status: Status) {
  return (
    isGameOperation(status) && status !== 'queued' && status !== 'importing'
  )
}
