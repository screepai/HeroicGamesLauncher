import './index.css'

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
import { createNewWindow } from 'frontend/helpers'
import ScreenshotGallery from 'frontend/components/UI/ScreenshotGallery'
import ContextProvider from 'frontend/state/ContextProvider'
import fallbackImage from 'frontend/assets/heroic_card.jpg'
import VnWrappedCard from './VnWrappedCard'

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
  const { t } = useTranslation()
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
    const [nextSummary, nextSessions, nextMatches] = await Promise.all([
      window.api.readingLog.getSummary(),
      window.api.readingLog.getSessions(),
      window.api.vndb.getAllGameMatches()
    ])
    setSummary(nextSummary)
    setSessions(nextSessions)
    setMatches(nextMatches)
  }, [])

  const loadRecommendations = useCallback(async (forceRefresh = false) => {
    setLoadingRecs(true)
    try {
      const result = await window.api.vndb.getRecommendations({
        limit: 18,
        forceRefresh
      })
      setRecommendations(result)
    } finally {
      setLoadingRecs(false)
    }
  }, [])

  const loadUserLists = useCallback(async (forceRefresh = false) => {
    setLoadingLists(true)
    try {
      const result = await window.api.vndb.getUserLists({ forceRefresh })
      setUserLists(result)
    } finally {
      setLoadingLists(false)
    }
  }, [])

  useEffect(() => {
    void loadReadingData()
    void loadRecommendations(false)
    void loadUserLists(false)
  }, [loadReadingData, loadRecommendations, loadUserLists])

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

  const heatmapCells = useMemo(() => {
    const daily = summary?.dailyMinutes ?? {}
    const today = new Date()
    const cells: Array<{ dateKey: string; minutes: number; level: number }> = []
    for (let offset = HEATMAP_DAYS - 1; offset >= 0; offset -= 1) {
      const d = new Date(
        today.getFullYear(),
        today.getMonth(),
        today.getDate() - offset
      )
      const dateKey = formatLocalDateKey(d)
      const minutes = daily[dateKey] ?? 0
      cells.push({ dateKey, minutes, level: getHeatLevel(minutes) })
    }
    return cells
  }, [summary])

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

          <div className="vnHub__statsGrid">
            <div className="vnHub__statCard">
              <span className="vnHub__statLabel">
                {t('vnHub.stats.currentStreak', 'Current streak')}
              </span>
              <span className="vnHub__statValue">
                {t('vnHub.stats.days', '{{count}} days', {
                  count: summary?.currentStreak ?? 0
                })}
              </span>
            </div>
            <div className="vnHub__statCard">
              <span className="vnHub__statLabel">
                {t('vnHub.stats.longestStreak', 'Longest streak')}
              </span>
              <span className="vnHub__statValue">
                {t('vnHub.stats.days', '{{count}} days', {
                  count: summary?.longestStreak ?? 0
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
              {t('vnHub.heatmap.title', 'Daily reading activity (26 weeks)')}
            </h3>
            <div className="vnHub__heatmap">
              {heatmapCells.map((cell) => (
                <div
                  key={cell.dateKey}
                  className={`vnHub__heatCell${cell.level ? ` vnHub__heatCell--${cell.level}` : ''}`}
                  title={`${cell.dateKey}: ${formatDurationForRpc(cell.minutes)}`}
                />
              ))}
            </div>
          </div>

          <div>
            <h3>{t('vnHub.progress.title', 'Reading progress')}</h3>
            {summary?.byGame.length ? (
              <div className="vnHub__progressList">
                {summary.byGame.map((entry) => {
                  const match = matches[entry.key]
                  const progress = computeVndbProgress(
                    entry.totalMinutes,
                    match?.lengthMinutes
                  )
                  const gameInfo = allGamesByKey.get(entry.key)

                  return (
                    <div key={entry.key} className="vnHub__progressRow">
                      <div className="vnHub__progressTop">
                        <span className="vnHub__progressTitle">
                          {match?.vndbTitle || entry.title}
                        </span>
                        <span className="vnHub__progressMeta">
                          {formatDurationForRpc(entry.totalMinutes)}
                          {progress &&
                            ` • ${progress.percent}% (${
                              progress.remainingMinutes > 0
                                ? `~${formatDurationForRpc(progress.remainingMinutes)} left`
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
        </TabPanel>

        <TabPanel value={tab} index="wrapped">
          <VnWrappedCard sessions={sessions} matches={matches} />
        </TabPanel>

        <TabPanel value={tab} index="lists">
          {!userLists?.hasToken ? (
            <p className="vnHub__empty">
              {t(
                'vnHub.lists.noToken',
                'Add your VNDB API token in Settings → Advanced to view your Wishlist and VNDB lists here.'
              )}
            </p>
          ) : (
            <>
              <div className="vnHub__tasteBar">
                <div className="vnHub__chips">
                  <Button
                    size="sm"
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
                      variant={lengthFilter === val ? 'primary' : 'ghost'}
                      onClick={() => setLengthFilter(val)}
                    >
                      {label}
                    </Button>
                  ))}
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
                          • {formatDurationForRpc(randomListPick.lengthMinutes)}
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
                              <span>• {(entry.rating / 10).toFixed(2)}/10</span>
                            )}
                            {entry.lengthMinutes ? (
                              <span>
                                • {formatDurationForRpc(entry.lengthMinutes)}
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
                  {loadingLists
                    ? t('vnHub.lists.loading', 'Loading your VNDB lists…')
                    : t('vnHub.lists.empty', 'No visual novels in this list.')}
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
                            • {formatDurationForRpc(item.lengthMinutes)}
                          </span>
                        ) : null}
                        {item.developers[0] ? (
                          <span>• {item.developers[0]}</span>
                        ) : null}
                      </div>
                      <div className="vnHub__recReasons">
                        {item.matchedDevelopers.map((dev) => (
                          <Badge key={`dev-${dev}`} variant="strong">
                            {dev}
                          </Badge>
                        ))}
                        {item.matchedTags.map((tag) => (
                          <Badge key={`tag-${tag}`} variant="neutral">
                            {tag}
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
          ) : (
            <p className="vnHub__empty">
              {loadingRecs
                ? t(
                    'vnHub.forYou.loading',
                    'Building your recommendations from VNDB…'
                  )
                : t(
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
