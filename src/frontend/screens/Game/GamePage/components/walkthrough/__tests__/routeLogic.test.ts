import type { Route } from 'common/types/walkthrough'
import { stepId } from 'common/walkthroughProgress'
import { getRouteProgress, isCheckable, resolveShownRoute } from '../routeLogic'

const step = (kind: Route['steps'][number]['kind'], text: string) => ({
  kind,
  text,
  hint: '',
  image: '',
  spoiler: false
})

const route: Route = {
  name: 'Route',
  image: '',
  steps: [
    step('heading', 'Act 1'),
    step('choice', 'A'),
    step('note', 'careful'),
    step('save', 'S'),
    step('ending', 'E')
  ]
}

describe('isCheckable', () => {
  it('ticks choices, saves and endings only', () => {
    expect(route.steps.map(isCheckable)).toEqual([
      false,
      true,
      false,
      true,
      true
    ])
  })
})

describe('getRouteProgress', () => {
  it('counts only checkable steps and finds the first unchecked one', () => {
    const checked = new Set([stepId(0, 1, route.steps[1])])
    expect(getRouteProgress(0, route, checked)).toEqual({
      done: 1,
      total: 3,
      nextStepIndex: 3
    })
  })

  it('has no next step once everything is ticked', () => {
    const checked = new Set([1, 3, 4].map((i) => stepId(2, i, route.steps[i])))
    expect(getRouteProgress(2, route, checked)).toEqual({
      done: 3,
      total: 3,
      nextStepIndex: null
    })
  })

  it('scopes ids to the route index', () => {
    const other = new Set([stepId(1, 1, route.steps[1])])
    expect(getRouteProgress(0, route, other).done).toBe(0)
  })
})

describe('resolveShownRoute', () => {
  it('prefers the pinned route', () => {
    expect(
      resolveShownRoute({ routeCount: 4, pinned: 2, live: 1, fallback: 0 })
    ).toBe(2)
  })

  it('follows the live route when nothing is pinned', () => {
    expect(
      resolveShownRoute({
        routeCount: 4,
        pinned: undefined,
        live: 3,
        fallback: 0
      })
    ).toBe(3)
  })

  it('falls back to the last chosen route and clamps out-of-range indexes', () => {
    expect(
      resolveShownRoute({
        routeCount: 2,
        pinned: undefined,
        live: null,
        fallback: 1
      })
    ).toBe(1)
    expect(
      resolveShownRoute({ routeCount: 2, pinned: 9, live: null, fallback: 0 })
    ).toBe(1)
  })
})
