import type { GameInfo } from 'common/types'
import type { VndbGameMatch } from 'common/types/vndb'
import { getVndbMatchKey } from 'common/vndb'
import { vndbMatchesCache } from 'frontend/state/rendererCaches'
import { useEffect, useState } from 'react'

/**
 * Loads the stored VNDB match of a game, follows later changes to it, and asks the backend to fill in any
 * missing details/releases (`vndb.hydrateMatch`). Hydration runs once per
 * game, not after every match update.
 */
export default function useVndbMatch(gameInfo: GameInfo, enabled = true) {
  const { app_name: appName, runner } = gameInfo
  const isActive = enabled && Boolean(gameInfo.isVisualNovel)
  const [match, setMatch] = useState<VndbGameMatch | null>(() => {
    if (!isActive) return null
    // Already known after the library was open: the page then renders its
    // screenshots and details at once instead of moving when they arrive.
    return (
      vndbMatchesCache.peek()?.[getVndbMatchKey({ appName, runner })] ?? null
    )
  })

  useEffect(() => {
    if (!isActive) {
      setMatch(null)
      return
    }

    let isMounted = true

    async function load() {
      const storedMatch = await window.api.vndb.getGameMatch({
        appName,
        runner
      })
      if (!isMounted) {
        return
      }

      setMatch(storedMatch)
      if (!storedMatch) {
        return
      }

      try {
        const hydratedMatch = await window.api.vndb.hydrateMatch({
          appName,
          runner
        })
        if (isMounted && hydratedMatch) {
          setMatch(hydratedMatch)
        }
      } catch (error) {
        console.error(error)
      }
    }

    load().catch((error) => {
      console.error(error)
      if (isMounted) {
        setMatch(null)
      }
    })

    const removeMatchesListener = window.api.vndb.onMatchesChanged(
      (_event, matches) =>
        setMatch(matches[getVndbMatchKey({ appName, runner })] ?? null)
    )

    return () => {
      isMounted = false
      removeMatchesListener()
    }
  }, [appName, isActive, runner])

  return { match, setMatch }
}
