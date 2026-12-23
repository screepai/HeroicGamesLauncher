import type {
  ShorekeeperOffloadCandidate,
  ShorekeeperOffloadResult,
  ShorekeeperOffloadStep
} from 'common/types/shorekeeper'

/** The visible stages of one offload, in the order the backend runs them. */
export const OFFLOAD_STEPS: readonly ShorekeeperOffloadStep[] = [
  'uploading',
  'verifying',
  'syncing-saves',
  'backing-up-saves',
  'removing-local'
]

/** Index of the stage in OFFLOAD_STEPS, or -1 when it is not a visible stage. */
export function getOffloadStepIndex(step: ShorekeeperOffloadStep): number {
  if (step === 'done') return OFFLOAD_STEPS.length
  return OFFLOAD_STEPS.indexOf(step)
}

/** VNs the user finished are ticked from the start; the rest are opt-in. */
export function getDefaultOffloadSelection(
  candidates: ShorekeeperOffloadCandidate[]
): Set<string> {
  return new Set(
    candidates
      .filter((candidate) => candidate.reason === 'finished-on-vndb')
      .map((candidate) => candidate.appName)
  )
}

/**
 * The user's ticks after the list changed. Newly listed VNs stay unticked, so
 * nothing gets moved that the user did not see and choose.
 */
export function keepOffloadSelection(
  selected: ReadonlySet<string>,
  candidates: ShorekeeperOffloadCandidate[]
): Set<string> {
  return new Set(
    candidates
      .map((candidate) => candidate.appName)
      .filter((appName) => selected.has(appName))
  )
}

export function sumSelectedBytes(
  candidates: ShorekeeperOffloadCandidate[],
  selected: ReadonlySet<string>
): number {
  return candidates.reduce(
    (total, candidate) =>
      selected.has(candidate.appName) && Number.isFinite(candidate.sizeBytes)
        ? total + candidate.sizeBytes
        : total,
    0
  )
}

export type OffloadItemStatus =
  | { state: 'pending' }
  | {
      state: 'active'
      step: ShorekeeperOffloadStep
      percent?: number
      message?: string
    }
  | { state: 'done'; freedBytes: number }
  | { state: 'error'; step: ShorekeeperOffloadStep; error: string }
  | { state: 'skipped' }

export interface OffloadSummary {
  freedBytes: number
  failed: number
  skipped: number
  done: number
}

export function summarizeOffload(
  statuses: Iterable<OffloadItemStatus>
): OffloadSummary {
  const summary: OffloadSummary = {
    freedBytes: 0,
    failed: 0,
    skipped: 0,
    done: 0
  }
  for (const status of statuses) {
    if (status.state === 'done') {
      summary.done += 1
      summary.freedBytes += status.freedBytes
    } else if (status.state === 'error') {
      summary.failed += 1
    } else if (status.state === 'skipped') {
      summary.skipped += 1
    }
  }
  return summary
}

export function resultToStatus(
  result: ShorekeeperOffloadResult,
  describeError: (raw: string) => string
): OffloadItemStatus {
  if (result.status === 'done') {
    return { state: 'done', freedBytes: result.freedBytes }
  }
  return {
    state: 'error',
    step: result.step,
    error: describeError(result.error)
  }
}
