import { create } from 'zustand'
import type { ShorekeeperTransferProgress } from 'common/types/shorekeeper'

/** What a tracked action is, so the UI can say why a game is busy. */
export type ShorekeeperActionKind = 'offload' | 'transfer'

export interface ShorekeeperInFlightAction {
  id: number
  kind: ShorekeeperActionKind
}

interface ShorekeeperTransfersState {
  progress: Record<string, ShorekeeperTransferProgress | undefined>
  /** One entry per running action, so overlapping actions never clear each other. */
  inFlight: Record<string, ShorekeeperInFlightAction[] | undefined>
  setProgress: (appName: string, progress: ShorekeeperTransferProgress) => void
  clearProgress: (appName: string) => void
  beginAction: (appName: string, action: ShorekeeperInFlightAction) => void
  endAction: (appName: string, id: number) => void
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
    beginAction: (appName, action) =>
      set((state) => ({
        inFlight: {
          ...state.inFlight,
          [appName]: [...(state.inFlight[appName] ?? []), action]
        }
      })),
    endAction: (appName, id) =>
      set((state) => {
        const remaining = (state.inFlight[appName] ?? []).filter(
          (action) => action.id !== id
        )
        return {
          inFlight: {
            ...state.inFlight,
            [appName]: remaining.length > 0 ? remaining : undefined
          }
        }
      })
  })
)

/** True while a Shorekeeper action or a download/extract is running for the game. */
export function isShorekeeperTransferActive(
  state: Pick<ShorekeeperTransfersState, 'progress' | 'inFlight'>,
  appName: string
): boolean {
  const progress = state.progress[appName]
  return (
    (state.inFlight[appName]?.length ?? 0) > 0 ||
    progress?.status === 'downloading' ||
    progress?.status === 'uploading' ||
    progress?.status === 'extracting'
  )
}

/** The newest tracked action's kind, or null when none is in flight. */
export function getShorekeeperActionKind(
  state: Pick<ShorekeeperTransfersState, 'inFlight'>,
  appName: string
): ShorekeeperActionKind | null {
  const list = state.inFlight[appName]
  return list && list.length > 0 ? list[list.length - 1].kind : null
}

let nextActionId = 0

/** Marks the game busy for the duration of `fn`, even across navigation. */
export async function runShorekeeperAction<T>(
  appName: string,
  fn: () => Promise<T>,
  kind: ShorekeeperActionKind = 'transfer'
): Promise<T> {
  const { beginAction, clearProgress } = useShorekeeperTransfers.getState()
  const id = ++nextActionId
  // Only wipe finished progress; another running action still owns the bar.
  if (!useShorekeeperTransfers.getState().inFlight[appName]?.length) {
    clearProgress(appName)
  }
  beginAction(appName, { id, kind })
  try {
    return await fn()
  } finally {
    useShorekeeperTransfers.getState().endAction(appName, id)
  }
}

if (typeof window !== 'undefined' && window.api?.shorekeeper) {
  window.api.shorekeeper.onTransferProgress((_event, next) => {
    useShorekeeperTransfers.getState().setProgress(next.appName, next)
  })
}
