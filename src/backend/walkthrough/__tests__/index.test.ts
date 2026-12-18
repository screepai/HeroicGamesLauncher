// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'

jest.mock('backend/logger', () => ({
  logWarning: jest.fn(),
  logInfo: jest.fn(),
  logError: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))

const mockGetVndbGameMatch = jest.fn<unknown, unknown[]>()
jest.mock('backend/vndb', () => ({
  getVndbGameMatch: (...args: unknown[]) => mockGetVndbGameMatch(...args)
}))

const mockGetGameInfo = jest.fn<unknown, unknown[]>()
jest.mock('backend/storeManagers', () => ({
  libraryManagerMap: {
    sideload: { getGameInfo: (...args: unknown[]) => mockGetGameInfo(...args) },
    steam: { getGameInfo: (...args: unknown[]) => mockGetGameInfo(...args) }
  }
}))

import { enqueueForHost, fetchHtml } from '../http'
import {
  findWalkthroughForGame,
  INDEX_DAYS,
  loadWalkthrough,
  resetWalkthroughCaches,
  searchWalkthroughs,
  selectWalkthrough,
  translateWalkthrough,
  WALKTHROUGH_LOOKUP_TTL_MS
} from '../index'
import { NOOK_API } from '../nook'
import { SEIYA_INDEX_URL } from '../parse'
import { TRANSLATE_URL } from '../translate'

const FIXTURES_DIR = join(__dirname, 'fixtures')
const kouryakuBytes = readFileSync(join(FIXTURES_DIR, 'kouryaku-excerpt.html'))
const happyWeekendBytes = readFileSync(
  join(FIXTURES_DIR, 'happyweekend-excerpt.html')
)
const nookSearchJson = readFileSync(
  join(FIXTURES_DIR, 'nook-search.json'),
  'utf8'
)
const nookHarukuruHtml = readFileSync(
  join(FIXTURES_DIR, 'nook-harukuru-excerpt.html'),
  'utf8'
)

const HAPPY_WEEKEND_URL = 'https://seiya-saiga.com/game/hook/happyweekend.html'
const HARUKURU_URL =
  'https://www.nookgaming.com/harukuru-spring-has-come-true-walkthrough-guide/'

function inputToUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

function bodyToString(body: BodyInit | null | undefined): string {
  return typeof body === 'string' ? body : ''
}

function mockStandardNetwork() {
  return jest.spyOn(global, 'fetch').mockImplementation((input, init) => {
    const url = inputToUrl(input)
    if (url === SEIYA_INDEX_URL) {
      return Promise.resolve(
        new Response(new Uint8Array(kouryakuBytes), { status: 200 })
      )
    }
    if (url === HAPPY_WEEKEND_URL) {
      return Promise.resolve(
        new Response(new Uint8Array(happyWeekendBytes), { status: 200 })
      )
    }
    if (url.startsWith(`${NOOK_API}?search=walkthrough`)) {
      return Promise.resolve(
        new Response(nookSearchJson, {
          status: 200,
          headers: {
            'Content-Type': 'application/json',
            'X-WP-TotalPages': '1'
          }
        })
      )
    }
    if (url.startsWith(`${NOOK_API}?slug=harukuru-spring-has-come-true`)) {
      return Promise.resolve(
        new Response(
          JSON.stringify([
            {
              id: 35062,
              link: HARUKURU_URL,
              title: {
                rendered:
                  'Harukuru. &#8211; Spring has come true? – Walkthrough &#038; Guide'
              },
              content: { rendered: nookHarukuruHtml }
            }
          ]),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
    }
    if (url === TRANSLATE_URL) {
      const parts = bodyToString(init?.body)
        .split('&')
        .map((kv) => decodeURIComponent(kv.slice(2)))
      return Promise.resolve(
        new Response(JSON.stringify(parts.map((p) => `EN(${p})`)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' }
        })
      )
    }
    return Promise.resolve(new Response('Not Found', { status: 404 }))
  })
}

describe('backend/walkthrough/index', () => {
  beforeEach(() => {
    resetWalkthroughCaches()
    mockGetVndbGameMatch.mockReset()
    mockGetGameInfo.mockReset()
  })

  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('finds and loads a Seiya-Saiga walkthrough from VNDB match names without auto-translating', async () => {
    const fetchSpy = mockStandardNetwork()
    mockGetVndbGameMatch.mockReturnValue({
      appName: 'hw-app',
      runner: 'sideload',
      title: 'Happy Weekend',
      vndbId: 'v99999',
      vndbTitle: 'Happy Weekend',
      originalTitle: 'ハッピーウィークエンド',
      aliases: ['ハピウィク']
    })

    const found = await findWalkthroughForGame('hw-app', 'sideload')
    expect(found.ok).toBe(true)
    expect(found.entries).toEqual([
      {
        source: 'seiya-saiga',
        title: 'ハッピーウィークエンド',
        url: HAPPY_WEEKEND_URL
      }
    ])
    expect(found.selected?.url).toBe(HAPPY_WEEKEND_URL)
    expect(found.walkthrough?.source).toBe('seiya-saiga')
    expect(found.walkthrough?.translated).toBe(false)
    expect(found.walkthrough?.routes[0].name).toBe('椎名雪')

    // Translation must NEVER be called automatically
    expect(
      fetchSpy.mock.calls.some(([url]) => inputToUrl(url) === TRANSLATE_URL)
    ).toBe(false)
    // User-Agent must be generic HeroicGamesLauncher/<version>
    const firstHeaders = new Headers(fetchSpy.mock.calls[0][1]?.headers)
    expect(firstHeaders.get('User-Agent')).toBe('HeroicGamesLauncher/1.0.0')
  })

  it('caches indexes and walkthrough pages, and bypasses cache when refresh is true', async () => {
    const fetchSpy = mockStandardNetwork()

    const first = await loadWalkthrough(HAPPY_WEEKEND_URL)
    expect(first.ok).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    const second = await loadWalkthrough(HAPPY_WEEKEND_URL)
    expect(second.ok).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    const refreshed = await loadWalkthrough(HAPPY_WEEKEND_URL, {
      refresh: true
    })
    expect(refreshed.ok).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(2)

    // Index cache reuse and refresh bypass
    const search1 = await searchWalkthroughs('Harukuru')
    expect(search1.ok).toBe(true)
    expect(search1.entries[0]?.url).toBe(HARUKURU_URL)
    const callsAfterSearch1 = fetchSpy.mock.calls.length

    const search2 = await searchWalkthroughs('ハッピー')
    expect(search2.ok).toBe(true)
    expect(search2.entries[0]?.url).toBe(HAPPY_WEEKEND_URL)
    expect(fetchSpy).toHaveBeenCalledTimes(callsAfterSearch1)

    // Refresh via findWalkthroughForGame bypasses index cache
    mockGetGameInfo.mockReturnValue({ title: 'Harukuru' })
    const refreshedFind = await findWalkthroughForGame('haru-app', 'sideload', {
      refresh: true
    })
    expect(refreshedFind.ok).toBe(true)
    expect(refreshedFind.selected?.source).toBe('nookgaming')
    expect(fetchSpy.mock.calls.length).toBeGreaterThan(callsAfterSearch1)
    expect(INDEX_DAYS).toBe(7)
  })

  it('remembers manual selection per appName/runner and resets on null', async () => {
    mockStandardNetwork()
    mockGetGameInfo.mockReturnValue({ title: 'Unmatched Game Title' })

    const initial = await findWalkthroughForGame('my.dotted.app', 'sideload')
    expect(initial.ok).toBe(true)
    expect(initial.entries).toEqual([])
    expect(initial.selected).toBeUndefined()

    const picked = await selectWalkthrough(
      'my.dotted.app',
      'sideload',
      HAPPY_WEEKEND_URL
    )
    expect(picked.ok).toBe(true)
    if (!picked.ok) return
    expect(picked.selected?.url).toBe(HAPPY_WEEKEND_URL)
    expect(picked.walkthrough?.routes).toHaveLength(2)

    const afterPick = await findWalkthroughForGame('my.dotted.app', 'sideload')
    expect(afterPick.ok).toBe(true)
    expect(afterPick.selected?.url).toBe(HAPPY_WEEKEND_URL)
    expect(afterPick.walkthrough?.url).toBe(HAPPY_WEEKEND_URL)

    const cleared = await selectWalkthrough('my.dotted.app', 'sideload', null)
    expect(cleared).toEqual({ ok: true, selected: null })

    const afterClear = await findWalkthroughForGame('my.dotted.app', 'sideload')
    expect(afterClear.ok).toBe(true)
    expect(afterClear.selected).toBeUndefined()
  })

  it('translates on demand, caches translations, and keeps Japanese on failure', async () => {
    const fetchSpy = mockStandardNetwork()

    const loaded = await loadWalkthrough(HAPPY_WEEKEND_URL)
    expect(loaded.ok).toBe(true)

    // First simulate translation endpoint failure -> returns error and keeps Japanese
    fetchSpy.mockImplementationOnce(() =>
      Promise.reject(new Error('translate network down'))
    )
    const failed = await translateWalkthrough(HAPPY_WEEKEND_URL)
    expect(failed.ok).toBe(false)
    if (!failed.ok) {
      expect(failed.error).toContain('translate network down')
      expect(failed.walkthrough?.translated).toBe(false)
      expect(failed.walkthrough?.routes[0].name).toBe('椎名雪')
    }

    // Now allow translation to succeed
    const translated = await translateWalkthrough(HAPPY_WEEKEND_URL)
    expect(translated.ok).toBe(true)
    if (!translated.ok) return
    expect(translated.walkthrough.translated).toBe(true)
    expect(translated.walkthrough.routes[0].name).toBe('EN(椎名雪)')
    expect(
      translated.walkthrough.routes[0].steps.some(
        (step) => step.hint === 'EN(※無人)'
      )
    ).toBe(true)

    // Second translate call uses cached translations with zero extra fetch calls
    const callCountAfterTranslate = fetchSpy.mock.calls.length
    const cachedTranslate = await translateWalkthrough(HAPPY_WEEKEND_URL)
    expect(cachedTranslate.ok).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(callCountAfterTranslate)
  })

  it('serializes concurrent requests to the same host', async () => {
    const events: string[] = []
    const p1 = enqueueForHost('https://seiya-saiga.com/a.html', async () => {
      events.push('start-1')
      await new Promise((resolve) => setTimeout(resolve, 25))
      events.push('end-1')
      return 1
    })
    const p2 = enqueueForHost('https://seiya-saiga.com/b.html', async () => {
      events.push('start-2')
      events.push('end-2')
      return 2
    })

    await expect(Promise.all([p1, p2])).resolves.toEqual([1, 2])
    expect(events).toEqual(['start-1', 'end-1', 'start-2', 'end-2'])
  })

  it('never throws to callers on network errors', async () => {
    jest
      .spyOn(global, 'fetch')
      .mockRejectedValue(new Error('ECONNREFUSED upstream'))

    const loadRes = await loadWalkthrough(HAPPY_WEEKEND_URL)
    expect(loadRes.ok).toBe(false)
    if (!loadRes.ok) {
      expect(loadRes.error).toContain('ECONNREFUSED')
    }

    const searchRes = await searchWalkthroughs('Happy')
    expect(searchRes.ok).toBe(false)
    expect(searchRes.entries).toEqual([])

    const findRes = await findWalkthroughForGame('any', 'sideload')
    expect(findRes.ok).toBe(false)
    expect(findRes.entries).toEqual([])

    const transRes = await translateWalkthrough(HAPPY_WEEKEND_URL)
    expect(transRes.ok).toBe(false)
  })

  it('deduplicates concurrent findWalkthroughForGame calls', async () => {
    const fetchSpy = mockStandardNetwork()
    mockGetGameInfo.mockReturnValue({ title: 'Harukuru' })

    const [first, second] = await Promise.all([
      findWalkthroughForGame('haru-dedup', 'sideload'),
      findWalkthroughForGame('haru-dedup', 'sideload')
    ])

    expect(first).toEqual(second)
    expect(first.ok).toBe(true)
    // 1 nook index + 1 seiya index + 1 nook page = 3 total (not 6)
    expect(fetchSpy).toHaveBeenCalledTimes(3)
  })

  it('uses 24 h stale-while-revalidate caching for findWalkthroughForGame lookups', async () => {
    const fetchSpy = mockStandardNetwork()
    mockGetGameInfo.mockReturnValue({ title: 'Harukuru' })
    expect(WALKTHROUGH_LOOKUP_TTL_MS).toBe(24 * 60 * 60 * 1000)

    const baseNow = Date.now()
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(baseNow)

    const initial = await findWalkthroughForGame('haru-swr', 'sideload')
    expect(initial.ok).toBe(true)
    const callsAfterInitial = fetchSpy.mock.calls.length

    // Within 24 h: served from lookup cache with zero extra fetches
    nowSpy.mockReturnValue(baseNow + WALKTHROUGH_LOOKUP_TTL_MS - 1_000)
    const fresh = await findWalkthroughForGame('haru-swr', 'sideload')
    expect(fresh.ok).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(callsAfterInitial)

    // Beyond 24 h: stale value returned immediately and background refresh runs
    nowSpy.mockReturnValue(baseNow + WALKTHROUGH_LOOKUP_TTL_MS + 60_000)
    const stale = await findWalkthroughForGame('haru-swr', 'sideload')
    expect(stale.ok).toBe(true)
    expect(stale.selected?.url).toBe(HARUKURU_URL)
    nowSpy.mockRestore()
  })

  it('enforces per-request AbortSignal.timeout in fetchHtml', async () => {
    jest.spyOn(global, 'fetch').mockImplementation((_input, init) => {
      return new Promise((_resolve, reject) => {
        const signal = init?.signal
        if (!signal) {
          reject(new Error('missing signal'))
          return
        }
        signal.addEventListener('abort', () => {
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException('Request timed out', 'TimeoutError')
          )
        })
      })
    })

    const res = await fetchHtml(HAPPY_WEEKEND_URL, 'euc-jp', 30)
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.error).toBe('Request timed out')
    }
  })
})
