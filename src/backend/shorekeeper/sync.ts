import dotProp from 'dot-prop'
import { existsSync } from 'graceful-fs'
import { access, readdir, readFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import sanitizeFilename from 'sanitize-filename'
import type { GameInfo, Runner } from 'common/types'
import type {
  ShorekeeperCatalogItem,
  ShorekeeperCustomCategoriesChangedPayload,
  ShorekeeperGameMode,
  ShorekeeperGameStatus,
  ShorekeeperLibraryListsChangedPayload,
  ShorekeeperMetadataPayload,
  ShorekeeperSyncResult
} from 'common/types/shorekeeper'
import { GlobalConfig } from 'backend/config'
import { configStore, tsStore } from 'backend/constants/key_value_stores'
import { getAllGameOverrides, setGameOverrides } from 'backend/game_overrides'
import { getGameOperation, isGameRunning } from 'backend/gameRuntime'
import { sendFrontendMessage } from 'backend/ipc'
import { logError, logInfo, LogPrefix } from 'backend/logger'
import {
  getReadingSessions,
  importMergedReadingSessions
} from 'backend/reading_log'
import { listScreenshots, saveScreenshotBuffer } from 'backend/screenshots'
import { libraryStore as sideloadLibraryStore } from 'backend/storeManagers/sideload/electronStores'
import { getAllStoredMatches } from 'backend/vndb/matches'
import { vndbMatchesStore } from 'backend/vndb/electronStore'
import {
  type AliasedGamePair,
  buildCategoryAliasMaps,
  computeOutgoingVndbLabelSyncMode,
  diffCategoriesAgainstSnapshot,
  diffNamedListAgainstSnapshot,
  getCategorySyncSnapshot,
  mapCategoriesKeys,
  mapNamedListAppNames,
  resolveIncomingVndbLabelSyncMode,
  saveCategorySyncSnapshot
} from './categorySync'
import {
  fetchShorekeeperCatalog,
  fetchShorekeeperMetadata,
  getShorekeeperConfig,
  getShorekeeperDeviceName,
  hasStoredShorekeeperToken,
  normalizeShorekeeperUrl,
  postShorekeeperMetadata,
  shorekeeperFetch,
  type ShorekeeperConnectionOverride
} from './client'
import { isUploadingFolder } from './transfers'
import { watcherHandlesArchives } from './watchedShare'
import { getRecordedSaveSyncStatus } from './saves'

const sendCustomCategoriesChangedMessage = sendFrontendMessage as unknown as (
  channel: 'customCategoriesChanged',
  payload: ShorekeeperCustomCategoriesChangedPayload
) => boolean

const sendLibraryListsChangedMessage = sendFrontendMessage as unknown as (
  channel: 'libraryListsChanged',
  payload: ShorekeeperLibraryListsChangedPayload
) => boolean

const METADATA_CACHE_TTL_MS = 5 * 60 * 1000
const DEFAULT_METADATA_SYNC_DEBOUNCE_MS = 800
const DEFAULT_SCREENSHOTS_SYNC_DEBOUNCE_MS = 1500

interface CachedMetadataEntry {
  cacheKey: string
  fetchedAt: number
  payload: ShorekeeperMetadataPayload
}

let cachedMetadata: CachedMetadataEntry | null = null
let pendingMetadataFetch: {
  cacheKey: string
  promise: Promise<ShorekeeperMetadataPayload>
} | null = null
let lastAppliedLiveMetadataUpdatedAt: string | null = null
let metadataSyncQueue: Promise<unknown> = Promise.resolve()
let metadataSyncInFlight: Promise<boolean> | null = null
let metadataSyncTimer: ReturnType<typeof setTimeout> | null = null
let metadataSyncPending = false
let screenshotsSyncTimer: ReturnType<typeof setTimeout> | null = null

function isShorekeeperConfigured(): boolean {
  const cfg = getShorekeeperConfig()
  return Boolean(cfg.enabled && cfg.url && hasStoredShorekeeperToken())
}

function queueMetadataSync<T>(work: () => Promise<T>): Promise<T> {
  const result = metadataSyncQueue.then(work, work)
  metadataSyncQueue = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

function runScheduledMetadataSync(): Promise<boolean> {
  metadataSyncPending = false
  const run = syncShorekeeperMetadata().catch((error) => {
    logError(
      ['Background Shorekeeper metadata sync failed:', String(error)],
      LogPrefix.Backend
    )
    return false
  })
  metadataSyncInFlight = run
  void run.finally(() => {
    if (metadataSyncInFlight === run) {
      metadataSyncInFlight = null
    }
  })
  return run
}

/**
 * Schedules a debounced two-way Shorekeeper metadata sync after local edits
 * (categories, favourites, hidden games, overrides, VNDB matches, etc.).
 * Safe to call repeatedly; bursts coalesce into a single POST /api/metadata.
 */
export function scheduleShorekeeperMetadataSync(
  delayMs = DEFAULT_METADATA_SYNC_DEBOUNCE_MS
): void {
  if (!isShorekeeperConfigured()) {
    return
  }
  metadataSyncPending = true
  if (metadataSyncTimer) {
    clearTimeout(metadataSyncTimer)
  }
  metadataSyncTimer = setTimeout(() => {
    metadataSyncTimer = null
    void runScheduledMetadataSync()
  }, delayMs)
  metadataSyncTimer.unref?.()
}

/**
 * Flushes any pending or in-flight background metadata sync before app exit,
 * capped so an unreachable Shorekeeper server never blocks quitting.
 */
export async function flushPendingShorekeeperMetadataSync(
  timeoutMs = 2500
): Promise<void> {
  if (!metadataSyncPending && !metadataSyncInFlight) {
    return
  }
  if (metadataSyncTimer) {
    clearTimeout(metadataSyncTimer)
    metadataSyncTimer = null
  }
  const work = metadataSyncPending
    ? runScheduledMetadataSync()
    : (metadataSyncInFlight ?? Promise.resolve(true))
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      work,
      new Promise<void>((resolve) => {
        timeoutId = setTimeout(resolve, timeoutMs)
        timeoutId.unref?.()
      })
    ])
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId)
    }
  }
}

export function scheduleShorekeeperScreenshotsSync(
  delayMs = DEFAULT_SCREENSHOTS_SYNC_DEBOUNCE_MS
): void {
  if (!isShorekeeperConfigured() || !getShorekeeperConfig().syncScreenshots) {
    return
  }
  if (screenshotsSyncTimer) {
    clearTimeout(screenshotsSyncTimer)
  }
  screenshotsSyncTimer = setTimeout(() => {
    screenshotsSyncTimer = null
    void syncShorekeeperScreenshots().catch((error) => {
      logError(
        ['Background Shorekeeper screenshot sync failed:', String(error)],
        LogPrefix.Backend
      )
    })
  }, delayMs)
  screenshotsSyncTimer.unref?.()
}

function getMetadataCacheKey(override?: ShorekeeperConnectionOverride): string {
  const cfg = getShorekeeperConfig()
  return normalizeShorekeeperUrl(override?.url ?? cfg.url)
}

function compareTimestamps(a: string, b: string): number {
  const timeA = Date.parse(a)
  const timeB = Date.parse(b)
  if (!Number.isNaN(timeA) && !Number.isNaN(timeB)) {
    return timeA - timeB
  }
  return a < b ? -1 : a > b ? 1 : 0
}

export function clearShorekeeperMetadataCache(): void {
  cachedMetadata = null
  pendingMetadataFetch = null
  lastAppliedLiveMetadataUpdatedAt = null
  if (metadataSyncTimer) {
    clearTimeout(metadataSyncTimer)
    metadataSyncTimer = null
  }
  metadataSyncPending = false
  if (screenshotsSyncTimer) {
    clearTimeout(screenshotsSyncTimer)
    screenshotsSyncTimer = null
  }
}

export async function getCachedShorekeeperMetadata(
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperMetadataPayload | null> {
  const cfg = getShorekeeperConfig()
  const cacheKey = getMetadataCacheKey(override)
  if (!override && !cfg.enabled) {
    return null
  }
  if (!cacheKey) {
    return null
  }
  if (
    cachedMetadata &&
    cachedMetadata.cacheKey === cacheKey &&
    Date.now() - cachedMetadata.fetchedAt < METADATA_CACHE_TTL_MS
  ) {
    return cachedMetadata.payload
  }
  if (pendingMetadataFetch && pendingMetadataFetch.cacheKey === cacheKey) {
    return pendingMetadataFetch.promise
  }
  const promise = fetchShorekeeperMetadata(override)
    .then((payload) => {
      cachedMetadata = {
        cacheKey,
        fetchedAt: Date.now(),
        payload
      }
      return payload
    })
    .finally(() => {
      if (pendingMetadataFetch?.promise === promise) {
        pendingMetadataFetch = null
      }
    })
  pendingMetadataFetch = { cacheKey, promise }
  try {
    return await promise
  } catch {
    return cachedMetadata?.cacheKey === cacheKey ? cachedMetadata.payload : null
  }
}

export async function getShorekeeperGameStatus(
  appName: string,
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperGameStatus> {
  const [metadata, saveStatus] = await Promise.all([
    getCachedShorekeeperMetadata(override),
    getRecordedSaveSyncStatus(appName)
  ])

  const games = sideloadLibraryStore.get('games', [])
  const game = games.find(
    (g) => g.app_name === appName || g.shorekeeper?.id === appName
  )
  const skId = game?.shorekeeper?.id
  const playtimeMap = metadata?.playtime ?? {}

  const candidates = [
    skId ? playtimeMap[skId] : undefined,
    playtimeMap[appName]
  ].filter((pt): pt is NonNullable<typeof pt> => Boolean(pt))

  let chosen: (typeof candidates)[number] | undefined
  for (const pt of candidates) {
    if (!chosen) {
      chosen = pt
      continue
    }
    if (
      (pt.lastPlayed &&
        (!chosen.lastPlayed ||
          compareTimestamps(pt.lastPlayed, chosen.lastPlayed) > 0)) ||
      (pt.lastPlayed === chosen.lastPlayed &&
        pt.lastPlayedDevice &&
        !chosen.lastPlayedDevice)
    ) {
      chosen = pt
    }
  }

  const localLastPlayed =
    tsStore.get(`${appName}.lastPlayed`, '') ||
    tsStore.raw_store?.[appName]?.lastPlayed
  const lastPlayedAt =
    chosen?.lastPlayed ||
    (typeof localLastPlayed === 'string' && localLastPlayed
      ? localLastPlayed
      : undefined)
  const lastPlayedDevice = chosen?.lastPlayedDevice || undefined
  const thisDevice = getShorekeeperDeviceName(override)
  const isThisDevice = Boolean(
    lastPlayedDevice && lastPlayedDevice === thisDevice
  )

  return {
    ...(lastPlayedAt ? { lastPlayedAt } : {}),
    ...(lastPlayedDevice ? { lastPlayedDevice } : {}),
    isThisDevice,
    ...(saveStatus.savesSyncedAt
      ? { savesSyncedAt: saveStatus.savesSyncedAt }
      : {}),
    savesInSync: saveStatus.savesInSync
  }
}

function toLocalPath(baseDir: string, relativePosixPath: string): string {
  const parts = relativePosixPath.split('/').filter(Boolean)
  return join(baseDir, ...parts)
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path)
    return true
  } catch {
    return false
  }
}

// Keep slow SMB lookups off the Electron main thread, without queuing
// hundreds of calls against a sleeping or disconnected share.
async function probePaths<T>(items: T[], visit: (item: T) => Promise<void>) {
  const remaining = items.values()
  async function worker() {
    for (const item of remaining) await visit(item)
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker))
}

export function sanitizeArchiveDestinationName(
  title: string,
  fallbackId: string
): string {
  for (const candidate of [title, fallbackId, 'shorekeeper-game']) {
    const sanitized = sanitizeFilename(candidate.trim()).trim()
    if (
      sanitized &&
      sanitized !== '.' &&
      sanitized !== '..' &&
      basename(sanitized) === sanitized &&
      sanitizeFilename(sanitized) === sanitized
    ) {
      return sanitized
    }
  }
  throw new Error('Cannot determine a safe destination folder name for archive')
}

export async function resolveShorekeeperGamePaths(
  item: ShorekeeperCatalogItem,
  options: { localCacheDir: string; smbMountPath: string },
  previous?: GameInfo
): Promise<{
  mode: ShorekeeperGameMode
  isInstalled: boolean
  folderPath?: string
  executablePath?: string
}> {
  if (options.localCacheDir) {
    const cachedDir = toLocalPath(
      options.localCacheDir,
      item.isArchive
        ? sanitizeArchiveDestinationName(item.title, item.id)
        : item.relativePath
    )
    if (await pathExists(cachedDir)) {
      const exePath = item.executableRelPath
        ? toLocalPath(cachedDir, item.executableRelPath)
        : undefined
      return {
        mode: 'cached',
        isInstalled: true,
        folderPath: cachedDir,
        executablePath:
          exePath && (await pathExists(exePath)) ? exePath : undefined
      }
    }
  }

  if (options.smbMountPath && !item.isArchive) {
    const mountedDir = toLocalPath(options.smbMountPath, item.relativePath)
    const exePath = item.executableRelPath
      ? toLocalPath(mountedDir, item.executableRelPath)
      : undefined
    // Live updates already checked the mount listing and the server's
    // executable path. Only reuse an exact, previously verified match.
    const confirmed =
      previous?.is_installed &&
      previous.shorekeeper?.mode === 'nas-direct' &&
      previous.install.install_path === mountedDir &&
      exePath &&
      previous.install.executable === exePath
    if (confirmed || (await pathExists(mountedDir))) {
      return {
        mode: 'nas-direct',
        isInstalled: true,
        folderPath: mountedDir,
        executablePath:
          exePath && (confirmed || (await pathExists(exePath)))
            ? exePath
            : undefined
      }
    }
  }

  return {
    mode: 'remote',
    isInstalled: false
  }
}

// Other transfers and library edits may complete while files are in flight.
export function updateTransferredGame(
  appName: string,
  update: (game: GameInfo) => GameInfo
) {
  const games = [...sideloadLibraryStore.get('games', [])]
  const index = games.findIndex((game) => game.app_name === appName)
  if (index < 0) throw new Error('Game removed during transfer')
  games[index] = update(games[index])
  sideloadLibraryStore.set('games', games)
  sendFrontendMessage('refreshLibrary', 'sideload')
}

function getAliasedPairs() {
  const localGames = sideloadLibraryStore.get('games', [])
  return localGames
    .filter(
      (
        g
      ): g is GameInfo & {
        shorekeeper: NonNullable<GameInfo['shorekeeper']>
      } => Boolean(g.shorekeeper?.id && g.shorekeeper.id !== g.app_name)
    )
    .map((g) => ({ localAppName: g.app_name, skId: g.shorekeeper.id }))
}

// A live read must never turn pending local edits into deletions on the next
// full sync. Leave reconciliation to the existing two-way merge in that case.
function applyLiveCategories({
  customCategories,
  customCategoriesOrder
}: Partial<ShorekeeperCustomCategoriesChangedPayload>) {
  if (!customCategories || !Array.isArray(customCategoriesOrder)) return
  const snapshot = getCategorySyncSnapshot()
  if (!snapshot) return
  const { localToCanonical, canonicalToLocal } =
    buildCategoryAliasMaps(getAliasedPairs())
  const local = configStore.get('games.customCategories', {})
  const order = configStore.get('games.customCategoriesOrder', [])
  const pending = diffCategoriesAgainstSnapshot({
    localCategories: mapCategoriesKeys(local, localToCanonical),
    localOrder: order,
    snapshot,
    now: new Date().toISOString(),
    device: getShorekeeperDeviceName()
  })
  if (
    pending.orderChanged ||
    Object.keys(pending.categoryMembership).length ||
    Object.keys(pending.categoryTombstones).length
  )
    return
  const mapped = mapCategoriesKeys(customCategories, canonicalToLocal)
  if (
    JSON.stringify([mapped, customCategoriesOrder]) ===
    JSON.stringify([local, order])
  )
    return
  configStore.set('games.customCategories', mapped)
  configStore.set('games.customCategoriesOrder', customCategoriesOrder)
  saveCategorySyncSnapshot({
    ...snapshot,
    categories: mapCategoriesKeys(mapped, localToCanonical),
    order: customCategoriesOrder
  })
  sendCustomCategoriesChangedMessage('customCategoriesChanged', {
    customCategories: mapped,
    customCategoriesOrder
  })
}

// Read-only live metadata pull triggered by SSE when another client updated
// metadata.json. Never POSTs back, so clients cannot ping-pong.
async function pullAndApplyLiveMetadata(
  remoteUpdatedAt: string,
  current: () => boolean
): Promise<void> {
  if (
    !remoteUpdatedAt ||
    remoteUpdatedAt === lastAppliedLiveMetadataUpdatedAt ||
    remoteUpdatedAt === cachedMetadata?.payload.updatedAt
  ) {
    return
  }
  let remote: ShorekeeperMetadataPayload
  try {
    remote = await fetchShorekeeperMetadata()
  } catch {
    return
  }
  if (!current()) return

  const cacheKey = getMetadataCacheKey()
  cachedMetadata = {
    cacheKey,
    fetchedAt: Date.now(),
    payload: remote
  }
  lastAppliedLiveMetadataUpdatedAt = remote.updatedAt ?? remoteUpdatedAt

  const aliasedPairs = getAliasedPairs()

  if (remote.vndbMatches) {
    const localMatches = getAllStoredMatches()
    const nextMatches = { ...localMatches }
    let matchesChanged = false

    for (const [key, remoteMatch] of Object.entries(remote.vndbMatches)) {
      const localMatch = nextMatches[key]
      if (
        !localMatch ||
        (remoteMatch.syncedAt ?? '') > (localMatch.syncedAt ?? '')
      ) {
        if (JSON.stringify(localMatch) !== JSON.stringify(remoteMatch)) {
          nextMatches[key] = remoteMatch
          matchesChanged = true
        }
      }
    }
    for (const { localAppName, skId } of aliasedPairs) {
      const skMatch = nextMatches[`sideload:${skId}`]
      const localMatch = nextMatches[`sideload:${localAppName}`]
      if (
        skMatch &&
        (!localMatch || (skMatch.syncedAt ?? '') > (localMatch.syncedAt ?? ''))
      ) {
        if (JSON.stringify(localMatch) !== JSON.stringify(skMatch)) {
          nextMatches[`sideload:${localAppName}`] = skMatch
          matchesChanged = true
        }
      }
    }
    if (matchesChanged) {
      vndbMatchesStore.set('matches', nextMatches)
      sendFrontendMessage('vndbMatchesChanged', nextMatches)
      backfillCoversFromMatches(nextMatches)
    }
  }

  if (remote.gameOverrides) {
    const localOverrides = getAllGameOverrides()
    let overridesChanged = false
    for (const [appName, remoteOverride] of Object.entries(
      remote.gameOverrides
    )) {
      if (
        JSON.stringify(localOverrides[appName]) !==
        JSON.stringify(remoteOverride)
      ) {
        setGameOverrides(appName, remoteOverride)
        overridesChanged = true
      }
    }
    for (const { localAppName, skId } of aliasedPairs) {
      const skOverride = remote.gameOverrides[skId]
      if (
        skOverride &&
        JSON.stringify(localOverrides[localAppName]) !==
          JSON.stringify(skOverride)
      ) {
        setGameOverrides(localAppName, skOverride)
        overridesChanged = true
      }
    }
    if (overridesChanged) {
      sendFrontendMessage('metadataChanged', getAllGameOverrides())
    }
  }

  if (Array.isArray(remote.readingSessions)) {
    importMergedReadingSessions(remote.readingSessions)
  }

  const snapshot = getCategorySyncSnapshot()
  if (snapshot) {
    let snapshotChanged = false
    let nextSnapshot = { ...snapshot }
    const now = new Date().toISOString()
    const device = getShorekeeperDeviceName()
    const listsPayload: ShorekeeperLibraryListsChangedPayload = {}

    if (Array.isArray(remote.favourites)) {
      const localFavs = configStore.get('games.favourites', [])
      const canonicalLocalFavs = mapNamedListAppNames(
        localFavs,
        aliasedPairs,
        'localToCanonical'
      )
      const pendingFavs = diffNamedListAgainstSnapshot({
        localList: canonicalLocalFavs,
        prevList: snapshot.favourites,
        now,
        device
      })
      if (Object.keys(pendingFavs).length === 0) {
        const mappedFavs = mapNamedListAppNames(
          remote.favourites,
          aliasedPairs,
          'canonicalToLocal'
        )
        if (JSON.stringify(mappedFavs) !== JSON.stringify(localFavs)) {
          configStore.set('games.favourites', mappedFavs)
          listsPayload.favourites = mappedFavs
        }
        nextSnapshot = {
          ...nextSnapshot,
          favourites: mapNamedListAppNames(
            mappedFavs,
            aliasedPairs,
            'localToCanonical'
          )
        }
        snapshotChanged = true
      }
    }

    if (Array.isArray(remote.hidden)) {
      const localHidden = configStore.get('games.hidden', [])
      const canonicalLocalHidden = mapNamedListAppNames(
        localHidden,
        aliasedPairs,
        'localToCanonical'
      )
      const pendingHidden = diffNamedListAgainstSnapshot({
        localList: canonicalLocalHidden,
        prevList: snapshot.hidden,
        now,
        device
      })
      if (Object.keys(pendingHidden).length === 0) {
        const mappedHidden = mapNamedListAppNames(
          remote.hidden,
          aliasedPairs,
          'canonicalToLocal'
        )
        if (JSON.stringify(mappedHidden) !== JSON.stringify(localHidden)) {
          configStore.set('games.hidden', mappedHidden)
          listsPayload.hidden = mappedHidden
        }
        nextSnapshot = {
          ...nextSnapshot,
          hidden: mapNamedListAppNames(
            mappedHidden,
            aliasedPairs,
            'localToCanonical'
          )
        }
        snapshotChanged = true
      }
    }

    const localSyncMode =
      GlobalConfig.get().getSettings().vndbLabelCategorySyncMode
    const outgoingSyncMode = computeOutgoingVndbLabelSyncMode({
      localMode: localSyncMode,
      snapshot,
      now
    })
    const resolvedSyncMode = resolveIncomingVndbLabelSyncMode({
      localMode: localSyncMode,
      localUpdatedAt: outgoingSyncMode.vndbLabelCategorySyncModeUpdatedAt,
      remoteMode: remote.vndbLabelCategorySyncMode,
      remoteUpdatedAt: remote.vndbLabelCategorySyncModeUpdatedAt
    })
    if (resolvedSyncMode.shouldApply && resolvedSyncMode.nextMode) {
      GlobalConfig.get().setSetting(
        'vndbLabelCategorySyncMode',
        resolvedSyncMode.nextMode
      )
      nextSnapshot = {
        ...nextSnapshot,
        vndbLabelCategorySyncMode: resolvedSyncMode.nextMode,
        ...(resolvedSyncMode.nextUpdatedAt
          ? {
              vndbLabelCategorySyncModeUpdatedAt: resolvedSyncMode.nextUpdatedAt
            }
          : {})
      }
      snapshotChanged = true
    }

    if (snapshotChanged) {
      saveCategorySyncSnapshot(nextSnapshot)
    }
    if (listsPayload.favourites || listsPayload.hidden) {
      sendLibraryListsChangedMessage('libraryListsChanged', listsPayload)
    }
  }
}

// Serialize manual syncs, uploads and notifications. An event arriving
// during path discovery must run afterwards, never overwrite a newer result.
let catalogQueue = Promise.resolve()
function queueCatalog<T>(work: () => Promise<T>) {
  const result = catalogQueue.then(work)
  catalogQueue = result.then(
    () => undefined,
    () => undefined
  )
  return result
}

let liveCatalog: { key: string; etag: string } | undefined

function liveCatalogKey() {
  const cfg = getShorekeeperConfig()
  if (!cfg.enabled || !cfg.url || !hasStoredShorekeeperToken()) return
  return JSON.stringify([
    cfg.url,
    cfg.smbMountPath,
    cfg.localCacheDir,
    watcherHandlesArchives(GlobalConfig.get().getSettings())
  ])
}

/** Resolves true when the server had something new. */
export function refreshLiveCatalog(signal: AbortSignal) {
  return queueCatalog(() => readLiveCatalog(signal))
}

async function readLiveCatalog(signal: AbortSignal): Promise<boolean> {
  signal.throwIfAborted()
  const key = liveCatalogKey()
  if (!key) {
    liveCatalog = undefined
    return false
  }
  const etag = liveCatalog?.key === key ? liveCatalog.etag : undefined
  const response = await shorekeeperFetch('/api/catalog?live=1', {
    signal,
    headers: etag ? { 'If-None-Match': etag } : {}
  })
  if (response.status === 304) return false
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Shorekeeper HTTP ${response.status}`)
  }
  const catalog =
    (await response.json()) as Partial<ShorekeeperCustomCategoriesChangedPayload> & {
      items: ShorekeeperCatalogItem[]
      metadataUpdatedAt?: string | null
    }
  const { items } = catalog
  if (!Array.isArray(items)) throw new Error('Invalid Shorekeeper catalog')
  const current = () => {
    signal.throwIfAborted()
    return key === liveCatalogKey()
  }
  if (!current()) return false
  await applyCatalog(items, current, true)
  if (!current()) return false
  applyLiveCategories(catalog)
  if (catalog.metadataUpdatedAt) {
    await pullAndApplyLiveMetadata(catalog.metadataUpdatedAt, current)
    if (!current()) return false
  }
  const next = response.headers.get('etag')
  liveCatalog = next ? { key, etag: next } : undefined
  return true
}

export function syncShorekeeperCatalog(
  override?: ShorekeeperConnectionOverride
): Promise<{ added: number; updated: number }> {
  return queueCatalog(async () => {
    liveCatalog = undefined
    const catalog = await fetchShorekeeperCatalog(override)
    return applyCatalog(catalog.items, () => true)
  })
}

// An upload on an older client could add the generated card before the
// original sideload was linked. Keep the original ID and its local settings.
function repairDuplicateCards(
  games: GameInfo[],
  items: ShorekeeperCatalogItem[],
  installChanged: (game: GameInfo) => boolean
) {
  const byId = new Map<string, GameInfo[]>()
  for (const game of games) {
    const id = game.shorekeeper?.id
    if (!id || game.runner !== 'sideload') continue
    const group = byId.get(id)
    if (group) group.push(game)
    else byId.set(id, [game])
  }

  const duplicates = new Set<GameInfo>()
  const repaired: AliasedGamePair[] = []
  for (const item of items) {
    const group = byId.get(item.id)
    if (item.isArchive || group?.length !== 2) continue
    const generated = group.find((g) => g.app_name === item.id)
    const original = group.find((g) => g.app_name !== item.id)
    if (
      !generated ||
      !original ||
      generated.shorekeeper?.mode === 'cached' ||
      group.some(
        (g) =>
          g.shorekeeper?.isArchive ||
          g.shorekeeper?.relativePath !== item.relativePath ||
          installChanged(g)
      ) ||
      getGameOperation(original.app_name, item.id) ||
      isGameRunning(original.app_name, item.id)
    )
      continue
    duplicates.add(generated)
    repaired.push({ localAppName: original.app_name, skId: item.id })
  }

  if (repaired.length) {
    const { canonicalToLocal } = buildCategoryAliasMaps(repaired)
    const categories = configStore.get('games.customCategories', {})
    const mapped = mapCategoriesKeys(categories, canonicalToLocal)
    if (JSON.stringify(categories) !== JSON.stringify(mapped)) {
      configStore.set('games.customCategories', mapped)
      sendCustomCategoriesChangedMessage('customCategoriesChanged', {
        customCategories: mapped,
        customCategoriesOrder: configStore.get(
          'games.customCategoriesOrder',
          []
        )
      })
    }
    const lists: ShorekeeperLibraryListsChangedPayload = {}
    for (const key of ['favourites', 'hidden'] as const) {
      const list = configStore.get(`games.${key}`, [])
      const next = mapNamedListAppNames(list, repaired, 'canonicalToLocal')
      if (JSON.stringify(list) !== JSON.stringify(next)) {
        configStore.set(`games.${key}`, next)
        lists[key] = next
      }
    }
    if (lists.favourites || lists.hidden)
      sendLibraryListsChangedMessage('libraryListsChanged', lists)
  }
  return games.filter((g) => !duplicates.has(g))
}

async function applyCatalog(
  catalog: ShorekeeperCatalogItem[],
  current: () => boolean,
  live = false
) {
  const cfg = getShorekeeperConfig()
  // When the watcher offers these originals in its extraction dialog,
  // they must not also appear as uninstalled games in the same library.
  const items = watcherHandlesArchives(GlobalConfig.get().getSettings())
    ? catalog.filter((item) => !item.isArchive)
    : catalog
  const beforeProbes = new Map<string, GameInfo>()
  const previous = new Map<string, GameInfo>()
  for (const game of sideloadLibraryStore.get('games', [])) {
    beforeProbes.set(game.app_name, game)
    if (live && cfg.smbMountPath && game.shorekeeper?.mode === 'nas-direct')
      previous.set(game.shorekeeper.id, game)
  }
  function installChanged(game: GameInfo) {
    const before = beforeProbes.get(game.app_name)
    return (
      !before ||
      before.shorekeeper?.id !== game.shorekeeper?.id ||
      before.shorekeeper?.mode !== game.shorekeeper?.mode ||
      before.install.install_path !== game.install.install_path ||
      before.install.executable !== game.install.executable ||
      before.is_installed !== game.is_installed
    )
  }
  const folders = previous.size
    ? await readdir(cfg.smbMountPath, { withFileTypes: true })
        .then(
          (entries) =>
            new Set(entries.filter((e) => e.isDirectory()).map((e) => e.name))
        )
        .catch(() => undefined)
    : undefined
  const paths = new Map<
    string,
    Awaited<ReturnType<typeof resolveShorekeeperGamePaths>>
  >()
  await probePaths(items, async (item) => {
    const known = folders?.has(item.relativePath)
      ? previous.get(item.id)
      : undefined
    paths.set(item.id, await resolveShorekeeperGamePaths(item, cfg, known))
  })

  // An uploaded sideload can live outside the configured cache. A mounted
  // NAS copy must not replace that local install while it still exists.
  function manualInstallPath(
    game: GameInfo,
    resolved?: Awaited<ReturnType<typeof resolveShorekeeperGamePaths>>
  ) {
    if (!game.is_installed) return
    if (resolved?.mode === 'remote') return game.install.executable
    if (
      resolved &&
      game.shorekeeper?.mode === 'cached' &&
      resolved.folderPath !== game.install.install_path
    ) {
      return game.install.executable || game.install.install_path
    }
    return undefined
  }
  const extraPaths = new Set<string>()
  const missing = new Set<string>()
  let games = sideloadLibraryStore.get('games', [])
  for (const game of games) {
    const id = game.shorekeeper?.id ?? game.app_name
    const resolved = paths.get(id)
    const manualPath = manualInstallPath(game, resolved)
    if (manualPath) {
      extraPaths.add(manualPath)
    } else if (!resolved && game.shorekeeper?.mode === 'nas-direct') {
      if (game.install.install_path) extraPaths.add(game.install.install_path)
    }
  }
  if (extraPaths.size) {
    await probePaths([...extraPaths], async (path) => {
      if (!(await pathExists(path))) missing.add(path)
    })
    // Retain edits made during the additional asynchronous probes.
    games = sideloadLibraryStore.get('games', [])
  }
  if (!current()) return { added: 0, updated: 0 }
  games = repairDuplicateCards(games, items, installChanged)
  const now = new Date().toISOString()

  let added = 0
  let updated = 0

  const storedMatches = getAllStoredMatches()
  const indexById = new Map<string, number>()
  games.forEach((game, index) => {
    if (!indexById.has(game.app_name)) indexById.set(game.app_name, index)
    const id = game.shorekeeper?.id
    if (id && !indexById.has(id)) indexById.set(id, index)
  })
  for (const item of items) {
    const resolved = paths.get(item.id)!

    const existingIndex = indexById.get(item.id)
    const matchedImage =
      storedMatches[`sideload:${item.id}`]?.imageUrl?.trim() || ''

    const shorekeeperMeta = {
      id: item.id,
      relativePath: item.relativePath,
      isArchive: item.isArchive,
      sizeBytes: item.sizeBytes,
      mode: resolved.mode,
      executableRelPath: item.executableRelPath,
      ...(item.engine !== undefined ? { engine: item.engine } : {}),
      ...(item.isVnEngine !== undefined ? { isVnEngine: item.isVnEngine } : {}),
      lastSyncedAt: now
    }

    if (existingIndex === undefined) {
      // Finalize links this item to its original sideload entry. Avoid
      // inserting a second card while the upload response is in flight.
      if (!item.isArchive && isUploadingFolder(item.relativePath)) continue
      const nextGame: GameInfo = {
        runner: 'sideload',
        app_name: item.id,
        title: item.title,
        art_cover: matchedImage,
        art_square: matchedImage,
        is_installed: resolved.isInstalled,
        canRunOffline: resolved.mode === 'cached',
        isVisualNovel: true,
        folder_name: resolved.folderPath,
        install: {
          platform: 'Windows',
          executable: resolved.executablePath,
          install_path: resolved.folderPath,
          is_dlc: false
        },
        shorekeeper: shorekeeperMeta
      }
      indexById.set(item.id, games.length)
      games.push(nextGame)
      added += 1
    } else {
      const existing = games[existingIndex]
      // A transfer owns the install path until it commits its final mode.
      // Recheck after all asynchronous path probes, including for aliases.
      if (
        getGameOperation(existing.app_name, item.id) ||
        installChanged(existing)
      )
        continue
      const manualPath = manualInstallPath(existing, resolved)
      const keepManualLocal = manualPath && !missing.has(manualPath)

      games[existingIndex] = {
        ...existing,
        title: existing.app_name === item.id ? item.title : existing.title,
        art_cover: existing.art_cover || matchedImage,
        art_square: existing.art_square || matchedImage,
        is_installed: keepManualLocal ? true : resolved.isInstalled,
        folder_name: keepManualLocal
          ? existing.folder_name
          : (resolved.folderPath ?? existing.folder_name),
        install: {
          ...existing.install,
          install_path: keepManualLocal
            ? existing.install.install_path
            : (resolved.folderPath ?? existing.install.install_path),
          executable: keepManualLocal
            ? existing.install.executable
            : (resolved.executablePath ?? existing.install.executable)
        },
        shorekeeper: {
          ...shorekeeperMeta,
          mode: keepManualLocal ? 'cached' : resolved.mode
        }
      }
      updated += 1
    }
  }

  const nextGames = games.filter((g) => {
    if (!g.shorekeeper || paths.has(g.shorekeeper.id)) {
      return true
    }
    if (getGameOperation(g.app_name, g.shorekeeper.id) || installChanged(g))
      return true
    if (!g.is_installed && g.shorekeeper.mode === 'remote') {
      return false
    }
    if (
      g.shorekeeper.mode === 'nas-direct' &&
      (!g.install.install_path ||
        missing.has(g.install.install_path) ||
        // A hidden launcher or stale SMB cache can leave the folder visible.
        (g.app_name === g.shorekeeper.id &&
          cfg.smbMountPath &&
          g.install.install_path ===
            toLocalPath(cfg.smbMountPath, g.shorekeeper.relativePath)))
    ) {
      return false
    }
    return true
  })

  sideloadLibraryStore.set('games', nextGames)
  sendFrontendMessage('refreshLibrary', 'sideload')
  return { added, updated }
}

function backfillCoversFromMatches(
  matches: Record<string, { imageUrl?: string }>
): void {
  const games = sideloadLibraryStore.get('games', [])
  let changed = false
  const nextGames = games.map((game) => {
    if (game.art_cover && game.art_square) {
      return game
    }
    const imageUrl =
      matches[`${game.runner}:${game.app_name}`]?.imageUrl?.trim() ||
      matches[`sideload:${game.app_name}`]?.imageUrl?.trim()
    if (!imageUrl) {
      return game
    }
    changed = true
    return {
      ...game,
      art_cover: game.art_cover || imageUrl,
      art_square: game.art_square || imageUrl
    }
  })
  if (changed) {
    sideloadLibraryStore.set('games', nextGames)
    sendFrontendMessage('refreshLibrary', 'sideload')
  }
}

export function syncShorekeeperMetadata(
  override?: ShorekeeperConnectionOverride
): Promise<boolean> {
  return queueMetadataSync(() => syncShorekeeperMetadataNow(override))
}

async function syncShorekeeperMetadataNow(
  override?: ShorekeeperConnectionOverride
): Promise<boolean> {
  const localPlaytime: Record<
    string,
    { firstPlayed?: string; lastPlayed?: string; totalPlayed?: number }
  > = {}
  for (const [appName, val] of Object.entries(tsStore.raw_store ?? {})) {
    if (val && typeof val === 'object') {
      localPlaytime[appName] = val as {
        firstPlayed?: string
        lastPlayed?: string
        totalPlayed?: number
      }
    }
  }

  // Alias locally-added games (whose app_name differs from their canonical
  // shorekeeper.id) onto shorekeeper.id so other devices receive their VNDB
  // match, cover, overrides, and playtime on first sync.
  const aliasedPairs = getAliasedPairs()

  const outgoingMatches = { ...getAllStoredMatches() }
  const outgoingOverrides = { ...getAllGameOverrides() }
  const outgoingPlaytime = { ...localPlaytime }

  for (const { localAppName, skId } of aliasedPairs) {
    const localMatch = outgoingMatches[`sideload:${localAppName}`]
    const skMatch = outgoingMatches[`sideload:${skId}`]
    if (
      localMatch &&
      (!skMatch || (localMatch.syncedAt ?? '') >= (skMatch.syncedAt ?? ''))
    ) {
      outgoingMatches[`sideload:${skId}`] = localMatch
    }
    const localOverride = outgoingOverrides[localAppName]
    if (localOverride && !outgoingOverrides[skId]) {
      outgoingOverrides[skId] = localOverride
    }
    const localPt = outgoingPlaytime[localAppName]
    const skPt = outgoingPlaytime[skId]
    if (localPt) {
      outgoingPlaytime[skId] = skPt
        ? {
            firstPlayed:
              skPt.firstPlayed && localPt.firstPlayed
                ? skPt.firstPlayed < localPt.firstPlayed
                  ? skPt.firstPlayed
                  : localPt.firstPlayed
                : (skPt.firstPlayed ?? localPt.firstPlayed),
            lastPlayed:
              skPt.lastPlayed && localPt.lastPlayed
                ? skPt.lastPlayed > localPt.lastPlayed
                  ? skPt.lastPlayed
                  : localPt.lastPlayed
                : (skPt.lastPlayed ?? localPt.lastPlayed),
            totalPlayed: Math.max(
              skPt.totalPlayed ?? 0,
              localPt.totalPlayed ?? 0
            )
          }
        : localPt
    }
  }

  const now = new Date().toISOString()
  const deviceName = getShorekeeperDeviceName(override)
  const { localToCanonical, canonicalToLocal } =
    buildCategoryAliasMaps(aliasedPairs)
  const localCategories = configStore.get('games.customCategories', {})
  const localOrder = configStore.get('games.customCategoriesOrder', [])
  const canonicalLocalCategories = mapCategoriesKeys(
    localCategories,
    localToCanonical
  )
  const snapshot = getCategorySyncSnapshot()
  const categoryDiff = diffCategoriesAgainstSnapshot({
    localCategories: canonicalLocalCategories,
    localOrder,
    snapshot,
    now,
    device: deviceName
  })
  const localSyncMode =
    GlobalConfig.get().getSettings().vndbLabelCategorySyncMode
  const outgoingSyncMode = computeOutgoingVndbLabelSyncMode({
    localMode: localSyncMode,
    snapshot,
    now
  })

  const localFavourites = configStore.get('games.favourites', [])
  const localHidden = configStore.get('games.hidden', [])
  const canonicalLocalFavourites = mapNamedListAppNames(
    localFavourites,
    aliasedPairs,
    'localToCanonical'
  )
  const canonicalLocalHidden = mapNamedListAppNames(
    localHidden,
    aliasedPairs,
    'localToCanonical'
  )
  const favouritesMembership = diffNamedListAgainstSnapshot({
    localList: canonicalLocalFavourites,
    prevList: snapshot?.favourites,
    now,
    device: deviceName
  })
  const hiddenMembership = diffNamedListAgainstSnapshot({
    localList: canonicalLocalHidden,
    prevList: snapshot?.hidden,
    now,
    device: deviceName
  })

  const merged = await postShorekeeperMetadata(
    {
      vndbMatches: outgoingMatches,
      gameOverrides: outgoingOverrides,
      playtime: outgoingPlaytime,
      readingSessions: getReadingSessions(),
      customCategories: canonicalLocalCategories,
      customCategoriesOrder: localOrder,
      categoryMembership: categoryDiff.categoryMembership,
      categoryTombstones: categoryDiff.categoryTombstones,
      ...(categoryDiff.categoriesOrderUpdatedAt
        ? { categoriesOrderUpdatedAt: categoryDiff.categoriesOrderUpdatedAt }
        : {}),
      ...outgoingSyncMode,
      favourites: canonicalLocalFavourites,
      favouritesMembership,
      hidden: canonicalLocalHidden,
      hiddenMembership
    },
    override
  )

  cachedMetadata = {
    cacheKey: getMetadataCacheKey(override),
    fetchedAt: Date.now(),
    payload: merged
  }
  if (merged.updatedAt) {
    lastAppliedLiveMetadataUpdatedAt = merged.updatedAt
  }

  if (merged.vndbMatches) {
    const hydratedMatches = { ...merged.vndbMatches }
    for (const { localAppName, skId } of aliasedPairs) {
      const skMatch = hydratedMatches[`sideload:${skId}`]
      const localMatch = hydratedMatches[`sideload:${localAppName}`]
      if (
        skMatch &&
        (!localMatch || (skMatch.syncedAt ?? '') >= (localMatch.syncedAt ?? ''))
      ) {
        hydratedMatches[`sideload:${localAppName}`] = skMatch
      }
    }
    vndbMatchesStore.set('matches', hydratedMatches)
    sendFrontendMessage('vndbMatchesChanged', hydratedMatches)
    backfillCoversFromMatches(hydratedMatches)
  }

  if (merged.gameOverrides) {
    for (const [appName, gameOverride] of Object.entries(
      merged.gameOverrides
    )) {
      setGameOverrides(appName, gameOverride)
    }
    for (const { localAppName, skId } of aliasedPairs) {
      const skOverride = merged.gameOverrides[skId]
      if (skOverride) {
        setGameOverrides(localAppName, skOverride)
      }
    }
    sendFrontendMessage('metadataChanged', getAllGameOverrides())
  }

  if (merged.playtime) {
    // Read a fresh electron-store snapshot after the POST. Use the same
    // dotted paths as store.set, including escaped dots in game IDs.
    const latest = tsStore.raw_store
    const before = JSON.stringify(latest)
    const apply = (
      appName: string,
      pt: ShorekeeperMetadataPayload['playtime'][string],
      alias: boolean
    ) => {
      if (pt.firstPlayed) {
        dotProp.set(latest, `${appName}.firstPlayed`, pt.firstPlayed)
      }
      if (pt.lastPlayed) {
        dotProp.set(latest, `${appName}.lastPlayed`, pt.lastPlayed)
      }
      if (typeof pt.totalPlayed === 'number') {
        const key = `${appName}.totalPlayed`
        const total = alias
          ? Math.max(dotProp.get(latest, key, 0), pt.totalPlayed)
          : pt.totalPlayed
        dotProp.set(latest, key, total)
      }
    }

    for (const [appName, pt] of Object.entries(merged.playtime)) {
      apply(appName, pt, false)
    }
    for (const { localAppName, skId } of aliasedPairs) {
      const skPt = merged.playtime[skId]
      if (skPt) apply(localAppName, skPt, true)
    }
    // Aliases can undo earlier changes. Compare only the final result.
    if (JSON.stringify(latest) !== before) tsStore.replace(latest)
  }

  if (Array.isArray(merged.readingSessions)) {
    importMergedReadingSessions(merged.readingSessions)
  }

  let appliedCategories = localCategories
  let appliedOrder = localOrder
  if (merged.customCategories || Array.isArray(merged.customCategoriesOrder)) {
    if (merged.customCategories) {
      appliedCategories = mapCategoriesKeys(
        merged.customCategories,
        canonicalToLocal
      )
      configStore.set('games.customCategories', appliedCategories)
    }
    if (Array.isArray(merged.customCategoriesOrder)) {
      appliedOrder = [...merged.customCategoriesOrder]
      configStore.set('games.customCategoriesOrder', appliedOrder)
    }
    sendCustomCategoriesChangedMessage('customCategoriesChanged', {
      customCategories: appliedCategories,
      customCategoriesOrder: appliedOrder
    })
  }

  const resolvedSyncMode = resolveIncomingVndbLabelSyncMode({
    localMode: localSyncMode,
    localUpdatedAt: outgoingSyncMode.vndbLabelCategorySyncModeUpdatedAt,
    remoteMode: merged.vndbLabelCategorySyncMode,
    remoteUpdatedAt: merged.vndbLabelCategorySyncModeUpdatedAt
  })
  if (resolvedSyncMode.shouldApply && resolvedSyncMode.nextMode) {
    GlobalConfig.get().setSetting(
      'vndbLabelCategorySyncMode',
      resolvedSyncMode.nextMode
    )
  }

  let appliedFavourites = localFavourites
  let appliedHidden = localHidden
  const listsPayload: ShorekeeperLibraryListsChangedPayload = {}
  if (Array.isArray(merged.favourites)) {
    appliedFavourites = mapNamedListAppNames(
      merged.favourites,
      aliasedPairs,
      'canonicalToLocal'
    )
    configStore.set('games.favourites', appliedFavourites)
    if (JSON.stringify(appliedFavourites) !== JSON.stringify(localFavourites)) {
      listsPayload.favourites = appliedFavourites
    }
  }
  if (Array.isArray(merged.hidden)) {
    appliedHidden = mapNamedListAppNames(
      merged.hidden,
      aliasedPairs,
      'canonicalToLocal'
    )
    configStore.set('games.hidden', appliedHidden)
    if (JSON.stringify(appliedHidden) !== JSON.stringify(localHidden)) {
      listsPayload.hidden = appliedHidden
    }
  }
  if (listsPayload.favourites || listsPayload.hidden) {
    sendLibraryListsChangedMessage('libraryListsChanged', listsPayload)
  }

  saveCategorySyncSnapshot({
    categories: mapCategoriesKeys(appliedCategories, localToCanonical),
    order: [...appliedOrder],
    favourites: mapNamedListAppNames(
      appliedFavourites,
      aliasedPairs,
      'localToCanonical'
    ),
    hidden: mapNamedListAppNames(
      appliedHidden,
      aliasedPairs,
      'localToCanonical'
    ),
    ...(resolvedSyncMode.nextMode
      ? { vndbLabelCategorySyncMode: resolvedSyncMode.nextMode }
      : {}),
    ...(resolvedSyncMode.nextUpdatedAt
      ? { vndbLabelCategorySyncModeUpdatedAt: resolvedSyncMode.nextUpdatedAt }
      : {})
  })

  return true
}

export async function syncShorekeeperScreenshots(
  override?: ShorekeeperConnectionOverride
): Promise<{ uploaded: number; downloaded: number }> {
  const local = await listScreenshots()
  const localIds = new Set(local.map((s) => s.id))

  const res = await shorekeeperFetch('/api/screenshots', {}, override)
  if (!res.ok) {
    return { uploaded: 0, downloaded: 0 }
  }
  const remoteData = (await res.json()) as {
    items?: Array<{
      id: string
      appName: string
      runner: Runner
      title: string
      fileName: string
      capturedAt: string
      width?: number
      height?: number
    }>
  }
  const remoteItems = remoteData.items ?? []
  const remoteIds = new Set(remoteItems.map((s) => s.id))

  let uploaded = 0
  let downloaded = 0

  for (const shot of local) {
    if (remoteIds.has(shot.id) || !existsSync(shot.filePath)) {
      continue
    }
    const pngBase64 = (await readFile(shot.filePath)).toString('base64')
    const pushRes = await shorekeeperFetch(
      '/api/screenshots',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: shot.id,
          appName: shot.appName,
          runner: shot.runner,
          title: shot.title,
          fileName: shot.fileName,
          capturedAt: shot.capturedAt,
          width: shot.width,
          height: shot.height,
          pngBase64
        })
      },
      override
    )
    if (pushRes.ok) {
      uploaded += 1
    }
  }

  for (const remoteShot of remoteItems) {
    if (localIds.has(remoteShot.id)) {
      continue
    }
    const fileRes = await shorekeeperFetch(
      `/api/screenshots/${encodeURIComponent(remoteShot.id)}/file`,
      {},
      override
    )
    if (!fileRes.ok) {
      continue
    }
    const pngBuffer = Buffer.from(await fileRes.arrayBuffer())
    await saveScreenshotBuffer({
      appName: remoteShot.appName,
      runner: remoteShot.runner || 'sideload',
      title: remoteShot.title,
      pngBuffer,
      width: remoteShot.width,
      height: remoteShot.height,
      capturedAt: remoteShot.capturedAt
    })
    downloaded += 1
  }

  return { uploaded, downloaded }
}

export async function runFullShorekeeperSync(
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperSyncResult> {
  try {
    const cfg = getShorekeeperConfig()
    const { added, updated } = await syncShorekeeperCatalog(override)
    const metadataSynced = await syncShorekeeperMetadata(override)
    let screenshotsUploaded = 0
    let screenshotsDownloaded = 0

    if (cfg.syncScreenshots) {
      const shots = await syncShorekeeperScreenshots(override)
      screenshotsUploaded = shots.uploaded
      screenshotsDownloaded = shots.downloaded
    }

    logInfo(
      `Shorekeeper sync complete (+${added} added, ${updated} updated)`,
      LogPrefix.Backend
    )
    return {
      catalogAdded: added,
      catalogUpdated: updated,
      metadataSynced,
      screenshotsUploaded,
      screenshotsDownloaded
    }
  } catch (error) {
    logError(['Shorekeeper sync failed:', String(error)], LogPrefix.Backend)
    return {
      catalogAdded: 0,
      catalogUpdated: 0,
      metadataSynced: false,
      screenshotsUploaded: 0,
      screenshotsDownloaded: 0,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
