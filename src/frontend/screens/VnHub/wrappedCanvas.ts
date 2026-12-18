import type { TFunction } from 'i18next'
import type { GameInfo } from 'common/types'
import type { VndbGameMatch } from 'common/types/vndb'
import type { VnWrappedSummary, VnWrappedTopEntry } from 'common/readingStats'
import { formatDurationForRpc, isVndbCoverNsfw } from 'common/discordRpc'
import shioriIcon from 'frontend/assets/shiori-icon.png'

/** Logical card size (16:9, Discord friendly). The canvas is drawn at 2x. */
const CARD_W = 1200
const CARD_H = 675
const PIXEL_RATIO = 2
const PAD = 48
const NSFW_BLUR = 'blur(18px)'

export const CANVAS_FONT_STACK =
  '"Noto Sans JP", "Yu Gothic", "Hiragino Sans", system-ui, -apple-system, "Segoe UI", sans-serif'

const font = (weight: number, size: number) =>
  `${weight} ${size}px ${CANVAS_FONT_STACK}`

export interface WrappedCoverInfo {
  /** Candidate image URLs, best first (library art overrides, VNDB cover, library art). */
  urls: string[]
  nsfw: boolean
  title: string
}

export function resolveWrappedCover(
  vn: VnWrappedTopEntry,
  matches: Record<string, VndbGameMatch>,
  gamesByKey: Map<string, GameInfo>
): WrappedCoverInfo {
  const match = matches[vn.key]
  const game = gamesByKey.get(vn.key)
  const urls = [
    game?.overrides?.art_square,
    game?.overrides?.art_cover,
    match?.imageUrl,
    game?.art_square,
    game?.art_cover
  ].filter(
    (url, index, all): url is string =>
      Boolean(url) &&
      /^(https?|file):\/\//i.test(url as string) &&
      all.indexOf(url) === index
  )
  return {
    urls,
    nsfw: isVndbCoverNsfw(match),
    title: match?.vndbTitle || vn.title
  }
}

/**
 * Per-bar axis label ('' = hidden): weekday names for the week, a few day
 * numbers for a month, short month names for year / all-time.
 */
export function getActivityAxisLabels(
  wrapped: VnWrappedSummary,
  locale: string
): string[] {
  const dateOf = (dateKey: string) => {
    const [y, m, d] = dateKey.split('-').map(Number)
    return new Date(y, (m || 1) - 1, d || 1)
  }
  return wrapped.activity.map((bar) => {
    const date = dateOf(bar.startDateKey)
    if (wrapped.activityGranularity === 'month') {
      return date.toLocaleDateString(locale, { month: 'short' })
    }
    if (wrapped.period === 'week') {
      return date.toLocaleDateString(locale, { weekday: 'short' })
    }
    const day = date.getDate()
    const nearestFive = Math.round(day / 5) * 5
    const isMarker = day === 1 || (day % 5 === 0 && day <= 25)
    // Today gets a label too unless it would collide with a marker
    const showToday = bar.isCurrent && Math.abs(day - nearestFive) >= 2
    return isMarker || showToday ? String(day) : ''
  })
}

export function formatPeakDate(dateKey: string, locale: string): string {
  const [y, m, d] = dateKey.split('-').map(Number)
  return new Date(y, (m || 1) - 1, d || 1).toLocaleDateString(locale, {
    month: 'short',
    day: 'numeric'
  })
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2))
  ctx.beginPath()
  ctx.moveTo(x + radius, y)
  ctx.arcTo(x + w, y, x + w, y + h, radius)
  ctx.arcTo(x + w, y + h, x, y + h, radius)
  ctx.arcTo(x, y + h, x, y, radius)
  ctx.arcTo(x, y, x + w, y, radius)
  ctx.closePath()
}

function truncateText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number
): string {
  if (ctx.measureText(text).width <= maxWidth) return text
  const chars = Array.from(text)
  while (
    chars.length > 1 &&
    ctx.measureText(`${chars.join('')}…`).width > maxWidth
  ) {
    chars.pop()
  }
  return `${chars.join('').trimEnd()}…`
}

/** Word-aware wrap that falls back to per-character breaks (Japanese titles). */
function wrapText(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const lines: string[] = []
  let current = ''
  const fits = (value: string) => ctx.measureText(value).width <= maxWidth

  for (const token of text.match(/\S+\s*|\s+/g) ?? [text]) {
    if (fits(current + token)) {
      current += token
      continue
    }
    if (current.trim()) {
      lines.push(current.trimEnd())
      current = ''
    }
    if (fits(token)) {
      current = token
      continue
    }
    for (const char of Array.from(token)) {
      if (fits(current + char)) {
        current += char
      } else {
        lines.push(current.trimEnd())
        current = char
      }
    }
  }
  if (current.trim()) lines.push(current.trimEnd())

  if (lines.length <= maxLines) return lines
  const kept = lines.slice(0, maxLines - 1)
  kept.push(truncateText(ctx, lines.slice(maxLines - 1).join(' '), maxWidth))
  return kept
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Image failed to decode'))
    img.src = src
  })
}

/** Remote art can't be drawn and exported, so go through the main process. */
async function loadCoverImage(
  urls: string[],
  maxWidth: number
): Promise<HTMLImageElement | null> {
  for (const url of urls) {
    try {
      const dataUrl = await window.api.shareImage.coverDataUrl(url, maxWidth)
      if (dataUrl) return await loadImage(dataUrl)
    } catch {
      // try the next candidate
    }
  }
  return null
}

function drawPlaceholder(
  ctx: CanvasRenderingContext2D,
  title: string,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const grad = ctx.createLinearGradient(x, y, x + w, y + h)
  grad.addColorStop(0, '#2b2352')
  grad.addColorStop(1, '#17233f')
  ctx.fillStyle = grad
  ctx.fillRect(x, y, w, h)
  const letter = (Array.from(title.trim())[0] ?? '?').toLocaleUpperCase()
  ctx.fillStyle = 'rgba(196, 181, 253, 0.55)'
  ctx.font = font(700, Math.round(Math.min(w, h) * 0.42))
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(letter, x + w / 2, y + h / 2)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'alphabetic'
}

function drawNsfwTag(
  ctx: CanvasRenderingContext2D,
  label: string,
  right: number,
  y: number,
  small: boolean
) {
  ctx.font = font(700, small ? 9 : 11)
  const padX = small ? 5 : 8
  const h = small ? 14 : 20
  const w = Math.ceil(ctx.measureText(label).width) + padX * 2
  const x = right - w
  ctx.fillStyle = 'rgba(190, 18, 60, 0.92)'
  drawRoundedRect(ctx, x, y, w, h, h / 2)
  ctx.fill()
  ctx.fillStyle = '#ffffff'
  ctx.textBaseline = 'middle'
  ctx.fillText(label, x + padX, y + h / 2 + 0.5)
  ctx.textBaseline = 'alphabetic'
}

interface CoverSlot {
  x: number
  y: number
  w: number
  h: number
  r: number
  small: boolean
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement | null,
  info: WrappedCoverInfo,
  blur: boolean,
  slot: CoverSlot,
  nsfwLabel: string
) {
  const { x, y, w, h, r, small } = slot
  ctx.save()
  drawRoundedRect(ctx, x, y, w, h, r)
  ctx.clip()
  if (img) {
    // Cover-fit; blurred covers are oversized so blurred edges stay opaque.
    const scale = Math.max(w / img.width, h / img.height) * (blur ? 1.25 : 1)
    const dw = img.width * scale
    const dh = img.height * scale
    if (blur) ctx.filter = NSFW_BLUR
    ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh)
    ctx.filter = 'none'
  } else {
    drawPlaceholder(ctx, info.title, x, y, w, h)
  }
  ctx.restore()

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)'
  ctx.lineWidth = 1
  drawRoundedRect(ctx, x + 0.5, y + 0.5, w - 1, h - 1, r)
  ctx.stroke()

  if (blur && img) {
    drawNsfwTag(ctx, nsfwLabel, x + w - 8, y + 8, small)
  }
}

interface RenderOptions {
  wrapped: VnWrappedSummary
  matches: Record<string, VndbGameMatch>
  gamesByKey: Map<string, GameInfo>
  blurNsfw: boolean
  t: TFunction
  locale: string
}

export async function renderWrappedCanvasBlob({
  wrapped,
  matches,
  gamesByKey,
  blurNsfw,
  t,
  locale
}: RenderOptions): Promise<Blob> {
  const upper = (text: string) => text.toLocaleUpperCase(locale)
  const canvas = document.createElement('canvas')
  canvas.width = CARD_W * PIXEL_RATIO
  canvas.height = CARD_H * PIXEL_RATIO
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Could not initialize canvas')
  }
  ctx.scale(PIXEL_RATIO, PIXEL_RATIO)
  ctx.imageSmoothingQuality = 'high'

  // Load everything asynchronous up front so drawing stays synchronous.
  const covers = wrapped.topVns.map((vn) =>
    resolveWrappedCover(vn, matches, gamesByKey)
  )
  const [iconImg, ...coverImgs] = await Promise.all([
    loadImage(shioriIcon).catch(() => null),
    ...covers.map((cover, index) =>
      loadCoverImage(cover.urls, index === 0 ? 640 : 240)
    )
  ])
  // Make sure the system font stack is resolved before measuring text.
  await document.fonts?.load(font(600, 16), '日本語Aa').catch(() => undefined)

  const nsfwLabel = t('vnHub.wrapped.nsfwTag', 'NSFW')

  // Deep twilight gradient backdrop
  const bg = ctx.createLinearGradient(0, 0, CARD_W, CARD_H)
  bg.addColorStop(0, '#121024')
  bg.addColorStop(0.55, '#1d1638')
  bg.addColorStop(1, '#0f172a')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, CARD_W, CARD_H)

  const orb1 = ctx.createRadialGradient(1060, 90, 10, 1060, 90, 340)
  orb1.addColorStop(0, 'rgba(139, 92, 246, 0.35)')
  orb1.addColorStop(1, 'rgba(139, 92, 246, 0)')
  ctx.fillStyle = orb1
  ctx.fillRect(0, 0, CARD_W, CARD_H)

  const orb2 = ctx.createRadialGradient(160, 600, 10, 160, 600, 340)
  orb2.addColorStop(0, 'rgba(56, 189, 248, 0.24)')
  orb2.addColorStop(1, 'rgba(56, 189, 248, 0)')
  ctx.fillStyle = orb2
  ctx.fillRect(0, 0, CARD_W, CARD_H)

  // Header: Shiori emblem, eyebrow + period label, session count
  if (iconImg) {
    ctx.save()
    drawRoundedRect(ctx, PAD, 34, 56, 56, 13)
    ctx.clip()
    ctx.drawImage(iconImg, PAD, 34, 56, 56)
    ctx.restore()
  }
  ctx.fillStyle = '#c4b5fd'
  ctx.font = font(600, 14)
  ctx.letterSpacing = '1.4px'
  ctx.fillText(
    upper(t('vnHub.wrapped.eyebrow', 'Visual Novel Wrapped')),
    PAD + 72,
    54
  )
  ctx.letterSpacing = '0px'
  ctx.fillStyle = '#f8fafc'
  ctx.font = font(700, 32)
  ctx.fillText(wrapped.periodLabel, PAD + 72, 87)

  ctx.fillStyle = '#94a3b8'
  ctx.font = font(500, 15)
  ctx.textAlign = 'right'
  ctx.fillText(
    t('vnHub.wrapped.sessionsCount', {
      count: wrapped.totalSessions,
      defaultValue_one: '{{count}} session logged',
      defaultValue_other: '{{count}} sessions logged'
    }),
    CARD_W - PAD,
    87
  )
  ctx.textAlign = 'left'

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
  const contentW = CARD_W - PAD * 2
  const tileGap = 16
  const tileW = (contentW - tileGap * 3) / 4
  const tileH = 72
  const tileY = 112
  stats.forEach((stat, idx) => {
    const x = PAD + idx * (tileW + tileGap)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.06)'
    drawRoundedRect(ctx, x, tileY, tileW, tileH, 14)
    ctx.fill()
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)'
    ctx.lineWidth = 1
    ctx.stroke()

    ctx.fillStyle = '#94a3b8'
    ctx.font = font(600, 12)
    ctx.letterSpacing = '0.8px'
    ctx.fillText(stat.label, x + 20, tileY + 27)
    ctx.letterSpacing = '0px'
    ctx.fillStyle = '#f8fafc'
    ctx.font = font(700, 28)
    ctx.fillText(stat.value, x + 20, tileY + 58)
  })

  // Showcase area
  const mainY = 208
  const mainH = 388
  const gap = 24

  if (wrapped.topVns.length === 0) {
    ctx.fillStyle = '#94a3b8'
    ctx.font = font(400, 20)
    ctx.fillText(
      t(
        'vnHub.wrapped.empty',
        'No reading sessions logged in this period yet.'
      ),
      PAD,
      mainY + 40
    )
  } else {
    const hero = wrapped.topVns[0]
    const heroInfo = covers[0]
    const heroW = Math.round(mainH * (2 / 3))
    const heroX = PAD
    const blurFor = (idx: number) => blurNsfw && covers[idx].nsfw

    drawCover(
      ctx,
      coverImgs[0],
      heroInfo,
      blurFor(0),
      { x: heroX, y: mainY, w: heroW, h: mainH, r: 18, small: false },
      nsfwLabel
    )
    // Title plate over the bottom of the hero
    ctx.save()
    drawRoundedRect(ctx, heroX, mainY, heroW, mainH, 18)
    ctx.clip()
    const plate = ctx.createLinearGradient(
      0,
      mainY + mainH * 0.38,
      0,
      mainY + mainH
    )
    // Near-opaque behind the title: real covers often put a logo here.
    plate.addColorStop(0, 'rgba(10, 8, 24, 0)')
    plate.addColorStop(0.42, 'rgba(10, 8, 24, 0.9)')
    plate.addColorStop(0.6, 'rgba(10, 8, 24, 0.97)')
    plate.addColorStop(1, 'rgba(10, 8, 24, 0.98)')
    ctx.fillStyle = plate
    ctx.fillRect(heroX, mainY + mainH * 0.38, heroW, mainH * 0.62)
    ctx.restore()

    ctx.fillStyle = 'rgba(139, 92, 246, 0.95)'
    drawRoundedRect(ctx, heroX + 12, mainY + 12, 38, 24, 12)
    ctx.fill()
    ctx.fillStyle = '#ffffff'
    ctx.font = font(700, 14)
    ctx.textAlign = 'center'
    ctx.fillText('#1', heroX + 31, mainY + 29)
    ctx.textAlign = 'left'

    ctx.font = font(700, 22)
    const titleLines = wrapText(ctx, heroInfo.title, heroW - 32, 2)
    const timeY = mainY + mainH - 18
    const titleBottom = timeY - 26
    ctx.fillStyle = '#f8fafc'
    titleLines.forEach((line, i) => {
      const lineY = titleBottom - (titleLines.length - 1 - i) * 27
      ctx.fillText(line, heroX + 16, lineY)
    })
    ctx.fillStyle = '#c4b5fd'
    ctx.font = font(600, 15)
    ctx.fillText(
      `${formatDurationForRpc(hero.minutes)} · ${hero.percent}%`,
      heroX + 16,
      timeY
    )

    // #2-#5 list
    const rest = wrapped.topVns.slice(1)
    const listX = heroX + heroW + gap
    const listW = 384
    const rowGap = 12
    const rowH = (mainH - rowGap * 3) / 4
    const maxMinutes = hero.minutes || 1
    rest.forEach((vn, i) => {
      const idx = i + 1
      const y = mainY + i * (rowH + rowGap)
      ctx.fillStyle = 'rgba(255, 255, 255, 0.055)'
      drawRoundedRect(ctx, listX, y, listW, rowH, 14)
      ctx.fill()
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)'
      ctx.lineWidth = 1
      ctx.stroke()

      const coverH = rowH - 12
      const coverW = Math.round(coverH * (2 / 3))
      drawCover(
        ctx,
        coverImgs[idx],
        covers[idx],
        blurFor(idx),
        { x: listX + 6, y: y + 6, w: coverW, h: coverH, r: 9, small: true },
        nsfwLabel
      )

      const textX = listX + 6 + coverW + 16
      const textW = listW - (textX - listX) - 16
      ctx.fillStyle = '#f1f5f9'
      ctx.font = font(600, 17)
      ctx.fillText(truncateText(ctx, covers[idx].title, textW), textX, y + 32)

      ctx.fillStyle = '#a78bfa'
      ctx.font = font(700, 14)
      const rank = `#${idx + 1}`
      ctx.fillText(rank, textX, y + 56)
      const rankW = ctx.measureText(rank).width
      ctx.fillStyle = '#cbd5e1'
      ctx.font = font(500, 14)
      ctx.fillText(
        `${formatDurationForRpc(vn.minutes)} · ${vn.percent}%`,
        textX + rankW + 10,
        y + 56
      )

      const barY = y + rowH - 16
      ctx.fillStyle = 'rgba(255, 255, 255, 0.09)'
      drawRoundedRect(ctx, textX, barY, textW, 6, 3)
      ctx.fill()
      const barW = Math.max(8, Math.round((vn.minutes / maxMinutes) * textW))
      const fillGrad = ctx.createLinearGradient(textX, 0, textX + textW, 0)
      fillGrad.addColorStop(0, '#8b5cf6')
      fillGrad.addColorStop(1, '#38bdf8')
      ctx.fillStyle = fillGrad
      drawRoundedRect(ctx, textX, barY, barW, 6, 3)
      ctx.fill()
    })

    // Activity chart panel (takes the list's space when there is no list)
    const chartX = rest.length > 0 ? listX + listW + gap : listX
    drawActivityChart(ctx, wrapped, locale, t, {
      x: chartX,
      y: mainY,
      w: CARD_W - PAD - chartX,
      h: mainH
    })
  }

  // Footer
  ctx.fillStyle = 'rgba(255, 255, 255, 0.1)'
  ctx.fillRect(PAD, 618, contentW, 1)
  ctx.fillStyle = '#94a3b8'
  ctx.font = font(500, 14)
  const footerLeft = wrapped.busiestDay
    ? t('vnHub.wrapped.peakDay', 'Peak day: {{date}} ({{duration}})', {
        date: formatPeakDate(wrapped.busiestDay.dateKey, locale),
        duration: formatDurationForRpc(wrapped.busiestDay.minutes)
      })
    : t('vnHub.wrapped.sessionsCount', {
        count: wrapped.totalSessions,
        defaultValue_one: '{{count}} session logged',
        defaultValue_other: '{{count}} sessions logged'
      })
  ctx.fillText(footerLeft, PAD, 646)
  ctx.textAlign = 'right'
  ctx.fillStyle = '#c4b5fd'
  ctx.font = font(600, 14)
  ctx.fillText('Heroic VN Hub', CARD_W - PAD, 646)
  ctx.textAlign = 'left'

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('Failed to export wrapped card PNG'))
    }, 'image/png')
  })
}

function drawActivityChart(
  ctx: CanvasRenderingContext2D,
  wrapped: VnWrappedSummary,
  locale: string,
  t: TFunction,
  box: { x: number; y: number; w: number; h: number }
) {
  const { x, y, w, h } = box
  ctx.fillStyle = 'rgba(255, 255, 255, 0.055)'
  drawRoundedRect(ctx, x, y, w, h, 18)
  ctx.fill()
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)'
  ctx.lineWidth = 1
  ctx.stroke()

  ctx.fillStyle = '#cbd5e1'
  ctx.font = font(600, 13)
  ctx.letterSpacing = '1px'
  ctx.fillText(
    t('vnHub.wrapped.activity', 'Activity').toLocaleUpperCase(locale),
    x + 22,
    y + 34
  )
  ctx.letterSpacing = '0px'
  ctx.fillStyle = '#94a3b8'
  ctx.font = font(500, 13)
  ctx.textAlign = 'right'
  ctx.fillText(
    wrapped.activityGranularity === 'month'
      ? t('vnHub.wrapped.perMonth', 'Per month')
      : t('vnHub.wrapped.perDay', 'Per day'),
    x + w - 22,
    y + 34
  )
  ctx.textAlign = 'left'

  const bars = wrapped.activity
  const labels = getActivityAxisLabels(wrapped, locale)
  const max = Math.max(...bars.map((bar) => bar.minutes), 0)
  const chartX = x + 22
  const chartW = w - 44
  const chartTop = y + 72
  const baseline = y + h - 44
  const chartH = baseline - chartTop
  const slot = chartW / bars.length
  const barW = Math.min(44, slot * (bars.length > 12 ? 0.62 : 0.6))

  // Scale reference: dashed line at the period maximum
  if (max > 0) {
    ctx.save()
    ctx.setLineDash([4, 6])
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)'
    ctx.beginPath()
    ctx.moveTo(chartX, chartTop + 0.5)
    ctx.lineTo(chartX + chartW, chartTop + 0.5)
    ctx.stroke()
    ctx.restore()
    ctx.fillStyle = '#94a3b8'
    ctx.font = font(500, 12)
    ctx.textAlign = 'right'
    ctx.fillText(formatDurationForRpc(max), chartX + chartW, chartTop - 8)
    ctx.textAlign = 'left'
  }

  ctx.fillStyle = 'rgba(255, 255, 255, 0.22)'
  ctx.fillRect(chartX, baseline, chartW, 1)

  bars.forEach((bar, i) => {
    const bx = chartX + i * slot + (slot - barW) / 2
    const ratio = max > 0 ? bar.minutes / max : 0
    const bh = bar.minutes > 0 ? Math.max(5, Math.round(ratio * chartH)) : 3
    const by = baseline - bh
    const radius = Math.min(5, barW / 2)

    if (bar.minutes <= 0) {
      ctx.fillStyle = bar.isCurrent
        ? 'rgba(56, 189, 248, 0.55)'
        : 'rgba(255, 255, 255, 0.12)'
    } else if (bar.isCurrent) {
      ctx.save()
      ctx.shadowColor = 'rgba(56, 189, 248, 0.6)'
      ctx.shadowBlur = 14
      ctx.fillStyle = '#38bdf8'
      drawRoundedRect(ctx, bx, by, barW, bh, radius)
      ctx.fill()
      ctx.restore()
      ctx.fillStyle = '#38bdf8'
    } else {
      const grad = ctx.createLinearGradient(0, by, 0, baseline)
      grad.addColorStop(0, '#a78bfa')
      grad.addColorStop(1, '#6d4fd6')
      ctx.fillStyle = grad
    }
    drawRoundedRect(ctx, bx, by, barW, bh, radius)
    ctx.fill()

    if (labels[i]) {
      ctx.fillStyle = bar.isCurrent ? '#f8fafc' : '#94a3b8'
      ctx.font = font(bar.isCurrent ? 700 : 500, 12)
      ctx.textAlign = 'center'
      ctx.fillText(labels[i], bx + barW / 2, baseline + 22)
      ctx.textAlign = 'left'
    }
  })
}
