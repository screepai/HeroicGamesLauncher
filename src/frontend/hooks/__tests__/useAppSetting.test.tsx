/**
 * @jest-environment jsdom
 */
import { act, renderHook } from '@testing-library/react'
import useAppSetting, { APP_SETTING_CHANGED_EVENT } from '../useAppSetting'

const requestAppSettings = jest.fn()

beforeEach(() => {
  requestAppSettings.mockReset()
  requestAppSettings.mockResolvedValue({ syncVndbUserData: false })
  ;(window as unknown as { api: unknown }).api = { requestAppSettings }
})

describe('useAppSetting', () => {
  it('shares one settings read between hooks mounted together', async () => {
    const hooks = Array.from({ length: 20 }, () =>
      renderHook(() => useAppSetting('syncVndbUserData', true))
    )
    await act(async () => {
      await Promise.resolve()
    })
    expect(requestAppSettings).toHaveBeenCalledTimes(1)
    expect(hooks.every(({ result }) => result.current === false)).toBe(true)
  })

  it('reads again after a setting changes', async () => {
    jest.useFakeTimers()
    jest.setSystemTime(10_000)
    renderHook(() => useAppSetting('syncVndbUserData', true))
    await act(async () => {
      await Promise.resolve()
    })
    const before = requestAppSettings.mock.calls.length
    act(() => {
      window.dispatchEvent(
        new CustomEvent(APP_SETTING_CHANGED_EVENT, {
          detail: { key: 'enableVndbIntegration', value: true }
        })
      )
    })
    renderHook(() => useAppSetting('syncVndbUserData', true))
    await act(async () => {
      await Promise.resolve()
    })
    expect(requestAppSettings.mock.calls.length).toBe(before + 1)
    jest.useRealTimers()
  })
})
