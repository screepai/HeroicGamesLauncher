/**
 * @jest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'
import type { WalkthroughProgress } from 'common/walkthroughProgress'
import { useWalkthroughProgress } from '../useWalkthroughProgress'

type Change = {
  appName: string
  runner: string
  url: string
  progress: WalkthroughProgress
}

const watchProgress = jest.fn(() => Promise.resolve())
let push: (change: Partial<Change>) => void
let finishLoad: (progress: WalkthroughProgress) => void
let finishSave: (progress: WalkthroughProgress) => void

const at = (minute: number, ...checked: string[]): WalkthroughProgress => ({
  checked,
  updatedAt: `2026-12-23T12:0${minute}:00.000Z`
})

beforeEach(() => {
  watchProgress.mockClear()
  Object.assign(window, {
    api: {
      walkthrough: {
        getProgress: () =>
          new Promise((resolve) => {
            finishLoad = resolve
          }),
        setStepChecked: () =>
          new Promise((resolve) => {
            finishSave = resolve
          }),
        watchProgress,
        onProgressChanged: (
          listener: (event: unknown, change: Change) => void
        ) => {
          push = (change) =>
            act(() =>
              listener(
                {},
                {
                  appName: 'vn',
                  runner: 'sideload',
                  url: 'https://guide',
                  progress: at(0),
                  ...change
                }
              )
            )
          return () => undefined
        }
      }
    }
  })
})

const open = () =>
  renderHook(() => useWalkthroughProgress('vn', 'sideload', 'https://guide'))

describe('useWalkthroughProgress', () => {
  it('shows ticks made on the phone, but never older ones or other guides', async () => {
    const { result, unmount } = open()
    push({ progress: at(2, 'b') })
    await act(async () => finishLoad(at(1, 'a')))
    expect(result.current.progress?.checked).toEqual(['b'])

    push({ progress: at(3, 'b', 'c') })
    push({ progress: at(1) })
    push({ url: 'https://other', progress: at(5) })
    expect(result.current.progress?.checked).toEqual(['b', 'c'])

    unmount()
    expect(watchProgress.mock.calls).toEqual([
      ['vn', 'sideload', 'https://guide'],
      ['vn', 'sideload', null]
    ])
  })

  it('keeps a tick made here while it is being saved', async () => {
    const { result } = open()
    await act(async () => finishLoad(at(1)))
    act(() => result.current.toggleStep('mine', true))
    push({ progress: at(2, 'phone') })
    expect(result.current.progress?.checked).toEqual(['mine'])
    await act(async () => finishSave(at(3, 'phone', 'mine')))
    expect(result.current.progress?.checked).toEqual(['phone', 'mine'])
  })
})
