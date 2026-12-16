import { useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Copy, Download, Sparkles } from 'lucide-react'
import type { ReadingSession } from 'common/types/readingLog'
import type { VndbGameMatch } from 'common/types/vndb'
import {
  buildVnWrappedSummary,
  formatLocalDateKey,
  type VnWrappedPeriod,
  type VnWrappedSummary
} from 'common/readingStats'
import { formatDurationForRpc } from 'common/discordRpc'
import { Button } from 'frontend/components/UI'
import { getIntlLocale } from 'frontend/helpers'
import shioriIcon from 'frontend/assets/shiori-icon.png'
import './VnWrappedCard.css'

interface Props {
  sessions: ReadingSession[]
  matches: Record<string, VndbGameMatch>
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

function truncateText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  let trimmed = text
  while (
    trimmed.length > 1 &&
    ctx.measureText(`${trimmed}…`).width > maxWidth
  ) {
    trimmed = trimmed.slice(0, -1)
  }
  return `${trimmed}…`
}

async function renderWrappedCanvasBlob(
  wrapped: VnWrappedSummary,
  matches: Record<string, VndbGameMatch>,
  t: TFunction,
  locale: string
): Promise<Blob> {
  const upper = (text: string) => text.toLocaleUpperCase(locale)
  const width = 960
  const height = 540
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Could not initialize canvas')
  }

  // Deep twilight gradient backdrop
  const bg = ctx.createLinearGradient(0, 0, width, height)
  bg.addColorStop(0, '#121024')
  bg.addColorStop(0.55, '#1d1638')
  bg.addColorStop(1, '#0f172a')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, width, height)

  // Subtle decorative glow orbs
  const orb1 = ctx.createRadialGradient(840, 80, 10, 840, 80, 260)
  orb1.addColorStop(0, 'rgba(139, 92, 246, 0.35)')
  orb1.addColorStop(1, 'rgba(139, 92, 246, 0)')
  ctx.fillStyle = orb1
  ctx.fillRect(0, 0, width, height)

  const orb2 = ctx.createRadialGradient(140, 480, 10, 140, 480, 260)
  orb2.addColorStop(0, 'rgba(56, 189, 248, 0.24)')
  orb2.addColorStop(1, 'rgba(56, 189, 248, 0)')
  ctx.fillStyle = orb2
  ctx.fillRect(0, 0, width, height)

  // Header + Shiori icon emblem
  try {
    const iconImg = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = reject
      img.src = shioriIcon
    })
    ctx.save()
    drawRoundedRect(ctx, 44, 38, 52, 52, 12)
    ctx.clip()
    ctx.drawImage(iconImg, 44, 38, 52, 52)
    ctx.restore()
  } catch {
    // Fallback if icon fails to decode
  }

  ctx.fillStyle = '#c4b5fd'
  ctx.font = '600 15px system-ui, -apple-system, sans-serif'
  ctx.fillText(
    upper(t('vnHub.wrapped.eyebrow', 'Visual Novel Wrapped')),
    112,
    57
  )

  ctx.fillStyle = '#f8fafc'
  ctx.font = '700 30px system-ui, -apple-system, sans-serif'
  ctx.fillText(wrapped.periodLabel, 112, 89)

  // Stat tiles
  const stats = [
    {
      label: upper(t('vnHub.wrapped.timeRead', 'Time read')),
      value: formatDurationForRpc(wrapped.totalMinutes)
    },
    {
      label: upper(t('vnHub.wrapped.vnsRead', 'Visual novels')),
      value: String(wrapped.uniqueVns)
    },
    {
      label: upper(t('vnHub.wrapped.activeDays', 'Active days')),
      value: String(wrapped.activeDays)
    },
    {
      label: upper(t('vnHub.wrapped.bestStreak', 'Best streak')),
      value: t('vnHub.wrapped.streakDays', '{{count}}d', {
        count: wrapped.longestStreak
      })
    }
  ]

  const tileW = 205
  const tileH = 88
  const tileGap = 17
  stats.forEach((stat, idx) => {
    const x = 44 + idx * (tileW + tileGap)
    const y = 118
    ctx.fillStyle = 'rgba(255, 255, 255, 0.06)'
    drawRoundedRect(ctx, x, y, tileW, tileH, 14)
    ctx.fill()
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)'
    ctx.lineWidth = 1
    ctx.stroke()

    ctx.fillStyle = '#94a3b8'
    ctx.font = '600 12px system-ui, -apple-system, sans-serif'
    ctx.fillText(stat.label, x + 18, y + 30)

    ctx.fillStyle = '#f8fafc'
    ctx.font = '700 28px system-ui, -apple-system, sans-serif'
    ctx.fillText(stat.value, x + 18, y + 66)
  })

  // Top Visual Novels section
  ctx.fillStyle = '#cbd5e1'
  ctx.font = '600 15px system-ui, -apple-system, sans-serif'
  ctx.fillText(upper(t('vnHub.wrapped.topVns', 'Top Visual Novels')), 44, 246)

  const maxMinutes = wrapped.topVns[0]?.minutes || 1
  if (wrapped.topVns.length === 0) {
    ctx.fillStyle = '#94a3b8'
    ctx.font = '400 18px system-ui, -apple-system, sans-serif'
    ctx.fillText(
      t(
        'vnHub.wrapped.empty',
        'No reading sessions logged in this period yet.'
      ),
      44,
      290
    )
  } else {
    wrapped.topVns.forEach((vn, idx) => {
      const rowY = 264 + idx * 46
      const displayTitle = matches[vn.key]?.vndbTitle || vn.title
      const barMaxW = 540
      const barW = Math.max(12, Math.round((vn.minutes / maxMinutes) * barMaxW))

      ctx.fillStyle = '#a78bfa'
      ctx.font = '700 16px system-ui, -apple-system, sans-serif'
      ctx.fillText(`#${idx + 1}`, 44, rowY + 18)

      ctx.fillStyle = '#f1f5f9'
      ctx.font = '600 16px system-ui, -apple-system, sans-serif'
      ctx.fillText(truncateText(ctx, displayTitle, 290), 82, rowY + 18)

      // Track + fill
      const trackX = 384
      ctx.fillStyle = 'rgba(255, 255, 255, 0.08)'
      drawRoundedRect(ctx, trackX, rowY + 6, barMaxW, 14, 7)
      ctx.fill()

      const fillGrad = ctx.createLinearGradient(trackX, 0, trackX + barW, 0)
      fillGrad.addColorStop(0, '#8b5cf6')
      fillGrad.addColorStop(1, '#38bdf8')
      ctx.fillStyle = fillGrad
      drawRoundedRect(ctx, trackX, rowY + 6, barW, 14, 7)
      ctx.fill()

      ctx.fillStyle = '#e2e8f0'
      ctx.font = '600 14px system-ui, -apple-system, sans-serif'
      ctx.textAlign = 'right'
      ctx.fillText(
        `${formatDurationForRpc(vn.minutes)} (${vn.percent}%)`,
        width - 44,
        rowY + 18
      )
      ctx.textAlign = 'left'
    })
  }

  // Footer
  ctx.fillStyle = '#64748b'
  ctx.font = '500 13px system-ui, -apple-system, sans-serif'
  const sessionsText = t('vnHub.wrapped.sessionsCount', {
    count: wrapped.totalSessions,
    defaultValue_one: '{{count}} session logged',
    defaultValue_other: '{{count}} sessions logged'
  })
  const busiestText = wrapped.busiestDay
    ? t('vnHub.wrapped.peakDay', 'Peak day: {{date}} ({{duration}})', {
        date: wrapped.busiestDay.dateKey,
        duration: formatDurationForRpc(wrapped.busiestDay.minutes)
      })
    : sessionsText
  ctx.fillText(busiestText, 44, height - 24)
  ctx.textAlign = 'right'
  ctx.fillText('Heroic VN Hub', width - 44, height - 24)
  ctx.textAlign = 'left'

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('Failed to export wrapped card PNG'))
    }, 'image/png')
  })
}

export default function VnWrappedCard({ sessions, matches }: Props) {
  const { t, i18n } = useTranslation()
  const locale = getIntlLocale(i18n.language)
  const [period, setPeriod] = useState<VnWrappedPeriod>('month')
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [statusIsError, setStatusIsError] = useState(false)
  const [exporting, setExporting] = useState(false)

  const wrapped = useMemo(
    () => buildVnWrappedSummary(sessions, period),
    [sessions, period]
  )

  const handleCopyForDiscord = async () => {
    setExporting(true)
    setStatusMessage('')
    setStatusIsError(false)
    try {
      const blob = await renderWrappedCanvasBlob(wrapped, matches, t, locale)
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
      const blob = await renderWrappedCanvasBlob(wrapped, matches, t, locale)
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

  const maxMinutes = wrapped.topVns[0]?.minutes || 1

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
          <Button
            size="sm"
            variant="primary"
            icon={<Copy size={15} />}
            disabled={exporting}
            onClick={() => void handleCopyForDiscord()}
          >
            {t('vnHub.wrapped.copyDiscord', 'Copy PNG for Discord')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            icon={<Download size={15} />}
            disabled={exporting}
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
          <div>
            <span className="vnWrapped__eyebrow">
              <Sparkles size={13} aria-hidden />{' '}
              {t('vnHub.wrapped.eyebrow', 'Visual Novel Wrapped')}
            </span>
            <h3 className="vnWrapped__title">{wrapped.periodLabel}</h3>
          </div>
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

        <div className="vnWrapped__topSection">
          <h4>{t('vnHub.wrapped.topVns', 'Top Visual Novels')}</h4>
          {wrapped.topVns.length ? (
            <ol className="vnWrapped__topList">
              {wrapped.topVns.map((vn, idx) => (
                <li key={vn.key} className="vnWrapped__topRow">
                  <span className="vnWrapped__rank">#{idx + 1}</span>
                  <span className="vnWrapped__vnName">
                    {matches[vn.key]?.vndbTitle || vn.title}
                  </span>
                  <div className="vnWrapped__barTrack">
                    <div
                      className="vnWrapped__barFill"
                      style={{
                        width: `${Math.max(4, Math.round((vn.minutes / maxMinutes) * 100))}%`
                      }}
                    />
                  </div>
                  <span className="vnWrapped__vnTime">
                    {formatDurationForRpc(vn.minutes)} ({vn.percent}%)
                  </span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="vnWrapped__empty">
              {t(
                'vnHub.wrapped.empty',
                'No reading sessions logged in this period yet.'
              )}
            </p>
          )}
        </div>

        <div className="vnWrapped__footer">
          <span>
            {wrapped.busiestDay
              ? t(
                  'vnHub.wrapped.peakDay',
                  'Peak day: {{date}} ({{duration}})',
                  {
                    date: wrapped.busiestDay.dateKey,
                    duration: formatDurationForRpc(wrapped.busiestDay.minutes)
                  }
                )
              : t('vnHub.wrapped.sessionsCount', {
                  count: wrapped.totalSessions,
                  defaultValue_one: '{{count}} session logged',
                  defaultValue_other: '{{count}} sessions logged'
                })}
          </span>
          <span>Heroic VN Hub</span>
        </div>
      </div>
    </div>
  )
}
