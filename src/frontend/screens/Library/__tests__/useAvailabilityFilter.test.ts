/** @jest-environment jsdom */
import { act, renderHook, waitFor } from '@testing-library/react'
import type { GameInfo, GameStatus } from 'common/types'
import { useAvailabilityFilter } from '../helpers/useAvailabilityFilter'

const games = Array.from(
  { length: 10 },
  (_, i) =>
    ({
      app_name: String(i),
      runner: 'steam',
      is_installed: i !== 9
    }) as GameInfo
)
const operations: GameStatus[] = [{ appName: '7', status: 'installing' }]

it('checks only eligible games when filtering and reuses results across searches', async () => {
  const isGameAvailable = jest.fn(({ appName }) =>
    Promise.resolve(appName !== '5')
  )
  Object.assign(window, { api: { isGameAvailable } })
  const { result, rerender } = renderHook(
    ({ list, enabled }) => useAvailabilityFilter(list, operations, enabled),
    { initialProps: { list: games, enabled: false } }
  )
  expect(result.current).toBe(games)
  expect(isGameAvailable).not.toHaveBeenCalled()
  rerender({ list: games, enabled: true })
  await waitFor(() => expect(result.current).toHaveLength(9))
  expect(result.current).not.toContain(games[5])
  expect(result.current).toContain(games[7])
  expect(result.current).toContain(games[9])
  expect(isGameAvailable).toHaveBeenCalledTimes(8)

  await act(async () => {
    rerender({ list: games.slice(4), enabled: true })
    await Promise.resolve()
  })
  expect(result.current).toHaveLength(5)
  expect(isGameAvailable).toHaveBeenCalledTimes(8)
  rerender({ list: games, enabled: false })
  expect(result.current).toBe(games)
})

it('limits pending checks and drops obsolete responses when the filter is cleared', async () => {
  let finish!: (available: boolean) => void
  const pending = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  const isGameAvailable = jest.fn(() => pending)
  Object.assign(window, { api: { isGameAvailable } })
  window.localStorage.clear()
  const { result, rerender } = renderHook(
    (enabled) => useAvailabilityFilter(games, operations, enabled),
    { initialProps: true }
  )
  expect(isGameAvailable).toHaveBeenCalledTimes(4)
  rerender(false)
  await act(async () => {
    finish(false)
    await pending
  })
  expect(isGameAvailable).toHaveBeenCalledTimes(4)
  expect(result.current).toBe(games)
  expect(window.localStorage.getItem('nonAvailableGames')).toBeNull()
})
