/**
 * @jest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'

import {
  SPACE_CHECK_DEBOUNCE_MS,
  useArchiveSpaceCheck
} from '../useArchiveSpaceCheck'

type Args = Parameters<typeof useArchiveSpaceCheck>[0]

const base: Args = {
  archivePath: '/lib/Game.zip',
  destinationDirectory: '/games',
  enabled: true
}

describe('useArchiveSpaceCheck', () => {
  const check = jest.fn()

  beforeEach(() => {
    jest.useFakeTimers()
    check.mockReset()
    ;(window as unknown as { api: unknown }).api = {
      checkLocalLibraryArchiveSpace: check
    }
  })

  afterEach(() => {
    jest.useRealTimers()
  })

  const flush = async (ms = SPACE_CHECK_DEBOUNCE_MS) => {
    await act(async () => {
      jest.advanceTimersByTime(ms)
      await Promise.resolve()
    })
  }

  it('waits for the debounce, then reports the result', async () => {
    check.mockResolvedValue({
      requiredBytes: 10,
      freeBytes: 100,
      enough: true
    })
    const { result } = renderHook(() => useArchiveSpaceCheck(base))
    expect(result.current.status).toBe('pending')
    expect(check).not.toHaveBeenCalled()

    await flush()
    expect(check).toHaveBeenCalledTimes(1)
    expect(result.current).toEqual({
      status: 'ready',
      result: { requiredBytes: 10, freeBytes: 100, enough: true }
    })
  })

  it('only asks once for a burst of selection changes', async () => {
    check.mockResolvedValue({ requiredBytes: 1, freeBytes: 2, enough: true })
    const { rerender } = renderHook(
      (args: Args) => useArchiveSpaceCheck(args),
      {
        initialProps: { ...base, selectedPaths: ['a'] }
      }
    )
    await flush(100)
    rerender({ ...base, selectedPaths: ['a', 'b'] })
    await flush(100)
    rerender({ ...base, selectedPaths: ['a', 'b', 'c'] })
    await flush()

    expect(check).toHaveBeenCalledTimes(1)
    expect(check).toHaveBeenCalledWith(
      expect.objectContaining({ selectedPaths: ['a', 'b', 'c'] })
    )
  })

  it('is unknown when free space cannot be read', async () => {
    check.mockResolvedValue({
      requiredBytes: 10,
      freeBytes: null,
      enough: true
    })
    const { result } = renderHook(() => useArchiveSpaceCheck(base))
    await flush()
    expect(result.current).toEqual({ status: 'unknown', result: null })
  })

  it('is unknown when the backend has no handler', async () => {
    check.mockRejectedValue(new Error('No handler registered'))
    const { result } = renderHook(() => useArchiveSpaceCheck(base))
    await flush()
    expect(result.current).toEqual({ status: 'unknown', result: null })
  })

  it('does nothing while disabled and ignores a late answer', async () => {
    let answer: (value: unknown) => void = () => undefined
    check.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    const { result, rerender } = renderHook(
      (args: Args) => useArchiveSpaceCheck(args),
      { initialProps: base }
    )
    await flush()
    rerender({ ...base, enabled: false })
    await act(async () => {
      answer({ requiredBytes: 1, freeBytes: 2, enough: true })
      await Promise.resolve()
    })
    expect(result.current.status).toBe('idle')
  })
})
