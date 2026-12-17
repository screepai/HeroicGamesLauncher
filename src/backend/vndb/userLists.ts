import CacheStore from 'backend/cache'
import { logError, LogPrefix } from 'backend/logger'
import type {
  VndbUserListEntryItem,
  VndbUserListsResult
} from 'common/types/readingLog'
import {
  hasStoredApiToken,
  refreshVndbClientApiToken,
  vndbClient
} from './client'
import { getVndbFeatureSettings } from './shared'
import { getCachedVndbAuthInfo, getCachedVndbUserLabels } from './userCache'

const userListsCache = new CacheStore<VndbUserListsResult>(
  'vndb-user-lists-v1',
  30
)

/** Drop the cached list so the next read reflects a label change made in Heroic. */
export function invalidateVndbUserLists(): void {
  userListsCache.delete('current')
}

const USER_LIST_FIELDS = [
  'id',
  'vote',
  'started',
  'finished',
  'notes',
  'labels{id}',
  'vn{id,title,released,rating,length_minutes,image{url,sexual,violence}}'
].join(',')

interface RawUserListEntry {
  id: string
  vote?: number | null
  started?: string | null
  finished?: string | null
  notes?: string | null
  labels?: Array<{ id: number }>
  vn?: {
    id?: string
    title?: string
    released?: string | null
    rating?: number | null
    length_minutes?: number | null
    image?: {
      url?: string
      sexual?: number
      violence?: number
    } | null
  } | null
}

export async function getVndbUserLists(options?: {
  forceRefresh?: boolean
}): Promise<VndbUserListsResult> {
  if (!getVndbFeatureSettings().enableVndbIntegration || !hasStoredApiToken()) {
    return { hasToken: false, labels: [], entries: [] }
  }

  const cacheKey = 'current'
  if (!options?.forceRefresh) {
    const cached = userListsCache.get(cacheKey)
    if (cached) {
      return cached
    }
  }

  try {
    refreshVndbClientApiToken()
    const [authInfo, rawLabels] = await Promise.all([
      getCachedVndbAuthInfo(),
      getCachedVndbUserLabels()
    ])

    const labels = rawLabels.map((label) => ({
      id: label.id,
      label: label.label,
      private: label.private,
      count: label.count
    }))

    const entries: VndbUserListEntryItem[] = []
    const maxPages = 15

    for (let page = 1; page <= maxPages; page += 1) {
      const response = await vndbClient.getUserList({
        user: authInfo.id,
        fields: USER_LIST_FIELDS,
        results: 100,
        page,
        sort: 'lastmod',
        reverse: true
      })

      const batch = (response.results ?? []) as unknown as RawUserListEntry[]
      for (const row of batch) {
        const vn = row.vn
        const id = vn?.id ?? row.id
        if (!id) {
          continue
        }
        entries.push({
          id,
          title: vn?.title ?? id,
          imageUrl: vn?.image?.url,
          imageSexual: vn?.image?.sexual,
          imageViolence: vn?.image?.violence,
          rating: vn?.rating,
          lengthMinutes: vn?.length_minutes,
          released: vn?.released,
          vote: row.vote,
          started: row.started,
          finished: row.finished,
          notes: row.notes,
          labelIds: (row.labels ?? []).map((l) => l.id)
        })
      }

      if (!response.more || batch.length === 0) {
        break
      }
    }

    const result: VndbUserListsResult = {
      hasToken: true,
      username: authInfo.username,
      labels,
      entries
    }
    userListsCache.set(cacheKey, result)
    return result
  } catch (error) {
    logError(
      ['Failed to load VNDB user lists:', String(error)],
      LogPrefix.Backend
    )
    return { hasToken: true, labels: [], entries: [] }
  }
}
