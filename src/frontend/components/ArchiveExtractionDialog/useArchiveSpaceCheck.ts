import { useEffect, useState } from 'react'

import type { LocalLibraryArchiveSpaceCheck } from 'common/types'

export const SPACE_CHECK_DEBOUNCE_MS = 300

type SpaceCheckArgs = {
  archivePath: string
  password?: string
  destinationDirectory?: string
  /** Leave undefined to measure the whole archive. */
  selectedPaths?: string[]
  enabled: boolean
}

export type ArchiveSpaceState = {
  /**
   * idle: nothing to check, pending: asked and waiting for the first answer,
   * ready: free space is known, unknown: the backend could not tell.
   */
  status: 'idle' | 'pending' | 'ready' | 'unknown'
  result: LocalLibraryArchiveSpaceCheck | null
}

const IDLE: ArchiveSpaceState = { status: 'idle', result: null }

/**
 * Asks the backend how much space the selected contents need, debounced.
 * A failed call (older backend, unreadable drive) means "unknown": the UI
 * shows nothing.
 */
export function useArchiveSpaceCheck({
  archivePath,
  password,
  destinationDirectory,
  selectedPaths,
  enabled
}: SpaceCheckArgs): ArchiveSpaceState {
  const [state, setState] = useState<ArchiveSpaceState>(IDLE)
  // Joined so the effect only re-runs when the selection really changes.
  const selectionKey = selectedPaths ? selectedPaths.join('\0') : undefined

  useEffect(() => {
    if (!enabled) {
      setState(IDLE)
      return
    }

    // Keep the previous answer on screen while a new one is on the way.
    setState((previous) =>
      previous.status === 'idle'
        ? { status: 'pending', result: null }
        : previous
    )

    let current = true
    const timer = window.setTimeout(() => {
      window.api
        .checkLocalLibraryArchiveSpace({
          archivePath,
          password,
          destinationDirectory,
          selectedPaths
        })
        .then((result) => {
          if (!current) {
            return
          }
          setState(
            typeof result.freeBytes === 'number'
              ? { status: 'ready', result }
              : { status: 'unknown', result: null }
          )
        })
        .catch(() => {
          if (current) {
            setState({ status: 'unknown', result: null })
          }
        })
    }, SPACE_CHECK_DEBOUNCE_MS)

    return () => {
      current = false
      window.clearTimeout(timer)
    }
    // selectedPaths is tracked through selectionKey
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [archivePath, password, destinationDirectory, selectionKey, enabled])

  return state
}
