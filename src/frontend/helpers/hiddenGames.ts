import type { GameInfo, HiddenGame } from 'common/types'
import type { ContextType } from 'frontend/types'

// Hidden unless "Hidden" filter ticked
export const isHiddenByDefault = (game: GameInfo) =>
  !!game.licenseOnly || game.storeStatus === 'removed'

type HiddenGames = Pick<ContextType['hiddenGames'], 'list' | 'shown'>

/** Index once for a full library pass. Individual cards can use isGameHidden directly. */
export function createHiddenGameFilter(hidden: HiddenGames) {
  const hiddenNames = new Set(hidden.list.map((game) => game.appName))
  const shownNames = new Set(hidden.shown.map((game) => game.appName))
  return (game: GameInfo) =>
    hiddenNames.has(game.app_name) ||
    (isHiddenByDefault(game) && !shownNames.has(game.app_name))
}

/** Hidden by user or by default. */
export const isGameHidden = (game: GameInfo, hidden: HiddenGames) => {
  const has = (list: HiddenGame[]) =>
    list.some(({ appName }) => appName === game.app_name)
  return has(hidden.list) || (isHiddenByDefault(game) && !has(hidden.shown))
}
