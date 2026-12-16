/**
 * @jest-environment jsdom
 */
import { act, render } from '@testing-library/react'
import type { GameInfo } from 'common/types'
import GamesList from '../components/GamesList'

jest.mock('../components/GameCard', () => ({
  __esModule: true,
  default: ({
    gameInfo,
    index,
    total,
    pin,
    cardKey
  }: {
    gameInfo: GameInfo
    index: number
    total: number
    pin: (key: string, index?: number) => void
    cardKey: string
  }) => (
    <div
      data-mounted={gameInfo.runner}
      aria-posinset={index + 1}
      aria-setsize={total}
    >
      <a
        href="#game"
        onFocus={() => pin(cardKey, index)}
        onBlur={() => pin(cardKey)}
      >
        {gameInfo.title}
      </a>
    </div>
  )
}))

const game = (runner: GameInfo['runner']) =>
  ({ app_name: '1', runner, title: runner, install: {} }) as GameInfo
const games = Array.from({ length: 2000 }, (_, i) => ({
  ...game('gog'),
  app_name: String(i),
  title: `Game ${i}`
}))

const originalResize = window.ResizeObserver
const originalIntersection = window.IntersectionObserver
let top = 0
let columns = 4
let measure: () => void
const disconnect = jest.fn()

beforeEach(() => {
  top = 0
  columns = 4
  Object.assign(window, {
    IntersectionObserver: undefined,
    ResizeObserver: class {
      constructor(callback: () => void) {
        measure = callback
      }
      observe() {}
      disconnect = disconnect
    }
  })
  jest.spyOn(window, 'getComputedStyle').mockImplementation(
    () =>
      ({
        gridTemplateColumns: Array<string>(columns).fill('200px').join(' '),
        rowGap: '10px'
      }) as CSSStyleDeclaration
  )
  jest
    .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    .mockImplementation(() => ({ top, height: 200 }) as DOMRect)
})

afterEach(() => {
  jest.restoreAllMocks()
  window.ResizeObserver = originalResize
  window.IntersectionObserver = originalIntersection
})

it('bounds the mounted rows during a full scroll and releases observers', () => {
  const { container, unmount } = render(
    <GamesList library={games} handleGameCardClick={jest.fn()} />
  )
  const cards = () => container.querySelectorAll('[data-mounted]')
  expect(cards()[0].textContent).toBe('Game 0')
  for (const row of [75, 250, 400, 497, 0]) {
    top = -row * 210
    act(() => measure())
    expect(cards().length).toBeLessThan(48)
    expect(container.textContent).toContain(`Game ${row * 4}`)
    const spacers = Array.from(
      container.querySelectorAll<HTMLElement>('.gameListSpacer')
    )
    const space = spacers.reduce(
      (sum, element) => sum + parseFloat(element.style.height) + 10,
      0
    )
    expect(space + (cards().length / 4) * 210).toBe(500 * 210)
  }
  unmount()
  expect(disconnect).toHaveBeenCalledTimes(1)
})

it('keeps a focused game across scrolls and releases it on blur', () => {
  const { container } = render(
    <GamesList library={games} handleGameCardClick={jest.fn()} />
  )
  const link = container.querySelector('a')!
  act(() => link.focus())
  top = -50000
  act(() => measure())
  expect(document.activeElement).toBe(link)
  act(() => link.blur())
  expect(link.isConnected).toBe(false)
})

it('hands focus to the next game when tabbing into unmounted rows', () => {
  const { container } = render(
    <GamesList library={games} handleGameCardClick={jest.fn()} />
  )
  const next = container.querySelectorAll('[data-mounted]').length
  const tail = container.querySelector<HTMLElement>('.gameListSpacer')!
  act(() => tail.focus())
  expect(document.activeElement?.textContent).toBe(`Game ${next}`)
})

it('reflows the double-width first game after resize and still reaches the final game', () => {
  const { container } = render(
    <GamesList
      library={games}
      isFirstLane
      isFavourite
      handleGameCardClick={jest.fn()}
    />
  )
  expect(container.querySelectorAll('[data-mounted]').length % 4).toBe(3)
  columns = 2
  top = -999 * 210
  act(() => measure())
  expect(container.querySelector('a')?.textContent).toBe('Game 0')
  expect(container.textContent).toContain('Game 1999')
  expect(container.querySelectorAll('[data-mounted]').length).toBeLessThan(24)
})

it('keeps matching IDs in different stores and separate lists independent', () => {
  const { container } = render(
    <>
      <GamesList
        library={[game('steam'), game('gog')]}
        handleGameCardClick={jest.fn()}
      />
      <GamesList
        library={[game('steam')]}
        layout="list"
        handleGameCardClick={jest.fn()}
      />
    </>
  )
  expect(container.querySelectorAll('[data-mounted="steam"]')).toHaveLength(2)
  expect(
    container.querySelector('.gameListLayout [data-mounted]')?.textContent
  ).toBe('steam')
  expect(container.querySelectorAll('[data-mounted="gog"]')).toHaveLength(1)
})

it('renders without an observer and keeps DLC and installed-only filters', () => {
  Object.assign(window, { ResizeObserver: undefined })
  const installed = { ...game('steam'), is_installed: true }
  const dlc = {
    ...game('gog'),
    is_installed: true,
    install: { is_dlc: true }
  } as GameInfo
  const { container } = render(
    <GamesList
      library={[installed, dlc, game('nile')]}
      onlyInstalled
      handleGameCardClick={jest.fn()}
    />
  )
  expect(container.textContent).toBe('steam')
})
