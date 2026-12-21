import React from 'react'
import ContextProvider from 'frontend/state/ContextProvider'
import type { GameInfo, Runner, Status } from 'common/types'
import { hasProgress } from './hasProgress'
import { useTranslation } from 'react-i18next'
import { getStatusLabel } from './constants'
import { getGameAvailability } from './availabilityCache'

function useGameStatus(
  gameInfo: GameInfo,
  gameSize?: string,
  view: 'card' | 'details' = 'details'
) {
  const {
    app_name: appName,
    runner = 'sideload',
    thirdPartyManagedApp,
    is_installed,
    isEAManaged,
    isUbisoftManaged
  } = gameInfo
  const { libraryStatus, epic, gog, humbleBundle } =
    React.useContext(ContextProvider)
  const [progress, previousProgress] = hasProgress(appName, runner)
  const { t } = useTranslation('gamepage')
  const operation = libraryStatus.find((game) => game.appName === appName)
  // Shorekeeper sync already checked the mounted folder and executable.
  // Virtualized cards can mount dozens of times during a single scroll.
  const useCatalog =
    view === 'card' &&
    runner === 'sideload' &&
    gameInfo.shorekeeper?.mode === 'nas-direct'
  const needsProbe =
    !operation && is_installed && !thirdPartyManagedApp && !useCatalog
  const [availability, setAvailability] = React.useState<{
    appName: string
    runner: Runner
    available: boolean
  }>()

  React.useEffect(() => {
    if (!needsProbe) return
    const controller = new AbortController()
    const { signal } = controller
    void getGameAvailability(appName, runner, signal)
      .then((available) => {
        if (!signal.aborted) setAvailability({ appName, runner, available })
      })
      .catch((error) =>
        console.error('Failed to update the game status', error)
      )
    return () => controller.abort()
  }, [
    needsProbe,
    appName,
    runner,
    epic.library,
    gog.library,
    humbleBundle.library
  ])

  // Only availability is asynchronous. An operation always takes precedence.
  let status: Status | undefined
  if (operation) {
    status = operation.status
  } else if (thirdPartyManagedApp && !isEAManaged && !isUbisoftManaged) {
    status = 'notSupportedGame'
  } else if (!is_installed || thirdPartyManagedApp) {
    status = 'notInstalled'
  } else if (useCatalog) {
    status = gameInfo.install.executable ? 'installed' : 'notAvailable'
  } else if (
    availability?.appName === appName &&
    availability.runner === runner
  ) {
    status = availability.available ? 'installed' : 'notAvailable'
  }

  const statusContext = operation?.context
  const label = React.useMemo(
    () =>
      status
        ? getStatusLabel({
            status,
            t,
            runner,
            size: gameSize,
            statusContext,
            percent: progress.percent
          })
        : '',
    [status, t, runner, gameSize, statusContext, progress.percent]
  )
  return {
    status,
    folder: operation?.folder,
    label,
    statusContext,
    progress,
    previousProgress
  }
}

export { useGameStatus as hasStatus }
