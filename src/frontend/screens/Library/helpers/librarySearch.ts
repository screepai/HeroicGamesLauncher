import type { GameInfo } from 'common/types'
import type { VndbGameMatch } from 'common/types/vndb'
import { getGameVndbMatchKey, getVndbSearchNames } from './vndbSearchNames'

export const normalizeTitle = (title: string) =>
  title.replace(/[^\w\s]/g, '').toLowerCase()

// The grid and autocomplete search the same VNDB snapshots. Replacing a match
// invalidates its entry, and discarded snapshots can be garbage collected.
const searchNames = new WeakMap<VndbGameMatch, string[]>()

export function matchesLibrarySearch(
  game: GameInfo,
  normalizedQuery: string,
  matches?: Record<string, VndbGameMatch>
): boolean {
  if (!normalizedQuery) return true
  const title = game.overrides?.title || game.title || ''
  if (normalizeTitle(title).includes(normalizedQuery)) return true
  if (!game.isVisualNovel || !matches) return false

  const match = matches[getGameVndbMatchKey(game)]
  if (!match) return false
  let names = searchNames.get(match)
  if (!names) {
    names = getVndbSearchNames(match).map(normalizeTitle)
    searchNames.set(match, names)
  }
  return names.some((name) => name.includes(normalizedQuery))
}
