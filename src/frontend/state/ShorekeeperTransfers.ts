import { create } from 'zustand'
import type { ShorekeeperTransferProgress } from 'common/types/shorekeeper'

interface ShorekeeperTransfersState {
  progress: Record<string, ShorekeeperTransferProgress | undefined>
  inFlight: Record<string, boolean | undefined>
  setProgress: (appName: string, progress: ShorekeeperTransferProgress) => void
  clearProgress: (appName: string) => void
  setInFlight: (appName: string, inFlight: boolean) => void
}

export const useShorekeeperTransfers = create<ShorekeeperTransfersState>(
  (set) => ({
    progress: {},
    inFlight: {},
    setProgress: (appName, progress) =>
      set((state) => ({
        progress: { ...state.progress, [appName]: progress }
      })),
    clearProgress: (appName) =>
      set((state) => ({
        progress: { ...state.progress, [appName]: undefined }
      })),
    setInFlight: (appName, inFlight) =>
      set((state) => ({ inFlight: { ...state.inFlight, [appName]: inFlight } }))
  })
)

/** True while a Shorekeeper action or a download/extract is running for the game. */
export function isShorekeeperTransferActive(
  state: Pick<ShorekeeperTransfersState, 'progress' | 'inFlight'>,
  appName: string
): boolean {
  const progress = state.progress[appName]
  return (
    Boolean(state.inFlight[appName]) ||
    progress?.status === 'downloading' ||
    progress?.status === 'uploading' ||
    progress?.status === 'extracting'
  )
}

/** Marks the game busy for the duration of `fn`, even across navigation. */
export async function runShorekeeperAction<T>(
  appName: string,
  fn: () => Promise<T>
): Promise<T> {
  const { setInFlight, clearProgress } = useShorekeeperTransfers.getState()
  clearProgress(appName)
  setInFlight(appName, true)
  try {
    return await fn()
  } finally {
    useShorekeeperTransfers.getState().setInFlight(appName, false)
  }
}

if (typeof window !== 'undefined' && window.api?.shorekeeper) {
  window.api.shorekeeper.onTransferProgress((_event, next) => {
    useShorekeeperTransfers.getState().setProgress(next.appName, next)
  })
}
