import React, {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState
} from 'react'
import { GameInfo, Runner } from 'common/types'
import { supportsCapability } from 'common/runnerCapabilities'
import cx from 'classnames'
import { useCardWindow } from './useCardWindow'
import GameCard from '../GameCard'
import { coverRequestWidth } from '../GameCard/coverWidth'
import ContextProvider from 'frontend/state/ContextProvider'

interface Props {
  library: GameInfo[]
  layout?: string
  isFirstLane?: boolean
  handleGameCardClick: (
    app_name: string,
    runner: Runner,
    gameInfo: GameInfo
  ) => void
  onlyInstalled?: boolean
  isRecent?: boolean
  isFavourite?: boolean
}

// When a card is focused in the library,
const scrollCardIntoView = (ev: FocusEvent) => {
  const windowHeight = window.innerHeight
  const trgt = ev.target as HTMLElement
  if (trgt.classList.contains('gameListSpacer')) return
  const rect = trgt.getBoundingClientRect()

  if (rect.top < 100) {
    // if it's too close to the top, scroll a bit down
    document.body.scrollTo({
      top: document.body.scrollTop + rect.top - 200,
      behavior: 'smooth'
    })
  } else if (rect.bottom > windowHeight - 100) {
    // if it's too close to the bottom, scroll a bit up
    document.body.scrollTo({
      top:
        document.body.scrollTop + rect.top - windowHeight + rect.height + 150,
      behavior: 'smooth'
    })
  }
}

const gameKey = (game: GameInfo) => `${game.runner}_${game.app_name}`

const GamesList = ({
  library = [],
  layout = 'grid',
  handleGameCardClick,
  isFirstLane = false,
  onlyInstalled = false,
  isRecent = false,
  isFavourite = false
}: Props): JSX.Element => {
  const {
    gameUpdates,
    allTilesInColor,
    titlesAlwaysVisible,
    activeController
  } = useContext(ContextProvider)
  const updates = useMemo(() => new Set(gameUpdates), [gameUpdates])
  const games = useMemo(
    () =>
      library.filter(
        (game) =>
          (game.runner === 'sideload' || !game.install.is_dlc) &&
          (!onlyInstalled || game.is_installed)
      ),
    [library, onlyInstalled]
  )
  const grid = layout === 'grid'
  const wideFirst = grid && isFirstLane && (isFavourite || isRecent)
  const { listRef, probeRef, range } = useCardWindow(
    games.length,
    grid,
    wideFirst
  )
  // Keep the index for ordinary focus moves. Only look up an ID if filtering
  // or sorting moved an active card to another row.
  const [pinned, setPinned] = useState(() => new Map<string, number>())
  const pin = useCallback((key: string, index?: number) => {
    setPinned((previous) => {
      const next = new Map(previous)
      if (index === undefined) next.delete(key)
      else next.set(key, index)
      return next
    })
  }, [])
  const pinnedIndices = useMemo(
    () =>
      Array.from(pinned, ([key, index]) =>
        games[index] && gameKey(games[index]) === key
          ? index
          : games.findIndex((game) => gameKey(game) === key)
      ).filter((index) => index >= 0),
    [games, pinned]
  )

  // Tab can enter a gap after a jump, or from the next category with Shift+Tab.
  // Mount the adjacent row and hand focus to its real game link before paint.
  const [focusIndex, setFocusIndex] = useState<number>()
  useLayoutEffect(() => {
    if (focusIndex === undefined) return
    const link = listRef.current?.querySelector<HTMLAnchorElement>(
      `[aria-posinset="${focusIndex + 1}"] a`
    )
    link?.focus()
    const frame = requestAnimationFrame(() => setFocusIndex(undefined))
    return () => cancelAnimationFrame(frame)
  }, [focusIndex, listRef])

  useEffect(() => {
    const list = listRef.current
    if (!list || !activeController) return
    list.addEventListener('focus', scrollCardIntoView, true)
    return () => list.removeEventListener('focus', scrollCardIntoView, true)
  }, [activeController, listRef])

  const columns = range?.columns ?? 1
  // Grid covers fill their card, so ask for a copy of that size.
  const coverWidth =
    grid && range
      ? coverRequestWidth(range.width, window.devicePixelRatio)
      : undefined
  const extra = wideFirst && columns > 1 ? 1 : 0
  const totalRows = Math.ceil((games.length + extra) / columns)
  const rows = new Set<number>()
  if (range !== null) {
    const end = Math.min(range?.end ?? totalRows, totalRows)
    for (let row = range?.start ?? 0; row < end; row++) rows.add(row)
    // The featured cover can have a different height from the other rows.
    if (wideFirst && totalRows) rows.add(0)
    if (focusIndex !== undefined && focusIndex < games.length)
      rows.add(Math.floor((focusIndex + extra) / columns))
    for (const index of pinnedIndices)
      rows.add(Math.floor((index + extra) / columns))
  }

  const children: React.ReactNode[] = []
  let nextRow = 0
  function addGap(end: number) {
    if (!range || end <= nextRow) return
    const first = Math.max(0, nextRow * columns - extra)
    const last = Math.min(games.length, end * columns - extra) - 1
    const height = (end - nextRow) * (range.height + range.gap) - range.gap
    children.push(
      <div
        className="gameListSpacer"
        key={`gap-${nextRow}`}
        style={{ height }}
        role="listitem"
        tabIndex={0}
        aria-posinset={first + 1}
        aria-setsize={games.length}
        aria-label={games[first].overrides?.title || games[first].title}
        onFocus={({ currentTarget, relatedTarget }) => {
          const backwards =
            relatedTarget instanceof Node &&
            currentTarget.compareDocumentPosition(relatedTarget) &
              Node.DOCUMENT_POSITION_FOLLOWING
          setFocusIndex(backwards ? last : first)
        }}
      />
    )
  }

  for (const row of [...rows].sort((a, b) => a - b)) {
    addGap(row)
    const start = Math.max(0, row * columns - extra)
    const end = Math.min(games.length, (row + 1) * columns - extra)
    for (let index = start; index < end; index++) {
      const game = games[index]
      const key = gameKey(game)
      children.push(
        <GameCard
          key={key}
          cardKey={key}
          index={index}
          total={games.length}
          pin={pin}
          handleGameCardClick={handleGameCardClick}
          hasUpdate={
            game.is_installed &&
            supportsCapability(game.runner, 'update') &&
            updates.has(game.app_name)
          }
          forceCard={grid}
          coverWidth={coverWidth}
          isRecent={isRecent}
          gameInfo={game}
          justPlayed={(isFavourite || isRecent) && index === 0}
          dataTour={
            index === 0 ||
            (row === range?.start && index === start && !rows.has(0))
              ? 'library-game-card'
              : undefined
          }
        />
      )
    }
    nextRow = row + 1
  }
  addGap(totalRows)

  return (
    <div
      style={!library.length ? { backgroundColor: 'transparent' } : {}}
      className={cx({
        gameList: layout === 'grid',
        gameListLayout: layout === 'list',
        firstLane: isFirstLane,
        allTilesInColor,
        titlesAlwaysVisible
      })}
      ref={listRef}
      role="list"
    >
      {games.length > 0 && (
        <div
          ref={probeRef}
          aria-hidden="true"
          data-invisible
          className={cx('cardSizeProbe', grid ? 'gameCard' : 'gameListItem')}
        />
      )}
      {children}
    </div>
  )
}

export default React.memo(GamesList)
