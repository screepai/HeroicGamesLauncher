import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import classNames from 'classnames'
import { Pause, Play } from 'lucide-react'
import type { ActiveReadingSessionState } from 'common/types/readingLog'
import CachedImage from '../CachedImage'
import Icon from '../Icon'
import './index.css'

function computeElapsedMs(
  session: ActiveReadingSessionState,
  now: number
): number {
  if (session.paused || session.lastResumedAt === null) {
    return Math.max(0, session.accumulatedActiveMs)
  }
  return Math.max(
    0,
    session.accumulatedActiveMs + (now - session.lastResumedAt)
  )
}

function formatTotalHoursMinutes(totalMinutes: number): string {
  const safe = Math.max(0, Math.floor(totalMinutes))
  const hours = Math.floor(safe / 60)
  const mins = safe % 60
  if (hours === 0) {
    return `${mins}m`
  }
  return `${hours}h ${mins}m`
}

function formatSessionClock(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  if (hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`
  }
  return `${minutes}:${pad(seconds)}`
}

export default function NowReadingBar() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const [session, setSession] = useState<ActiveReadingSessionState | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [toggling, setToggling] = useState(false)
  const [isVisualNovel, setIsVisualNovel] = useState(false)

  useEffect(() => {
    const api = window.api?.readingLog
    if (!api?.getActiveSession || !api?.onActiveSessionChanged) {
      return
    }

    let mounted = true
    void api
      .getActiveSession()
      .then((initial) => {
        if (mounted) {
          setSession(initial)
          setNow(Date.now())
        }
      })
      .catch(() => {
        // ignore if backend handler not ready
      })

    const unsubscribe = api.onActiveSessionChanged((_event, nextSession) => {
      setSession(nextSession)
      setNow(Date.now())
    })

    return () => {
      mounted = false
      unsubscribe()
    }
  }, [])

  // The timer runs for every game; only VNs get the "reading" wording.
  const sessionAppName = session?.appName
  const sessionRunner = session?.runner
  useEffect(() => {
    setIsVisualNovel(false)
    if (!sessionAppName || !sessionRunner) {
      return
    }
    let mounted = true
    void window.api
      .getGameInfo(sessionAppName, sessionRunner)
      .then((info) => {
        if (mounted) {
          setIsVisualNovel(Boolean(info?.isVisualNovel))
        }
      })
      .catch(() => {
        // keep the neutral wording
      })
    return () => {
      mounted = false
    }
  }, [sessionAppName, sessionRunner])

  useEffect(() => {
    if (!session || session.paused) {
      return
    }
    const id = window.setInterval(() => {
      setNow(Date.now())
    }, 1000)
    return () => window.clearInterval(id)
  }, [session])

  // Pages that pin themselves to the window height (game page, Discounts)
  // subtract this, so the bar doesn't push them past the window and add a
  // second scrollbar.
  const barRef = useRef<HTMLDivElement>(null)
  const hasSession = Boolean(session)
  useLayoutEffect(() => {
    const root = document.documentElement
    const bar = barRef.current
    if (!hasSession || !bar) {
      root.style.removeProperty('--now-reading-bar-height')
      return
    }
    const update = () =>
      root.style.setProperty(
        '--now-reading-bar-height',
        `${bar.getBoundingClientRect().height}px`
      )
    update()
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    observer?.observe(bar)
    return () => {
      observer?.disconnect()
      root.style.removeProperty('--now-reading-bar-height')
    }
  }, [hasSession])

  if (!session) {
    return null
  }

  const elapsedMs = computeElapsedMs(session, now)
  const totalMinutes =
    session.storedTotalMinutes + Math.floor(elapsedMs / 60_000)

  const statusLabel = session.paused
    ? session.pauseReason === 'unfocused'
      ? t('readingTimer.autoPaused', 'Auto-paused · Unfocused')
      : t('readingTimer.paused', 'Paused')
    : isVisualNovel
      ? t('readingTimer.nowReading', 'Now reading')
      : t('readingTimer.nowPlaying', 'Now playing')

  const pauseButtonLabel = session.paused
    ? t('readingTimer.resume', 'Resume')
    : t('readingTimer.pause', 'Pause')

  const pauseButtonTitle = session.paused
    ? t('readingTimer.resumeTitle', 'Resume counting playtime')
    : t('readingTimer.pauseTitle', 'Pause counting playtime')

  const handleTogglePause = async () => {
    if (toggling || !window.api?.readingLog?.togglePause) {
      return
    }
    setToggling(true)
    try {
      const next = await window.api.readingLog.togglePause()
      setSession(next)
      setNow(Date.now())
    } catch {
      // backend refused or session ended; the change event will resync state
    } finally {
      setToggling(false)
    }
  }

  return (
    <div
      ref={barRef}
      className={classNames('NowReadingBar', {
        'NowReadingBar--paused': session.paused
      })}
      role="region"
      aria-label={t('readingTimer.regionLabel', 'Current game session')}
    >
      <button
        type="button"
        className="NowReadingBar__pill"
        onClick={async () => {
          // The game page reads gameInfo from navigation state, so look it up
          // first; navigating without it crashed the page.
          const gameInfo = await window.api.getGameInfo(
            session.appName,
            session.runner
          )
          if (!gameInfo) return
          void navigate(`/gamepage/${session.runner}/${session.appName}`, {
            state: { gameInfo }
          })
        }}
        title={session.title}
      >
        {session.artSquare && (
          <CachedImage
            src={session.artSquare}
            alt=""
            className="NowReadingBar__cover"
            loading="eager"
          />
        )}
        <span className="NowReadingBar__meta">
          <span className="NowReadingBar__status">
            <span className="NowReadingBar__dot" aria-hidden="true" />
            <span className="NowReadingBar__statusText">{statusLabel}</span>
          </span>
          <span className="NowReadingBar__title">{session.title}</span>
        </span>
        <span className="NowReadingBar__times">
          <span className="NowReadingBar__total">
            {formatTotalHoursMinutes(totalMinutes)}
          </span>
          <span className="NowReadingBar__session">
            +{formatSessionClock(elapsedMs)}
          </span>
        </span>
      </button>

      <button
        type="button"
        className={classNames('NowReadingBar__toggle', {
          'NowReadingBar__toggle--resume': session.paused
        })}
        onClick={() => void handleTogglePause()}
        disabled={toggling}
        title={pauseButtonTitle}
        aria-label={pauseButtonLabel}
      >
        <Icon glyph={session.paused ? Play : Pause} size="sm" />
        <span className="NowReadingBar__toggleLabel" aria-hidden="true">
          {pauseButtonLabel}
        </span>
      </button>
    </div>
  )
}
