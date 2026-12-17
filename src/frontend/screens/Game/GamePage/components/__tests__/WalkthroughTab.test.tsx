/**
 * @jest-environment jsdom
 */
import React from 'react'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'

import WalkthroughTab from '../WalkthroughTab'
import type { GameInfo } from 'common/types'
import type { Walkthrough } from 'common/types/walkthrough'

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
      return text.replace('{{site}}', String(options?.site ?? ''))
    }
  })
}))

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
  Icon: () => null,
  Panel: ({ children }: { children: React.ReactNode }) =>
    mockReact.createElement('div', null, children),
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
        {
          kind: 'choice',
          text: '■ダイニング',
          hint: '',
          image: '',
          spoiler: true
        },
        { kind: 'ending', text: 'エンド', hint: '', image: '', spoiler: false }
      ]
    },
    { name: '花咲小春', image: '', steps: [] }
  ]
}

function mockApi(found: Walkthrough | undefined) {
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
      })
    },
    openExternalUrl: jest.fn()
  }
  Object.assign(window, { api })
  return api
}

describe('WalkthroughTab', () => {
  it('shows the source credit and collapsed routes', async () => {
    mockApi(walkthrough)
    render(<WalkthroughTab gameInfo={gameInfo} />)

    expect(await screen.findByText('Guide from seiya-saiga.com')).toBeTruthy()
    const toggle = screen.getByRole('button', { name: /椎名雪/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
  })

  it('blurs spoiler steps until revealed with Enter', async () => {
    mockApi(walkthrough)
    render(<WalkthroughTab gameInfo={gameInfo} />)

    fireEvent.click(await screen.findByRole('button', { name: /椎名雪/ }))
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
    const api = mockApi(walkthrough)
    render(<WalkthroughTab gameInfo={gameInfo} />)

    fireEvent.click(
      await screen.findByRole('button', { name: 'Translate to English' })
    )
    await waitFor(() => expect(api.walkthrough.translate).toHaveBeenCalled())
    expect(await screen.findByText('Yuki Shiina')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Show original' }))
    expect(screen.getByText('椎名雪')).toBeTruthy()
  })

  it('shows the not-found message and the search field when no guide exists', async () => {
    mockApi(undefined)
    render(<WalkthroughTab gameInfo={gameInfo} />)

    expect(await screen.findByText(/couldn't find a walkthrough/)).toBeTruthy()
    expect(document.getElementById('walkthrough-search')).toBeTruthy()
  })
})
