import { getVndbTargetId } from 'common/discordRpc'
import type { GameInfo } from 'common/types'
import type { VndbUserListEntryItem } from 'common/types/readingLog'
import type {
  ShorekeeperCatalogItem,
  ShorekeeperMetadataPayload
} from 'common/types/shorekeeper'
import { logWarning, LogPrefix } from 'backend/logger'
import { libraryStore as sideloadLibraryStore } from 'backend/storeManagers/sideload/electronStores'
import { getVndbUserLists } from 'backend/vndb/userLists'
import {
  fetchShorekeeperCatalog,
  fetchShorekeeperMetadata,
  getShorekeeperConfig,
  normalizeShorekeeperUrl,
  type ShorekeeperConnectionOverride
} from './client'

const VNDB_LABEL_PLAYING = 1
const VNDB_LABEL_FINISHED = 2
const VNDB_LABEL_STALLED = 3
const VNDB_LABEL_DROPPED = 4
const VNDB_LABEL_WISHLIST = 5

const DEFAULT_VNDB_LABEL_NAMES: Record<number, string> = {
  1: 'Playing',
  2: 'Finished',
  3: 'Stalled',
  4: 'Dropped',
  5: 'Wishlist',
  6: 'Blacklist'
}

const METADATA_CACHE_TTL_MS = 5 * 60 * 1000

export interface VndbShorekeeperCatalogSummary {
  id: string
  title: string
  sizeBytes: number
  isArchive: boolean
  engine?: string
}

export interface VndbShorekeeperAvailabilityItem {
  vndbId: string
  title: string
  labelIds: number[]
  labelNames: string[]
  catalogItem: VndbShorekeeperCatalogSummary
  installedLocally: boolean
  libraryAppName?: string
}

type VndbListEntryWithAltTitle = VndbUserListEntryItem & {
  alttitle?: string | null
  originalTitle?: string | null
}

interface CachedMetadataEntry {
  cacheKey: string
  fetchedAt: number
  payload: ShorekeeperMetadataPayload
}

let cachedMetadata: CachedMetadataEntry | null = null

export function clearVndbAvailabilityCache(): void {
  cachedMetadata = null
}

async function getCachedMetadata(
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperMetadataPayload> {
  const cfg = getShorekeeperConfig()
  const cacheKey = normalizeShorekeeperUrl(override?.url ?? cfg.url)
  if (
    cachedMetadata &&
    cachedMetadata.cacheKey === cacheKey &&
    Date.now() - cachedMetadata.fetchedAt < METADATA_CACHE_TTL_MS
  ) {
    return cachedMetadata.payload
  }
  const payload = await fetchShorekeeperMetadata(override)
  cachedMetadata = {
    cacheKey,
    fetchedAt: Date.now(),
    payload
  }
  return payload
}

export function normalizeTitleForCatalogMatch(title: string): string {
  return title
    .normalize('NFKC')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

function isGameInstalledLocally(game: GameInfo): boolean {
  if (game.shorekeeper?.mode) {
    return (
      game.shorekeeper.mode === 'cached' ||
      game.shorekeeper.mode === 'nas-direct'
    )
  }
  return Boolean(game.is_installed)
}

function getLabelSortRank(labelIds: number[]): number {
  if (labelIds.includes(VNDB_LABEL_PLAYING)) {
    return 0
  }
  if (labelIds.includes(VNDB_LABEL_STALLED)) {
    return 1
  }
  if (labelIds.includes(VNDB_LABEL_WISHLIST)) {
    return 2
  }
  return 3
}

function shouldExcludeByLabels(labelIds: number[]): boolean {
  const isFinishedOrDropped =
    labelIds.includes(VNDB_LABEL_FINISHED) ||
    labelIds.includes(VNDB_LABEL_DROPPED)
  if (!isFinishedOrDropped) {
    return false
  }
  return !labelIds.includes(VNDB_LABEL_WISHLIST)
}

function findUnambiguousTitleMatch(
  entry: VndbListEntryWithAltTitle,
  catalogByNormalizedTitle: Map<string, ShorekeeperCatalogItem[]>,
  catalogItemVndbId: Map<string, string>
): ShorekeeperCatalogItem | undefined {
  const candidateTitles = [entry.title, entry.alttitle, entry.originalTitle]
  const matched = new Map<string, ShorekeeperCatalogItem>()

  for (const rawTitle of candidateTitles) {
    if (!rawTitle) {
      continue
    }
    const normalized = normalizeTitleForCatalogMatch(rawTitle)
    if (!normalized) {
      continue
    }
    const items = catalogByNormalizedTitle.get(normalized)
    if (!items) {
      continue
    }
    for (const item of items) {
      matched.set(item.id, item)
    }
  }

  if (matched.size !== 1) {
    return undefined
  }

  const [onlyItem] = matched.values()
  const explicitVndbId = catalogItemVndbId.get(onlyItem.id)
  if (explicitVndbId && explicitVndbId !== entry.id) {
    return undefined
  }

  return onlyItem
}

export async function getVndbListOnShorekeeper(
  override?: ShorekeeperConnectionOverride
): Promise<VndbShorekeeperAvailabilityItem[]> {
  try {
    const cfg = getShorekeeperConfig()
    if (!override && !cfg.enabled) {
      return []
    }

    const [userLists, catalog, metadata] = await Promise.all([
      getVndbUserLists(),
      fetchShorekeeperCatalog(override),
      getCachedMetadata(override)
    ])

    const entries = (userLists.entries ?? []) as VndbListEntryWithAltTitle[]
    const catalogItems = catalog?.items ?? []
    if (entries.length === 0 || catalogItems.length === 0) {
      return []
    }

    const vndbMatches = metadata?.vndbMatches ?? {}
    const localGames = sideloadLibraryStore.get('games', [])

    const localByShorekeeperId = new Map<string, GameInfo>()
    const localByAppName = new Map<string, GameInfo>()
    const localGamesByVndbId = new Map<string, GameInfo[]>()

    for (const game of localGames) {
      localByAppName.set(game.app_name, game)
      if (game.shorekeeper?.id) {
        localByShorekeeperId.set(game.shorekeeper.id, game)
      }
      const match =
        vndbMatches[`sideload:${game.app_name}`] ??
        (game.shorekeeper?.id
          ? vndbMatches[`sideload:${game.shorekeeper.id}`]
          : undefined)
      const vnId = getVndbTargetId(match)
      if (vnId) {
        const list = localGamesByVndbId.get(vnId) ?? []
        list.push(game)
        localGamesByVndbId.set(vnId, list)
      }
    }

    const catalogByVndbId = new Map<string, ShorekeeperCatalogItem>()
    const catalogItemVndbId = new Map<string, string>()
    const catalogByNormalizedTitle = new Map<string, ShorekeeperCatalogItem[]>()

    for (const item of catalogItems) {
      const linkedLocal = localByShorekeeperId.get(item.id)
      const match =
        vndbMatches[`sideload:${item.id}`] ??
        (linkedLocal
          ? vndbMatches[`sideload:${linkedLocal.app_name}`]
          : undefined)
      const vnId = getVndbTargetId(match)
      if (vnId) {
        catalogItemVndbId.set(item.id, vnId)
        const existing = catalogByVndbId.get(vnId)
        if (!existing || (existing.isArchive && !item.isArchive)) {
          catalogByVndbId.set(vnId, item)
        }
      }

      const normalizedTitle = normalizeTitleForCatalogMatch(item.title)
      if (normalizedTitle) {
        const list = catalogByNormalizedTitle.get(normalizedTitle) ?? []
        list.push(item)
        catalogByNormalizedTitle.set(normalizedTitle, list)
      }
    }

    const labelNameById = new Map<number, string>()
    for (const label of userLists.labels ?? []) {
      labelNameById.set(label.id, label.label)
    }

    const seenVndbIds = new Set<string>()
    const results: VndbShorekeeperAvailabilityItem[] = []

    for (const entry of entries) {
      if (!entry.id || seenVndbIds.has(entry.id)) {
        continue
      }
      const labelIds = entry.labelIds ?? []
      if (shouldExcludeByLabels(labelIds)) {
        continue
      }

      const catalogItem =
        catalogByVndbId.get(entry.id) ??
        findUnambiguousTitleMatch(
          entry,
          catalogByNormalizedTitle,
          catalogItemVndbId
        )
      if (!catalogItem) {
        continue
      }

      seenVndbIds.add(entry.id)

      const linkedGame =
        localByShorekeeperId.get(catalogItem.id) ??
        localByAppName.get(catalogItem.id)
      const matchingLocalGames = localGamesByVndbId.get(entry.id) ?? []
      const installedGame =
        linkedGame && isGameInstalledLocally(linkedGame)
          ? linkedGame
          : matchingLocalGames.find((g) => isGameInstalledLocally(g))

      const installedLocally = Boolean(installedGame)
      const libraryAppName = installedGame?.app_name ?? linkedGame?.app_name

      const labelNames = labelIds
        .map((id) => labelNameById.get(id) ?? DEFAULT_VNDB_LABEL_NAMES[id])
        .filter((name): name is string => Boolean(name))

      results.push({
        vndbId: entry.id,
        title: entry.title,
        labelIds,
        labelNames,
        catalogItem: {
          id: catalogItem.id,
          title: catalogItem.title,
          sizeBytes: catalogItem.sizeBytes,
          isArchive: catalogItem.isArchive,
          ...(catalogItem.engine ? { engine: catalogItem.engine } : {})
        },
        installedLocally,
        ...(libraryAppName ? { libraryAppName } : {})
      })
    }

    results.sort((a, b) => {
      if (a.installedLocally !== b.installedLocally) {
        return a.installedLocally ? 1 : -1
      }
      const rankDiff =
        getLabelSortRank(a.labelIds) - getLabelSortRank(b.labelIds)
      if (rankDiff !== 0) {
        return rankDiff
      }
      return a.title.localeCompare(b.title)
    })

    return results
  } catch (error) {
    logWarning(
      ['Failed to check VNDB list availability on Shorekeeper:', String(error)],
      LogPrefix.Backend
    )
    return []
  }
}
