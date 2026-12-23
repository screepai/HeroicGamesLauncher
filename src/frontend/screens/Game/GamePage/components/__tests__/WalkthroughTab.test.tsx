/**
 * @jest-environment jsdom
 */
import React from 'react'
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within
} from '@testing-library/react'

import WalkthroughTab from '../WalkthroughTab'
import type { GameInfo } from 'common/types'
import type {
  Walkthrough,
  WalkthroughLiveRoute
} from 'common/types/walkthrough'
import { stepId } from 'common/walkthroughProgress'
import type { WalkthroughProgress } from 'common/walkthroughProgress'

const mockReact = React

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: unknown, options?: Record<string, unknown>) => {
      const text =
        typeof fallback === 'string'
          ? fallback
          : String(
              (fallback as { defaultValue_other?: string } | undefined)
                ?.defaultValue_other ?? key
            )
      const values = (typeof fallback === 'object' ? fallback : options) as
        | Record<string, unknown>
        | undefined
      return text.replace(/{{(\w+)}}/g, (_m, name: string) =>
        String(values?.[name] as string)
      )
    }
  })
}))

jest.mock('qrcode.react', () => ({
  QRCodeSVG: ({ value }: { value: string }) =>
    mockReact.createElement('svg', { 'data-testid': 'qr', 'data-value': value })
}))

jest.mock('frontend/components/UI/Modal', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) =>
    mockReact.createElement('div', null, children)
  return {
    Modal: ({
      children,
      onClose
    }: {
      children?: React.ReactNode
      onClose: () => void
    }) =>
      mockReact.createElement(
        'div',
        { role: 'dialog' },
        children,
        mockReact.createElement('button', { onClick: onClose }, 'dismiss')
      ),
    ModalHeader: passthrough,
    ModalContent: passthrough,
    ModalFooter: passthrough
  }
})

jest.mock('frontend/components/UI', () => ({
  Alert: ({ children }: { children: React.ReactNode }) =>
    mockReact.createElement('div', { role: 'alert' }, children),
  Badge: ({ children }: { children: React.ReactNode }) =>
    mockReact.createElement('span', null, children),
  Button: ({
    children,
    onClick,
    disabled
  }: {
    children?: React.ReactNode
    onClick?: () => void
    disabled?: boolean
  }) =>
    mockReact.createElement(
      'button',
      { type: 'button', onClick, disabled },
      children
    ),
  Chip: ({
    children,
    onClick,
    active
  }: {
    children: React.ReactNode
    onClick?: () => void
    active?: boolean
  }) =>
    mockReact.createElement(
      'button',
      { type: 'button', onClick, 'aria-pressed': active },
      children
    ),
  Icon: () => null,
  Panel: ({ children }: { children: React.ReactNode }) =>
    mockReact.createElement('div', null, children),
  ProgressBar: ({ value }: { value?: number }) =>
    mockReact.createElement('div', {
      role: 'progressbar',
      'aria-valuenow': value
    }),
  Skeleton: () => null,
  TextInputField: ({ htmlId }: { htmlId: string }) =>
    mockReact.createElement('input', { id: htmlId })
}))

const gameInfo = {
  app_name: 'happy-weekend',
  runner: 'sideload',
  title: 'Happy Weekend'
} as GameInfo

const walkthrough: Walkthrough = {
  source: 'seiya-saiga',
  title: 'ハッピー',
  url: 'https://seiya-saiga.com/game/hook/happyweekend.html',
  routes: [
    {
      name: '椎名雪',
      image: '',
      steps: [
        { kind: 'heading', text: '序章', hint: '', image: '', spoiler: false },
        {
          kind: 'choice',
          text: '■ダイニング',
          hint: '',
          image: '',
          spoiler: true
        },
        { kind: 'save', text: 'セーブ', hint: '', image: '', spoiler: false },
        { kind: 'ending', text: 'エンド', hint: '', image: '', spoiler: false }
      ]
    },
    {
      name: '花咲小春',
      image: '',
      steps: [
        { kind: 'choice', text: '■部屋', hint: '', image: '', spoiler: false }
      ]
    }
  ]
}

type LiveListener = (event: unknown, route: WalkthroughLiveRoute | null) => void

interface ApiOptions {
  progress?: WalkthroughProgress
  liveRoute?: WalkthroughLiveRoute | null
  phoneUrl?: string | null
  setStepChecked?: jest.Mock
}

function mockApi(found: Walkthrough | undefined, options: ApiOptions = {}) {
  const listeners: Array<
    (event: unknown, route: WalkthroughLiveRoute | null) => void
  > = []
  const emptyProgress: WalkthroughProgress = { checked: [], updatedAt: '' }
  const api = {
    walkthrough: {
      findForGame: jest.fn().mockResolvedValue({
        ok: true,
        entries: [],
        selected: undefined,
        walkthrough: found
      }),
      search: jest.fn().mockResolvedValue({ ok: true, entries: [] }),
      load: jest.fn(),
      select: jest.fn(),
      translate: jest.fn().mockResolvedValue({
        ok: true,
        walkthrough: {
          ...walkthrough,
          translated: true,
          english: { 椎名雪: 'Yuki Shiina' }
        }
      }),
      getProgress: jest
        .fn()
        .mockResolvedValue(options.progress ?? emptyProgress),
      setStepChecked:
        options.setStepChecked ??
        jest.fn((_a: string, _r: string, _u: string, id: string, on: boolean) =>
          Promise.resolve({ checked: on ? [id] : [], updatedAt: 'now' })
        ),
      setCurrentRoute: jest.fn(
        (_a: string, _r: string, _u: string, route: number | null) =>
          Promise.resolve({
            checked: options.progress?.checked ?? [],
            ...(route === null ? {} : { currentRoute: route }),
            updatedAt: 'now'
          })
      ),
      resetProgress: jest.fn().mockResolvedValue(emptyProgress),
      watchProgress: jest.fn().mockResolvedValue(undefined),
      onProgressChanged: jest.fn(() => () => undefined),
      getLiveRoute: jest.fn().mockResolvedValue(options.liveRoute ?? null),
      onLiveRouteChanged: jest.fn((listener: LiveListener) => {
        listeners.push(listener)
        return () => undefined
      })
    },
    shorekeeper: {
      getPhoneLink: jest
        .fn()
        .mockResolvedValue(options.phoneUrl ? { url: options.phoneUrl } : null)
    },
    openExternalUrl: jest.fn()
  }
  Object.assign(window, { api })
  return {
    api,
    emitLive: (route: WalkthroughLiveRoute | null) =>
      act(() => listeners.forEach((listener) => listener({}, route)))
  }
}

const idOf = (routeIndex: number, stepIndex: number) =>
  stepId(routeIndex, stepIndex, walkthrough.routes[routeIndex].steps[stepIndex])

describe('WalkthroughTab', () => {
  const scrollIntoView = jest.fn()
  beforeEach(() => {
    scrollIntoView.mockClear()
    Element.prototype.scrollIntoView = scrollIntoView
  })

  it('shows the source credit, the route chips and the first route', async () => {
    mockApi(walkthrough)
    render(<WalkthroughTab gameInfo={gameInfo} />)

    expect(await screen.findByText('Guide from seiya-saiga.com')).toBeTruthy()
    const chip = screen.getByRole('button', { name: '椎名雪' })
    expect(chip.getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: '花咲小春' })).toBeTruthy()
    expect(await screen.findByText('0 / 3 done')).toBeTruthy()
    // Headings are labels, not checkable steps.
    expect(
      screen.getAllByRole('button', { name: 'Mark as done' })
    ).toHaveLength(3)
  })

  it('blurs spoiler steps until revealed with Enter', async () => {
    mockApi(walkthrough)
    render(<WalkthroughTab gameInfo={gameInfo} />)

    await screen.findByText('0 / 3 done')
    // The choice is flagged as a spoiler; endings are hidden by default too.
    const spoilers = screen.getAllByRole('button', { name: 'Reveal spoiler' })
    expect(spoilers).toHaveLength(2)
    fireEvent.keyDown(spoilers[0], { key: 'Enter' })
    expect(
      screen.getAllByRole('button', { name: 'Reveal spoiler' })
    ).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Reveal spoiler' }))
    expect(screen.queryByRole('button', { name: 'Reveal spoiler' })).toBeNull()
  })

  it('translates and toggles back to the original text', async () => {
    const { api } = mockApi(walkthrough)
    render(<WalkthroughTab gameInfo={gameInfo} />)

    fireEvent.click(
      await screen.findByRole('button', { name: 'Translate to English' })
    )
    await waitFor(() => expect(api.walkthrough.translate).toHaveBeenCalled())
    expect(await screen.findByText('Yuki Shiina')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Show original' }))
    expect(screen.getByText('椎名雪')).toBeTruthy()
  })

  it('drops a translate result that arrives after the guide changed', async () => {
    const { api } = mockApi(walkthrough)
    let resolveTranslate: (value: unknown) => void = () => undefined
    api.walkthrough.translate.mockReturnValue(
      new Promise((resolve) => {
        resolveTranslate = resolve
      })
    )
    render(<WalkthroughTab gameInfo={gameInfo} />)

    fireEvent.click(
      await screen.findByRole('button', { name: 'Translate to English' })
    )
    await waitFor(() => expect(api.walkthrough.translate).toHaveBeenCalled())

    // Another guide replaces the one being translated
    api.walkthrough.findForGame.mockResolvedValue({
      ok: true,
      entries: [],
      selected: undefined,
      walkthrough: {
        ...walkthrough,
        title: '別のゲーム',
        url: 'https://seiya-saiga.com/game/other.html'
      }
    })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(await screen.findByText('別のゲーム')).toBeTruthy()

    await act(async () => {
      resolveTranslate({
        ok: true,
        walkthrough: {
          ...walkthrough,
          translated: true,
          english: { 椎名雪: 'Yuki Shiina' }
        }
      })
    })

    expect(screen.getByText('別のゲーム')).toBeTruthy()
    expect(screen.queryByText('Yuki Shiina')).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Translate to English' })
    ).toBeTruthy()
  })

  it('shows the not-found message and the search field when no guide exists', async () => {
    mockApi(undefined)
    render(<WalkthroughTab gameInfo={gameInfo} />)

    expect(await screen.findByText(/couldn't find a walkthrough/)).toBeTruthy()
    expect(document.getElementById('walkthrough-search')).toBeTruthy()
  })

  it('marks the first unchecked step as Next and scrolls to it', async () => {
    mockApi(walkthrough, {
      progress: { checked: [idOf(0, 1)], updatedAt: 'then' }
    })
    render(<WalkthroughTab gameInfo={gameInfo} />)

    expect(await screen.findByText('1 / 3 done')).toBeTruthy()
    expect(screen.getAllByText('Next')).toHaveLength(1)
    const ticks = screen.getAllByRole('button', { name: 'Mark as done' })
    expect(ticks.map((tick) => tick.getAttribute('aria-pressed'))).toEqual([
      'true',
      'false',
      'false'
    ])
    await waitFor(() => expect(scrollIntoView).toHaveBeenCalled())
  })

  it('ticks a step optimistically and saves its id', async () => {
    const { api } = mockApi(walkthrough)
    render(<WalkthroughTab gameInfo={gameInfo} />)

    await screen.findByText('0 / 3 done')
    fireEvent.click(screen.getAllByRole('button', { name: 'Mark as done' })[0])
    expect(await screen.findByText('1 / 3 done')).toBeTruthy()
    expect(api.walkthrough.setStepChecked).toHaveBeenCalledWith(
      'happy-weekend',
      'sideload',
      walkthrough.url,
      idOf(0, 1),
      true
    )
  })

  it('undoes a tick and shows an error when saving fails', async () => {
    mockApi(walkthrough, {
      setStepChecked: jest.fn().mockRejectedValue(new Error('offline'))
    })
    jest.spyOn(console, 'error').mockImplementation(() => undefined)
    render(<WalkthroughTab gameInfo={gameInfo} />)

    await screen.findByText('0 / 3 done')
    fireEvent.click(screen.getAllByRole('button', { name: 'Mark as done' })[0])
    expect(await screen.findByText(/Couldn't save that change/)).toBeTruthy()
    expect(screen.getByText('0 / 3 done')).toBeTruthy()
  })

  it('follows the running game until a route is pinned, then offers Follow game', async () => {
    const { api, emitLive } = mockApi(walkthrough, {
      liveRoute: {
        appName: 'happy-weekend',
        runner: 'sideload',
        routeText: '花咲小春',
        routeIndex: 1
      }
    })
    render(<WalkthroughTab gameInfo={gameInfo} />)

    expect(await screen.findByText('Following the game')).toBeTruthy()
    expect(
      screen
        .getByRole('button', { name: '花咲小春' })
        .getAttribute('aria-pressed')
    ).toBe('true')

    // A live change moves the shown route.
    emitLive({
      appName: 'happy-weekend',
      runner: 'sideload',
      routeText: '椎名雪',
      routeIndex: 0
    })
    expect(
      screen
        .getByRole('button', { name: '椎名雪' })
        .getAttribute('aria-pressed')
    ).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: '花咲小春' }))
    expect(api.walkthrough.setCurrentRoute).toHaveBeenCalledWith(
      'happy-weekend',
      'sideload',
      walkthrough.url,
      1
    )
    const follow = await screen.findByRole('button', {
      name: "Follow the game's route"
    })
    expect(screen.queryByText('Following the game')).toBeNull()

    fireEvent.click(follow)
    expect(api.walkthrough.setCurrentRoute).toHaveBeenLastCalledWith(
      'happy-weekend',
      'sideload',
      walkthrough.url,
      null
    )
    expect(await screen.findByText('Following the game')).toBeTruthy()

    // Another game's route is not ours: we stop following and show the last route.
    emitLive({
      appName: 'other',
      runner: 'sideload',
      routeText: null,
      routeIndex: 1
    })
    expect(screen.queryByText('Following the game')).toBeNull()
  })

  it('does not claim to follow when the game is not running', async () => {
    mockApi(walkthrough)
    render(<WalkthroughTab gameInfo={gameInfo} />)

    await screen.findByText('0 / 3 done')
    expect(screen.queryByText('Following the game')).toBeNull()
    expect(
      screen.queryByRole('button', { name: "Follow the game's route" })
    ).toBeNull()
  })

  it('asks before resetting progress', async () => {
    const { api } = mockApi(walkthrough, {
      progress: { checked: [idOf(0, 1)], updatedAt: 'then' }
    })
    render(<WalkthroughTab gameInfo={gameInfo} />)

    await screen.findByText('1 / 3 done')
    fireEvent.click(screen.getByRole('button', { name: 'Reset progress' }))
    expect(api.walkthrough.resetProgress).not.toHaveBeenCalled()
    const dialog = screen.getByRole('dialog')
    fireEvent.click(
      within(dialog).getByRole('button', { name: 'Reset progress' })
    )
    await waitFor(() =>
      expect(api.walkthrough.resetProgress).toHaveBeenCalledWith(
        'happy-weekend',
        'sideload',
        walkthrough.url
      )
    )
    expect(await screen.findByText('0 / 3 done')).toBeTruthy()
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  })

  it('offers the phone link only when Shorekeeper provides one', async () => {
    mockApi(walkthrough)
    const { unmount } = render(<WalkthroughTab gameInfo={gameInfo} />)
    await screen.findByText('0 / 3 done')
    expect(screen.queryByRole('button', { name: 'Open on phone' })).toBeNull()
    unmount()

    mockApi(walkthrough, {
      phoneUrl: 'http://shorekeeper.test/phone?token=abc'
    })
    render(<WalkthroughTab gameInfo={gameInfo} />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open on phone' })
    )
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByTestId('qr').getAttribute('data-value')).toBe(
      'http://shorekeeper.test/phone?token=abc'
    )
    expect(within(dialog).getByRole<HTMLInputElement>('textbox').value).toBe(
      'http://shorekeeper.test/phone?token=abc'
    )
    expect(within(dialog).getByText(/same Wi-Fi or Tailscale/)).toBeTruthy()
  })
})
