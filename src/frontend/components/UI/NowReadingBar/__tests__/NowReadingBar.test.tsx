/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import NowReadingBar from '../index'

const session = {
  appName: 'happy-weekend',
  runner: 'sideload',
  title: 'Happy Weekend',
  startedAt: Date.now() - 60_000,
  accumulatedActiveMs: 60_000,
  lastResumedAt: Date.now(),
  storedTotalMinutes: 29,
  paused: false,
  pauseReason: null,
  pausedAt: null
}
const gameInfo = {
  app_name: 'happy-weekend',
  runner: 'sideload',
  title: 'Happy Weekend',
  isVisualNovel: true
}

function GamePageProbe() {
  const location = useLocation()
  const state = location.state as { gameInfo?: { app_name: string } } | null
  return (
    <div data-testid="gamepage">{state?.gameInfo?.app_name ?? 'NO STATE'}</div>
  )
}

beforeEach(() => {
  Object.defineProperty(window, 'api', {
    configurable: true,
    value: {
      readingLog: {
        getActiveSession: jest.fn().mockResolvedValue(session),
        onActiveSessionChanged: jest.fn(() => () => undefined)
      },
      getGameInfo: jest.fn().mockResolvedValue(gameInfo)
    }
  })
})

it('opens the game page with gameInfo in navigation state (page crashed without it)', async () => {
  render(
    <MemoryRouter initialEntries={['/library']}>
      <NowReadingBar />
      <Routes>
        <Route path="/library" element={<div />} />
        <Route path="/gamepage/:runner/:appName" element={<GamePageProbe />} />
      </Routes>
    </MemoryRouter>
  )
  const pill = await screen.findByTitle('Happy Weekend')
  fireEvent.click(pill)
  await waitFor(() =>
    expect(screen.getByTestId('gamepage').textContent).toBe('happy-weekend')
  )
  expect(window.api.getGameInfo).toHaveBeenCalledWith(
    'happy-weekend',
    'sideload'
  )
})
