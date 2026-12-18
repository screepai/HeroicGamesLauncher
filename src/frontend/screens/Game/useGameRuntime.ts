import { useEffect, useState } from 'react'
import type { TFunction } from 'i18next'

/** What the backend says about a game right now. */
export interface GameRuntimeState {
  running: boolean
  /** A backend operation holding the game (offload, transfer…), or null. */
  operation: string | null
}

interface GameRuntimeApi {
  get: (appName: string) => Promise<unknown>
  onChanged: (listener: (...args: unknown[]) => void) => unknown
}

export const IDLE_RUNTIME: GameRuntimeState = {
  running: false,
  operation: null
}

// Not in the typed preload surface until the backend lands, so reach it here.
function getApi(): GameRuntimeApi | null {
  const api = (window as unknown as { api?: { gameRuntime?: GameRuntimeApi } })
    .api
  return api?.gameRuntime ?? null
}

/** Tolerates a missing or odd payload: anything unreadable means "idle". */
export function normalizeRuntime(raw: unknown): GameRuntimeState {
  if (!raw || typeof raw !== 'object') return IDLE_RUNTIME
  const { running, operation } = raw as {
    running?: unknown
    operation?: unknown
  }
  return {
    running: running === true,
    operation:
      typeof operation === 'string' && operation.length > 0 ? operation : null
  }
}

/** One-shot read for code outside React. Never throws. */
export async function readGameRuntime(
  appName: string
): Promise<GameRuntimeState> {
  try {
    const api = getApi()
    if (!api) return IDLE_RUNTIME
    return normalizeRuntime(await api.get(appName))
  } catch {
    return IDLE_RUNTIME
  }
}

/**
 * Live "is this game running / held by an operation" state. A missing API or
 * a throwing call reads as idle, so older backends keep working.
 */
export function useGameRuntime(appName: string): GameRuntimeState {
  const [state, setState] = useState<GameRuntimeState>(IDLE_RUNTIME)

  useEffect(() => {
    let active = true
    // An event newer than the initial read wins over that read.
    let eventSeen = false
    setState(IDLE_RUNTIME)

    void readGameRuntime(appName).then((next) => {
      if (active && !eventSeen) setState(next)
    })

    let unsubscribe: unknown
    try {
      unsubscribe = getApi()?.onChanged((...args: unknown[]) => {
        const payload = args.find(
          (arg): arg is { appName: string } =>
            Boolean(arg) &&
            typeof arg === 'object' &&
            (arg as { appName?: unknown }).appName !== undefined
        )
        if (!active || !payload || payload.appName !== appName) return
        eventSeen = true
        setState(normalizeRuntime(payload))
      })
    } catch {
      unsubscribe = undefined
    }

    return () => {
      active = false
      if (typeof unsubscribe === 'function') (unsubscribe as () => void)()
    }
  }, [appName])

  return state
}

/** Short helper text for why a game's files can't be changed, or null. */
export function getRuntimeBusyReason(
  t: TFunction,
  runtime: GameRuntimeState,
  localKind: 'offload' | 'transfer' | null = null
): string | null {
  if (runtime.running) return t('gameRuntime.running', 'Game is running')
  const operation = runtime.operation?.toLowerCase() ?? ''
  if (operation.includes('offload') || localKind === 'offload') {
    return t('gameRuntime.offload', 'Offload in progress')
  }
  if (operation.includes('upload')) {
    return t('gameRuntime.upload', 'Upload in progress')
  }
  if (operation.includes('download') || operation.includes('install')) {
    return t('gameRuntime.download', 'Download in progress')
  }
  if (operation.includes('extract')) {
    return t('gameRuntime.extract', 'Extraction in progress')
  }
  if (operation.includes('sync') || operation.includes('save')) {
    return t('gameRuntime.sync', 'Save sync in progress')
  }
  if (runtime.operation) {
    // The backend names the operation in plain English ("Removing local cache")
    return t('gameRuntime.operation', '{{operation}}…', {
      operation: runtime.operation
    })
  }
  return null
}
