import { useCallback, useEffect, useRef, useState } from 'react'
import type { Runner } from 'common/types'
import type { WalkthroughProgress } from 'common/walkthroughProgress'

export type ProgressActionError =
  | { kind: 'step'; stepId: string }
  | { kind: 'route' }
  | { kind: 'reset' }

const EMPTY: WalkthroughProgress = { checked: [], updatedAt: '' }

function withChecked(
  progress: WalkthroughProgress,
  id: string,
  checked: boolean
): WalkthroughProgress {
  const rest = progress.checked.filter((item) => item !== id)
  return { ...progress, checked: checked ? [...rest, id] : rest }
}

function withRoute(
  progress: WalkthroughProgress,
  routeIndex: number | null
): WalkthroughProgress {
  const next = { ...progress }
  delete next.currentRoute
  return routeIndex === null ? next : { ...next, currentRoute: routeIndex }
}

export interface WalkthroughProgressApi {
  /** Null until the first load finishes. */
  progress: WalkthroughProgress | null
  loadFailed: boolean
  actionError: ProgressActionError | null
  /** Bumps on every tick the user makes, so the view can follow "Next". */
  tickCount: number
  toggleStep: (id: string, checked: boolean) => void
  setCurrentRoute: (routeIndex: number | null) => void
  reset: () => Promise<boolean>
}

/**
 * Loads and edits the saved progress for one guide. Edits are optimistic: the
 * UI changes at once and is rolled back (with `actionError` set) if saving fails.
 */
export function useWalkthroughProgress(
  appName: string,
  runner: Runner,
  url: string
): WalkthroughProgressApi {
  const [progress, setProgress] = useState<WalkthroughProgress | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [actionError, setActionError] = useState<ProgressActionError | null>(
    null
  )
  const [tickCount, setTickCount] = useState(0)
  const inFlight = useRef(0)
  const generation = useRef(0)

  useEffect(() => {
    const id = ++generation.current
    setProgress(null)
    setLoadFailed(false)
    setActionError(null)
    if (!url) return
    window.api.walkthrough
      .getProgress(appName, runner, url)
      .then((loaded) => {
        if (id === generation.current) setProgress(loaded)
      })
      .catch((err: unknown) => {
        if (id !== generation.current) return
        console.error(err)
        setProgress(EMPTY)
        setLoadFailed(true)
      })
    return () => {
      generation.current += 1
    }
  }, [appName, runner, url])

  useEffect(() => {
    if (!actionError) return
    const timer = window.setTimeout(() => setActionError(null), 6000)
    return () => window.clearTimeout(timer)
  }, [actionError])

  /** Runs one save; the saved result only replaces local state when nothing else is pending. */
  const mutate = useCallback(
    async (
      optimistic: (p: WalkthroughProgress) => WalkthroughProgress,
      rollback: (p: WalkthroughProgress) => WalkthroughProgress,
      save: () => Promise<WalkthroughProgress>,
      error: ProgressActionError
    ): Promise<boolean> => {
      const id = generation.current
      setActionError(null)
      setProgress((p) => optimistic(p ?? EMPTY))
      inFlight.current += 1
      try {
        const saved = await save()
        inFlight.current -= 1
        if (id === generation.current && inFlight.current === 0) {
          setProgress(saved)
        }
        return true
      } catch (err) {
        inFlight.current -= 1
        console.error(err)
        if (id === generation.current) {
          setProgress((p) => rollback(p ?? EMPTY))
          setActionError(error)
        }
        return false
      }
    },
    []
  )

  const toggleStep = useCallback(
    (id: string, checked: boolean) => {
      setTickCount((count) => count + 1)
      void mutate(
        (p) => withChecked(p, id, checked),
        (p) => withChecked(p, id, !checked),
        () =>
          window.api.walkthrough.setStepChecked(
            appName,
            runner,
            url,
            id,
            checked
          ),
        { kind: 'step', stepId: id }
      )
    },
    [appName, runner, url, mutate]
  )

  const setCurrentRoute = useCallback(
    (routeIndex: number | null) => {
      const previous = progress?.currentRoute ?? null
      void mutate(
        (p) => withRoute(p, routeIndex),
        (p) => withRoute(p, previous),
        () =>
          window.api.walkthrough.setCurrentRoute(
            appName,
            runner,
            url,
            routeIndex
          ),
        { kind: 'route' }
      )
    },
    [appName, runner, url, mutate, progress?.currentRoute]
  )

  const reset = useCallback(async () => {
    const before = progress
    return mutate(
      () => EMPTY,
      (p) => before ?? p,
      () => window.api.walkthrough.resetProgress(appName, runner, url),
      { kind: 'reset' }
    )
  }, [appName, runner, url, mutate, progress])

  return {
    progress,
    loadFailed,
    actionError,
    tickCount,
    toggleStep,
    setCurrentRoute,
    reset
  }
}
