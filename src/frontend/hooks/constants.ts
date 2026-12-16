import { Runner, Status } from 'common/types'
import { getStoredStringArray } from 'frontend/helpers/localStorage'
import { TFunction } from 'i18next'

type StatusArgs = {
  status: Status
  t: TFunction<'gamepage', undefined>
  runner: Runner
  statusContext?: string
  percent?: number
  size?: string
}

export function getStatusLabel({
  status,
  statusContext,
  t,
  runner,
  size,
  percent
}: StatusArgs): string {
  // Translating every possible status is expensive on a grid of cards.
  switch (status) {
    case 'notSupportedGame':
      return t('gamepage:status.notSupportedGame', 'Not Supported')
    case 'notAvailable':
      return t('gamepage:status.gameNotAvailable', 'Game not available')
    case 'importing':
      return t('gamepage:status.importing', 'Importing')
    case 'playing':
      return t('gamepage:status.playing', 'Playing')
    case 'queued':
      return t('gamepage:status.queued', 'Queued')
    case 'uninstalling':
      return t('gamepage:status.uninstalling', 'Uninstalling')
    case 'updating':
    case 'installing': {
      if (statusContext === 'paused')
        return t('gamepage:status.paused', 'Paused')
      const action =
        status === 'updating'
          ? t('gamepage:status.updating')
          : t('gamepage:status.downloading', 'Downloading')
      return `${action} ${Math.ceil(percent || 0)}%`
    }
    case 'extracting':
      return t('gamepage:status.extracting', 'Extracting')
    case 'syncing-saves':
      return t('gamepage:status.syncingSaves', 'Syncing Saves')
    case 'moving':
      return t('gamepage:gamecard.moving', 'Moving')
    case 'repairing':
      return t('gamepage:gamecard.repairing', 'Repairing')
    case 'installed':
      return `${t('gamepage:status.installed')} ${runner === 'sideload' ? '' : size}`
    case 'launching':
      return t('gamepage:status.launching', 'Launching')
    case 'winetricks':
      return t('gamepage:status.winetricks', 'Applying Winetricks fixes')
    case 'redist':
      return t(
        'gamepage:status.redist',
        'Installing Redistributables ({{redist}})',
        {
          redist: statusContext || ''
        }
      )
    default:
      return t('gamepage:status.notinstalled')
  }
}

const unavailableGames = new Set(getStoredStringArray('nonAvailableGames'))

export async function probeGameAvailability(appName: string, runner: Runner) {
  try {
    return await window.api.isGameAvailable({ appName, runner })
  } catch (error) {
    console.warn('Could not check whether the game is available', error)
    return undefined
  }
}

export async function handleNonAvailableGames(
  appName: string,
  runner: Runner,
  signal?: AbortSignal
) {
  const gameAvailable = await probeGameAvailability(appName, runner)
  if (gameAvailable === undefined) return true
  // A superseded probe must not update the library filter either.
  if (signal?.aborted) return gameAvailable

  const unavailable = !gameAvailable
  if (unavailableGames.has(appName) !== unavailable) {
    if (gameAvailable) unavailableGames.delete(appName)
    else unavailableGames.add(appName)
    window.localStorage.setItem(
      'nonAvailableGames',
      JSON.stringify([...unavailableGames])
    )
  }
  return gameAvailable
}
