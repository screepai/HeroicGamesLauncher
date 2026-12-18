import type { VndbShorekeeperAvailabilityItem } from 'backend/shorekeeper/vndbAvailability'
import { formatUpdatedAgo, groupAvailability } from '../shorekeeperGroups'

function item(
  vndbId: string,
  labelIds: number[],
  installedLocally = false
): VndbShorekeeperAvailabilityItem {
  return {
    vndbId,
    title: vndbId,
    labelIds,
    labelNames: [],
    catalogItem: { id: vndbId, title: vndbId, sizeBytes: 1, isArchive: false },
    installedLocally
  }
}

describe('groupAvailability', () => {
  it('orders groups Playing, Wishlist, Stalled, Finished, then custom labels', () => {
    const groups = groupAvailability([
      item('a', [2]),
      item('b', [8]),
      item('c', [3]),
      item('d', [5]),
      item('e', [1]),
      item('f', [])
    ])
    expect(groups.map((g) => g.labelId)).toEqual([1, 5, 3, 2, 8, null])
  })

  it('puts a VN with several labels in its best group only', () => {
    const groups = groupAvailability([item('a', [5, 1])])
    expect(groups).toHaveLength(1)
    expect(groups[0].labelId).toBe(1)
  })

  it('hides installed VNs except those kept for this session', () => {
    const items = [item('a', [1], true), item('b', [1], true), item('c', [1])]
    const groups = groupAvailability(items, new Set(['b']))
    expect(groups[0].items.map((i) => i.vndbId)).toEqual(['b', 'c'])
    expect(groupAvailability([item('a', [1], true)])).toEqual([])
  })
})

describe('formatUpdatedAgo', () => {
  const now = Date.UTC(2026, 11, 18, 12, 0, 0)
  it('says now for the first seconds, then minutes and hours', () => {
    expect(formatUpdatedAgo(now - 5_000, now, 'en')).toMatch(/now/i)
    expect(formatUpdatedAgo(now - 3 * 60_000, now, 'en')).toMatch(/3 min/)
    expect(formatUpdatedAgo(now - 2 * 3600_000, now, 'en')).toMatch(/2 hr/)
  })
})
