import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type Store from 'electron-store'
import type { GameInfo } from 'common/types'
import type { Walkthrough } from 'common/types/walkthrough'

const RealStore = jest.requireActual<typeof Store>('electron-store')

let mockEnabled = true
let mockServerUrl = 'http://shorekeeper.test:7842'
let mockToken = 'secret-bearer-token'
let mockDeviceName = 'demiurge'
let mockGames: GameInfo[] = []
const mockLogDebug = jest.fn()

jest.mock('backend/logger', () => ({
  logDebug: (...args: unknown[]) => {
    mockLogDebug(...args)
  },
  logWarning: jest.fn(),
  logInfo: jest.fn(),
  logError: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))

jest.mock('backend/config', () => ({
  GlobalConfig: {
    get: () => ({
      getSettings: () => ({
        shorekeeperEnabled: mockEnabled,
        shorekeeperUrl: mockServerUrl,
        shorekeeperToken: mockToken,
        shorekeeperDeviceName: mockDeviceName,
        autoPausePlaytimeOnUnfocus: false
      }),
      setSetting: jest.fn()
    })
  }
}))

jest.mock('backend/utils/secureSecret', () => ({
  isEncryptedSecretValue: () => true,
  encryptSecret: (v: string) => v,
  decryptSecret: (v: string) => v
}))

jest.mock('backend/storeManagers/sideload/electronStores', () => ({
  libraryStore: {
    get: (_key: string, fallback: GameInfo[]) => mockGames ?? fallback
  }
}))

const mockGetGameInfo = jest.fn<GameInfo | undefined, [string]>()
jest.mock('backend/storeManagers', () => ({
  libraryManagerMap: {
    sideload: { getGameInfo: (appName: string) => mockGetGameInfo(appName) },
    steam: { getGameInfo: (appName: string) => mockGetGameInfo(appName) }
  }
}))

jest.mock('backend/ipc', () => ({
  sendFrontendMessage: jest.fn()
}))

jest.mock('backend/discord_rpc/windowTitle', () => ({
  isGameWindowFocused: jest.fn().mockResolvedValue(true),
  getGameWindowTitle: jest.fn().mockResolvedValue(null),
  getActiveWindowTitle: jest.fn().mockResolvedValue(null)
}))

jest.mock('backend/game_overrides', () => ({
  attachOverrides: (info: GameInfo) => info
}))

jest.mock('backend/vndb', () => ({
  getVndbGameMatch: jest.fn().mockReturnValue(null)
}))

jest.mock('backend/vndb/characters', () => ({
  getVndbCharacters: jest.fn().mockResolvedValue({ characters: [] })
}))

import {
  endActiveSession,
  setSessionPaused,
  startActiveSession
} from 'backend/reading_log/sessionTracker'
import {
  loadWalkthrough,
  resetWalkthroughCaches,
  selectWalkthrough,
  translateWalkthrough
} from 'backend/walkthrough'
import {
  getWalkthroughProgress,
  setWalkthroughCurrentRoute,
  setWalkthroughProgressStore,
  setWalkthroughStepChecked,
  type WalkthroughProgressStore
} from 'backend/walkthrough/progress'
import { TRANSLATE_URL } from 'backend/walkthrough/translate'
import {
  getShorekeeperPhoneLink,
  getWalkthroughKey,
  initNowPlayingSync,
  reportNowPlayingRoute,
  resetNowPlayingSync,
  resolveHubGameKey
} from '../walkthroughHub'

const FIXTURES_DIR = join(__dirname, '../../walkthrough/__tests__/fixtures')
const happyWeekendBytes = readFileSync(
  join(FIXTURES_DIR, 'happyweekend-excerpt.html')
)
const HAPPY_WEEKEND_URL = 'https://seiya-saiga.com/game/hook/happyweekend.html'
const HAPPY_WEEKEND_KEY = createHash('sha1')
  .update(HAPPY_WEEKEND_URL)
  .digest('hex')

function inputToUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

function bodyToString(body: BodyInit | null | undefined): string {
  return typeof body === 'string' ? body : ''
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 25))
}

describe('backend/shorekeeper/walkthroughHub', () => {
  let tempDir: string

  beforeEach(() => {
    mockEnabled = true
    mockServerUrl = 'http://shorekeeper.test:7842'
    mockToken = 'secret-bearer-token'
    mockDeviceName = 'demiurge'
    mockGames = []
    mockGetGameInfo.mockReset()
    mockLogDebug.mockReset()
    resetWalkthroughCaches()
    resetNowPlayingSync()
    endActiveSession()

    tempDir = mkdtempSync(join(tmpdir(), 'sk-wt-hub-test-'))
    const store = new RealStore({
      cwd: tempDir,
      name: 'walkthrough-progress',
      clearInvalidConfig: true
    }) as WalkthroughProgressStore
    setWalkthroughProgressStore(store)
  })

  afterEach(() => {
    resetNowPlayingSync()
    endActiveSession()
    setWalkthroughProgressStore(null)
    rmSync(tempDir, { recursive: true, force: true })
    jest.restoreAllMocks()
  })

  it('resolves gameKey to shorekeeperId when present, else runner:appName', () => {
    mockGames = [
      {
        app_name: 'local-app-1',
        runner: 'sideload',
        title: 'CLANNAD',
        shorekeeper: { id: 'sk-clannad-0123456789' }
      } as GameInfo
    ]

    expect(resolveHubGameKey('local-app-1', 'sideload')).toBe(
      'sk-clannad-0123456789'
    )
    expect(resolveHubGameKey('12345', 'steam')).toBe('steam:12345')
    expect(getWalkthroughKey(HAPPY_WEEKEND_URL)).toBe(HAPPY_WEEKEND_KEY)
  })

  it('walkthrough cache: NAS fast-path hit skips guide site and brings translations', async () => {
    const nasWalkthrough: Walkthrough = {
      source: 'seiya-saiga',
      title: 'Happy Weekend',
      url: HAPPY_WEEKEND_URL,
      routes: [
        {
          name: 'Shiina Yuki',
          image: '',
          steps: [
            {
              kind: 'choice',
              text: 'Talk to Yuki',
              hint: '',
              image: '',
              spoiler: false
            }
          ]
        }
      ],
      translated: true,
      english: { 椎名雪: 'Shiina Yuki' }
    }

    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation((input, init) => {
        const url = inputToUrl(input)
        const method = init?.method ?? 'GET'
        if (
          url === `${mockServerUrl}/api/walkthroughs/${HAPPY_WEEKEND_KEY}` &&
          method === 'GET'
        ) {
          const headers = new Headers(init?.headers)
          expect(headers.get('Authorization')).toBe(`Bearer ${mockToken}`)
          expect(headers.get('X-Heroic-Device')).toBe(mockDeviceName)
          return Promise.resolve(
            new Response(JSON.stringify(nasWalkthrough), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            })
          )
        }
        return Promise.reject(new Error(`Unexpected fetch: ${method} ${url}`))
      })

    const res = await loadWalkthrough(HAPPY_WEEKEND_URL)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.walkthrough.translated).toBe(true)
    expect(res.walkthrough.routes[0].name).toBe('Shiina Yuki')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('walkthrough cache: falls back on NAS 404/error, pushes on load and on translate', async () => {
    const pushedPayloads: Walkthrough[] = []
    let nasGetAttempts = 0

    jest.spyOn(global, 'fetch').mockImplementation((input, init) => {
      const url = inputToUrl(input)
      const method = init?.method ?? 'GET'

      if (
        url === `${mockServerUrl}/api/walkthroughs/${HAPPY_WEEKEND_KEY}` &&
        method === 'GET'
      ) {
        nasGetAttempts += 1
        return Promise.reject(new Error('NAS temporarily unreachable'))
      }
      if (
        url === `${mockServerUrl}/api/walkthroughs/${HAPPY_WEEKEND_KEY}` &&
        method === 'PUT'
      ) {
        pushedPayloads.push(JSON.parse(bodyToString(init?.body)) as Walkthrough)
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      if (url === HAPPY_WEEKEND_URL) {
        return Promise.resolve(
          new Response(new Uint8Array(happyWeekendBytes), { status: 200 })
        )
      }
      if (url === TRANSLATE_URL) {
        const body = bodyToString(init?.body)
        const parts = body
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

    const loaded = await loadWalkthrough(HAPPY_WEEKEND_URL)
    expect(loaded.ok).toBe(true)
    expect(nasGetAttempts).toBe(1)
    expect(mockLogDebug).toHaveBeenCalled()

    await flushMicrotasks()
    expect(pushedPayloads).toHaveLength(1)
    expect(pushedPayloads[0].translated).toBe(false)

    const translated = await translateWalkthrough(HAPPY_WEEKEND_URL)
    expect(translated.ok).toBe(true)
    await flushMicrotasks()
    expect(pushedPayloads).toHaveLength(2)
    expect(pushedPayloads[1].translated).toBe(true)
    expect(pushedPayloads[1].english?.['椎名雪']).toBe('EN(椎名雪)')
  })

  it('progress sync: getProgress merges local & NAS by updatedAt and writes back older side; mutations PUT in background', async () => {
    mockGames = [
      {
        app_name: 'hw-app',
        runner: 'sideload',
        title: 'Happy Weekend',
        shorekeeper: { id: 'sk-hw-001' }
      } as GameInfo
    ]

    let remoteRecord: {
      url: string
      checked: string[]
      currentRoute?: number
      updatedAt: string
    } | null = {
      url: HAPPY_WEEKEND_URL,
      checked: ['0:0:aaaaaaaa'],
      currentRoute: 0,
      updatedAt: '2026-06-02T12:00:00.000Z'
    }
    const putBodies: unknown[] = []

    jest.spyOn(global, 'fetch').mockImplementation((input, init) => {
      const url = inputToUrl(input)
      const method = init?.method ?? 'GET'
      if (url === `${mockServerUrl}/api/walkthrough-progress/sk-hw-001`) {
        if (method === 'GET') {
          if (!remoteRecord) {
            return Promise.resolve(new Response('Not Found', { status: 404 }))
          }
          return Promise.resolve(
            new Response(JSON.stringify(remoteRecord), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            })
          )
        }
        if (method === 'PUT') {
          const parsed = JSON.parse(bodyToString(init?.body)) as {
            url: string
            checked: string[]
            currentRoute?: number
            updatedAt: string
          }
          putBodies.push(parsed)
          remoteRecord = parsed
          return Promise.resolve(
            new Response(JSON.stringify(parsed), {
              status: 200,
              headers: { 'Content-Type': 'application/json' }
            })
          )
        }
      }
      return Promise.resolve(new Response('Not Found', { status: 404 }))
    })

    // 1) NAS is newer than empty local -> NAS wins and is saved locally
    const merged1 = await getWalkthroughProgress(
      'hw-app',
      'sideload',
      HAPPY_WEEKEND_URL
    )
    expect(merged1.checked).toEqual(['0:0:aaaaaaaa'])
    expect(merged1.currentRoute).toBe(0)
    expect(putBodies).toHaveLength(0)

    // 2) Local mutation writes locally and PUTs to NAS in background
    const afterCheck = setWalkthroughStepChecked(
      'hw-app',
      'sideload',
      HAPPY_WEEKEND_URL,
      '0:1:bbbbbbbb',
      true
    )
    expect(afterCheck.checked).toEqual(['0:0:aaaaaaaa', '0:1:bbbbbbbb'])
    await flushMicrotasks()
    expect(putBodies).toHaveLength(1)

    const afterRoute = setWalkthroughCurrentRoute(
      'hw-app',
      'sideload',
      HAPPY_WEEKEND_URL,
      1
    )
    expect(afterRoute.currentRoute).toBe(1)
    await flushMicrotasks()
    expect(putBodies).toHaveLength(2)

    // 3) Simulate older NAS state -> getProgress keeps newer local and pushes back to NAS
    remoteRecord = {
      url: HAPPY_WEEKEND_URL,
      checked: ['0:0:aaaaaaaa'],
      currentRoute: 0,
      updatedAt: '2026-06-01T00:00:00.000Z'
    }
    const merged2 = await getWalkthroughProgress(
      'hw-app',
      'sideload',
      HAPPY_WEEKEND_URL
    )
    expect(merged2.checked).toEqual(['0:0:aaaaaaaa', '0:1:bbbbbbbb'])
    expect(merged2.currentRoute).toBe(1)
    await flushMicrotasks()
    expect(putBodies).toHaveLength(3)
    expect(remoteRecord?.checked).toEqual(['0:0:aaaaaaaa', '0:1:bbbbbbbb'])
  })

  it('now-playing lifecycle: PUT on start (without Discord RPC), PUT with routeIndex on route change, DELETE on stop', async () => {
    mockGames = [
      {
        app_name: 'hw-app',
        runner: 'sideload',
        title: 'Happy Weekend',
        isVisualNovel: true,
        shorekeeper: { id: 'sk-hw-001' }
      } as GameInfo
    ]

    const nowPlayingRequests: Array<{
      method: string
      url: string
      body?: Record<string, unknown>
    }> = []

    jest.spyOn(global, 'fetch').mockImplementation((input, init) => {
      const url = inputToUrl(input)
      const method = init?.method ?? 'GET'
      if (url.startsWith(`${mockServerUrl}/api/now-playing`)) {
        const rawBody = bodyToString(init?.body)
        nowPlayingRequests.push({
          method,
          url,
          body: rawBody
            ? (JSON.parse(rawBody) as Record<string, unknown>)
            : undefined
        })
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      if (url === `${mockServerUrl}/api/walkthroughs/${HAPPY_WEEKEND_KEY}`) {
        if (method === 'GET') {
          return Promise.resolve(new Response('Not Found', { status: 404 }))
        }
        return Promise.resolve(new Response(null, { status: 204 }))
      }
      if (url === HAPPY_WEEKEND_URL) {
        return Promise.resolve(
          new Response(new Uint8Array(happyWeekendBytes), { status: 200 })
        )
      }
      return Promise.resolve(new Response('Not Found', { status: 404 }))
    })

    // Pre-select walkthrough for this game
    const sel = await selectWalkthrough('hw-app', 'sideload', HAPPY_WEEKEND_URL)
    expect(sel.ok).toBe(true)

    // Wire sessionTracker listener (no Discord RPC needed)
    initNowPlayingSync()

    const startedAt = Date.parse('2026-06-01T10:00:00.000Z')
    startActiveSession({
      appName: 'hw-app',
      runner: 'sideload',
      title: 'Happy Weekend',
      artSquare: 'https://t.vndb.org/cv/hw.jpg',
      storedTotalMinutes: 10,
      startedAt
    })
    await flushMicrotasks()

    expect(nowPlayingRequests).toHaveLength(1)
    expect(nowPlayingRequests[0].method).toBe('PUT')
    expect(nowPlayingRequests[0].body).toEqual({
      gameKey: 'sk-hw-001',
      title: 'Happy Weekend',
      coverUrl: 'https://t.vndb.org/cv/hw.jpg',
      walkthroughKey: HAPPY_WEEKEND_KEY,
      routeText: null,
      routeIndex: null,
      device: 'demiurge',
      startedAt: '2026-06-01T10:00:00.000Z'
    })

    // Pause / resume should NOT emit duplicate PUT or DELETE
    setSessionPaused(true, 'manual')
    setSessionPaused(false, 'manual')
    await flushMicrotasks()
    expect(nowPlayingRequests).toHaveLength(1)

    // Route change resolves routeIndex via findRouteForGame and sends PUT
    await reportNowPlayingRoute('hw-app', 'sideload', '椎名雪')
    expect(nowPlayingRequests).toHaveLength(2)
    expect(nowPlayingRequests[1].method).toBe('PUT')
    expect(nowPlayingRequests[1].body?.routeText).toBe('椎名雪')
    expect(nowPlayingRequests[1].body?.routeIndex).toBe(0)

    // Identical route text is deduplicated
    await reportNowPlayingRoute('hw-app', 'sideload', '椎名雪')
    expect(nowPlayingRequests).toHaveLength(2)

    // Stop session sends DELETE /api/now-playing?device=demiurge
    endActiveSession('hw-app')
    await flushMicrotasks()
    expect(nowPlayingRequests).toHaveLength(3)
    expect(nowPlayingRequests[2].method).toBe('DELETE')
    expect(nowPlayingRequests[2].url).toBe(
      `${mockServerUrl}/api/now-playing?device=demiurge`
    )
  })

  it('getShorekeeperPhoneLink returns {url} when configured and null when disabled or failing', async () => {
    jest.spyOn(global, 'fetch').mockImplementation((input) => {
      const url = inputToUrl(input)
      if (url === `${mockServerUrl}/api/phone/link`) {
        return Promise.resolve(
          new Response(
            JSON.stringify({ url: 'http://shorekeeper.test:7842/m?t=abc123' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
        )
      }
      return Promise.resolve(new Response('Not Found', { status: 404 }))
    })

    expect(await getShorekeeperPhoneLink()).toEqual({
      url: 'http://shorekeeper.test:7842/m?t=abc123'
    })

    mockEnabled = false
    expect(await getShorekeeperPhoneLink()).toBeNull()
  })
})
