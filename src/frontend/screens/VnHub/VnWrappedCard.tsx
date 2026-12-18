import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Copy, Download, Sparkles } from 'lucide-react'
import type { GameInfo } from 'common/types'
import type { ReadingSession } from 'common/types/readingLog'
import type { VndbGameMatch } from 'common/types/vndb'
import { DEFAULT_DISCORD_RPC_CONFIG } from 'common/types/discordRpc'
import {
  buildVnWrappedSummary,
  formatLocalDateKey,
  type VnWrappedPeriod
} from 'common/readingStats'
import { formatDurationForRpc, mergeDiscordRpcConfig } from 'common/discordRpc'
import { Button, CachedImage } from 'frontend/components/UI'
import Checkbox from 'frontend/components/UI/Checkbox'
import useAppSetting from 'frontend/hooks/useAppSetting'
import { getIntlLocale } from 'frontend/helpers'
import shioriIcon from 'frontend/assets/shiori-icon.png'
import {
  formatPeakDate,
  getActivityAxisLabels,
  renderWrappedCanvasBlob,
  resolveWrappedCover,
  type WrappedCoverInfo
} from './wrappedCanvas'
import './VnWrappedCard.css'

interface Props {
  sessions: ReadingSession[]
  matches: Record<string, VndbGameMatch>
  gamesByKey: Map<string, GameInfo>
}

function CoverImage({
  cover,
  blur,
  nsfwLabel,
  className
}: {
  cover: WrappedCoverInfo
  blur: boolean
  nsfwLabel: string
  className?: string
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null)
  const url = cover.urls[0]
  const showImage = Boolean(url) && failedUrl !== url
  const letter = (Array.from(cover.title.trim())[0] ?? '?').toLocaleUpperCase()
  return (
    <div className={`vnWrapped__cover${className ? ` ${className}` : ''}`}>
      {showImage ? (
        <CachedImage
          src={url}
          alt=""
          className={`vnWrapped__coverImg${blur ? ' vnWrapped__coverImg--blur' : ''}`}
          onFinalError={() => setFailedUrl(url)}
        />
      ) : (
        <span className="vnWrapped__coverPlaceholder" aria-hidden>
          {letter}
        </span>
      )}
      {blur && showImage && (
        <span className="vnWrapped__nsfwTag">{nsfwLabel}</span>
      )}
    </div>
  )
}

export default function VnWrappedCard({
  sessions,
  matches,
  gamesByKey
}: Props) {
  const { t, i18n } = useTranslation()
  const locale = getIntlLocale(i18n.language)
  const [period, setPeriod] = useState<VnWrappedPeriod>('month')
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [statusIsError, setStatusIsError] = useState(false)
  const [exporting, setExporting] = useState(false)
  const rpcConfig = useAppSetting(
    'discordRpcConfig',
    DEFAULT_DISCORD_RPC_CONFIG
  )
  // null = follow the Discord RPC "hide NSFW covers" setting until toggled
  const [blurOverride, setBlurOverride] = useState<boolean | null>(null)
  const blurNsfw =
    blurOverride ?? mergeDiscordRpcConfig(rpcConfig).hideNsfwCovers

  const wrapped = useMemo(
    () => buildVnWrappedSummary(sessions, period),
    [sessions, period]
  )
  const covers = useMemo(
    () =>
      wrapped.topVns.map((vn) => resolveWrappedCover(vn, matches, gamesByKey)),
    [wrapped.topVns, matches, gamesByKey]
  )
  const axisLabels = useMemo(
    () => getActivityAxisLabels(wrapped, locale),
    [wrapped, locale]
  )
  const hasData = wrapped.topVns.length > 0
  const nsfwLabel = t('vnHub.wrapped.nsfwTag', 'NSFW')

  const renderBlob = () =>
    renderWrappedCanvasBlob({
      wrapped,
      matches,
      gamesByKey,
      blurNsfw,
      t,
      locale
    })

  const handleCopyForDiscord = async () => {
    setExporting(true)
    setStatusMessage('')
    setStatusIsError(false)
    try {
      const blob = await renderBlob()
      await navigator.clipboard.write([
        new ClipboardItem({ 'image/png': blob })
      ])
      setStatusMessage(
        t(
          'vnHub.wrapped.copied',
          'Copied PNG recap card to clipboard — ready to paste in Discord!'
        )
      )
    } catch (error) {
      setStatusIsError(true)
      setStatusMessage(
        error instanceof Error
          ? error.message
          : t('vnHub.wrapped.copyFailed', 'Could not copy image to clipboard.')
      )
    } finally {
      setExporting(false)
    }
  }

  const handleDownloadPng = async () => {
    setExporting(true)
    setStatusMessage('')
    setStatusIsError(false)
    try {
      const blob = await renderBlob()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = `vn-wrapped-${period}-${formatLocalDateKey(new Date())}.png`
      link.click()
      URL.revokeObjectURL(url)
      setStatusMessage(
        t('vnHub.wrapped.downloaded', 'Saved VN Wrapped PNG recap.')
      )
    } catch (error) {
      setStatusIsError(true)
      setStatusMessage(
        error instanceof Error
          ? error.message
          : t('vnHub.wrapped.downloadFailed', 'Could not save the PNG recap.')
      )
    } finally {
      setExporting(false)
    }
  }

  const hero = wrapped.topVns[0]
  const rest = wrapped.topVns.slice(1)
  const maxMinutes = hero?.minutes || 1
  const maxBar = Math.max(...wrapped.activity.map((bar) => bar.minutes), 0)
  const sessionsText = t('vnHub.wrapped.sessionsCount', {
    count: wrapped.totalSessions,
    defaultValue_one: '{{count}} session logged',
    defaultValue_other: '{{count}} sessions logged'
  })

  return (
    <div className="vnWrapped">
      <div className="vnWrapped__toolbar">
        <div
          className="vnWrapped__periods"
          role="group"
          aria-label={t('vnHub.wrapped.periodLabel', 'Recap period')}
        >
          {(
            [
              ['week', t('vnHub.wrapped.week', 'This week')],
              ['month', t('vnHub.wrapped.month', 'This month')],
              ['year', t('vnHub.wrapped.year', 'This year')],
              ['all', t('vnHub.wrapped.all', 'All time')]
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              size="sm"
              variant={period === value ? 'primary' : 'secondary'}
              aria-pressed={period === value}
              onClick={() => setPeriod(value)}
            >
              {label}
            </Button>
          ))}
        </div>
        <div className="vnWrapped__actions">
          <label className="vnWrapped__blurToggle">
            <Checkbox
              checked={blurNsfw}
              onChange={(_event, checked) => setBlurOverride(checked)}
            />
            <span>{t('vnHub.wrapped.blurNsfw', 'Blur NSFW covers')}</span>
          </label>
          <Button
            size="sm"
            variant="primary"
            icon={<Copy size={15} />}
            disabled={exporting || !hasData}
            onClick={() => void handleCopyForDiscord()}
          >
            {t('vnHub.wrapped.copyDiscord', 'Copy PNG for Discord')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Download size={15} />}
            disabled={exporting || !hasData}
            onClick={() => void handleDownloadPng()}
          >
            {t('vnHub.wrapped.download', 'Download PNG')}
          </Button>
        </div>
      </div>

      {statusMessage && (
        <p
          role="status"
          className={`vnWrapped__status${statusIsError ? ' vnWrapped__status--error' : ''}`}
        >
          {statusMessage}
        </p>
      )}

      <div className="vnWrapped__card">
        <div className="vnWrapped__cardHeader">
          <img
            src={shioriIcon}
            alt=""
            className="vnWrapped__emblem"
            width={48}
            height={48}
          />
          <div className="vnWrapped__headerText">
            <span className="vnWrapped__eyebrow">
              <Sparkles size={13} aria-hidden />{' '}
              {t('vnHub.wrapped.eyebrow', 'Visual Novel Wrapped')}
            </span>
            <h3 className="vnWrapped__title">{wrapped.periodLabel}</h3>
          </div>
          <span className="vnWrapped__sessions">{sessionsText}</span>
        </div>

        <div className="vnWrapped__statRow">
          <div className="vnWrapped__tile">
            <span>{t('vnHub.wrapped.timeRead', 'Time read')}</span>
            <strong>{formatDurationForRpc(wrapped.totalMinutes)}</strong>
          </div>
          <div className="vnWrapped__tile">
            <span>{t('vnHub.wrapped.vnsRead', 'Visual novels')}</span>
            <strong>{wrapped.uniqueVns}</strong>
          </div>
          <div className="vnWrapped__tile">
            <span>{t('vnHub.wrapped.activeDays', 'Active days')}</span>
            <strong>{wrapped.activeDays}</strong>
          </div>
          <div className="vnWrapped__tile">
            <span>{t('vnHub.wrapped.bestStreak', 'Best streak')}</span>
            <strong>
              {t('vnHub.wrapped.streakDays', '{{count}}d', {
                count: wrapped.longestStreak
              })}
            </strong>
          </div>
        </div>

        {hasData ? (
          <div
            className={`vnWrapped__showcase${rest.length === 0 ? ' vnWrapped__showcase--solo' : ''}`}
          >
            <div className="vnWrapped__hero">
              <CoverImage
                cover={covers[0]}
                blur={blurNsfw && covers[0].nsfw}
                nsfwLabel={nsfwLabel}
                className="vnWrapped__cover--hero"
              />
              <span className="vnWrapped__rankPill">#1</span>
              <div className="vnWrapped__heroText">
                <strong className="vnWrapped__heroTitle">
                  {covers[0].title}
                </strong>
                <span className="vnWrapped__heroTime">
                  {formatDurationForRpc(hero.minutes)} · {hero.percent}%
                </span>
              </div>
            </div>

            {rest.length > 0 && (
              <ol className="vnWrapped__topList" start={2}>
                {rest.map((vn, i) => (
                  <li key={vn.key} className="vnWrapped__topRow">
                    <CoverImage
                      cover={covers[i + 1]}
                      blur={blurNsfw && covers[i + 1].nsfw}
                      nsfwLabel={nsfwLabel}
                      className="vnWrapped__cover--thumb"
                    />
                    <div className="vnWrapped__rowText">
                      <span className="vnWrapped__vnName">
                        {covers[i + 1].title}
                      </span>
                      <span className="vnWrapped__vnTime">
                        <b>#{i + 2}</b> {formatDurationForRpc(vn.minutes)} ·{' '}
                        {vn.percent}%
                      </span>
                      <div className="vnWrapped__barTrack">
                        <div
                          className="vnWrapped__barFill"
                          style={{
                            width: `${Math.max(4, Math.round((vn.minutes / maxMinutes) * 100))}%`
                          }}
                        />
                      </div>
                    </div>
                  </li>
                ))}
              </ol>
            )}

            <div className="vnWrapped__chart">
              <div className="vnWrapped__chartHeader">
                <h4>{t('vnHub.wrapped.activity', 'Activity')}</h4>
                <span>
                  {wrapped.activityGranularity === 'month'
                    ? t('vnHub.wrapped.perMonth', 'Per month')
                    : t('vnHub.wrapped.perDay', 'Per day')}
                  {maxBar > 0 && <> · {formatDurationForRpc(maxBar)}</>}
                </span>
              </div>
              <div
                className="vnWrapped__bars"
                role="img"
                aria-label={t(
                  'vnHub.wrapped.activityChartLabel',
                  'Reading activity chart'
                )}
                data-granularity={wrapped.activityGranularity}
              >
                {wrapped.activity.map((bar, i) => (
                  <div
                    key={bar.key}
                    className={`vnWrapped__barCol${bar.isCurrent ? ' vnWrapped__barCol--current' : ''}`}
                    title={`${bar.startDateKey}: ${formatDurationForRpc(bar.minutes)}`}
                  >
                    <div className="vnWrapped__barArea">
                      <div
                        className={`vnWrapped__bar${bar.minutes > 0 ? ' vnWrapped__bar--filled' : ''}`}
                        style={
                          bar.minutes > 0 && maxBar > 0
                            ? {
                                height: `${Math.max(3, Math.round((bar.minutes / maxBar) * 100))}%`
                              }
                            : undefined
                        }
                      />
                    </div>
                    <span className="vnWrapped__barLabel">{axisLabels[i]}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <p className="vnWrapped__empty">
            {t(
              'vnHub.wrapped.empty',
              'No reading sessions logged in this period yet.'
            )}
          </p>
        )}

        <div className="vnWrapped__footer">
          <span>
            {wrapped.busiestDay
              ? t(
                  'vnHub.wrapped.peakDay',
                  'Peak day: {{date}} ({{duration}})',
                  {
                    date: formatPeakDate(wrapped.busiestDay.dateKey, locale),
                    duration: formatDurationForRpc(wrapped.busiestDay.minutes)
                  }
                )
              : sessionsText}
          </span>
          <span>Heroic VN Hub</span>
        </div>
      </div>
    </div>
  )
}
