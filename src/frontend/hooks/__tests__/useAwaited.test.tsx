/**
 * @jest-environment jsdom
 */
import { act, renderHook, waitFor } from '@testing-library/react'
import { StrictMode } from 'react'
import { useAwaited } from '../useAwaited'

describe('useAwaited', () => {
  it('accepts a new request after cleanup and ignores a late reply', async () => {
    const replies = new Map<string, (value: string) => void>()
    const get = (id: string) =>
      new Promise<string>((resolve) => replies.set(id, resolve))
    const reply = (id: string, value: string) =>
      act(async () => {
        replies.get(id)!(value)
        await Promise.resolve()
      })
    const { result, rerender } = renderHook((id) => useAwaited(get, id), {
      initialProps: 'first'
    })

    await reply('first', 'one')
    expect(result.current).toBe('one')
    rerender('second')
    expect(result.current).toBeNull()
    rerender('third')
    await reply('third', 'three')
    await reply('second', 'two')
    expect(result.current).toBe('three')
  })

  it('still resolves after StrictMode replays the effect', async () => {
    const get = () => Promise.resolve('ready')
    const { result } = renderHook(() => useAwaited(get), {
      wrapper: StrictMode
    })
    await waitFor(() => expect(result.current).toBe('ready'))
  })
})
