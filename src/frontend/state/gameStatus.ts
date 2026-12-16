import { gameStatusKind } from 'common/gameStatus'
import type { GameStatus, RefreshOptions, Runner } from 'common/types'
import { shouldCloseStopInstallationDialog } from 'frontend/helpers/stopInstallation'
import type { DialogModalOptions } from 'frontend/types'

interface LibraryState {
  libraryStatus: GameStatus[]
  gameUpdates: string[]
  dialogModalOptions: DialogModalOptions
}

interface Transition {
  patch: Partial<LibraryState> | null
  clearProgressFor?: Runner
  refresh?: RefreshOptions
}

/** Reduce one IPC event. Effects run only after React commits the update. */
export function transitionGameStatus(
  { libraryStatus, gameUpdates, dialogModalOptions }: LibraryState,
  event: GameStatus
): Transition {
  const { appName, status, context, runner } = event
  const current = libraryStatus.find((game) => game.appName === appName)

  switch (gameStatusKind[status]) {
    case 'display':
      return { patch: null }

    case 'operation': {
      if (
        current?.status === status &&
        current.context === context &&
        current.folder === event.folder &&
        current.runner === runner
      ) {
        // Progress ticks arrive separately through InstallProgress.
        return { patch: null }
      }
      const others = libraryStatus.filter((game) => game.appName !== appName)
      return { patch: { libraryStatus: [...others, event] } }
    }

    case 'terminal': {
      // Both the runner and queue removal can report completion.
      const close = shouldCloseStopInstallationDialog(
        dialogModalOptions,
        appName,
        status
      )
      if (!current && !close) return { patch: null, clearProgressFor: runner }

      const patch: Partial<LibraryState> = {}
      if (close) patch.dialogModalOptions = { showDialog: false }
      if (!current) return { patch, clearProgressFor: runner }

      patch.libraryStatus = libraryStatus.filter(
        (game) => game.appName !== appName
      )
      // GOG can finish an update with a redistributable setup step.
      const updated =
        current.status === 'updating' || current.status === 'redist'
      if (updated)
        patch.gameUpdates = gameUpdates.filter((game) => game !== appName)
      return {
        patch,
        clearProgressFor: current.runner ?? runner,
        refresh: {
          runInBackground: true,
          library: runner,
          checkForUpdates: updated
        }
      }
    }
  }
}
