import { useCallback, useEffect, useState } from 'react'
import type { Runner } from 'common/types'
import type { GameFilesSourcesResponse } from 'common/types/gameFiles'

export interface GameFilesSourcesState {
  /** Null until the first answer (or failure) arrives. */
  sources: GameFilesSourcesResponse | null
  /** The handler threw (not registered yet); the panel falls back to "installed means local". */
  failed: boolean
  refresh: () => void
}

/** Decides whether the Files tab exists, and what each side can do. */
export function useGameFilesSources(
  appName: string,
  runner: Runner,
  isInstalled: boolean
): GameFilesSourcesState {
  const [sources, setSources] = useState<GameFilesSourcesResponse | null>(null)
  const [failed, setFailed] = useState(false)
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    let cancelled = false
    setSources(null)
    setFailed(false)
    void (async () => {
      try {
        const result = await window.api.gameFiles.sources(appName, runner)
        if (cancelled) return
        setSources(result)
      } catch {
        if (cancelled) return
        setFailed(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [appName, runner, isInstalled, nonce])

  const refresh = useCallback(() => setNonce((value) => value + 1), [])

  return { sources, failed, refresh }
}

/** Whether the "Files" tab should be offered. Optimistic for installed games while loading. */
export function shouldShowFilesTab(
  state: Pick<GameFilesSourcesState, 'sources' | 'failed'>,
  isInstalled: boolean
): boolean {
  if (state.sources) {
    return state.sources.local.available || state.sources.nas.available
  }
  return isInstalled
}
