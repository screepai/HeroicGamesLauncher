import { useEffect, useState } from 'react'
import type { Runner } from 'common/types'
import type { WalkthroughLiveRoute } from 'common/types/walkthrough'

/** The route the running game shows, or null when this game is not running. */
export function useLiveRoute(
  appName: string,
  runner: Runner
): WalkthroughLiveRoute | null {
  const [live, setLive] = useState<WalkthroughLiveRoute | null>(null)

  useEffect(() => {
    let active = true
    let sawEvent = false
    const forThisGame = (route: WalkthroughLiveRoute | null) =>
      route && route.appName === appName && route.runner === runner
        ? route
        : null

    setLive(null)
    const unsubscribe = window.api.walkthrough.onLiveRouteChanged(
      (_event, route) => {
        sawEvent = true
        if (active) setLive(forThisGame(route))
      }
    )
    window.api.walkthrough
      .getLiveRoute()
      .then((route) => {
        // An event that arrived while we were asking is newer than this answer.
        if (active && !sawEvent) setLive(forThisGame(route))
      })
      .catch((err: unknown) => console.error(err))

    return () => {
      active = false
      unsubscribe()
    }
  }, [appName, runner])

  return live
}
