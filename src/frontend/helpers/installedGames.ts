import type { GameInfo, InstalledInfo } from 'common/types'

/** Enrich a fresh store snapshot in one pass. Preserve each store's tie-break. */
export function attachInstalledGames(
  games: GameInfo[],
  installed: InstalledInfo[],
  duplicate: 'first' | 'last'
) {
  if (!games.length || !installed.length) return
  const byName = new Map<string, InstalledInfo>()
  for (const entry of installed) {
    if (entry.appName === undefined) continue
    if (duplicate === 'last' || !byName.has(entry.appName)) {
      byName.set(entry.appName, entry)
    }
  }
  for (const game of games) {
    const info = byName.get(game.app_name)
    if (info) {
      game.install = info
      game.is_installed = true
    }
  }
}
