import { useEffect, useMemo, useState } from 'react'
import type { GameInfo, GameStatus } from 'common/types'
import { probeGameAvailability } from 'frontend/hooks/constants'

// Off-screen cards no longer mount to populate the availability filter. Only
// scan when requested and limit concurrent filesystem / store probes.
export function useAvailabilityFilter(
  games: GameInfo[],
  operations: GameStatus[],
  enabled: boolean
) {
  const [missing, setMissing] = useState<Set<GameInfo>>(() => new Set())
  const checked = useMemo(
    () => (enabled ? new WeakMap<GameInfo, boolean>() : null),
    [enabled]
  )

  useEffect(() => {
    if (!checked) {
      setMissing((previous) => (previous.size ? new Set() : previous))
      return
    }

    const controller = new AbortController()
    const busy = new Set(operations.map(({ appName }) => appName))
    const absent = new Set<GameInfo>()
    const remaining = games.values()
    const checkNext = async () => {
      for (const game of remaining) {
        if (controller.signal.aborted) return
        if (!game.is_installed || game.thirdPartyManagedApp) continue
        if (busy.has(game.app_name)) {
          checked.delete(game)
          continue
        }
        let available = checked.get(game)
        if (available === undefined) {
          available = await probeGameAvailability(game.app_name, game.runner)
          if (controller.signal.aborted) return
          if (available === undefined) continue
          checked.set(game, available)
        }
        if (!available) absent.add(game)
      }
    }
    void Promise.all(Array.from({ length: 4 }, checkNext)).then(() => {
      if (controller.signal.aborted) return
      setMissing((previous) =>
        previous.size === absent.size &&
        [...previous].every((game) => absent.has(game))
          ? previous
          : absent
      )
    })
    return () => controller.abort()
  }, [games, operations, checked])

  return useMemo(
    () =>
      enabled && missing.size
        ? games.filter((game) => !missing.has(game))
        : games,
    [enabled, games, missing]
  )
}
