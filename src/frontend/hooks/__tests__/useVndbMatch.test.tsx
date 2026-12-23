/**
 * @jest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'
import type { GameInfo } from 'common/types'
import type { VndbGameMatch } from 'common/types/vndb'
import { vndbMatchesCache } from 'frontend/state/rendererCaches'
import useVndbMatch from '../useVndbMatch'

type Matches = Record<string, VndbGameMatch>

const gameInfo = {
  app_name: 'vn-1',
  runner: 'sideload',
  isVisualNovel: true
} as GameInfo
const match = (vndbId: string) => ({ vndbId }) as VndbGameMatch

const listeners = new Set<(event: unknown, matches: Matches) => void>()
const announce = (matches: Matches) =>
  act(() => listeners.forEach((listener) => listener({}, matches)))

beforeEach(() => {
  listeners.clear()
  const stored = match('v1')
  Object.assign(window, {
    api: {
      vndb: {
        getAllGameMatches: () => Promise.resolve({ 'sideload:vn-1': stored }),
        getGameMatch: () => Promise.resolve(stored),
        hydrateMatch: () => Promise.resolve(null),
        onMatchesChanged: (listener: () => void) => {
          listeners.add(listener)
          return () => listeners.delete(listener)
        }
      }
    }
  })
})

describe('useVndbMatch', () => {
  it('has a known match on the first render', async () => {
    await vndbMatchesCache.get()
    const seen: (string | undefined)[] = []
    renderHook(() => {
      seen.push(useVndbMatch(gameInfo).match?.vndbId)
    })
    await act(async () => undefined)
    expect(seen[0]).toBe('v1')
  })

  it('follows changes made elsewhere', async () => {
    const { result } = renderHook(() => useVndbMatch(gameInfo))
    await act(async () => undefined)

    announce({ 'sideload:vn-1': match('v2') })
    expect(result.current.match?.vndbId).toBe('v2')

    announce({})
    expect(result.current.match).toBeNull()
  })
})
