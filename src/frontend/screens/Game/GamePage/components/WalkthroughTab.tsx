import './WalkthroughTab.css'

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import classNames from 'classnames'
import {
  Check,
  ExternalLink,
  Languages,
  LoaderCircle,
  RefreshCw,
  Search,
  Shuffle,
  Smartphone
} from 'lucide-react'
import type { GameInfo, Runner } from 'common/types'
import type {
  Entry,
  Walkthrough,
  WalkthroughSource
} from 'common/types/walkthrough'
import {
  Alert,
  Button,
  Icon,
  Panel,
  TextInputField
} from 'frontend/components/UI'
import Skeleton from 'frontend/components/UI/Skeleton'
import { useLongWait } from 'frontend/helpers/useLongWait'
import PhoneLinkDialog from './walkthrough/PhoneLinkDialog'
import WalkthroughRoutes from './walkthrough/WalkthroughRoutes'

interface Props {
  gameInfo: GameInfo
}

type Phase = 'loading' | 'ready' | 'notFound' | 'error'

const SEARCH_DEBOUNCE_MS = 350
const MIN_SEARCH_LENGTH = 2

const SOURCE_SITES: Record<WalkthroughSource, string> = {
  'seiya-saiga': 'seiya-saiga.com',
  nookgaming: 'nookgaming.com'
}

function WalkthroughTab({ gameInfo }: Props) {
  const { t } = useTranslation('gamepage')
  const appName = gameInfo.app_name
  const runner: Runner = gameInfo.runner

  const [phase, setPhase] = useState<Phase>('loading')
  const [error, setError] = useState('')
  const [entries, setEntries] = useState<Entry[]>([])
  const [selected, setSelected] = useState<Entry | null>(null)
  const [walkthrough, setWalkthrough] = useState<Walkthrough | null>(null)
  const [explicitNone, setExplicitNone] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [translating, setTranslating] = useState(false)
  const [translateError, setTranslateError] = useState('')
  const [showOriginal, setShowOriginal] = useState(false)
  const [changeOpen, setChangeOpen] = useState(false)
  const [revealed, setRevealed] = useState<Set<string>>(new Set())
  const [phoneUrl, setPhoneUrl] = useState<string | null>(null)
  const [phoneOpen, setPhoneOpen] = useState(false)

  const requestId = useRef(0)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const slowLookup = useLongWait(phase === 'loading', loadAttempt)
  // Tags every translate request: result is only applied while the counter and
  // the guide URL still match, so a slow reply can't overwrite another guide.
  const translateRequest = useRef({ id: 0, url: '' })

  const applyWalkthrough = useCallback((next: Walkthrough | null) => {
    translateRequest.current = { id: translateRequest.current.id + 1, url: '' }
    setTranslating(false)
    setWalkthrough(next)
    setShowOriginal(false)
    setTranslateError('')
    setRevealed(new Set())
  }, [])

  const load = useCallback(
    async (refresh: boolean) => {
      const id = ++requestId.current
      if (refresh) {
        setRefreshing(true)
      } else {
        setPhase('loading')
      }

      try {
        const result = await window.api.walkthrough.findForGame(
          appName,
          runner,
          refresh ? { refresh: true } : undefined
        )
        if (id !== requestId.current) return

        setEntries(result.entries)
        setSelected(result.selected ?? null)
        applyWalkthrough(result.walkthrough ?? null)

        if (!result.ok) {
          setError(result.error)
          setPhase(result.walkthrough ? 'ready' : 'error')
          return
        }

        setError('')
        setExplicitNone(false)
        setPhase(result.walkthrough ? 'ready' : 'notFound')
      } catch (err) {
        if (id !== requestId.current) return
        console.error(err)
        setError(err instanceof Error ? err.message : String(err))
        setPhase('error')
      } finally {
        if (id === requestId.current) setRefreshing(false)
      }
    },
    [appName, runner, applyWalkthrough]
  )

  useEffect(() => {
    void load(false)
    return () => {
      requestId.current += 1
      translateRequest.current.id += 1
    }
  }, [load])

  useEffect(() => {
    let active = true
    window.api.shorekeeper
      .getPhoneLink()
      .then((link) => {
        if (active) setPhoneUrl(link?.url ?? null)
      })
      .catch((err: unknown) => console.error(err))
    return () => {
      active = false
    }
  }, [])

  const translate = useCallback(async () => {
    if (!walkthrough || translating) return
    const url = walkthrough.url
    const id = translateRequest.current.id + 1
    translateRequest.current = { id, url }
    const isStale = () =>
      translateRequest.current.id !== id || translateRequest.current.url !== url
    setTranslating(true)
    setTranslateError('')
    try {
      const result = await window.api.walkthrough.translate(url)
      if (isStale()) return
      if (result.ok) {
        setWalkthrough(result.walkthrough)
        setShowOriginal(false)
      } else {
        setTranslateError(result.error)
      }
    } catch (err) {
      console.error(err)
      if (!isStale()) {
        setTranslateError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      if (!isStale()) setTranslating(false)
    }
  }, [walkthrough, translating])

  const handleSelected = useCallback(
    (entry: Entry | null, next: Walkthrough | null, failure?: string) => {
      setSelected(entry)
      setExplicitNone(entry === null)
      applyWalkthrough(next)
      setChangeOpen(false)
      if (failure) {
        setError(failure)
        setPhase(next ? 'ready' : 'error')
      } else {
        setError('')
        setPhase(next ? 'ready' : 'notFound')
      }
    },
    [applyWalkthrough]
  )

  const reveal = (key: string) => {
    setRevealed((prev) => new Set(prev).add(key))
  }

  const english = useMemo(
    () =>
      walkthrough?.translated && !showOriginal
        ? (walkthrough.english ?? {})
        : null,
    [walkthrough, showOriginal]
  )
  const display = (text: string): string =>
    english ? (english[text] ?? text) : text

  const canTranslate = walkthrough?.source === 'seiya-saiga'
  const isTranslated = Boolean(walkthrough?.translated)

  const changePanel = (
    <ChangeGuidePanel
      appName={appName}
      runner={runner}
      entries={entries}
      selected={selected}
      alwaysOpen={phase === 'notFound' || phase === 'error'}
      onSelected={handleSelected}
    />
  )

  if (phase === 'loading') {
    return (
      <div className="walkthrough">
        <div
          className="walkthrough__skeleton"
          role="status"
          aria-busy="true"
          aria-label={t('walkthrough.loading', 'Looking for a walkthrough…')}
        >
          <Skeleton width="55%" height="1.6em" />
          <Skeleton width="30%" height="0.9em" />
          <Skeleton height="4.5em" radius="12px" />
          <Skeleton height="4.5em" radius="12px" />
          <Skeleton height="4.5em" radius="12px" />
        </div>
        <p className="walkthrough__status">
          <Icon
            glyph={LoaderCircle}
            size="md"
            className="walkthrough__spinner"
          />
          {slowLookup
            ? t(
                'walkthrough.loading-slow',
                'This is taking longer than usual. The guide site may be slow.'
              )
            : t('walkthrough.loading', 'Looking for a walkthrough…')}
          {slowLookup && (
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw size={14} />}
              onClick={() => {
                setLoadAttempt((n) => n + 1)
                void load(false)
              }}
            >
              {t('walkthrough.retry', 'Retry')}
            </Button>
          )}
        </p>
      </div>
    )
  }

  if (phase === 'error' && !walkthrough) {
    return (
      <div className="walkthrough">
        <Alert
          variant="error"
          title={t('walkthrough.error.title', 'Could not load the guide')}
          actions={
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw size={14} />}
              onClick={() => void load(false)}
            >
              {t('walkthrough.retry', 'Retry')}
            </Button>
          }
        >
          {error ||
            t('walkthrough.error.generic', 'Something went wrong. Try again.')}
        </Alert>
        {changePanel}
      </div>
    )
  }

  if (phase === 'notFound' || !walkthrough) {
    return (
      <div className="walkthrough">
        <p className="walkthrough__empty">
          {explicitNone
            ? t(
                'walkthrough.none-selected',
                'No guide is set for this game. Search below to pick one.'
              )
            : t(
                'walkthrough.not-found',
                "We couldn't find a walkthrough for this game. Try searching for it by title."
              )}
        </p>
        {changePanel}
      </div>
    )
  }

  const site = SOURCE_SITES[walkthrough.source]

  return (
    <div className="walkthrough">
      <header className="walkthrough__header">
        <div className="walkthrough__heading">
          <h3 className="walkthrough__title">{display(walkthrough.title)}</h3>
          <p className="walkthrough__credit">
            {t('walkthrough.credit', 'Guide from {{site}}', { site })}
          </p>
        </div>
        <div className="walkthrough__actions">
          <Button
            size="sm"
            variant="secondary"
            icon={<ExternalLink size={14} />}
            onClick={() => window.api.openExternalUrl(walkthrough.url)}
          >
            {t('walkthrough.open-original', 'Open original page')}
          </Button>
          {phoneUrl && (
            <Button
              size="sm"
              variant="secondary"
              icon={<Smartphone size={14} />}
              aria-haspopup="dialog"
              onClick={() => setPhoneOpen(true)}
            >
              {t('walkthrough.phone.open', 'Open on phone')}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            icon={<Shuffle size={14} />}
            aria-expanded={changeOpen}
            onClick={() => setChangeOpen((open) => !open)}
          >
            {t('walkthrough.change', 'Change guide')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={
              <RefreshCw
                size={14}
                className={refreshing ? 'walkthrough__spinner' : undefined}
              />
            }
            disabled={refreshing}
            aria-busy={refreshing}
            onClick={() => void load(true)}
          >
            {t('walkthrough.refresh', 'Refresh')}
          </Button>
          {canTranslate && (
            <div className="walkthrough__translate">
              <div className="walkthrough__translateButtons">
                {!isTranslated && (
                  <Button
                    size="sm"
                    variant="primary"
                    icon={
                      translating ? (
                        <LoaderCircle
                          size={14}
                          className="walkthrough__spinner"
                        />
                      ) : (
                        <Languages size={14} />
                      )
                    }
                    disabled={translating}
                    aria-busy={translating}
                    onClick={() => void translate()}
                  >
                    {translating
                      ? t('walkthrough.translating', 'Translating…')
                      : t('walkthrough.translate', 'Translate to English')}
                  </Button>
                )}
                {isTranslated && (
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Languages size={14} />}
                    aria-pressed={showOriginal}
                    onClick={() => setShowOriginal((value) => !value)}
                  >
                    {showOriginal
                      ? t('walkthrough.show-translation', 'Show translation')
                      : t('walkthrough.show-original', 'Show original')}
                  </Button>
                )}
              </div>
              {!isTranslated && (
                <span className="walkthrough__caption">
                  {t(
                    'walkthrough.translate-caption',
                    "Sends this guide's text to Google Translate."
                  )}
                </span>
              )}
            </div>
          )}
        </div>
      </header>

      {changeOpen && changePanel}

      {phoneOpen && phoneUrl && (
        <PhoneLinkDialog url={phoneUrl} onClose={() => setPhoneOpen(false)} />
      )}

      {error && (
        <Alert
          variant="error"
          title={t('walkthrough.error.title', 'Could not load the guide')}
          actions={
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw size={14} />}
              onClick={() => void load(true)}
            >
              {t('walkthrough.retry', 'Retry')}
            </Button>
          }
        >
          {error}
        </Alert>
      )}
      {translateError && (
        <Alert
          variant="error"
          title={t('walkthrough.translate-error', 'Translation failed')}
        >
          {translateError}
        </Alert>
      )}

      {walkthrough.routes.length === 0 ? (
        <p className="walkthrough__empty">
          {t('walkthrough.no-routes', 'This guide has no routes to show.')}
        </p>
      ) : (
        <WalkthroughRoutes
          key={walkthrough.url}
          appName={appName}
          runner={runner}
          walkthrough={walkthrough}
          revealed={revealed}
          onReveal={reveal}
          display={display}
        />
      )}
    </div>
  )
}

interface ChangeGuidePanelProps {
  appName: string
  runner: Runner
  entries: Entry[]
  selected: Entry | null
  alwaysOpen: boolean
  onSelected: (
    entry: Entry | null,
    walkthrough: Walkthrough | null,
    failure?: string
  ) => void
}

function ChangeGuidePanel({
  appName,
  runner,
  entries,
  selected,
  alwaysOpen,
  onSelected
}: ChangeGuidePanelProps) {
  const { t } = useTranslation('gamepage')
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<Entry[]>([])
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [pending, setPending] = useState<string | null>(null)
  const [selectError, setSelectError] = useState('')
  const searchId = useRef(0)

  const trimmed = query.trim()

  useEffect(() => {
    const id = ++searchId.current
    if (trimmed.length < MIN_SEARCH_LENGTH) {
      setResults([])
      setSearching(false)
      setSearchError('')
      return
    }

    setSearching(true)
    const timer = window.setTimeout(() => {
      window.api.walkthrough
        .search(trimmed)
        .then((result) => {
          if (id !== searchId.current) return
          setResults(result.entries)
          setSearchError(result.ok ? '' : result.error)
        })
        .catch((err: unknown) => {
          if (id !== searchId.current) return
          console.error(err)
          setResults([])
          setSearchError(err instanceof Error ? err.message : String(err))
        })
        .finally(() => {
          if (id === searchId.current) setSearching(false)
        })
    }, SEARCH_DEBOUNCE_MS)

    return () => window.clearTimeout(timer)
  }, [trimmed])

  const handleQuery = useCallback((value: string) => setQuery(value), [])

  const pick = async (entry: Entry | null) => {
    const key = entry?.url ?? 'none'
    setPending(key)
    setSelectError('')
    try {
      const result = await window.api.walkthrough.select(
        appName,
        runner,
        entry?.url ?? null
      )
      if (!result.ok) {
        setSelectError(result.error)
        return
      }
      if (result.selected && !result.walkthrough) {
        const loaded = await window.api.walkthrough.load(result.selected.url)
        onSelected(
          result.selected,
          loaded.ok ? loaded.walkthrough : null,
          loaded.ok ? undefined : loaded.error
        )
        return
      }
      onSelected(result.selected, result.walkthrough ?? null)
    } catch (err) {
      console.error(err)
      setSelectError(err instanceof Error ? err.message : String(err))
    } finally {
      setPending(null)
    }
  }

  const suggestedUrls = new Set(entries.map((entry) => entry.url))
  const extraResults = results.filter((entry) => !suggestedUrls.has(entry.url))

  const renderEntry = (entry: Entry) => {
    const isSelected = selected?.url === entry.url
    return (
      <li key={entry.url}>
        <button
          type="button"
          className={classNames('walkthroughPicker__entry', {
            'is-selected': isSelected
          })}
          aria-current={isSelected ? 'true' : undefined}
          disabled={pending !== null}
          onClick={() => void pick(entry)}
        >
          <span className="walkthroughPicker__entryTitle">{entry.title}</span>
          <span className="walkthroughPicker__entrySource">
            {SOURCE_SITES[entry.source]}
          </span>
          {pending === entry.url ? (
            <Icon
              glyph={LoaderCircle}
              size="sm"
              className="walkthroughPicker__entryMark walkthrough__spinner"
            />
          ) : isSelected ? (
            <Icon
              glyph={Check}
              size="sm"
              className="walkthroughPicker__entryMark"
            />
          ) : null}
        </button>
      </li>
    )
  }

  return (
    <Panel
      tone="none"
      padding="md"
      className={classNames('walkthroughPicker', {
        'walkthroughPicker--always': alwaysOpen
      })}
    >
      <TextInputField
        htmlId="walkthrough-search"
        label={t('walkthrough.search.label', 'Search for a guide')}
        placeholder={t('walkthrough.search.placeholder', 'Search by title')}
        inputIcon={
          <span className="inputIcon walkthroughPicker__searchIcon">
            <Icon glyph={Search} size="md" />
          </span>
        }
        value={query}
        onChange={handleQuery}
        autoComplete="off"
        spellCheck={false}
      />

      {selectError && <Alert variant="error">{selectError}</Alert>}

      {entries.length > 0 && (
        <div className="walkthroughPicker__group">
          <h5 className="walkthroughPicker__heading">
            {t('walkthrough.search.suggested', 'Suggested for this game')}
          </h5>
          <ul className="walkthroughPicker__list">
            {entries.map(renderEntry)}
          </ul>
        </div>
      )}

      {trimmed.length >= MIN_SEARCH_LENGTH && (
        <div className="walkthroughPicker__group">
          <h5 className="walkthroughPicker__heading">
            {t('walkthrough.search.results', 'Search results')}
          </h5>
          {searching ? (
            <p className="walkthrough__status" role="status">
              <Icon
                glyph={LoaderCircle}
                size="sm"
                className="walkthrough__spinner"
              />
              {t('walkthrough.search.searching', 'Searching…')}
            </p>
          ) : searchError ? (
            <p className="walkthroughPicker__note walkthroughPicker__note--error">
              {searchError}
            </p>
          ) : extraResults.length === 0 ? (
            <p className="walkthroughPicker__note">
              {t('walkthrough.search.no-results', 'No guides found.')}
            </p>
          ) : (
            <ul className="walkthroughPicker__list">
              {extraResults.map(renderEntry)}
            </ul>
          )}
        </div>
      )}

      <div className="walkthroughPicker__group">
        <ul className="walkthroughPicker__list">
          <li>
            <button
              type="button"
              className={classNames(
                'walkthroughPicker__entry',
                'walkthroughPicker__entry--none',
                { 'is-selected': selected === null && !alwaysOpen }
              )}
              disabled={pending !== null}
              onClick={() => void pick(null)}
            >
              <span className="walkthroughPicker__entryTitle">
                {t('walkthrough.search.none', 'None')}
              </span>
              <span className="walkthroughPicker__entrySource">
                {t('walkthrough.search.none-detail', "Don't show a guide")}
              </span>
              {pending === 'none' && (
                <Icon
                  glyph={LoaderCircle}
                  size="sm"
                  className="walkthroughPicker__entryMark walkthrough__spinner"
                />
              )}
            </button>
          </li>
        </ul>
      </div>
    </Panel>
  )
}

export default WalkthroughTab
