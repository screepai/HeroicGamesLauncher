import type { GameInfo } from 'common/types'

type CategorySection = {
  name: string
  games: GameInfo[]
}

/** Preserve category order and the filtered library's sort order within each section. */
export function groupGamesByCategory(
  library: GameInfo[],
  order: string[],
  categories: Record<string, string[]>,
  uncategorizedLabel: string
): CategorySection[] {
  const sections = order.map((name): CategorySection => ({ name, games: [] }))
  const memberships = new Map<string, CategorySection[]>()
  for (const section of sections) {
    for (const id of new Set(categories[section.name])) {
      const existing = memberships.get(id)
      if (existing) existing.push(section)
      else memberships.set(id, [section])
    }
  }

  const uncategorized: GameInfo[] = []
  for (const game of library) {
    const targets = memberships.get(`${game.app_name}_${game.runner}`)
    if (targets) {
      for (const section of targets) section.games.push(game)
    } else {
      uncategorized.push(game)
    }
  }
  if (uncategorized.length) {
    sections.push({ name: uncategorizedLabel, games: uncategorized })
  }
  return sections.filter((section) => section.games.length > 0)
}
