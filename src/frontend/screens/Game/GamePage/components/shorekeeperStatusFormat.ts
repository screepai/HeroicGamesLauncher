import type { SaveFolderSource } from 'backend/shorekeeper/saveLocations'
import { getRelativeTimeFormat } from 'frontend/helpers/intlFormatters'

/** Ascending, so the last unit that still fits wins. */
const RELATIVE_UNITS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['second', 1000],
  ['minute', 60 * 1000],
  ['hour', 60 * 60 * 1000],
  ['day', 24 * 60 * 60 * 1000],
  ['week', 7 * 24 * 60 * 60 * 1000],
  ['month', 30 * 24 * 60 * 60 * 1000],
  ['year', 365 * 24 * 60 * 60 * 1000]
]

/** "5 min. ago" in the given locale, or null when `iso` is not a date. */
export function formatRelativeTime(
  iso: string | undefined,
  locale: string,
  now = Date.now()
): string | null {
  if (!iso) return null
  const when = Date.parse(iso)
  if (Number.isNaN(when)) return null
  const difference = when - now
  const magnitude = Math.abs(difference)

  let unit: Intl.RelativeTimeFormatUnit = 'second'
  let unitMs = 1000
  for (const [candidate, candidateMs] of RELATIVE_UNITS) {
    if (magnitude < candidateMs) break
    unit = candidate
    unitMs = candidateMs
  }

  return getRelativeTimeFormat(locale, {
    numeric: 'auto',
    style: 'short'
  }).format(Math.round(difference / unitMs), unit)
}

/** Keeps the start and the end of a long path, which is where the useful parts are. */
export function middleEllipsis(path: string, max = 44): string {
  if (path.length <= max) return path
  const keep = max - 1
  const tail = Math.ceil(keep * 0.6)
  const head = keep - tail
  return `${path.slice(0, head)}…${path.slice(path.length - tail)}`
}

export type SaveSourceChip = {
  label: string
  variant: 'brand' | 'success' | 'neutral'
}

type Translate = (
  key: string,
  fallback: string,
  options?: Record<string, unknown>
) => string

export function describeSaveSource(
  source: Exclude<SaveFolderSource, null>,
  engine: string | null,
  t: Translate
): SaveSourceChip {
  const engineName = engine || t('shorekeeper.saves.engine-fallback', 'Engine')
  switch (source) {
    case 'user':
      return {
        label: t('shorekeeper.saves.source.user', 'Set by you'),
        variant: 'brand'
      }
    case 'confirmed':
      return {
        label: t('shorekeeper.saves.source.confirmed', 'Confirmed after play'),
        variant: 'success'
      }
    case 'engine-exact':
      return {
        label: t(
          'shorekeeper.saves.source.engine-exact',
          '{{engine}} save rule',
          { engine: engineName }
        ),
        variant: 'neutral'
      }
    case 'engine':
      return {
        label: t('shorekeeper.saves.source.engine', 'Usual {{engine}} folder', {
          engine: engineName
        }),
        variant: 'neutral'
      }
    case 'generic':
      return {
        label: t('shorekeeper.saves.source.generic', 'Common save folder'),
        variant: 'neutral'
      }
    case 'profile-scan':
      return {
        label: t('shorekeeper.saves.source.profile-scan', 'Found in AppData'),
        variant: 'neutral'
      }
  }
}
