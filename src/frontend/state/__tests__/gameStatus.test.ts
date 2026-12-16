import {
  gameStatusKind,
  isGameOperation,
  preventsSleep
} from 'common/gameStatus'
import type { GameStatus, Status } from 'common/types'
import { transitionGameStatus } from '../gameStatus'

const initial = {
  libraryStatus: [],
  gameUpdates: ['game', 'other'],
  dialogModalOptions: { showDialog: true, stopInstallAppName: 'game' }
}

function game(status: Status): GameStatus {
  return { appName: 'game', runner: 'gog', status }
}

describe('game status transitions', () => {
  it('handles a burst of status events without losing other games', () => {
    const other = { ...game('queued'), appName: 'other' }
    let state: Parameters<typeof transitionGameStatus>[0] = initial
    for (const event of [
      other,
      game('launching'),
      game('winetricks'),
      game('playing'),
      game('done'),
      game('syncing-saves')
    ]) {
      state = { ...state, ...transitionGameStatus(state, event).patch }
    }
    expect(state.libraryStatus).toEqual([other, game('syncing-saves')])
    expect(
      transitionGameStatus(state, game('done')).patch?.libraryStatus
    ).toEqual([other])
  })

  it('treats pause and resume as transitions but ignores repeated status', () => {
    const installing = game('installing')
    const state = { ...initial, libraryStatus: [installing] }
    const paused = { ...installing, context: 'paused' }
    expect(transitionGameStatus(state, installing).patch).toBeNull()
    const pause = transitionGameStatus(state, paused)
    expect(pause.patch).toEqual({ libraryStatus: [paused] })
    expect(
      transitionGameStatus({ ...state, ...pause.patch }, installing).patch
    ).toEqual({ libraryStatus: [installing] })
  })

  it.each(['done', 'error', 'canceled'] as const)(
    'cleans up %s once, even when the queue repeats it without a runner',
    (status) => {
      const state = { ...initial, libraryStatus: [game('installing')] }
      const event = { appName: 'game', status }
      const result = transitionGameStatus(state, event)
      expect(result.clearProgressFor).toBe('gog')
      expect(result.patch).toEqual({
        libraryStatus: [],
        dialogModalOptions: { showDialog: false }
      })
      expect(result.refresh?.runInBackground).toBe(true)
      const repeated = transitionGameStatus(
        { ...state, ...result.patch },
        event
      )
      expect(repeated.patch).toBeNull()
      expect(repeated.refresh).toBeUndefined()
    }
  )

  it('clears orphan progress without adding a terminal status or closing another dialog', () => {
    const event = { ...game('error'), appName: 'other' }
    expect(transitionGameStatus(initial, event)).toEqual({
      patch: null,
      clearProgressFor: 'gog'
    })
  })

  it.each(['updating', 'redist'] as const)(
    'rechecks updates after %s',
    (status) => {
      const state = { ...initial, libraryStatus: [game(status)] }
      const result = transitionGameStatus(state, game('done'))
      expect(result.patch?.gameUpdates).toEqual(['other'])
      expect(result.refresh).toEqual({
        checkForUpdates: true,
        library: 'gog',
        runInBackground: true
      })
      expect(initial.gameUpdates).toEqual(['game', 'other'])
    }
  )

  it('only stores operations and preserves the sleep prevention policy', () => {
    for (const status of Object.keys(gameStatusKind) as Status[]) {
      const result = transitionGameStatus(initial, game(status))
      expect(Boolean(result.patch?.libraryStatus)).toBe(isGameOperation(status))
      expect(preventsSleep(status)).toBe(
        isGameOperation(status) && !['queued', 'importing'].includes(status)
      )
    }
  })
})
