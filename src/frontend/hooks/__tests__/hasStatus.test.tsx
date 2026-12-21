/**
 * @jest-environment jsdom
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { useContext, type ReactNode } from 'react'
import ContextProvider from 'frontend/state/ContextProvider'
import type { GameInfo, GameStatus } from 'common/types'
import { hasStatus } from '../hasStatus'
import { invalidateGameAvailability } from '../availabilityCache'

let libraryStatus: GameStatus[]
function Wrapper({ children }: { children: ReactNode }) {
  const context = useContext(ContextProvider)
  return (
    <ContextProvider.Provider value={{ ...context, libraryStatus }}>
      {children}
    </ContextProvider.Provider>
  )
}

beforeEach(() => {
  libraryStatus = []
  window.localStorage.clear()
  // availability answers are shared between cards, so tests must not leak them
  invalidateGameAvailability()
})

jest.mock('../hasProgress', () => ({ hasProgress: () => [{}] }))
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key
  })
}))

const game = { app_name: 'game', runner: 'gog', is_installed: true } as GameInfo

it('keeps an active operation ahead of a stale availability check', async () => {
  let resolve!: (available: boolean) => void
  const pending = new Promise<boolean>((done) => {
    resolve = done
  })
  Object.assign(window, { api: { isGameAvailable: () => pending } })
  const { result, rerender } = renderHook(() => hasStatus(game), {
    wrapper: Wrapper
  })
  libraryStatus = [{ appName: 'game', status: 'playing' }]
  rerender()
  expect(result.current.status).toBe('playing')
  await act(async () => {
    resolve(false)
    await pending
  })
  expect(result.current.status).toBe('playing')
  expect(window.localStorage.getItem('nonAvailableGames')).toBeNull()
})

it('updates after uninstall and avoids probing again for unrelated events', async () => {
  const isGameAvailable = jest.fn().mockResolvedValue(true)
  Object.assign(window, { api: { isGameAvailable } })
  const { result, rerender } = renderHook((info: GameInfo) => hasStatus(info), {
    initialProps: game,
    wrapper: Wrapper
  })
  await waitFor(() => expect(result.current.status).toBe('installed'))
  libraryStatus = [{ appName: 'another', status: 'launching' }]
  rerender(game)
  expect(isGameAvailable).toHaveBeenCalledTimes(1)
  rerender({ ...game, is_installed: false })
  expect(result.current.status).toBe('notInstalled')
})

it('shows the import label instead of the idle fallback', () => {
  libraryStatus = [{ appName: 'game', status: 'importing' }]
  const { result } = renderHook(() => hasStatus(game), { wrapper: Wrapper })
  expect(result.current.label).toBe('Importing')
})

const nasGame: GameInfo = {
  ...game,
  runner: 'sideload',
  install: {
    executable: 'S:\\vns\\Game\\play.exe',
    platform: 'Windows',
    is_dlc: false
  },
  shorekeeper: {
    mode: 'nas-direct',
    id: 'game',
    relativePath: 'Game',
    isArchive: false,
    sizeBytes: 1,
    lastSyncedAt: '2026-12-21T00:00:00Z'
  }
}

it('uses the latest NAS catalog availability on cards without an IPC call, including after remount', () => {
  const isGameAvailable = jest.fn()
  Object.assign(window, { api: { isGameAvailable } })
  const card = (info: GameInfo) => hasStatus(info, undefined, 'card')
  const { result, rerender, unmount } = renderHook(card, {
    initialProps: nasGame,
    wrapper: Wrapper
  })
  expect(result.current.status).toBe('installed')
  rerender({
    ...nasGame,
    install: { ...nasGame.install, executable: undefined }
  })
  expect(result.current.status).toBe('notAvailable')
  libraryStatus = [{ appName: 'game', status: 'playing' }]
  rerender(nasGame)
  expect(result.current.status).toBe('playing')
  libraryStatus = []
  rerender({ ...nasGame, is_installed: false })
  expect(result.current.status).toBe('notInstalled')
  unmount()
  expect(
    renderHook(card, { initialProps: nasGame, wrapper: Wrapper }).result.current
      .status
  ).toBe('installed')
  expect(isGameAvailable).not.toHaveBeenCalled()
})

it('still probes NAS game details and locally cached copies', async () => {
  const isGameAvailable = jest.fn().mockResolvedValue(false)
  Object.assign(window, { api: { isGameAvailable } })
  const details = renderHook(() => hasStatus(nasGame), { wrapper: Wrapper })
  await waitFor(() =>
    expect(details.result.current.status).toBe('notAvailable')
  )
  const local: GameInfo = {
    ...nasGame,
    app_name: 'local',
    shorekeeper: { ...nasGame.shorekeeper!, mode: 'cached' }
  }
  const card = renderHook(() => hasStatus(local, undefined, 'card'), {
    wrapper: Wrapper
  })
  await waitFor(() => expect(card.result.current.status).toBe('notAvailable'))
  expect(isGameAvailable).toHaveBeenCalledTimes(2)
})
