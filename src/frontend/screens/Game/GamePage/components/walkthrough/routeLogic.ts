import type { Route, Step } from 'common/types/walkthrough'
import { stepId } from 'common/walkthroughProgress'

/** Only choices, saves and endings can be ticked; headings and notes label sections. */
export function isCheckable(step: Pick<Step, 'kind'>): boolean {
  return (
    step.kind === 'choice' || step.kind === 'save' || step.kind === 'ending'
  )
}

function clampRoute(index: number, routeCount: number): number {
  return Math.max(0, Math.min(routeCount - 1, index))
}

interface ShownRouteInput {
  routeCount: number
  /** The route the user pinned, or undefined while following the game. */
  pinned: number | undefined
  /** Route index of the running game, or null when it is not running / unmatched. */
  live: number | null
  /** Route to show when neither a pin nor a live route applies. */
  fallback: number
}

/** Same pin/follow rules as the phone page. */
export function resolveShownRoute({
  routeCount,
  pinned,
  live,
  fallback
}: ShownRouteInput): number {
  if (routeCount <= 0) return 0
  const index =
    typeof pinned === 'number'
      ? pinned
      : typeof live === 'number'
        ? live
        : fallback
  return clampRoute(index, routeCount)
}

export interface RouteProgress {
  done: number
  total: number
  /** Index of the first unchecked checkable step, or null when all are done. */
  nextStepIndex: number | null
}

export function getRouteProgress(
  routeIndex: number,
  route: Pick<Route, 'steps'>,
  checked: ReadonlySet<string>
): RouteProgress {
  let done = 0
  let total = 0
  let nextStepIndex: number | null = null
  route.steps.forEach((step, stepIndex) => {
    if (!isCheckable(step)) return
    total += 1
    if (checked.has(stepId(routeIndex, stepIndex, step))) {
      done += 1
    } else if (nextStepIndex === null) {
      nextStepIndex = stepIndex
    }
  })
  return { done, total, nextStepIndex }
}
