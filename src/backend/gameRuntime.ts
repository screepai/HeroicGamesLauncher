import { gameStatusKind } from 'common/gameStatus'
import type { GameStatus, Status } from 'common/types'
import type { GameRuntimeState } from 'common/types/gameRuntime'
import { backendEvents } from './backend_events'
import { sendFrontendMessage } from './ipc'
import { getActiveSessionState } from './reading_log/sessionTracker'

export type GameBusyReason = 'running' | 'operation'

export class GameBusyError extends Error {
  readonly appName: string
  readonly reason: GameBusyReason
  readonly activeOperation: string | null

  constructor(
    appName: string,
    reason: GameBusyReason,
    options?: {
      title?: string
      activeOperation?: string | null
    }
  ) {
    const subject = options?.title?.trim() || appName
    const activeOperation = options?.activeOperation ?? null
    const message =
      reason === 'running'
        ? `${subject} is running`
        : `${activeOperation || 'Another operation'} is already in progress`
    super(message)
    this.name = 'GameBusyError'
    this.appName = appName
    this.reason = reason
    this.activeOperation = activeOperation
  }
}

export interface GameOperationContext {
  readonly token: symbol
  setLabel: (label: string) => void
}

export interface GameOperationOptions {
  title?: string
  aliasIds?: string | readonly (string | undefined | null)[]
  lockToken?: symbol
}

interface ActiveOperationEntry {
  label: string
  token: symbol
}

const RUNNING_STATUSES = new Set<Status>(['launching', 'playing'])

const runningApps = new Set<string>()
const activeOperations = new Map<string, ActiveOperationEntry>()

function collectAppIds(
  appName: string,
  aliasIds?: string | readonly (string | undefined | null)[]
): string[] {
  if (!aliasIds) {
    return [appName]
  }
  const ids = [appName]
  const extras = typeof aliasIds === 'string' ? [aliasIds] : aliasIds
  for (const id of extras) {
    if (id && id !== appName && !ids.includes(id)) {
      ids.push(id)
    }
  }
  return ids
}

function emitGameRuntimeChanged(appName: string): void {
  sendFrontendMessage('gameRuntime.changed', {
    appName,
    running: isGameRunning(appName),
    operation: getGameOperation(appName)
  })
}

export function recordGameStatusUpdate(
  payload: Pick<GameStatus, 'appName' | 'status'>
): void {
  const { appName, status } = payload
  if (!appName) {
    return
  }

  const wasRunning = runningApps.has(appName)
  let changed = false

  if (RUNNING_STATUSES.has(status)) {
    if (!wasRunning) {
      runningApps.add(appName)
      changed = true
    }
  } else if (gameStatusKind[status] === 'terminal') {
    if (wasRunning) {
      runningApps.delete(appName)
      changed = true
    }
  }

  if (changed) {
    emitGameRuntimeChanged(appName)
  }
}

backendEvents.on('gameStatusUpdate', recordGameStatusUpdate)

export function isGameRunning(
  appName: string,
  aliasIds?: string | readonly (string | undefined | null)[]
): boolean {
  const ids = collectAppIds(appName, aliasIds)
  for (const id of ids) {
    if (runningApps.has(id)) {
      return true
    }
  }

  const activeSession = getActiveSessionState()
  if (!activeSession) {
    return false
  }

  return ids.includes(activeSession.appName)
}

export function getGameOperation(
  appName: string,
  aliasIds?: string | readonly (string | undefined | null)[]
): string | null {
  const ids = collectAppIds(appName, aliasIds)
  for (const id of ids) {
    const entry = activeOperations.get(id)
    if (entry) {
      return entry.label
    }
  }
  return null
}

export function getGameRuntimeState(appName: string): GameRuntimeState {
  return {
    running: isGameRunning(appName),
    operation: getGameOperation(appName)
  }
}

function acquireOperationLock(
  appName: string,
  label: string,
  options?: GameOperationOptions
): {
  token: symbol
  reentrant: boolean
  previousLabel?: string
  setLabel: (nextLabel: string) => void
  release: () => void
} {
  if (isGameRunning(appName, options?.aliasIds)) {
    throw new GameBusyError(appName, 'running', { title: options?.title })
  }

  const ids = collectAppIds(appName, options?.aliasIds)
  let matchedReentrantEntry: ActiveOperationEntry | null = null

  for (const id of ids) {
    const existing = activeOperations.get(id)
    if (!existing) {
      continue
    }
    if (options?.lockToken && existing.token === options.lockToken) {
      matchedReentrantEntry = existing
      continue
    }
    throw new GameBusyError(appName, 'operation', {
      title: options?.title,
      activeOperation: existing.label
    })
  }

  if (matchedReentrantEntry) {
    const ownerToken = matchedReentrantEntry.token
    const previousLabel = matchedReentrantEntry.label
    const setLabel = (nextLabel: string) => {
      const current = activeOperations.get(appName)
      if (!current || current.token !== ownerToken) {
        return
      }
      if (current.label !== nextLabel) {
        current.label = nextLabel
        emitGameRuntimeChanged(appName)
      }
    }

    return {
      token: ownerToken,
      reentrant: true,
      previousLabel,
      setLabel,
      release: () => {
        // Outer owner releases the lock; restore label if unchanged ownership
        const current = activeOperations.get(appName)
        if (
          current &&
          current.token === ownerToken &&
          current.label !== previousLabel
        ) {
          current.label = previousLabel
          emitGameRuntimeChanged(appName)
        }
      }
    }
  }

  const token = Symbol(`gameOperation:${appName}`)
  const entry: ActiveOperationEntry = { label, token }
  activeOperations.set(appName, entry)
  emitGameRuntimeChanged(appName)

  const setLabel = (nextLabel: string) => {
    const current = activeOperations.get(appName)
    if (!current || current.token !== token) {
      return
    }
    if (current.label !== nextLabel) {
      current.label = nextLabel
      emitGameRuntimeChanged(appName)
    }
  }

  const release = () => {
    const current = activeOperations.get(appName)
    if (current && current.token === token) {
      activeOperations.delete(appName)
      emitGameRuntimeChanged(appName)
    }
  }

  return { token, reentrant: false, setLabel, release }
}

export async function withGameOperation<T>(
  appName: string,
  label: string,
  fn: (ctx: GameOperationContext) => Promise<T> | T,
  options?: GameOperationOptions
): Promise<T> {
  const lock = acquireOperationLock(appName, label, options)
  try {
    return await fn({ token: lock.token, setLabel: lock.setLabel })
  } finally {
    lock.release()
  }
}

export function withGameOperationSync<T>(
  appName: string,
  label: string,
  fn: (ctx: GameOperationContext) => T,
  options?: GameOperationOptions
): T {
  const lock = acquireOperationLock(appName, label, options)
  try {
    return fn({ token: lock.token, setLabel: lock.setLabel })
  } finally {
    lock.release()
  }
}

export function resetGameRuntimeForTest(): void {
  runningApps.clear()
  activeOperations.clear()
}
