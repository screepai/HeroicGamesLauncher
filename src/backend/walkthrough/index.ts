// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import { createHash } from 'node:crypto'
import CacheStore from 'backend/cache'
import { logWarning, LogPrefix } from 'backend/logger'
import { InFlightDeduper } from 'backend/utils/swr'
import { libraryManagerMap } from 'backend/storeManagers'
import { getVndbGameMatch } from 'backend/vndb'
import { getVndbCharacters } from 'backend/vndb/characters'
import { getVndbTargetId } from 'common/discordRpc'
import type { Runner } from 'common/types'
import type { VndbCharacter } from 'common/types/vndb'
import { getVndbMatchKey } from 'common/vndb'
import type {
  Entry,
  Route,
  Walkthrough,
  WalkthroughFindResult,
  WalkthroughLoadOptions,
  WalkthroughResult,
  WalkthroughSearchResult,
  WalkthroughSelectResult,
  WalkthroughSource
} from 'common/types/walkthrough'
import {
  fetchWalkthroughFromHub,
  notifyNowPlayingWalkthroughChanged,
  pushWalkthroughToHub
} from 'backend/shorekeeper/walkthroughHub'
import { fetchHtml } from './http'
import { fetchNookIndex, fetchNookPage, isNookUrl } from './nook'
import {
  bestMatch,
  clean,
  parseSeiyaIndex,
  parseSeiyaPage,
  searchEntries,
  SEIYA_INDEX_URL
} from './parse'
import { matchWalkthroughRoute } from './routeMatch'
import { applyTranslations, translateRoutes } from './translate'

export const INDEX_DAYS = 7
const INDEX_TTL_MS = INDEX_DAYS * 86_400_000
export const WALKTHROUGH_LOOKUP_TTL_MS = 24 * 60 * 60 * 1000 // 24 hours

interface CachedIndex {
  fetchedAt: number
  entries: Entry[]
}

interface CachedWalkthrough {
  url: string
  source: WalkthroughSource
  title: string
  fetchedAt: number
  routes: Route[]
  english: Record<string, string>
  translated: boolean
}

interface CachedWalkthroughLookup {
  fetchedAt: number
  namesSig: string
  result: WalkthroughFindResult
}

let indexCache: CacheStore<CachedIndex> | null = null
let pageCache: CacheStore<CachedWalkthrough> | null = null
let selectionStore: CacheStore<Entry> | null = null
let lookupCache: CacheStore<CachedWalkthroughLookup> | null = null

const inflightTranslations = new Map<string, Promise<WalkthroughResult>>()
const inflightIndexes = new InFlightDeduper<IndexResult>()
const inflightLoads = new InFlightDeduper<WalkthroughResult>()
const inflightFinds = new InFlightDeduper<WalkthroughFindResult>()

function getIndexCache(): CacheStore<CachedIndex> {
  if (!indexCache) {
    indexCache = new CacheStore<CachedIndex>('walkthrough-index', null)
  }
  return indexCache
}

function getPageCache(): CacheStore<CachedWalkthrough> {
  if (!pageCache) {
    pageCache = new CacheStore<CachedWalkthrough>('walkthrough-pages', null)
  }
  return pageCache
}

function getSelectionStore(): CacheStore<Entry> {
  if (!selectionStore) {
    selectionStore = new CacheStore<Entry>('walkthrough-selections', null)
  }
  return selectionStore
}

function getLookupCache(): CacheStore<CachedWalkthroughLookup> {
  if (!lookupCache) {
    lookupCache = new CacheStore<CachedWalkthroughLookup>(
      'walkthrough-lookups',
      null
    )
  }
  return lookupCache
}

/** Clears cached walkthrough data and manual selections (useful in tests). */
export function resetWalkthroughCaches(): void {
  indexCache?.clear()
  pageCache?.clear()
  selectionStore?.clear()
  lookupCache?.clear()
  inflightTranslations.clear()
  inflightIndexes.clear()
  inflightLoads.clear()
  inflightFinds.clear()
}

function urlCacheKey(url: string): string {
  return createHash('sha1').update(url).digest('hex').slice(0, 16)
}

function gameSelectionKey(appName: string, runner: Runner): string {
  const matchKey = getVndbMatchKey({ appName, runner })
  return createHash('sha1').update(matchKey).digest('hex').slice(0, 24)
}

function sourceOfUrl(url: string): WalkthroughSource {
  return isNookUrl(url) ? 'nookgaming' : 'seiya-saiga'
}

function extractHtmlTitle(html: string): string | null {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)
  if (!match) {
    return null
  }
  const title = clean(match[1])
  return title.length > 0 ? title : null
}

function toWalkthrough(
  cached: CachedWalkthrough,
  useTranslated = cached.translated
): Walkthrough {
  const translated =
    cached.source === 'nookgaming'
      ? true
      : Boolean(useTranslated && cached.translated)
  const routes =
    translated && cached.source === 'seiya-saiga'
      ? applyTranslations(cached.routes, cached.english)
      : cached.routes
  return {
    source: cached.source,
    title: cached.title,
    url: cached.url,
    routes,
    translated,
    ...(Object.keys(cached.english).length > 0
      ? { english: { ...cached.english } }
      : {})
  }
}

export type IndexResult =
  | { ok: true; entries: Entry[] }
  | { ok: false; error: string }

async function getCachedIndex(
  source: WalkthroughSource,
  refresh: boolean,
  fetcher: () => Promise<IndexResult>
): Promise<IndexResult> {
  const store = getIndexCache()
  const cached = store.get(source)
  const now = Date.now()

  const runFetch = async (): Promise<IndexResult> => {
    const fetched = await fetcher()
    if (fetched.ok && fetched.entries.length > 0) {
      store.set(source, { fetchedAt: Date.now(), entries: fetched.entries })
      return { ok: true, entries: fetched.entries }
    }

    const error = fetched.ok ? `Empty ${source} index` : fetched.error
    if (!refresh && cached && cached.entries.length > 0) {
      logWarning(
        `Walkthrough ${source} index refresh failed (${error}); using cached index`,
        LogPrefix.Backend
      )
      return { ok: true, entries: cached.entries }
    }

    logWarning(
      `Failed to fetch ${source} walkthrough index: ${error}`,
      LogPrefix.Backend
    )
    return { ok: false, error }
  }

  if (cached && !refresh && cached.entries.length > 0) {
    if (now - cached.fetchedAt >= INDEX_TTL_MS) {
      void inflightIndexes.run(source, runFetch).catch(() => {})
    }
    return { ok: true, entries: cached.entries }
  }

  return inflightIndexes.run(source, runFetch)
}

export async function getSeiyaIndex(refresh = false): Promise<IndexResult> {
  return getCachedIndex('seiya-saiga', refresh, async () => {
    const html = await fetchHtml(SEIYA_INDEX_URL, 'shift_jis')
    if (!html.ok) {
      return { ok: false, error: html.error }
    }
    return { ok: true, entries: parseSeiyaIndex(html.html) }
  })
}

export async function getNookIndex(refresh = false): Promise<IndexResult> {
  return getCachedIndex('nookgaming', refresh, fetchNookIndex)
}

function findEntryInCachedIndexes(url: string): Entry | null {
  const store = getIndexCache()
  for (const source of ['nookgaming', 'seiya-saiga'] as const) {
    const cached = store.get(source)
    const found = cached?.entries.find((entry) => entry.url === url)
    if (found) {
      return { ...found }
    }
  }
  return null
}

export function getSelectedWalkthroughEntry(
  appName: string,
  runner: Runner
): Entry | null {
  const stored = getSelectionStore().get(gameSelectionKey(appName, runner))
  return stored ? { ...stored } : null
}

export function getNamesForGame(
  appName: string,
  runner: Runner,
  extraTitle?: string
): string[] {
  const names: string[] = []
  try {
    const match = getVndbGameMatch(appName, runner)
    if (match) {
      if (match.originalTitle) names.push(match.originalTitle)
      if (match.vndbTitle) names.push(match.vndbTitle)
      if (Array.isArray(match.aliases)) {
        names.push(...match.aliases)
      }
      if (match.title) names.push(match.title)
    }
  } catch (error) {
    logWarning(
      `Walkthrough VNDB match lookup failed for ${runner}:${appName}: ${String(error)}`,
      LogPrefix.Backend
    )
  }

  if (extraTitle) {
    names.push(extraTitle)
  } else {
    try {
      const heroicTitle = libraryManagerMap[runner]?.getGameInfo(appName)?.title
      if (heroicTitle) {
        names.push(heroicTitle)
      }
    } catch {
      // Library manager may not be initialized or game may not exist.
    }
  }

  const seen = new Set<string>()
  const unique: string[] = []
  for (const name of names) {
    const trimmed = name.trim()
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed)
      unique.push(trimmed)
    }
  }
  return unique
}

export function findBestEntries(
  names: string[],
  nookEntries: Entry[],
  seiyaEntries: Entry[]
): Entry[] {
  const out: Entry[] = []
  const nook = bestMatch(nookEntries, names)
  if (nook) {
    out.push(nook)
  }
  const seiya = bestMatch(seiyaEntries, names)
  if (seiya) {
    out.push(seiya)
  }
  return out
}

export async function loadWalkthrough(
  url: string,
  options: WalkthroughLoadOptions & { title?: string } = {}
): Promise<WalkthroughResult> {
  const trimmedUrl = url.trim()
  if (!trimmedUrl) {
    return { ok: false, error: 'Walkthrough URL is empty' }
  }
  const refresh = Boolean(options.refresh)
  const loadKey = `${trimmedUrl}::${refresh ? 'refresh' : 'cached'}`

  return inflightLoads.run(loadKey, async () => {
    try {
      const store = getPageCache()
      const key = urlCacheKey(trimmedUrl)
      const previous = store.get(key)

      if (previous && !refresh) {
        return { ok: true, walkthrough: toWalkthrough(previous) }
      }

      if (!refresh) {
        const fromHub = await fetchWalkthroughFromHub(trimmedUrl)
        if (fromHub) {
          const hubSaved: CachedWalkthrough = {
            url: trimmedUrl,
            source: fromHub.source,
            title: fromHub.title || options.title || trimmedUrl,
            fetchedAt: Date.now(),
            routes: fromHub.routes,
            english: fromHub.english ? { ...fromHub.english } : {},
            translated:
              fromHub.source === 'nookgaming'
                ? true
                : Boolean(fromHub.translated)
          }
          store.set(key, hubSaved)
          return { ok: true, walkthrough: toWalkthrough(hubSaved) }
        }
      }

      const source = sourceOfUrl(trimmedUrl)
      const indexedEntry = findEntryInCachedIndexes(trimmedUrl)
      let title = options.title ?? indexedEntry?.title ?? previous?.title
      let routes: Route[]

      if (source === 'nookgaming') {
        const fetched = await fetchNookPage(trimmedUrl)
        if (!fetched.ok) {
          return { ok: false, error: fetched.error }
        }
        routes = fetched.routes
        title = title ?? fetched.title ?? trimmedUrl
      } else {
        const fetched = await fetchHtml(trimmedUrl, 'euc-jp')
        if (!fetched.ok) {
          return { ok: false, error: fetched.error }
        }
        routes = parseSeiyaPage(fetched.html)
        title = title ?? extractHtmlTitle(fetched.html) ?? trimmedUrl
      }

      if (routes.length === 0) {
        return {
          ok: false,
          error: 'No choices found on that walkthrough page'
        }
      }

      const saved: CachedWalkthrough = {
        url: trimmedUrl,
        source,
        title,
        fetchedAt: Date.now(),
        routes,
        english:
          previous && previous.url === trimmedUrl
            ? { ...previous.english }
            : {},
        translated: source === 'nookgaming'
      }
      store.set(key, saved)

      const walkthrough = toWalkthrough(saved)
      void pushWalkthroughToHub(walkthrough)
      return { ok: true, walkthrough }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error)
      }
    }
  })
}

export async function searchWalkthroughs(
  query: string
): Promise<WalkthroughSearchResult> {
  try {
    const [nook, seiya] = await Promise.all([
      getNookIndex(false),
      getSeiyaIndex(false)
    ])
    if (!nook.ok && !seiya.ok) {
      return {
        ok: false,
        error: nook.error || seiya.error,
        entries: []
      }
    }
    const all = [
      ...(nook.ok ? nook.entries : []),
      ...(seiya.ok ? seiya.entries : [])
    ]
    return { ok: true, entries: searchEntries(all, query) }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
      entries: []
    }
  }
}

export async function selectWalkthrough(
  appName: string,
  runner: Runner,
  url: string | null
): Promise<WalkthroughSelectResult> {
  try {
    const key = gameSelectionKey(appName, runner)
    const store = getSelectionStore()
    getLookupCache().delete(key)

    if (url === null) {
      store.delete(key)
      notifyNowPlayingWalkthroughChanged(appName, runner, null)
      return { ok: true, selected: null }
    }

    const trimmedUrl = url.trim()
    if (!trimmedUrl) {
      return { ok: false, error: 'Walkthrough URL is empty' }
    }

    const indexed = findEntryInCachedIndexes(trimmedUrl)
    const selected: Entry = indexed ?? {
      source: sourceOfUrl(trimmedUrl),
      title: trimmedUrl,
      url: trimmedUrl
    }
    store.set(key, selected)
    notifyNowPlayingWalkthroughChanged(appName, runner, trimmedUrl)

    const loaded = await loadWalkthrough(trimmedUrl, {
      title: indexed?.title
    })
    if (!loaded.ok) {
      return { ok: false, error: loaded.error, selected }
    }

    if (selected.title === trimmedUrl && loaded.walkthrough.title) {
      selected.title = loaded.walkthrough.title
      store.set(key, selected)
    }

    return { ok: true, selected, walkthrough: loaded.walkthrough }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

function hydrateLookupResultFromPageCache(
  result: WalkthroughFindResult
): WalkthroughFindResult {
  if (!result.ok || !result.walkthrough) {
    return result
  }
  const latestPage = getPageCache().get(urlCacheKey(result.walkthrough.url))
  if (!latestPage) {
    return result
  }
  return {
    ...result,
    walkthrough: toWalkthrough(latestPage)
  }
}

export async function findWalkthroughForGame(
  appName: string,
  runner: Runner,
  options: WalkthroughLoadOptions & { title?: string } = {}
): Promise<WalkthroughFindResult> {
  const refresh = Boolean(options.refresh)
  const selKey = gameSelectionKey(appName, runner)
  const names = getNamesForGame(appName, runner, options.title)
  const namesSig = names.join('\0')
  const dedupKey = `${selKey}::${namesSig}::${refresh ? 'refresh' : 'cached'}`

  const runFind = async (
    forceRefresh: boolean
  ): Promise<WalkthroughFindResult> => {
    try {
      const [nook, seiya] = await Promise.all([
        getNookIndex(forceRefresh),
        getSeiyaIndex(forceRefresh)
      ])

      const manual = getSelectedWalkthroughEntry(appName, runner)

      if (!nook.ok && !seiya.ok && !manual) {
        return {
          ok: false,
          error: nook.error || seiya.error,
          entries: []
        }
      }

      const entries = findBestEntries(
        names,
        nook.ok ? nook.entries : [],
        seiya.ok ? seiya.entries : []
      )

      let selected: Entry | undefined
      if (manual) {
        const fromIndex = findEntryInCachedIndexes(manual.url)
        selected = fromIndex ?? manual
        if (!entries.some((entry) => entry.url === selected!.url)) {
          entries.unshift(selected)
        }
      } else {
        selected = entries[0]
      }

      if (!selected) {
        const emptyResult: WalkthroughFindResult = { ok: true, entries }
        getLookupCache().set(selKey, {
          fetchedAt: Date.now(),
          namesSig,
          result: emptyResult
        })
        return emptyResult
      }

      const candidates = manual ? [selected] : entries
      let lastError = ''
      for (const candidate of candidates) {
        const loaded = await loadWalkthrough(candidate.url, {
          refresh: forceRefresh,
          title: candidate.title
        })
        if (loaded.ok) {
          const okResult: WalkthroughFindResult = {
            ok: true,
            entries,
            selected: candidate,
            walkthrough: loaded.walkthrough
          }
          getLookupCache().set(selKey, {
            fetchedAt: Date.now(),
            namesSig,
            result: okResult
          })
          return okResult
        }
        lastError = loaded.error
      }

      return {
        ok: false,
        error: lastError || 'Failed to load walkthrough',
        entries,
        selected
      }
    } catch (error) {
      return {
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        entries: []
      }
    }
  }

  if (!refresh) {
    const cached = getLookupCache().get(selKey)
    if (cached && cached.namesSig === namesSig && cached.result.ok) {
      const isFresh = Date.now() - cached.fetchedAt < WALKTHROUGH_LOOKUP_TTL_MS
      if (!isFresh) {
        void inflightFinds
          .run(`${selKey}::${namesSig}::bg`, () => runFind(false))
          .catch(() => {})
      }
      return hydrateLookupResultFromPageCache(cached.result)
    }
  }

  return inflightFinds.run(dedupKey, () => runFind(refresh))
}

async function runTranslation(url: string): Promise<WalkthroughResult> {
  const store = getPageCache()
  const key = urlCacheKey(url)
  let cached = store.get(key)

  if (!cached) {
    const loaded = await loadWalkthrough(url)
    if (!loaded.ok) {
      return loaded
    }
    cached = store.get(key)
    if (!cached) {
      return { ok: true, walkthrough: loaded.walkthrough }
    }
  }

  if (cached.translated || cached.source === 'nookgaming') {
    return { ok: true, walkthrough: toWalkthrough(cached, true) }
  }

  const translated = await translateRoutes(cached.routes, cached.english)
  if (!translated.ok) {
    logWarning(
      `Walkthrough translation failed for ${url}: ${translated.error}`,
      LogPrefix.Backend
    )
    return {
      ok: false,
      error: translated.error,
      walkthrough: toWalkthrough(cached, false)
    }
  }

  const updated: CachedWalkthrough = {
    ...cached,
    english: translated.english,
    translated: true
  }
  store.set(key, updated)

  const walkthrough = toWalkthrough(updated, true)
  void pushWalkthroughToHub(walkthrough)
  return { ok: true, walkthrough }
}

export async function translateWalkthrough(
  url: string
): Promise<WalkthroughResult> {
  try {
    const trimmedUrl = url.trim()
    if (!trimmedUrl) {
      return { ok: false, error: 'Walkthrough URL is empty' }
    }
    const existing = inflightTranslations.get(trimmedUrl)
    if (existing) {
      return await existing
    }
    const job = runTranslation(trimmedUrl)
    inflightTranslations.set(trimmedUrl, job)
    try {
      return await job
    } finally {
      if (inflightTranslations.get(trimmedUrl) === job) {
        inflightTranslations.delete(trimmedUrl)
      }
    }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function findRouteForGame(
  appName: string,
  runner: Runner,
  routeText: string
): Promise<number | null> {
  try {
    const trimmedRoute = routeText?.trim()
    if (!trimmedRoute) {
      return null
    }

    let walkthrough: Walkthrough | undefined
    const manual = getSelectedWalkthroughEntry(appName, runner)
    if (manual) {
      const loaded = await loadWalkthrough(manual.url, {
        title: manual.title
      })
      if (loaded.ok) {
        walkthrough = loaded.walkthrough
      }
    } else {
      const found = await findWalkthroughForGame(appName, runner)
      if (found.ok) {
        walkthrough = found.walkthrough
      }
    }

    if (!walkthrough || walkthrough.routes.length === 0) {
      return null
    }

    let characters: VndbCharacter[] = []
    const match = getVndbGameMatch(appName, runner)
    const vnId = getVndbTargetId(match)
    if (vnId) {
      const charResult = await getVndbCharacters(vnId)
      characters = charResult.characters
    }

    const matched = matchWalkthroughRoute(
      walkthrough.routes,
      trimmedRoute,
      characters
    )
    if (matched !== null) {
      return matched
    }

    if (walkthrough.translated && walkthrough.source === 'seiya-saiga') {
      const cached = getPageCache().get(urlCacheKey(walkthrough.url))
      if (cached && cached.routes.length === walkthrough.routes.length) {
        return matchWalkthroughRoute(cached.routes, trimmedRoute, characters)
      }
    }

    return null
  } catch (error) {
    logWarning(
      `Walkthrough route match failed for ${runner}:${appName}: ${String(error)}`,
      LogPrefix.Backend
    )
    return null
  }
}

export {
  bestMatch,
  fold,
  parseSeiyaIndex,
  parseSeiyaPage,
  searchEntries
} from './parse'
export { parseNook, parseNookPosts } from './nook'
export { BATCH_CHARS, BATCH_LINES, TRANSLATE_URL } from './translate'
export { matchWalkthroughRoute, normalizeRouteLabel } from './routeMatch'
export {
  getWalkthroughProgress,
  resetWalkthroughProgress,
  setWalkthroughCurrentRoute,
  setWalkthroughStepChecked,
  stepId,
  type WalkthroughProgress
} from './progress'
