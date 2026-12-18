/**
 * @jest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'
import { LONG_WAIT_MS, useLongWait } from '../useLongWait'

describe('useLongWait', () => {
  beforeEach(() => jest.useFakeTimers())
  afterEach(() => jest.useRealTimers())

  it('turns true only after the delay and resets when the wait ends', () => {
    const { result, rerender } = renderHook(
      ({ waiting }) => useLongWait(waiting),
      { initialProps: { waiting: true } }
    )
    expect(result.current).toBe(false)
    act(() => jest.advanceTimersByTime(LONG_WAIT_MS - 1))
    expect(result.current).toBe(false)
    act(() => jest.advanceTimersByTime(1))
    expect(result.current).toBe(true)

    rerender({ waiting: false })
    expect(result.current).toBe(false)
  })

  it('restarts the clock when the reset key changes', () => {
    const { result, rerender } = renderHook(
      ({ key }) => useLongWait(true, key),
      { initialProps: { key: 0 } }
    )
    act(() => jest.advanceTimersByTime(LONG_WAIT_MS))
    expect(result.current).toBe(true)
    rerender({ key: 1 })
    expect(result.current).toBe(false)
  })
})
