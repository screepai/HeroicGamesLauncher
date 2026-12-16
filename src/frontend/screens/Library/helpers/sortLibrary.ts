import type { GameInfo } from 'common/types'

/** Compute the display order once per game, including the optional install groups. */
export function sortLibrary(
  games: GameInfo[],
  descending = false,
  installing?: ReadonlySet<string>
): GameInfo[] {
  const entries = games.map((game) => {
    // Cached games can lack a title. Preserve the existing article handling.
    const title = game.overrides?.title || game.title || game.app_name || ''
    const group =
      !installing || game.is_installed
        ? 0
        : installing.has(game.app_name)
          ? 1
          : 2
    return { game, group, key: title.toUpperCase().replace('THE ', '') }
  })

  const direction = descending ? -1 : 1
  entries.sort(
    (a, b) => a.group - b.group || direction * a.key.localeCompare(b.key)
  )
  return entries.map(({ game }) => game)
}
