import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import { GameInfo } from 'common/types'
import { computeVndbProgress } from 'common/readingStats'
import { formatDurationForRpc } from 'common/discordRpc'
import type { DetailItem } from 'frontend/components/UI/DetailList'
import { hasPlaytime } from 'frontend/hooks/hasPlaytime'
import { getIntlLocale } from 'frontend/helpers'
import {
  getDateTimeFormat,
  getNumberFormat,
  getRelativeTimeFormat
} from 'frontend/helpers/intlFormatters'
import GameContext from '../../GameContext'

const DIVISIONS: { amount: number; unit: Intl.RelativeTimeFormatUnit }[] = [
  { amount: 60, unit: 'second' },
  { amount: 60, unit: 'minute' },
  { amount: 24, unit: 'hour' },
  { amount: 7, unit: 'day' },
  { amount: 4.34524, unit: 'week' },
  { amount: 12, unit: 'month' },
  { amount: Number.POSITIVE_INFINITY, unit: 'year' }
]

function formatRelative(date: Date, locale: string) {
  const formatter = getRelativeTimeFormat(locale, { numeric: 'auto' })
  let duration = (date.getTime() - Date.now()) / 1000

  for (const division of DIVISIONS) {
    if (Math.abs(duration) < division.amount) {
      return formatter.format(Math.round(duration), division.unit)
    }
    duration /= division.amount
  }

  return formatter.format(Math.round(duration), 'year')
}

export function usePlayStats(
  gameInfo: GameInfo,
  achievementPercentage?: number
): DetailItem[] {
  const { t, i18n } = useTranslation('gamepage')
  const { vndbMatch } = useContext(GameContext)
  const { totalPlayed, firstPlayed, lastPlayed } = hasPlaytime(gameInfo)
  const locale = getIntlLocale(i18n.language)

  const hours = totalPlayed ? Math.round((totalPlayed / 60) * 10) / 10 : 0
  const lastPlayedDate = lastPlayed ? new Date(lastPlayed) : null
  const firstPlayedDate = firstPlayed ? new Date(firstPlayed) : null
  const firstPlayedTitle =
    firstPlayedDate && !Number.isNaN(firstPlayedDate.getTime())
      ? `${t('game.firstPlayed', 'First played')}: ${getDateTimeFormat(locale, {
          dateStyle: 'medium'
        }).format(firstPlayedDate)}`
      : undefined

  const items: DetailItem[] = [
    {
      label: t('game.totalPlayed', 'Time played'),
      value: t('game.hoursPlayedShort', '{{hours}} hours', { hours }),
      title: firstPlayedTitle
    },
    {
      label: t('game.lastPlayed', 'Last played'),
      value:
        lastPlayedDate && !Number.isNaN(lastPlayedDate.getTime())
          ? formatRelative(lastPlayedDate, locale)
          : t('game.neverPlayed', 'Never'),
      title:
        lastPlayedDate && !Number.isNaN(lastPlayedDate.getTime())
          ? getDateTimeFormat(locale, {
              dateStyle: 'medium',
              timeStyle: 'short'
            }).format(lastPlayedDate)
          : undefined
    }
  ]

  const vndbProgress = computeVndbProgress(
    totalPlayed || 0,
    vndbMatch?.lengthMinutes
  )
  if (vndbProgress) {
    items.push({
      label: t('vndb.readingProgress', 'VNDB progress'),
      value:
        vndbProgress.remainingMinutes > 0
          ? t(
              'vndb.readingProgressRemaining',
              '{{percent}}% (~{{remaining}} left)',
              {
                percent: vndbProgress.percent,
                remaining: formatDurationForRpc(vndbProgress.remainingMinutes)
              }
            )
          : `${vndbProgress.percent}%`
    })
  }

  if (achievementPercentage !== undefined) {
    items.push({
      label: t('game.achievements', 'Achievements'),
      value: getNumberFormat(locale, { style: 'percent' }).format(
        achievementPercentage / 100
      )
    })
  }

  return items
}
