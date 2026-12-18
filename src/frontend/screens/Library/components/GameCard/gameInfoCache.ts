import type { GameInfo } from 'common/types'

/**
 * A card asks the backend for fresh game details whenever it mounts, which is
 * one round trip per card while the virtualised grid scrolls. The answer for
 * a given library entry only changes when its status does (install, update,
 * uninstall) or when the library is rebuilt, which hands the cards new
 * `GameInfo` objects. So remember the answer per library object and status.
 */
const answers = new WeakMap<GameInfo, { status: string; info: GameInfo }>()

export function recallGameInfo(
  source: GameInfo,
  status: string
): GameInfo | undefined {
  const known = answers.get(source)
  return known && known.status === status ? known.info : undefined
}

export function rememberGameInfo(
  source: GameInfo,
  status: string,
  info: GameInfo
) {
  answers.set(source, { status, info })
}
