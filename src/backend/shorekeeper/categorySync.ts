import Store from 'electron-store'
import type {
  ShorekeeperCategoryMembershipMap,
  ShorekeeperNamedListMembershipMap,
  ShorekeeperVndbLabelCategorySyncMode
} from 'common/types/shorekeeper'

export interface NamedGameListItem {
  appName: string
  title: string
}

export interface ShorekeeperCategorySyncSnapshot {
  categories: Record<string, string[]>
  order: string[]
  favourites?: NamedGameListItem[]
  hidden?: NamedGameListItem[]
  vndbLabelCategorySyncMode?: ShorekeeperVndbLabelCategorySyncMode
  vndbLabelCategorySyncModeUpdatedAt?: string
}

export interface AliasedGamePair {
  localAppName: string
  skId: string
}

export interface CategoryAliasMaps {
  localToCanonical: Map<string, string>
  canonicalToLocal: Map<string, string>
}

export interface CategoryDiffResult {
  categoryMembership: ShorekeeperCategoryMembershipMap
  categoryTombstones: Record<string, string>
  orderChanged: boolean
  categoriesOrderUpdatedAt?: string
}

interface CategorySyncStoreSchema {
  snapshot?: ShorekeeperCategorySyncSnapshot
}

export type CategorySyncStore = Store<CategorySyncStoreSchema>

const EPOCH_ISO = '1970-01-01T00:00:00.000Z'

let categorySyncStore: CategorySyncStore | null = null

function getCategorySyncStore(): CategorySyncStore {
  if (!categorySyncStore) {
    categorySyncStore = new Store<CategorySyncStoreSchema>({
      cwd: 'store',
      name: 'shorekeeper-category-sync',
      clearInvalidConfig: true
    })
  }
  return categorySyncStore
}

/** Overrides the backing store instance (useful in tests). */
export function setCategorySyncStore(store: CategorySyncStore | null): void {
  categorySyncStore = store
}

export function clearCategorySyncSnapshot(): void {
  getCategorySyncStore().delete('snapshot')
}

export function compareIsoTimestamps(a: string, b: string): number {
  const timeA = Date.parse(a)
  const timeB = Date.parse(b)
  if (!Number.isNaN(timeA) && !Number.isNaN(timeB)) {
    return timeA - timeB
  }
  return a < b ? -1 : a > b ? 1 : 0
}

export function isValidVndbLabelCategorySyncMode(
  value: unknown
): value is ShorekeeperVndbLabelCategorySyncMode {
  return value === 'ask' || value === 'automatic' || value === 'disabled'
}

function normalizeCategoriesRecord(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }
  const normalized: Record<string, string[]> = {}
  for (const [cat, games] of Object.entries(raw as Record<string, unknown>)) {
    if (!Array.isArray(games)) continue
    const deduped = new Set<string>()
    for (const gameKey of games) {
      if (typeof gameKey === 'string' && gameKey) {
        deduped.add(gameKey)
      }
    }
    normalized[cat] = [...deduped]
  }
  return normalized
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((val, idx) => val === b[idx])
}

function normalizeNamedList(raw: unknown): NamedGameListItem[] | undefined {
  if (!Array.isArray(raw)) {
    return undefined
  }
  const byApp = new Map<string, NamedGameListItem>()
  for (const item of raw) {
    if (
      item &&
      typeof item === 'object' &&
      typeof (item as { appName?: unknown }).appName === 'string' &&
      (item as { appName: string }).appName
    ) {
      const appName = (item as { appName: string }).appName
      const rawTitle = (item as { title?: unknown }).title
      byApp.set(appName, {
        appName,
        title: typeof rawTitle === 'string' && rawTitle ? rawTitle : appName
      })
    }
  }
  return [...byApp.values()]
}

export function getCategorySyncSnapshot(): ShorekeeperCategorySyncSnapshot | null {
  const raw = getCategorySyncStore().get('snapshot')
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const categories = normalizeCategoriesRecord(raw.categories)
  const order = Array.isArray(raw.order)
    ? raw.order.filter((c): c is string => typeof c === 'string')
    : []
  const favourites = normalizeNamedList(raw.favourites)
  const hidden = normalizeNamedList(raw.hidden)
  const mode = isValidVndbLabelCategorySyncMode(raw.vndbLabelCategorySyncMode)
    ? raw.vndbLabelCategorySyncMode
    : undefined
  const modeUpdatedAt =
    typeof raw.vndbLabelCategorySyncModeUpdatedAt === 'string' &&
    raw.vndbLabelCategorySyncModeUpdatedAt
      ? raw.vndbLabelCategorySyncModeUpdatedAt
      : undefined
  return {
    categories,
    order,
    ...(favourites !== undefined ? { favourites } : {}),
    ...(hidden !== undefined ? { hidden } : {}),
    ...(mode ? { vndbLabelCategorySyncMode: mode } : {}),
    ...(modeUpdatedAt
      ? { vndbLabelCategorySyncModeUpdatedAt: modeUpdatedAt }
      : {})
  }
}

export function saveCategorySyncSnapshot(
  snapshot: ShorekeeperCategorySyncSnapshot
): void {
  getCategorySyncStore().set('snapshot', snapshot)
}

export function buildCategoryAliasMaps(
  aliasedPairs: readonly AliasedGamePair[]
): CategoryAliasMaps {
  const localToCanonical = new Map<string, string>()
  const canonicalToLocal = new Map<string, string>()
  for (const { localAppName, skId } of aliasedPairs) {
    const localKey = `${localAppName}_sideload`
    const canonicalKey = `${skId}_sideload`
    localToCanonical.set(localKey, canonicalKey)
    canonicalToLocal.set(canonicalKey, localKey)
  }
  return { localToCanonical, canonicalToLocal }
}

export function mapCategoriesKeys(
  categories: Record<string, string[]>,
  keyMap: ReadonlyMap<string, string>
): Record<string, string[]> {
  const mapped: Record<string, string[]> = {}
  for (const [cat, games] of Object.entries(categories)) {
    if (!Array.isArray(games)) continue
    const deduped = new Set<string>()
    for (const gameKey of games) {
      if (typeof gameKey !== 'string' || !gameKey) continue
      deduped.add(keyMap.get(gameKey) ?? gameKey)
    }
    mapped[cat] = [...deduped]
  }
  return mapped
}

export function diffCategoriesAgainstSnapshot(params: {
  localCategories: Record<string, string[]>
  localOrder: string[]
  snapshot: ShorekeeperCategorySyncSnapshot | null
  now: string
  device: string
}): CategoryDiffResult {
  const { localCategories, localOrder, snapshot, device } = params
  // A device's first sync has no snapshot, so it cannot tell its stale
  // memberships from real changes. Stamp them as the oldest possible change:
  // they fill gaps on the server but never override changes other devices
  // already recorded (e.g. a label-sync move made before this device updated).
  const now = snapshot === null ? EPOCH_ISO : params.now
  const prevCategories = snapshot?.categories ?? {}
  const prevOrder = snapshot?.order ?? []
  const categoryMembership: ShorekeeperCategoryMembershipMap = {}
  const categoryTombstones: Record<string, string> = {}

  for (const [cat, games] of Object.entries(localCategories)) {
    const currSet = new Set(games)
    const existedBefore = Object.prototype.hasOwnProperty.call(
      prevCategories,
      cat
    )
    const prevSet = new Set(prevCategories[cat] ?? [])

    for (const gameKey of currSet) {
      if (!prevSet.has(gameKey)) {
        ;(categoryMembership[cat] ??= {})[gameKey] = {
          member: true,
          updatedAt: now,
          device
        }
      }
    }

    if (snapshot !== null && existedBefore) {
      for (const gameKey of prevSet) {
        if (!currSet.has(gameKey)) {
          ;(categoryMembership[cat] ??= {})[gameKey] = {
            member: false,
            updatedAt: now,
            device
          }
        }
      }
    }

    if (!existedBefore && currSet.size === 0) {
      categoryMembership[cat] = {}
    }
  }

  if (snapshot !== null) {
    for (const cat of Object.keys(prevCategories)) {
      if (!Object.prototype.hasOwnProperty.call(localCategories, cat)) {
        categoryTombstones[cat] = now
      }
    }
  }

  const orderChanged =
    snapshot !== null
      ? !arraysEqual(localOrder, prevOrder)
      : localOrder.length > 0

  return {
    categoryMembership,
    categoryTombstones,
    orderChanged,
    ...(orderChanged ? { categoriesOrderUpdatedAt: now } : {})
  }
}

export function computeOutgoingVndbLabelSyncMode(params: {
  localMode: unknown
  snapshot: ShorekeeperCategorySyncSnapshot | null
  now: string
}): {
  vndbLabelCategorySyncMode?: ShorekeeperVndbLabelCategorySyncMode
  vndbLabelCategorySyncModeUpdatedAt?: string
} {
  const { localMode, snapshot, now } = params
  if (!isValidVndbLabelCategorySyncMode(localMode)) {
    return {}
  }

  if (snapshot?.vndbLabelCategorySyncMode !== undefined) {
    if (localMode !== snapshot.vndbLabelCategorySyncMode) {
      return {
        vndbLabelCategorySyncMode: localMode,
        vndbLabelCategorySyncModeUpdatedAt: now
      }
    }
    return {
      vndbLabelCategorySyncMode: localMode,
      vndbLabelCategorySyncModeUpdatedAt:
        snapshot.vndbLabelCategorySyncModeUpdatedAt ?? EPOCH_ISO
    }
  }

  return {
    vndbLabelCategorySyncMode: localMode,
    vndbLabelCategorySyncModeUpdatedAt: localMode === 'ask' ? EPOCH_ISO : now
  }
}

export function mapNamedListAppNames(
  list: readonly NamedGameListItem[],
  aliasedPairs: readonly AliasedGamePair[],
  direction: 'localToCanonical' | 'canonicalToLocal'
): NamedGameListItem[] {
  const appMap = new Map<string, string>()
  for (const { localAppName, skId } of aliasedPairs) {
    if (direction === 'localToCanonical') {
      appMap.set(localAppName, skId)
    } else {
      appMap.set(skId, localAppName)
    }
  }
  const byApp = new Map<string, NamedGameListItem>()
  for (const item of list) {
    if (!item?.appName) continue
    const mappedApp = appMap.get(item.appName) ?? item.appName
    byApp.set(mappedApp, {
      appName: mappedApp,
      title: item.title || mappedApp
    })
  }
  return [...byApp.values()]
}

export function diffNamedListAgainstSnapshot(params: {
  localList: readonly NamedGameListItem[]
  prevList: readonly NamedGameListItem[] | undefined
  now: string
  device: string
}): ShorekeeperNamedListMembershipMap {
  const { localList, prevList, device } = params
  const now = prevList === undefined ? EPOCH_ISO : params.now
  const prevByApp = new Map<string, NamedGameListItem>()
  for (const item of prevList ?? []) {
    if (item?.appName) prevByApp.set(item.appName, item)
  }
  const currByApp = new Map<string, NamedGameListItem>()
  for (const item of localList) {
    if (item?.appName) currByApp.set(item.appName, item)
  }

  const membership: ShorekeeperNamedListMembershipMap = {}
  for (const [appName, item] of currByApp) {
    if (!prevByApp.has(appName)) {
      membership[appName] = {
        member: true,
        title: item.title || appName,
        updatedAt: now,
        device
      }
    }
  }
  if (prevList !== undefined) {
    for (const [appName, item] of prevByApp) {
      if (!currByApp.has(appName)) {
        membership[appName] = {
          member: false,
          title: item.title || appName,
          updatedAt: now,
          device
        }
      }
    }
  }
  return membership
}

export function resolveIncomingVndbLabelSyncMode(params: {
  localMode: unknown
  localUpdatedAt?: string
  remoteMode: unknown
  remoteUpdatedAt?: string
}): {
  shouldApply: boolean
  nextMode?: ShorekeeperVndbLabelCategorySyncMode
  nextUpdatedAt?: string
} {
  const { localMode, localUpdatedAt, remoteMode, remoteUpdatedAt } = params
  const validLocal = isValidVndbLabelCategorySyncMode(localMode)
    ? localMode
    : undefined
  const validRemote = isValidVndbLabelCategorySyncMode(remoteMode)
    ? remoteMode
    : undefined

  if (!validRemote) {
    return {
      shouldApply: false,
      ...(validLocal ? { nextMode: validLocal } : {}),
      ...(localUpdatedAt ? { nextUpdatedAt: localUpdatedAt } : {})
    }
  }

  const remoteIsNewer = Boolean(
    remoteUpdatedAt &&
    (!localUpdatedAt ||
      compareIsoTimestamps(remoteUpdatedAt, localUpdatedAt) > 0)
  )

  if (remoteIsNewer) {
    return {
      shouldApply: validRemote !== validLocal,
      nextMode: validRemote,
      nextUpdatedAt: remoteUpdatedAt
    }
  }

  return {
    shouldApply: false,
    nextMode: validLocal ?? validRemote,
    nextUpdatedAt: localUpdatedAt ?? remoteUpdatedAt
  }
}
