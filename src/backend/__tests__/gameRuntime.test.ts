import type { ActiveReadingSessionState } from 'common/types/readingLog'

const mockSendFrontendMessage = jest.fn()
let mockActiveSession: ActiveReadingSessionState | null = null
const registeredHandlers = new Map<string, (...args: unknown[]) => unknown>()

jest.mock('backend/ipc', () => ({
  sendFrontendMessage: (...args: unknown[]) => mockSendFrontendMessage(...args),
  addHandler: (channel: string, handler: (...args: unknown[]) => unknown) => {
    registeredHandlers.set(channel, handler)
  }
}))

jest.mock('backend/reading_log/sessionTracker', () => ({
  getActiveSessionState: () => mockActiveSession
}))

import { backendEvents } from '../backend_events'
import {
  GameBusyError,
  getGameOperation,
  getGameRuntimeState,
  isGameRunning,
  recordGameStatusUpdate,
  resetGameRuntimeForTest,
  withGameOperation,
  withGameOperationSync
} from '../gameRuntime'
import '../gameRuntime_ipc'

describe('gameRuntime registry', () => {
  beforeEach(() => {
    resetGameRuntimeForTest()
    mockActiveSession = null
    mockSendFrontendMessage.mockClear()
  })

  it('tracks running statuses and clears on every terminal status kind', () => {
    expect(isGameRunning('vn-1')).toBe(false)
    expect(getGameRuntimeState('vn-1')).toEqual({
      running: false,
      operation: null
    })

    // Launching marks running and emits once
    recordGameStatusUpdate({ appName: 'vn-1', status: 'launching' })
    expect(isGameRunning('vn-1')).toBe(true)
    expect(mockSendFrontendMessage).toHaveBeenCalledTimes(1)
    expect(mockSendFrontendMessage).toHaveBeenLastCalledWith(
      'gameRuntime.changed',
      { appName: 'vn-1', running: true, operation: null }
    )

    // Playing while already launching does not emit a duplicate change
    recordGameStatusUpdate({ appName: 'vn-1', status: 'playing' })
    expect(isGameRunning('vn-1')).toBe(true)
    expect(mockSendFrontendMessage).toHaveBeenCalledTimes(1)

    // Non-running statuses do not mark another app as running
    recordGameStatusUpdate({ appName: 'vn-2', status: 'installing' })
    recordGameStatusUpdate({ appName: 'vn-2', status: 'queued' })
    recordGameStatusUpdate({ appName: 'vn-2', status: 'notInstalled' })
    expect(isGameRunning('vn-2')).toBe(false)

    // Terminal kinds: done, error, canceled all clear running state
    for (const terminal of ['done', 'error', 'canceled'] as const) {
      recordGameStatusUpdate({ appName: 'vn-1', status: 'playing' })
      expect(isGameRunning('vn-1')).toBe(true)

      mockSendFrontendMessage.mockClear()
      recordGameStatusUpdate({ appName: 'vn-1', status: terminal })
      expect(isGameRunning('vn-1')).toBe(false)
      expect(mockSendFrontendMessage).toHaveBeenCalledWith(
        'gameRuntime.changed',
        { appName: 'vn-1', running: false, operation: null }
      )
    }
  })

  it('syncs from backendEvents gameStatusUpdate and active reading session', () => {
    backendEvents.emit('gameStatusUpdate', {
      appName: 'vn-evt',
      runner: 'sideload',
      status: 'playing'
    })
    expect(isGameRunning('vn-evt')).toBe(true)

    backendEvents.emit('gameStatusUpdate', {
      appName: 'vn-evt',
      runner: 'sideload',
      status: 'error'
    })
    expect(isGameRunning('vn-evt')).toBe(false)

    mockActiveSession = {
      appName: 'sk-alias-id',
      runner: 'sideload',
      title: 'Alias VN',
      startedAt: Date.now(),
      accumulatedActiveMs: 0,
      lastResumedAt: Date.now(),
      storedTotalMinutes: 0,
      paused: false,
      pauseReason: null,
      pausedAt: null,
      autoPauseOnUnfocus: true
    }
    expect(isGameRunning('vn-local', 'sk-alias-id')).toBe(true)
    expect(isGameRunning('vn-other')).toBe(false)
  })

  it('enforces per-app operation lock contention, emits changes, and releases on throw', async () => {
    let releaseFirst!: () => void
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })

    const first = withGameOperation(
      'vn-lock',
      'Removing local cache',
      async ({ setLabel }) => {
        expect(getGameOperation('vn-lock')).toBe('Removing local cache')

        // Concurrent operation on the same app rejects with GameBusyError
        await expect(
          withGameOperation('vn-lock', 'Installing from Shorekeeper', () =>
            Promise.resolve('nope')
          )
        ).rejects.toMatchObject({
          name: 'GameBusyError',
          reason: 'operation',
          activeOperation: 'Removing local cache',
          message: 'Removing local cache is already in progress'
        })

        // Different app is unaffected
        const otherResult = await withGameOperation(
          'vn-other',
          'Offloading',
          () => 'ok'
        )
        expect(otherResult).toBe('ok')

        // Updating label emits gameRuntime.changed
        setLabel('Cleaning up')
        expect(getGameOperation('vn-lock')).toBe('Cleaning up')

        await firstGate
        return 'first-done'
      },
      { title: 'Locked VN' }
    )

    releaseFirst()
    await expect(first).resolves.toBe('first-done')
    expect(getGameOperation('vn-lock')).toBeNull()

    expect(mockSendFrontendMessage).toHaveBeenCalledWith(
      'gameRuntime.changed',
      { appName: 'vn-lock', running: false, operation: 'Removing local cache' }
    )
    expect(mockSendFrontendMessage).toHaveBeenCalledWith(
      'gameRuntime.changed',
      { appName: 'vn-lock', running: false, operation: 'Cleaning up' }
    )
    expect(mockSendFrontendMessage).toHaveBeenCalledWith(
      'gameRuntime.changed',
      { appName: 'vn-lock', running: false, operation: null }
    )

    // Lock is released when fn throws asynchronously
    await expect(
      withGameOperation('vn-lock', 'Failing op', async () => {
        expect(getGameOperation('vn-lock')).toBe('Failing op')
        await Promise.resolve()
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')
    expect(getGameOperation('vn-lock')).toBeNull()

    // Lock is released when sync fn throws
    expect(() =>
      withGameOperationSync('vn-lock', 'Sync fail', () => {
        throw new Error('sync boom')
      })
    ).toThrow('sync boom')
    expect(getGameOperation('vn-lock')).toBeNull()

    // Subsequent operation succeeds after throw
    await expect(
      withGameOperation('vn-lock', 'Next op', () => 'recovered')
    ).resolves.toBe('recovered')
  })

  it('rejects operations with GameBusyError when the game is running', async () => {
    recordGameStatusUpdate({ appName: 'vn-run', status: 'playing' })

    let caught: unknown
    try {
      await withGameOperation('vn-run', 'Removing local cache', () => 'nope', {
        title: 'Running VN'
      })
    } catch (error) {
      caught = error
    }

    expect(caught).toBeInstanceOf(GameBusyError)
    expect((caught as GameBusyError).reason).toBe('running')
    expect((caught as GameBusyError).message).toBe('Running VN is running')
    expect(getGameOperation('vn-run')).toBeNull()
  })

  it('exposes current state via gameRuntime.get IPC handler', async () => {
    const handler = registeredHandlers.get('gameRuntime.get')
    expect(handler).toBeDefined()

    expect(handler!({}, 'vn-ipc')).toEqual({ running: false, operation: null })

    await withGameOperation('vn-ipc', 'Verifying files', () => {
      expect(handler!({}, 'vn-ipc')).toEqual({
        running: false,
        operation: 'Verifying files'
      })
    })

    expect(handler!({}, 'vn-ipc')).toEqual({ running: false, operation: null })
  })
})
