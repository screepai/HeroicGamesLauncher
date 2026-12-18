import type { VndbShorekeeperAvailabilityItem } from 'backend/shorekeeper/vndbAvailability'
import { getRelativeTimeFormat } from 'frontend/helpers/intlFormatters'

/** Built-in VNDB label ids. */
export const VNDB_LABEL = {
  playing: 1,
  finished: 2,
  stalled: 3,
  dropped: 4,
  wishlist: 5,
  blacklist: 6
} as const

// Display order of the groups: what you are reading now comes first.
const LABEL_ORDER: number[] = [
  VNDB_LABEL.playing,
  VNDB_LABEL.wishlist,
  VNDB_LABEL.stalled,
  VNDB_LABEL.finished,
  VNDB_LABEL.dropped
]

/** Rank of a label id: built-ins in fixed order, custom labels after, by id. */
function getLabelRank(labelId: number): number {
  const index = LABEL_ORDER.indexOf(labelId)
  return index >= 0 ? index : LABEL_ORDER.length + labelId
}

export interface ShorekeeperInstallGroup {
  /** Label id, or null for entries with no label. */
  labelId: number | null
  items: VndbShorekeeperAvailabilityItem[]
}

/**
 * Puts every VN into one group, the one for its highest-ranked label, so a VN
 * that is both Playing and on the Wishlist shows once. Installed VNs are left
 * out unless their id is in `keepInstalled` (just installed in this session).
 */
export function groupAvailability(
  items: VndbShorekeeperAvailabilityItem[],
  keepInstalled: ReadonlySet<string> = new Set()
): ShorekeeperInstallGroup[] {
  const groups = new Map<number | null, VndbShorekeeperAvailabilityItem[]>()
  for (const item of items) {
    if (item.installedLocally && !keepInstalled.has(item.vndbId)) continue
    const labelId = item.labelIds.length
      ? item.labelIds.reduce((best, id) =>
          getLabelRank(id) < getLabelRank(best) ? id : best
        )
      : null
    const list = groups.get(labelId) ?? []
    list.push(item)
    groups.set(labelId, list)
  }
  return [...groups.entries()]
    .map(([labelId, list]) => ({ labelId, items: list }))
    .sort((a, b) => {
      const rankA = a.labelId === null ? Infinity : getLabelRank(a.labelId)
      const rankB = b.labelId === null ? Infinity : getLabelRank(b.labelId)
      return rankA - rankB
    })
}

/** "3 min. ago" style text for the section header. */
export function formatUpdatedAgo(
  updatedAt: number,
  now: number,
  locale: string
): string {
  const seconds = Math.round((updatedAt - now) / 1000)
  const formatter = getRelativeTimeFormat(locale, {
    numeric: 'auto',
    style: 'short'
  })
  const abs = Math.abs(seconds)
  if (abs < 45) return formatter.format(0, 'second')
  if (abs < 3600) return formatter.format(Math.round(seconds / 60), 'minute')
  if (abs < 86400) return formatter.format(Math.round(seconds / 3600), 'hour')
  return formatter.format(Math.round(seconds / 86400), 'day')
}
