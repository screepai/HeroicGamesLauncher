/**
 * @jest-environment jsdom
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import {
  getRuntimeBusyReason,
  normalizeRuntime,
  useGameRuntime
} from '../useGameRuntime'

type Listener = (...args: unknown[]) => void

function installApi(get: jest.Mock) {
  const listeners: Listener[] = []
  const unsubscribe = jest.fn()
  Object.assign(window, {
    api: {
      gameRuntime: {
        get,
        onChanged: jest.fn((listener: Listener) => {
          listeners.push(listener)
          return unsubscribe
        })
      }
    }
  })
  return {
    unsubscribe,
    emit: (payload: unknown) =>
      act(() => listeners.forEach((listener) => listener({}, payload)))
  }
}

const t = ((_key: string, fallback: string, values?: Record<string, string>) =>
  fallback.replace(
    /{{(\w+)}}/g,
    (_m, name: string) => values?.[name] ?? ''
  )) as never

describe('useGameRuntime', () => {
  afterEach(() => {
    delete (window as unknown as { api?: unknown }).api
  })

  it('reads idle when the API is missing', async () => {
    Object.assign(window, { api: {} })
    const { result } = renderHook(() => useGameRuntime('vn'))
    expect(result.current).toEqual({ running: false, operation: null })
  })

  it('reads idle when the call throws', async () => {
    installApi(jest.fn().mockRejectedValue(new Error('no handler')))
    const { result } = renderHook(() => useGameRuntime('vn'))
    await act(async () => undefined)
    expect(result.current).toEqual({ running: false, operation: null })
  })

  it('loads the state and follows changes for its own game only', async () => {
    const api = installApi(
      jest.fn().mockResolvedValue({ running: false, operation: 'offload' })
    )
    const { result, unmount } = renderHook(() => useGameRuntime('vn'))
    await waitFor(() => expect(result.current.operation).toBe('offload'))

    api.emit({ appName: 'other', running: true, operation: null })
    expect(result.current.running).toBe(false)

    api.emit({ appName: 'vn', running: true, operation: null })
    expect(result.current).toEqual({ running: true, operation: null })

    unmount()
    expect(api.unsubscribe).toHaveBeenCalled()
  })

  it('lets a newer event win over a slow initial read', async () => {
    let resolveGet: (value: unknown) => void = () => undefined
    const api = installApi(
      jest.fn(
        () =>
          new Promise((resolve) => {
            resolveGet = resolve
          })
      )
    )
    const { result } = renderHook(() => useGameRuntime('vn'))
    api.emit({ appName: 'vn', running: true, operation: null })
    await act(async () => resolveGet({ running: false, operation: null }))
    expect(result.current.running).toBe(true)
  })
})

describe('normalizeRuntime / getRuntimeBusyReason', () => {
  it('treats junk as idle', () => {
    expect(normalizeRuntime(null)).toEqual({ running: false, operation: null })
    expect(normalizeRuntime({ running: 'yes', operation: '' })).toEqual({
      running: false,
      operation: null
    })
  })

  it('explains why a game is held', () => {
    expect(getRuntimeBusyReason(t, { running: true, operation: null })).toBe(
      'Game is running'
    )
    expect(
      getRuntimeBusyReason(t, { running: false, operation: 'offload' })
    ).toBe('Offload in progress')
    expect(
      getRuntimeBusyReason(t, { running: false, operation: null }, 'offload')
    ).toBe('Offload in progress')
    expect(
      getRuntimeBusyReason(t, {
        running: false,
        operation: 'Removing local cache'
      })
    ).toBe('Removing local cache…')
    expect(
      getRuntimeBusyReason(t, {
        running: false,
        operation: 'Offloading to Shorekeeper'
      })
    ).toBe('Offload in progress')
    expect(
      getRuntimeBusyReason(t, { running: false, operation: null })
    ).toBeNull()
  })
})
