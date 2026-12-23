import './index.css'

import {
  readingSessionsCache,
  vndbMatchesCache
} from 'frontend/state/rendererCaches'
import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'
import { Dices, ExternalLink, Lock, RefreshCw, X } from 'lucide-react'
import type {
  ReadingSession,
  ReadingSummary,
  VndbRecommendationsResult,
  VndbUserListEntryItem,
  VndbUserListsResult
} from 'common/types/readingLog'
import type { GameInfo } from 'common/types'
import type { VndbGameMatch } from 'common/types/vndb'
import { computeVndbProgress, formatLocalDateKey } from 'common/readingStats'
import { formatDurationForRpc } from 'common/discordRpc'
import {
  Badge,
  Button,
  CachedImage,
  Panel,
  SectionHeader,
  TabPanel,
  Tabs
} from 'frontend/components/UI'
import type { TabItem } from 'frontend/components/UI/Tabs'
import { createNewWindow, getIntlLocale } from 'frontend/helpers'
import Skeleton from 'frontend/components/UI/Skeleton'
import { useLongWait } from 'frontend/helpers/useLongWait'
import ScreenshotGallery from 'frontend/components/UI/ScreenshotGallery'
import ContextProvider from 'frontend/state/ContextProvider'
import fallbackImage from 'frontend/assets/heroic_card.jpg'
import VnWrappedCard from './VnWrappedCard'
import ShorekeeperInstallList from './ShorekeeperInstallList'
import { getRecommendationReasons } from './recommendationReasons'
import { buildReadingProgressRows, capRows } from './readingProgress'
import { timestampStore } from 'frontend/helpers/electronStores'

type HubTab = 'reading' | 'wrapped' | 'lists' | 'for-you' | 'screenshots'
type LengthFilter = 'any' | 'short' | 'medium' | 'long'

function matchesLengthFilter(
  lengthMinutes: number | null | undefined,
  filter: LengthFilter
): boolean {
  if (filter === 'any') return true
  if (!lengthMinutes || lengthMinutes <= 0) return false
  if (filter === 'short') return lengthMinutes < 600
  if (filter === 'medium') return lengthMinutes >= 600 && lengthMinutes < 1800
  return lengthMinutes >= 1800
}

const HEATMAP_DAYS = 182 // 26 weeks

function getHeatLevel(minutes: number): number {
  if (minutes <= 0) return 0
  if (minutes < 30) return 1
  if (minutes < 90) return 2
  if (minutes < 180) return 3
  return 4
}

export default function VnHub() {
  const { t, i18n } = useTranslation()
  const locale = getIntlLocale(i18n.language)
  const navigate = useNavigate()
  const {
    sideloadedLibrary,
    epic,
    gog,
    amazon,
    steam,
    itchio,
    zoom,
    humbleBundle
  } = useContext(ContextProvider)

  const [tab, setTab] = useState<HubTab>('reading')
  const [summary, setSummary] = useState<ReadingSummary | null>(null)
  const [sessions, setSessions] = useState<ReadingSession[]>([])
  const [matches, setMatches] = useState<Record<string, VndbGameMatch>>({})
  const [recommendations, setRecommendations] =
    useState<VndbRecommendationsResult | null>(null)
  const [loadingRecs, setLoadingRecs] = useState(false)
  const [userLists, setUserLists] = useState<VndbUserListsResult | null>(null)
  const [loadingLists, setLoadingLists] = useState(false)
  const [selectedLabelId, setSelectedLabelId] = useState<number | 'all'>('all')
  const [lengthFilter, setLengthFilter] = useState<LengthFilter>('any')
  const [randomListPick, setRandomListPick] =
    useState<VndbUserListEntryItem | null>(null)
  const [randomLibraryPick, setRandomLibraryPick] = useState<GameInfo | null>(
    null
  )
  const [blurNsfw, setBlurNsfw] = useState(false)
  const [readingError, setReadingError] = useState(false)
  const [showAllProgress, setShowAllProgress] = useState(false)
  const [recsError, setRecsError] = useState(false)
  const [listsError, setListsError] = useState(false)
  const [recsAttempt, setRecsAttempt] = useState(0)
  const slowRecs = useLongWait(
    (loadingRecs || !recommendations) && !recsError,
    recsAttempt
  )

  const allGamesByKey = useMemo(() => {
    const all = [
      ...(sideloadedLibrary ?? []),
      ...(epic.library ?? []),
      ...(gog.library ?? []),
      ...(amazon.library ?? []),
      ...(steam.library ?? []),
      ...(itchio.library ?? []),
      ...(zoom.library ?? []),
      ...(humbleBundle.library ?? [])
    ]
    return new Map(all.map((game) => [`${game.runner}:${game.app_name}`, game]))
  }, [
    sideloadedLibrary,
    epic.library,
    gog.library,
    amazon.library,
    steam.library,
    itchio.library,
    zoom.library,
    humbleBundle.library
  ])

  const loadReadingData = useCallback(async () => {
    setReadingError(false)
    try {
      const [nextSummary, nextSessions, nextMatches] = await Promise.all([
        window.api.readingLog.getSummary(),
        readingSessionsCache.get(),
        vndbMatchesCache.get()
      ])
      setSummary(nextSummary)
      setSessions(nextSessions)
      setMatches(nextMatches)
    } catch {
      setReadingError(true)
    }
  }, [])

  const loadRecommendations = useCallback(async (forceRefresh = false) => {
    setLoadingRecs(true)
    setRecsError(false)
    try {
      const result = await window.api.vndb.getRecommendations({
        limit: 18,
        forceRefresh
      })
      setRecommendations(result)
    } catch {
      setRecsError(true)
    } finally {
      setLoadingRecs(false)
    }
  }, [])

  const loadUserLists = useCallback(async (forceRefresh = false) => {
    setLoadingLists(true)
    setListsError(false)
    try {
      const result = await window.api.vndb.getUserLists({ forceRefresh })
      setUserLists(result)
    } catch {
      setListsError(true)
    } finally {
      setLoadingLists(false)
    }
  }, [])

  useEffect(() => {
    void loadReadingData()
    void loadRecommendations(false)
    void loadUserLists(false)
  }, [loadReadingData, loadRecommendations, loadUserLists])

  // A game that just closed has added a session
  useEffect(
    () =>
      window.api.readingLog.onActiveSessionChanged((_event, session) => {
        if (!session) void loadReadingData()
      }),
    [loadReadingData]
  )

  // Sessions played on another device
  useEffect(
    () => window.api.readingLog.onSessionsChanged(() => void loadReadingData()),
    [loadReadingData]
  )

  useEffect(
    () =>
      window.api.vndb.onMatchesChanged((_event, nextMatches) =>
        setMatches(nextMatches)
      ),
    []
  )

  const localGamesByVndbId = useMemo(() => {
    const byVndbId = new Map<string, (typeof sideloadedLibrary)[number]>()
    for (const match of Object.values(matches)) {
      const game = allGamesByKey.get(`${match.runner}:${match.appName}`)
      if (game && match.vndbId) {
        byVndbId.set(match.vndbId, game)
      }
    }
    return byVndbId
  }, [allGamesByKey, matches])

  const progressRows = useMemo(
    () =>
      buildReadingProgressRows(
        summary?.byGame ?? [],
        matches,
        userLists?.entries ?? [],
        (appName) => timestampStore.get_nodefault(appName)
      ),
    [summary, matches, userLists]
  )

  const shorekeeperListCovers = useMemo(
    () =>
      new Map(
        (userLists?.entries ?? []).map((entry) => [
          entry.id,
          { imageUrl: entry.imageUrl }
        ])
      ),
    [userLists]
  )
  const customLabelNames = useMemo(
    () =>
      new Map(
        (userLists?.labels ?? []).map((label) => [label.id, label.label])
      ),
    [userLists]
  )

  const filteredListEntries = useMemo(() => {
    const entries = userLists?.entries ?? []
    return entries.filter((entry) => {
      if (
        selectedLabelId !== 'all' &&
        !entry.labelIds.includes(selectedLabelId)
      ) {
        return false
      }
      return matchesLengthFilter(entry.lengthMinutes, lengthFilter)
    })
  }, [lengthFilter, selectedLabelId, userLists])

  const libraryVisualNovels = useMemo(() => {
    return [...allGamesByKey.values()].filter((game) => {
      const key = `${game.runner}:${game.app_name}`
      return Boolean(game.isVisualNovel || matches[key]?.vndbId)
    })
  }, [allGamesByKey, matches])

  const pickRandomFromList = useCallback(() => {
    if (!filteredListEntries.length) {
      setRandomListPick(null)
      return
    }
    const pool =
      filteredListEntries.length > 1 && randomListPick
        ? filteredListEntries.filter((e) => e.id !== randomListPick.id)
        : filteredListEntries
    const chosen = pool[Math.floor(Math.random() * pool.length)]
    setRandomListPick(chosen ?? null)
  }, [filteredListEntries, randomListPick])

  const pickRandomFromLibrary = useCallback(() => {
    if (!libraryVisualNovels.length) {
      setRandomLibraryPick(null)
      return
    }
    const pool =
      libraryVisualNovels.length > 1 && randomLibraryPick
        ? libraryVisualNovels.filter(
            (g) =>
              `${g.runner}:${g.app_name}` !==
              `${randomLibraryPick.runner}:${randomLibraryPick.app_name}`
          )
        : libraryVisualNovels
    const chosen = pool[Math.floor(Math.random() * pool.length)]
    setRandomLibraryPick(chosen ?? null)
  }, [libraryVisualNovels, randomLibraryPick])

  const heatmap = useMemo(() => {
    const daily = summary?.dailyMinutes ?? {}
    const today = new Date()
    const cells: Array<{
      dateKey: string
      date: Date
      minutes: number
      level: number
    }> = []
    let activeDays = 0
    let totalMinutes = 0
    for (let offset = HEATMAP_DAYS - 1; offset >= 0; offset -= 1) {
      const d = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate() - offset
      )
      const dateKey = formatLocalDateKey(d)
      const minutes = daily[dateKey] ?? 0
      if (minutes > 0) activeDays += 1
      totalMinutes += minutes
      cells.push({ dateKey, date: d, minutes, level: getHeatLevel(minutes) })
    }
    // Monday-first: number of placeholder cells before the first real cell
    const padding = cells.length ? (cells[0].date.getDay() + 6) % 7 : 0
    return { cells, padding, activeDays, totalMinutes }
  }, [summary])

  const weekdayLabels = useMemo(() => {
    const fmt = new Intl.DateTimeFormat(locale, { weekday: 'short' })
    // 2024-01-01 is a Monday; rows 0, 2, 4 are Mon, Wed, Fri
    return [0, 2, 4].map((row) => ({
      row,
      label: fmt.format(new Date(2024, 0, 1 + row))
    }))
  }, [locale])

  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }),
    [locale]
  )

  const tabs: TabItem<HubTab>[] = [
    { value: 'reading', label: t('vnHub.tab.reading', 'Reading tracker') },
    { value: 'wrapped', label: t('vnHub.tab.wrapped', 'VN Wrapped') },
    { value: 'lists', label: t('vnHub.tab.lists', 'My VNDB lists') },
    { value: 'for-you', label: t('vnHub.tab.forYou', 'For You') },
    { value: 'screenshots', label: t('vnHub.tab.screenshots', 'Screenshots') }
  ]

  return (
    <div className="vnHub">
      <SectionHeader
        title={t('vnHub.title', 'Visual Novel Hub')}
        subtitle={t(
          'vnHub.subtitle',
          'Reading streaks, progress against VNDB lengths, and personalized recommendations'
        )}
      />

      <Panel tone="glass" padding="lg">
        <Tabs
          items={tabs}
          value={tab}
          onChange={setTab}
          aria-label={t('vnHub.tabsLabel', 'Visual Novel Hub sections')}
        />

        <TabPanel value={tab} index="reading">
          <div className="vnHub__tasteBar">
            <div className="vnHub__chips">
              {libraryVisualNovels.length > 0 && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Dices size={15} />}
                  onClick={pickRandomFromLibrary}
                >
                  {t('vnHub.random.pickLibrary', 'Pick random VN from library')}
                </Button>
              )}
            </div>
          </div>

          {randomLibraryPick && (
            <div className="vnHub__randomSpotlight">
              <CachedImage
                src={
                  randomLibraryPick.overrides?.art_cover ||
                  randomLibraryPick.art_cover ||
                  fallbackImage
                }
                fallback={fallbackImage}
                className="vnHub__randomCover"
                alt={randomLibraryPick.title}
              />
              <div className="vnHub__randomBody">
                <span className="vnHub__randomEyebrow">
                  {t(
                    'vnHub.random.pickedForYou',
                    'Random pick from your library'
                  )}
                </span>
                <h4 className="vnHub__randomTitle">
                  {randomLibraryPick.overrides?.title ||
                    randomLibraryPick.title}
                </h4>
                <div className="vnHub__randomActions">
                  <Button
                    size="sm"
                    variant="primary"
                    onClick={() =>
                      navigate(
                        `/gamepage/${randomLibraryPick.runner}/${randomLibraryPick.app_name}`,
                        { state: { gameInfo: randomLibraryPick } }
                      )
                    }
                  >
                    {t('vnHub.progress.open', 'Open')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Dices size={14} />}
                    onClick={pickRandomFromLibrary}
                  >
                    {t('vnHub.random.reroll', 'Roll again')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<X size={14} />}
                    onClick={() => setRandomLibraryPick(null)}
                  >
                    {t('vnHub.random.dismiss', 'Dismiss')}
                  </Button>
                </div>
              </div>
            </div>
          )}

          {readingError ? (
            <div className="vnHub__error" role="alert">
              <p className="vnHub__empty">
                {t('vnHub.reading.error', 'Could not load your reading data.')}
              </p>
              <Button
                size="sm"
                variant="secondary"
                icon={<RefreshCw size={16} />}
                onClick={() => void loadReadingData()}
              >
                {t('vnHub.retry', 'Retry')}
              </Button>
            </div>
          ) : (
            <>
              <div className="vnHub__statsGrid">
                <div className="vnHub__statCard">
                  <span className="vnHub__statLabel">
                    {t('vnHub.stats.currentStreak', 'Current streak')}
                  </span>
                  <span className="vnHub__statValue">
                    {t('vnHub.stats.days', {
                      count: summary?.currentStreak ?? 0,
                      defaultValue_one: '{{count}} day',
                      defaultValue_other: '{{count}} days'
                    })}
                  </span>
                </div>
                <div className="vnHub__statCard">
                  <span className="vnHub__statLabel">
                    {t('vnHub.stats.longestStreak', 'Longest streak')}
                  </span>
                  <span className="vnHub__statValue">
                    {t('vnHub.stats.days', {
                      count: summary?.longestStreak ?? 0,
                      defaultValue_one: '{{count}} day',
                      defaultValue_other: '{{count}} days'
                    })}
                  </span>
                </div>
                <div className="vnHub__statCard">
                  <span className="vnHub__statLabel">
                    {t('vnHub.stats.thisWeek', 'Last 7 days')}
                  </span>
                  <span className="vnHub__statValue">
                    {formatDurationForRpc(summary?.thisWeekMinutes ?? 0)}
                  </span>
                </div>
                <div className="vnHub__statCard">
                  <span className="vnHub__statLabel">
                    {t('vnHub.stats.totalRead', 'Total logged')}
                  </span>
                  <span className="vnHub__statValue">
                    {formatDurationForRpc(summary?.totalMinutes ?? 0)}
                  </span>
                </div>
              </div>

              <div className="vnHub__heatmapWrap">
                <h3>
                  {t(
                    'vnHub.heatmap.title',
                    'Daily reading activity (26 weeks)'
                  )}
                </h3>
                <div
                  className="vnHub__heatmapBody"
                  role="img"
                  aria-label={t(
                    'vnHub.heatmap.summary',
                    '{{days}} active days, {{total}} read in the last 26 weeks',
                    {
                      days: heatmap.activeDays,
                      total: formatDurationForRpc(heatmap.totalMinutes)
                    }
                  )}
                >
                  <div className="vnHub__heatmapLabels" aria-hidden="true">
                    {weekdayLabels.map(({ row, label }) => (
                      <span key={row} style={{ gridRow: row + 1 }}>
                        {label}
                      </span>
                    ))}
                  </div>
                  <div className="vnHub__heatmap" aria-hidden="true">
                    {Array.from({ length: heatmap.padding }, (_, i) => (
                      <div
                        key={`pad-${i}`}
                        className="vnHub__heatCell vnHub__heatCell--empty"
                        aria-hidden="true"
                      />
                    ))}
                    {heatmap.cells.map((cell) => (
                      <div
                        key={cell.dateKey}
                        className={`vnHub__heatCell${cell.level ? ` vnHub__heatCell--${cell.level}` : ''}`}
                        aria-hidden="true"
                        title={`${dateFormatter.format(cell.date)}: ${formatDurationForRpc(cell.minutes)}`}
                      />
                    ))}
                  </div>
                </div>
                <div className="vnHub__heatLegend" aria-hidden="true">
                  <span>{t('vnHub.heatmap.less', 'Less')}</span>
                  {[0, 1, 2, 3, 4].map((level) => (
                    <div
                      key={level}
                      className={`vnHub__heatCell${level ? ` vnHub__heatCell--${level}` : ''}`}
                    />
                  ))}
                  <span>{t('vnHub.heatmap.more', 'More')}</span>
                </div>
              </div>

              <div>
                <h3>{t('vnHub.progress.title', 'Reading progress')}</h3>
                {progressRows.length ? (
                  <div className="vnHub__progressList">
                    {capRows(progressRows, showAllProgress).map((row) => {
                      const progress = row.finished
                        ? { percent: 100, remainingMinutes: 0 }
                        : computeVndbProgress(
                            row.playedMinutes,
                            row.lengthMinutes
                          )
                      const gameInfo = allGamesByKey.get(row.key)

                      return (
                        <div key={row.key} className="vnHub__progressRow">
                          <div className="vnHub__progressTop">
                            <span className="vnHub__progressTitle">
                              {row.title}
                            </span>
                            <span className="vnHub__progressMeta">
                              {formatDurationForRpc(row.playedMinutes)}
                              {row.finished
                                ? ` • ${t(
                                    'vnHub.progress.finishedOnVndb',
                                    'finished on VNDB'
                                  )}`
                                : progress &&
                                  ` • ${progress.percent}% (${
                                    progress.remainingMinutes > 0
                                      ? t(
                                          'vnHub.progress.remaining',
                                          '~{{duration}} left',
                                          {
                                            duration: formatDurationForRpc(
                                              progress.remainingMinutes
                                            )
                                          }
                                        )
                                      : t('vnHub.progress.complete', 'complete')
                                  })`}
                              {gameInfo && (
                                <>
                                  {' '}
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() =>
                                      navigate(
                                        `/gamepage/${gameInfo.runner}/${gameInfo.app_name}`,
                                        { state: { gameInfo } }
                                      )
                                    }
                                  >
                                    {t('vnHub.progress.open', 'Open')}
                                  </Button>
                                </>
                              )}
                            </span>
                          </div>
                          {progress && (
                            <div className="vnHub__progressTrack">
                              <div
                                className="vnHub__progressFill"
                                style={{ width: `${progress.percent}%` }}
                              />
                            </div>
                          )}
                        </div>
                      )
                    })}
                    {progressRows.length >
                      capRows(progressRows, false).length && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-expanded={showAllProgress}
                        onClick={() => setShowAllProgress((value) => !value)}
                      >
                        {showAllProgress
                          ? t('vnHub.progress.showLess', 'Show less')
                          : t(
                              'vnHub.progress.showAll',
                              'Show all ({{count}})',
                              { count: progressRows.length }
                            )}
                      </Button>
                    )}
                  </div>
                ) : (
                  <p className="vnHub__empty">
                    {t(
                      'vnHub.progress.empty',
                      'No reading sessions logged yet. Launch a visual novel from Heroic to start tracking streaks and progress.'
                    )}
                  </p>
                )}
              </div>
            </>
          )}
        </TabPanel>

        <TabPanel value={tab} index="wrapped">
          <VnWrappedCard
            sessions={sessions}
            matches={matches}
            gamesByKey={allGamesByKey}
          />
        </TabPanel>

        <TabPanel value={tab} index="lists">
          <ShorekeeperInstallList
            vndbLinked={
              userLists ? userLists.hasToken : listsError ? true : null
            }
            covers={shorekeeperListCovers}
            customLabelNames={customLabelNames}
          />
          {listsError && !userLists ? (
            <div className="vnHub__error" role="alert">
              <p className="vnHub__empty">
                {t('vnHub.lists.error', 'Could not load your VNDB lists.')}
              </p>
              <Button
                size="sm"
                variant="secondary"
                icon={<RefreshCw size={16} />}
                onClick={() => void loadUserLists(true)}
              >
                {t('vnHub.retry', 'Retry')}
              </Button>
            </div>
          ) : !userLists ? (
            <p className="vnHub__empty" role="status">
              {t('vnHub.lists.loading', 'Loading your VNDB lists…')}
            </p>
          ) : !userLists.hasToken ? (
            <p className="vnHub__empty">
              {t(
                'vnHub.lists.noToken',
                'Add your VNDB API token in Settings → Advanced to view your Wishlist and VNDB lists here.'
              )}
            </p>
          ) : (
            <>
              {listsError && (
                <div className="vnHub__error" role="alert">
                  <p className="vnHub__empty">
                    {t('vnHub.lists.error', 'Could not load your VNDB lists.')}
                  </p>
                </div>
              )}
              <div className="vnHub__tasteBar">
                <div
                  className="vnHub__chips"
                  role="group"
                  aria-label={t('vnHub.lists.labelsGroup', 'List labels')}
                >
                  <Button
                    size="sm"
                    aria-pressed={selectedLabelId === 'all'}
                    variant={
                      selectedLabelId === 'all' ? 'primary' : 'secondary'
                    }
                    onClick={() => setSelectedLabelId('all')}
                  >
                    {t('vnHub.lists.all', 'All ({{count}})', {
                      count: userLists.entries.length
                    })}
                  </Button>
                  {userLists.labels
                    .filter((label) => label.id !== 0)
                    .map((label) => (
                      <Button
                        key={label.id}
                        size="sm"
                        aria-pressed={selectedLabelId === label.id}
                        variant={
                          selectedLabelId === label.id ? 'primary' : 'secondary'
                        }
                        icon={label.private ? <Lock size={13} /> : undefined}
                        onClick={() => setSelectedLabelId(label.id)}
                      >
                        {label.label}
                        {typeof label.count === 'number'
                          ? ` (${label.count})`
                          : ''}
                      </Button>
                    ))}
                </div>
                <div className="vnHub__chips">
                  <div
                    className="vnHub__chips"
                    role="group"
                    aria-label={t('vnHub.length.group', 'Filter by length')}
                  >
                    {(
                      [
                        ['any', t('vnHub.length.any', 'Any length')],
                        ['short', t('vnHub.length.short', 'Short (<10h)')],
                        ['medium', t('vnHub.length.medium', 'Medium (10–30h)')],
                        ['long', t('vnHub.length.long', 'Long (30h+)')]
                      ] as const
                    ).map(([val, label]) => (
                      <Button
                        key={val}
                        size="sm"
                        aria-pressed={lengthFilter === val}
                        variant={lengthFilter === val ? 'primary' : 'ghost'}
                        onClick={() => setLengthFilter(val)}
                      >
                        {label}
                      </Button>
                    ))}
                  </div>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Dices size={15} />}
                    disabled={filteredListEntries.length === 0}
                    onClick={pickRandomFromList}
                  >
                    {t('vnHub.random.pickList', 'Pick random VN')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setBlurNsfw((prev) => !prev)}
                  >
                    {blurNsfw
                      ? t('vnHub.forYou.showNsfw', 'Unblur NSFW covers')
                      : t('vnHub.forYou.blurNsfw', 'Blur NSFW covers')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<RefreshCw size={16} />}
                    disabled={loadingLists}
                    onClick={() => void loadUserLists(true)}
                  >
                    {loadingLists
                      ? t('vnHub.forYou.refreshing', 'Refreshing…')
                      : t('vnHub.forYou.refresh', 'Refresh')}
                  </Button>
                </div>
              </div>

              {randomListPick && (
                <div className="vnHub__randomSpotlight">
                  <CachedImage
                    src={randomListPick.imageUrl || fallbackImage}
                    fallback={fallbackImage}
                    className={`vnHub__randomCover${
                      blurNsfw &&
                      ((randomListPick.imageSexual ?? 0) >= 1 ||
                        (randomListPick.imageViolence ?? 0) >= 1)
                        ? ' vnHub__recCover--blur'
                        : ''
                    }`}
                    alt={randomListPick.title}
                  />
                  <div className="vnHub__randomBody">
                    <span className="vnHub__randomEyebrow">
                      {t(
                        'vnHub.random.listPicked',
                        'Random pick from this list'
                      )}
                    </span>
                    <h4 className="vnHub__randomTitle">
                      {randomListPick.title}
                    </h4>
                    <div className="vnHub__recMeta">
                      {typeof randomListPick.rating === 'number' && (
                        <span>
                          {(randomListPick.rating / 10).toFixed(2)}/10
                        </span>
                      )}
                      {randomListPick.lengthMinutes ? (
                        <span>
                          {formatDurationForRpc(randomListPick.lengthMinutes)}
                        </span>
                      ) : null}
                    </div>
                    <div className="vnHub__randomActions">
                      {localGamesByVndbId.get(randomListPick.id) && (
                        <Button
                          size="sm"
                          variant="primary"
                          onClick={() => {
                            const localGame = localGamesByVndbId.get(
                              randomListPick.id
                            )!
                            void navigate(
                              `/gamepage/${localGame.runner}/${localGame.app_name}`,
                              { state: { gameInfo: localGame } }
                            )
                          }}
                        >
                          {t('vnHub.progress.open', 'Open')}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Dices size={14} />}
                        onClick={pickRandomFromList}
                      >
                        {t('vnHub.random.reroll', 'Roll again')}
                      </Button>
                      <Button
                        size="sm"
                        variant="link"
                        icon={<ExternalLink size={14} />}
                        onClick={() =>
                          createNewWindow(
                            `https://vndb.org/${randomListPick.id}`
                          )
                        }
                      >
                        {t('vnHub.forYou.viewOnVndb', 'View on VNDB')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={<X size={14} />}
                        onClick={() => setRandomListPick(null)}
                      >
                        {t('vnHub.random.dismiss', 'Dismiss')}
                      </Button>
                    </div>
                  </div>
                </div>
              )}

              {filteredListEntries.length ? (
                <div className="vnHub__recGrid">
                  {filteredListEntries.map((entry) => {
                    const isNsfw =
                      (entry.imageSexual ?? 0) >= 1 ||
                      (entry.imageViolence ?? 0) >= 1
                    const localGame = localGamesByVndbId.get(entry.id)
                    const labelNames = entry.labelIds
                      .map(
                        (id) => userLists.labels.find((l) => l.id === id)?.label
                      )
                      .filter((name): name is string => Boolean(name))

                    return (
                      <article key={entry.id} className="vnHub__recCard">
                        <CachedImage
                          src={entry.imageUrl || fallbackImage}
                          fallback={fallbackImage}
                          className={`vnHub__recCover${blurNsfw && isNsfw ? ' vnHub__recCover--blur' : ''}`}
                          alt={entry.title}
                        />
                        <div className="vnHub__recBody">
                          <h4 className="vnHub__recTitle" title={entry.title}>
                            {entry.title}
                          </h4>
                          <div className="vnHub__recMeta">
                            {typeof entry.vote === 'number' && (
                              <span>
                                {t('vnHub.lists.vote', 'Your vote: {{vote}}', {
                                  vote: (entry.vote / 10).toFixed(1)
                                })}
                              </span>
                            )}
                            {typeof entry.rating === 'number' && (
                              <span>{(entry.rating / 10).toFixed(2)}/10</span>
                            )}
                            {entry.lengthMinutes ? (
                              <span>
                                {formatDurationForRpc(entry.lengthMinutes)}
                              </span>
                            ) : null}
                          </div>
                          <div className="vnHub__recReasons">
                            {localGame && (
                              <Badge variant="accent">
                                {t('vnHub.lists.inLibrary', 'In Library')}
                              </Badge>
                            )}
                            {labelNames.map((name) => (
                              <Badge key={name} variant="neutral">
                                {name}
                              </Badge>
                            ))}
                          </div>
                          <div className="vnHub__recActions">
                            {localGame && (
                              <Button
                                size="sm"
                                variant="secondary"
                                onClick={() =>
                                  navigate(
                                    `/gamepage/${localGame.runner}/${localGame.app_name}`,
                                    { state: { gameInfo: localGame } }
                                  )
                                }
                              >
                                {t('vnHub.progress.open', 'Open')}
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="link"
                              icon={<ExternalLink size={14} />}
                              onClick={() =>
                                createNewWindow(`https://vndb.org/${entry.id}`)
                              }
                            >
                              {t('vnHub.forYou.viewOnVndb', 'View on VNDB')}
                            </Button>
                          </div>
                        </div>
                      </article>
                    )
                  })}
                </div>
              ) : (
                <p className="vnHub__empty">
                  {t('vnHub.lists.empty', 'No visual novels in this list.')}
                </p>
              )}
            </>
          )}
        </TabPanel>

        <TabPanel value={tab} index="for-you">
          <div className="vnHub__tasteBar">
            <div className="vnHub__chips">
              {recommendations?.topTags.map((tag) => (
                <Badge key={tag.id} variant="accent">
                  {tag.name}
                </Badge>
              ))}
              {recommendations?.topDevelopers.slice(0, 3).map((dev) => (
                <Badge key={dev.name} variant="neutral">
                  {dev.name}
                </Badge>
              ))}
            </div>
            <div className="vnHub__chips">
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setBlurNsfw((prev) => !prev)}
              >
                {blurNsfw
                  ? t('vnHub.forYou.showNsfw', 'Unblur NSFW covers')
                  : t('vnHub.forYou.blurNsfw', 'Blur NSFW covers')}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon={<RefreshCw size={16} />}
                disabled={loadingRecs}
                onClick={() => void loadRecommendations(true)}
              >
                {loadingRecs
                  ? t('vnHub.forYou.refreshing', 'Refreshing…')
                  : t('vnHub.forYou.refresh', 'Refresh')}
              </Button>
            </div>
          </div>

          {recommendations?.items.length ? (
            <div className="vnHub__recGrid">
              {recommendations.items.map((item) => {
                const isNsfw =
                  (item.imageSexual ?? 0) >= 1 || (item.imageViolence ?? 0) >= 1
                return (
                  <article key={item.id} className="vnHub__recCard">
                    <CachedImage
                      src={item.imageUrl || fallbackImage}
                      fallback={fallbackImage}
                      className={`vnHub__recCover${blurNsfw && isNsfw ? ' vnHub__recCover--blur' : ''}`}
                      alt={item.title}
                    />
                    <div className="vnHub__recBody">
                      <h4 className="vnHub__recTitle" title={item.title}>
                        {item.title}
                      </h4>
                      <div className="vnHub__recMeta">
                        {typeof item.rating === 'number' && (
                          <span>{(item.rating / 10).toFixed(2)}/10</span>
                        )}
                        {item.lengthMinutes ? (
                          <span>
                            {formatDurationForRpc(item.lengthMinutes)}
                          </span>
                        ) : null}
                        {item.developers[0] ? (
                          <span>{item.developers[0]}</span>
                        ) : null}
                      </div>
                      <div className="vnHub__recReasons">
                        {getRecommendationReasons(item, t).map((reason) => (
                          <Badge
                            key={reason.key}
                            variant={reason.variant}
                            glyph={reason.glyph}
                            title={reason.title}
                          >
                            {reason.label}
                          </Badge>
                        ))}
                      </div>
                      <div className="vnHub__recActions">
                        <Button
                          size="sm"
                          variant="link"
                          icon={<ExternalLink size={14} />}
                          onClick={() =>
                            createNewWindow(`https://vndb.org/${item.id}`)
                          }
                        >
                          {t('vnHub.forYou.viewOnVndb', 'View on VNDB')}
                        </Button>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          ) : recsError ? (
            <div className="vnHub__error" role="alert">
              <p className="vnHub__empty">
                {t(
                  'vnHub.forYou.error',
                  'Could not load your recommendations.'
                )}
              </p>
              <Button
                size="sm"
                variant="secondary"
                icon={<RefreshCw size={16} />}
                disabled={loadingRecs}
                onClick={() => void loadRecommendations(true)}
              >
                {t('vnHub.retry', 'Retry')}
              </Button>
            </div>
          ) : loadingRecs || !recommendations ? (
            <div role="status" aria-busy="true">
              <div className="vnHub__recGrid" aria-hidden="true">
                {Array.from({ length: 6 }, (_, index) => (
                  <div
                    key={index}
                    className="vnHub__recCard vnHub__recCard--skeleton"
                  >
                    <Skeleton width="84px" height="120px" radius="6px" />
                    <div className="vnHub__recBody">
                      <Skeleton width="80%" height="1.1em" />
                      <Skeleton width="55%" height="0.9em" />
                      <Skeleton width="40%" height="1.4em" radius="999px" />
                    </div>
                  </div>
                ))}
              </div>
              <p className="vnHub__empty vnHub__loadingNote">
                {slowRecs
                  ? t(
                      'vnHub.forYou.loadingSlow',
                      'VNDB is taking longer than usual to answer.'
                    )
                  : t(
                      'vnHub.forYou.loading',
                      'Building your recommendations from VNDB…'
                    )}
                {slowRecs && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<RefreshCw size={16} />}
                    onClick={() => {
                      setRecsAttempt((n) => n + 1)
                      void loadRecommendations(true)
                    }}
                  >
                    {t('vnHub.retry', 'Retry')}
                  </Button>
                )}
              </p>
            </div>
          ) : (
            <p className="vnHub__empty">
              {t(
                'vnHub.forYou.empty',
                'Match visual novels in your library with VNDB to unlock personalized "For You" recommendations.'
              )}
            </p>
          )}
        </TabPanel>
        <TabPanel value={tab} index="screenshots">
          <ScreenshotGallery />
        </TabPanel>
      </Panel>
    </div>
  )
}
