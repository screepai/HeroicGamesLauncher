/** @jest-environment jsdom */
import { act, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import ScreenshotGallery from '..'

jest.mock('react-i18next', () => {
  const t = (key: string) => key
  return { useTranslation: () => ({ t }) }
})
jest.mock('frontend/components/UI', () => ({
  Button: ({
    children,
    onClick
  }: {
    children: ReactNode
    onClick: () => void
  }) => <button onClick={onClick}>{children}</button>
}))
jest.mock('../../ScreenshotEditorModal', () => ({
  __esModule: true,
  default: ({ dataUrl }: { dataUrl: string }) => <output>{dataUrl}</output>
}))

const previous = window.IntersectionObserver
const readDataUrl = jest.fn()
const disconnect = jest.fn()
let notify: (target: Element, visible: boolean) => void
beforeEach(() => {
  Object.assign(window, {
    api: {
      screenshots: {
        list: () => Promise.resolve([{ id: 'a' }, { id: 'b' }]),
        readDataUrl,
        onCaptured: () => jest.fn()
      }
    },
    IntersectionObserver: jest.fn((callback: IntersectionObserverCallback) => {
      const observer = {
        observe: jest.fn(),
        unobserve: jest.fn(),
        disconnect
      } as unknown as IntersectionObserver
      notify = (target, isIntersecting) =>
        act(() =>
          callback(
            [{ target, isIntersecting } as IntersectionObserverEntry],
            observer
          )
        )
      return observer
    })
  })
})
afterEach(() => {
  window.IntersectionObserver = previous
})

it('shares a gallery observer and releases previews outside the viewport', async () => {
  const { container, unmount } = render(<ScreenshotGallery />)
  await waitFor(() =>
    expect(container.querySelectorAll('article')).toHaveLength(2)
  )
  const [a, b] = Array.from(
    container.querySelectorAll('.screenshotGallery__thumbButton')
  )
  expect(window.IntersectionObserver).toHaveBeenCalledTimes(1)
  expect(readDataUrl).not.toHaveBeenCalled()
  readDataUrl.mockResolvedValue('data:image/png;base64,YQ==')
  notify(a, true)
  await waitFor(() => expect(a.querySelector('img')).not.toBeNull())
  notify(a, false)
  expect(a.querySelector('img')).toBeNull()
  notify(b, true)
  await waitFor(() => expect(b.querySelector('img')).not.toBeNull())
  notify(a, true)
  await waitFor(() => expect(a.querySelector('img')).not.toBeNull())
  expect(readDataUrl.mock.calls).toEqual([['a'], ['b'], ['a']])
  unmount()
  expect(disconnect).toHaveBeenCalledTimes(1)
})

it('drops late previews and opens the original image even before a preview loads', async () => {
  let finish!: (url: string) => void
  const pending = new Promise<string>((resolve) => {
    finish = resolve
  })
  readDataUrl.mockReturnValueOnce(pending).mockResolvedValue('original')
  const { container, findByText } = render(<ScreenshotGallery />)
  await waitFor(() =>
    expect(container.querySelectorAll('article')).toHaveLength(2)
  )
  const a = container.querySelector('.screenshotGallery__thumbButton')!
  notify(a, true)
  notify(a, false)
  fireEvent.click(a)
  await findByText('original')
  await act(async () => {
    finish('stale')
    await pending
  })
  expect(container.querySelector('img')).toBeNull()
  expect(container.querySelector('output')?.textContent).toBe('original')
})
