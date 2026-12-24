import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { attachOverrides } from 'backend/game_overrides'
import { parseRouteFromWindowTitle } from 'backend/discord_rpc/routeParser'
import {
  getActiveWindowTitle,
  getGameWindowTitle
} from 'backend/discord_rpc/windowTitle'
import { logDebug, LogPrefix } from 'backend/logger'
import { onActiveSessionChange } from 'backend/reading_log/sessionTracker'
import { libraryManagerMap } from 'backend/storeManagers'
import { libraryStore as sideloadLibraryStore } from 'backend/storeManagers/sideload/electronStores'
import { getVndbGameMatch } from 'backend/vndb'
import type { GameInfo, Runner } from 'common/types'
import type { ActiveReadingSessionState } from 'common/types/readingLog'
import type {
  Walkthrough,
  WalkthroughLiveRoute
} from 'common/types/walkthrough'
import { sendFrontendMessage } from 'backend/ipc'
import type { WalkthroughProgress } from 'common/walkthroughProgress'
import {
  getShorekeeperConfig,
  getShorekeeperDeviceName,
  hasStoredShorekeeperToken,
  shorekeeperFetch
} from './client'
import { toSmartDrivePath } from './smartDrive'

export const HUB_TIMEOUT_MS = 3_000
const ROUTE_POLL_INTERVAL_MS = 20_000

export interface HubWalkthroughProgress extends WalkthroughProgress {
  url: string
}

export type HubProgressFetchResult =
  | { status: 'ok'; progress: HubWalkthroughProgress }
  | { status: 'not_found' }
  | { status: 'unavailable' }

export interface NowPlayingPayload {
  gameKey: string
  title: string
  coverUrl?: string
  walkthroughKey: string | null
  routeText: string | null
  routeIndex: number | null
  device: string
  startedAt: string
}

export interface WalkthroughHubPhoneLink {
  url: string
}

function debugLog(message: string): void {
  if (typeof logDebug === 'function') {
    logDebug(message, LogPrefix.Backend)
  }
}

export function getWalkthroughKey(url: string): string {
  return createHash('sha1').update(url.trim()).digest('hex')
}

export function isShorekeeperHubConfigured(): boolean {
  try {
    const cfg = getShorekeeperConfig()
    return Boolean(cfg.enabled && cfg.url && hasStoredShorekeeperToken())
  } catch {
    return false
  }
}

function lookupGameInfo(appName: string, runner: Runner): GameInfo | undefined {
  try {
    if (runner === 'sideload') {
      const games = sideloadLibraryStore.get('games', [])
      const found = games.find(
        (g) => g.app_name === appName || g.shorekeeper?.id === appName
      )
      if (found) {
        return found
      }
    }
  } catch {
    // sideload store may not be initialized in isolated tests
  }
  try {
    return libraryManagerMap[runner]?.getGameInfo(appName)
  } catch {
    return undefined
  }
}

export function resolveHubGameKey(
  appName: string,
  runner: Runner,
  gameInfo?: GameInfo
): string {
  const skId =
    gameInfo?.shorekeeper?.id ??
    lookupGameInfo(appName, runner)?.shorekeeper?.id
  if (skId && skId.trim()) {
    return skId.trim()
  }
  return `${runner}:${appName}`
}

async function hubFetch(
  endpoint: string,
  init: RequestInit = {},
  timeoutMs = HUB_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  timer.unref?.()
  try {
    return await shorekeeperFetch(endpoint, {
      ...init,
      signal: controller.signal
    })
  } finally {
    clearTimeout(timer)
  }
}

export function compareHubTimestamps(a: string, b: string): number {
  const strA = a.trim()
  const strB = b.trim()
  if (!strA && !strB) return 0
  if (!strA) return -1
  if (!strB) return 1
  const timeA = Date.parse(strA)
  const timeB = Date.parse(strB)
  if (!Number.isNaN(timeA) && !Number.isNaN(timeB)) {
    return timeA - timeB
  }
  return strA < strB ? -1 : strA > strB ? 1 : 0
}

function isValidRemoteWalkthrough(value: unknown): value is Walkthrough {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false
  }
  const obj = value as Record<string, unknown>
  return (
    (obj.source === 'seiya-saiga' || obj.source === 'nookgaming') &&
    typeof obj.title === 'string' &&
    typeof obj.url === 'string' &&
    Array.isArray(obj.routes) &&
    obj.routes.length > 0
  )
}

function parseRemoteProgress(value: unknown): HubWalkthroughProgress | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return null
  }
  const obj = value as Record<string, unknown>
  if (typeof obj.url !== 'string' || !Array.isArray(obj.checked)) {
    return null
  }
  const checked = obj.checked.filter(
    (id): id is string => typeof id === 'string' && id.trim().length > 0
  )
  const currentRoute =
    typeof obj.currentRoute === 'number' &&
    Number.isInteger(obj.currentRoute) &&
    obj.currentRoute >= 0
      ? obj.currentRoute
      : undefined
  const updatedAt = typeof obj.updatedAt === 'string' ? obj.updatedAt : ''
  return {
    url: obj.url.trim(),
    checked,
    ...(currentRoute !== undefined ? { currentRoute } : {}),
    updatedAt
  }
}

export async function fetchWalkthroughFromHub(
  url: string
): Promise<Walkthrough | null> {
  if (!isShorekeeperHubConfigured()) {
    return null
  }
  const trimmed = url.trim()
  if (!trimmed) {
    return null
  }
  try {
    const key = getWalkthroughKey(trimmed)
    const response = await hubFetch(`/api/walkthroughs/${key}`)
    if (response.status === 404) {
      return null
    }
    if (!response.ok) {
      debugLog(
        `Shorekeeper walkthrough GET failed (${response.status}) for ${trimmed}`
      )
      return null
    }
    const parsed: unknown = await response.json()
    if (!isValidRemoteWalkthrough(parsed)) {
      debugLog(
        `Shorekeeper walkthrough GET returned invalid payload for ${trimmed}`
      )
      return null
    }
    return parsed
  } catch (error) {
    debugLog(
      `Shorekeeper walkthrough GET fallback for ${trimmed}: ${String(error)}`
    )
    return null
  }
}

export async function pushWalkthroughToHub(
  walkthrough: Walkthrough
): Promise<void> {
  if (!isShorekeeperHubConfigured()) {
    return
  }
  const trimmed = walkthrough.url?.trim()
  if (!trimmed) {
    return
  }
  try {
    const key = getWalkthroughKey(trimmed)
    const response = await hubFetch(`/api/walkthroughs/${key}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(walkthrough)
    })
    if (!response.ok) {
      debugLog(
        `Shorekeeper walkthrough PUT failed (${response.status}) for ${trimmed}`
      )
    }
  } catch (error) {
    debugLog(
      `Shorekeeper walkthrough PUT failed for ${trimmed}: ${String(error)}`
    )
  }
}

export async function fetchProgressFromHub(
  appName: string,
  runner: Runner
): Promise<HubProgressFetchResult> {
  if (!isShorekeeperHubConfigured()) {
    return { status: 'unavailable' }
  }
  const gameKey = resolveHubGameKey(appName, runner)
  try {
    const response = await hubFetch(
      `/api/walkthrough-progress/${encodeURIComponent(gameKey)}`
    )
    if (response.status === 404) {
      return { status: 'not_found' }
    }
    if (!response.ok) {
      debugLog(
        `Shorekeeper progress GET failed (${response.status}) for ${gameKey}`
      )
      return { status: 'unavailable' }
    }
    const parsed = parseRemoteProgress(await response.json())
    if (!parsed) {
      debugLog(
        `Shorekeeper progress GET returned invalid payload for ${gameKey}`
      )
      return { status: 'unavailable' }
    }
    return { status: 'ok', progress: parsed }
  } catch (error) {
    debugLog(
      `Shorekeeper progress GET fallback for ${gameKey}: ${String(error)}`
    )
    return { status: 'unavailable' }
  }
}

export async function pushProgressToHub(
  appName: string,
  runner: Runner,
  url: string,
  progress: WalkthroughProgress
): Promise<HubWalkthroughProgress | null> {
  if (!isShorekeeperHubConfigured()) {
    return null
  }
  const trimmedUrl = url.trim()
  if (!trimmedUrl) {
    return null
  }
  const gameKey = resolveHubGameKey(appName, runner)
  try {
    const payload: HubWalkthroughProgress = {
      url: trimmedUrl,
      checked: progress.checked,
      ...(progress.currentRoute !== undefined
        ? { currentRoute: progress.currentRoute }
        : {}),
      updatedAt: progress.updatedAt
    }
    const response = await hubFetch(
      `/api/walkthrough-progress/${encodeURIComponent(gameKey)}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      }
    )
    if (!response.ok) {
      debugLog(
        `Shorekeeper progress PUT failed (${response.status}) for ${gameKey}`
      )
      return null
    }
    return parseRemoteProgress(await response.json())
  } catch (error) {
    debugLog(`Shorekeeper progress PUT failed for ${gameKey}: ${String(error)}`)
    return null
  }
}

export async function getShorekeeperPhoneLink(): Promise<WalkthroughHubPhoneLink | null> {
  if (!isShorekeeperHubConfigured()) {
    return null
  }
  try {
    const response = await hubFetch('/api/phone/link')
    if (!response.ok) {
      debugLog(`Shorekeeper phone link GET failed (${response.status})`)
      return null
    }
    const data = (await response.json()) as { url?: unknown }
    if (typeof data?.url === 'string' && data.url.trim()) {
      return { url: data.url.trim() }
    }
    return null
  } catch (error) {
    debugLog(`Shorekeeper phone link GET failed: ${String(error)}`)
    return null
  }
}

export async function putNowPlaying(payload: NowPlayingPayload): Promise<void> {
  if (!isShorekeeperHubConfigured()) {
    return
  }
  try {
    const response = await hubFetch('/api/now-playing', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    })
    if (!response.ok) {
      debugLog(`Shorekeeper now-playing PUT failed (${response.status})`)
    }
  } catch (error) {
    debugLog(`Shorekeeper now-playing PUT failed: ${String(error)}`)
  }
}

export async function deleteNowPlaying(device?: string): Promise<void> {
  if (!isShorekeeperHubConfigured()) {
    return
  }
  const targetDevice = (device || getShorekeeperDeviceName()).trim()
  if (!targetDevice) {
    return
  }
  try {
    const response = await hubFetch(
      `/api/now-playing?device=${encodeURIComponent(targetDevice)}`,
      { method: 'DELETE' }
    )
    if (!response.ok) {
      debugLog(`Shorekeeper now-playing DELETE failed (${response.status})`)
    }
  } catch (error) {
    debugLog(`Shorekeeper now-playing DELETE failed: ${String(error)}`)
  }
}

interface TrackedNowPlayingSession {
  sessionKey: string
  appName: string
  runner: Runner
  gameKey: string
  title: string
  coverUrl?: string
  walkthroughKey: string | null
  routeText: string | null
  routeIndex: number | null
  device: string
  startedAt: string
}

let trackedSession: TrackedNowPlayingSession | null = null
let sessionUnsubscribe: (() => void) | null = null
let routePollTimer: ReturnType<typeof setInterval> | null = null
let routePollInFlight = false

function stopRoutePolling(): void {
  if (routePollTimer) {
    clearInterval(routePollTimer)
    routePollTimer = null
  }
  routePollInFlight = false
}

function toNowPlayingPayload(
  session: TrackedNowPlayingSession
): NowPlayingPayload {
  return {
    gameKey: session.gameKey,
    title: session.title,
    ...(session.coverUrl ? { coverUrl: session.coverUrl } : {}),
    walkthroughKey: session.walkthroughKey,
    routeText: session.routeText,
    routeIndex: session.routeIndex,
    device: session.device,
    startedAt: session.startedAt
  }
}

function getGameInstallDir(info: GameInfo | undefined): string | null {
  const installPath = info?.install?.install_path?.trim()
  if (installPath) {
    return installPath
  }
  const executable = info?.install?.executable?.trim()
  if (executable) {
    const dir = dirname(executable)
    return dir && dir !== '.' ? dir : null
  }
  return null
}

async function resolveSelectedWalkthroughKey(
  appName: string,
  runner: Runner
): Promise<string | null> {
  try {
    const { getSelectedWalkthroughEntry } = await import('backend/walkthrough')
    const selected = getSelectedWalkthroughEntry(appName, runner)
    return selected?.url ? getWalkthroughKey(selected.url) : null
  } catch {
    return null
  }
}

async function resolveRouteIndex(
  appName: string,
  runner: Runner,
  routeText: string
): Promise<number | null> {
  try {
    const { findRouteForGame } = await import('backend/walkthrough')
    return await findRouteForGame(appName, runner, routeText)
  } catch {
    return null
  }
}

async function pollActiveSessionRoute(): Promise<void> {
  // Runs without Shorekeeper too: the Walkthrough tab follows the live route.
  // putNowPlaying is a no-op when the hub isn't configured.
  const current = trackedSession
  if (!current) {
    return
  }

  let gameInfo = lookupGameInfo(current.appName, current.runner)
  if (gameInfo) {
    try {
      gameInfo = attachOverrides(gameInfo)
    } catch {
      // ignore override errors in isolated environments
    }
  }

  if (gameInfo && !gameInfo.isVisualNovel && !current.walkthroughKey) {
    return
  }

  let vndbMatch = null
  try {
    vndbMatch = getVndbGameMatch(current.appName, current.runner)
  } catch {
    vndbMatch = null
  }

  const knownTitles = [
    current.title,
    gameInfo?.title,
    gameInfo?.overrides?.title,
    vndbMatch?.vndbTitle,
    vndbMatch?.originalTitle,
    ...(vndbMatch?.aliases ?? [])
  ]
  const installDir = getGameInstallDir(gameInfo)
  let parsedRoute: string | null = null

  try {
    if (installDir) {
      const gameWindowTitle = await getGameWindowTitle(
        toSmartDrivePath(current.appName, installDir)
      )
      if (gameWindowTitle) {
        parsedRoute = parseRouteFromWindowTitle(gameWindowTitle, knownTitles, {
          fromGameWindow: true
        })
      }
    }
    if (!parsedRoute) {
      const activeTitle = await getActiveWindowTitle()
      if (activeTitle) {
        parsedRoute = parseRouteFromWindowTitle(activeTitle, knownTitles)
      }
    }
  } catch {
    return
  }

  if (parsedRoute && parsedRoute !== trackedSession?.routeText) {
    await reportNowPlayingRoute(current.appName, current.runner, parsedRoute)
  }
}

async function startTrackedSession(
  session: ActiveReadingSessionState
): Promise<void> {
  const sessionKey = `${session.runner}:${session.appName}:${session.startedAt}`
  const gameInfo = lookupGameInfo(session.appName, session.runner)
  const gameKey = resolveHubGameKey(session.appName, session.runner, gameInfo)
  const device = getShorekeeperDeviceName()
  const coverUrl =
    session.artSquare && /^https?:\/\//i.test(session.artSquare.trim())
      ? session.artSquare.trim()
      : undefined
  const walkthroughKey = await resolveSelectedWalkthroughKey(
    session.appName,
    session.runner
  )

  if (!trackedSession || trackedSession.sessionKey !== sessionKey) {
    // Another session started or this session ended while resolving metadata
    return
  }

  const next: TrackedNowPlayingSession = {
    sessionKey,
    appName: session.appName,
    runner: session.runner,
    gameKey,
    title: session.title,
    coverUrl,
    walkthroughKey,
    routeText: trackedSession?.routeText ?? null,
    routeIndex: trackedSession?.routeIndex ?? null,
    device,
    startedAt: new Date(session.startedAt).toISOString()
  }
  trackedSession = next

  void putNowPlaying(toNowPlayingPayload(next))

  stopRoutePolling()
  routePollTimer = setInterval(() => {
    if (routePollInFlight || !trackedSession) {
      return
    }
    routePollInFlight = true
    void pollActiveSessionRoute().finally(() => {
      routePollInFlight = false
    })
  }, ROUTE_POLL_INTERVAL_MS)
  routePollTimer.unref?.()
}

export function getLiveRoute(): WalkthroughLiveRoute | null {
  if (!trackedSession) return null
  return {
    appName: trackedSession.appName,
    runner: trackedSession.runner,
    routeText: trackedSession.routeText,
    routeIndex: trackedSession.routeIndex
  }
}

function emitLiveRoute(): void {
  try {
    sendFrontendMessage('walkthrough.liveRouteChanged', getLiveRoute())
  } catch {
    // no window (tests / shutdown)
  }
}

export function handleActiveSessionChange(
  session: ActiveReadingSessionState | null
): void {
  if (!session) {
    const ended = trackedSession
    stopRoutePolling()
    trackedSession = null
    if (ended) {
      void deleteNowPlaying(ended.device)
      emitLiveRoute()
    }
    return
  }

  const sessionKey = `${session.runner}:${session.appName}:${session.startedAt}`
  if (trackedSession && trackedSession.sessionKey === sessionKey) {
    return
  }

  stopRoutePolling()
  const gameInfo = lookupGameInfo(session.appName, session.runner)
  trackedSession = {
    sessionKey,
    appName: session.appName,
    runner: session.runner,
    gameKey: resolveHubGameKey(session.appName, session.runner, gameInfo),
    title: session.title,
    coverUrl:
      session.artSquare && /^https?:\/\//i.test(session.artSquare.trim())
        ? session.artSquare.trim()
        : undefined,
    walkthroughKey: null,
    routeText: null,
    routeIndex: null,
    device: getShorekeeperDeviceName(),
    startedAt: new Date(session.startedAt).toISOString()
  }
  emitLiveRoute()
  void startTrackedSession(session)
}

export async function reportNowPlayingRoute(
  appName: string,
  runner: Runner,
  routeText: string | null
): Promise<void> {
  const current = trackedSession
  if (!current || current.appName !== appName || current.runner !== runner) {
    return
  }

  const normalizedRoute = routeText?.trim() || null
  if (normalizedRoute === current.routeText) {
    return
  }

  current.routeText = normalizedRoute

  const sessionKey = current.sessionKey
  let routeIndex: number | null = null
  if (normalizedRoute) {
    routeIndex = await resolveRouteIndex(appName, runner, normalizedRoute)
  }
  const latestWalkthroughKey = await resolveSelectedWalkthroughKey(
    appName,
    runner
  )

  if (
    !trackedSession ||
    trackedSession.sessionKey !== sessionKey ||
    trackedSession.routeText !== normalizedRoute
  ) {
    return
  }

  trackedSession.routeIndex = routeIndex
  if (latestWalkthroughKey) {
    trackedSession.walkthroughKey = latestWalkthroughKey
  }
  emitLiveRoute()

  await putNowPlaying(toNowPlayingPayload(trackedSession))
}

export function notifyNowPlayingWalkthroughChanged(
  appName: string,
  runner: Runner,
  url: string | null
): void {
  const current = trackedSession
  if (!current || current.appName !== appName || current.runner !== runner) {
    return
  }
  const nextKey = url && url.trim() ? getWalkthroughKey(url) : null
  if (nextKey === current.walkthroughKey) {
    return
  }
  current.walkthroughKey = nextKey
  void putNowPlaying(toNowPlayingPayload(current))
}

export function initNowPlayingSync(): void {
  if (sessionUnsubscribe) {
    return
  }
  try {
    sessionUnsubscribe = onActiveSessionChange(handleActiveSessionChange)
  } catch {
    // sessionTracker may be mocked without onActiveSessionChange in unrelated tests
  }
}

export function resetNowPlayingSync(): void {
  stopRoutePolling()
  trackedSession = null
  if (sessionUnsubscribe) {
    sessionUnsubscribe()
    sessionUnsubscribe = null
  }
}
