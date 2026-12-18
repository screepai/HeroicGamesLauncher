import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual
} from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const WALKTHROUGH_KEY_RE = /^[0-9a-f]{40}$/
const GAME_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/

const MAX_WALKTHROUGH_BYTES = 5 * 1024 * 1024
const MAX_PROGRESS_BYTES = 1024 * 1024
const MAX_NOW_PLAYING_BYTES = 256 * 1024
const MAX_RECENT_GAMES = 8
const DEFAULT_SSE_PING_MS = 25_000

const PHONE_STATIC_FILES = new Map([
  ['/m', { file: 'index.html', contentType: 'text/html; charset=utf-8' }],
  [
    '/m/app.js',
    { file: 'app.js', contentType: 'application/javascript; charset=utf-8' }
  ],
  ['/m/app.css', { file: 'app.css', contentType: 'text/css; charset=utf-8' }]
])

const PHONE_SCOPED_ROUTES = new Set([
  '/m',
  '/m/app.js',
  '/m/app.css',
  '/api/phone/state',
  '/api/phone/progress',
  '/api/phone/route',
  '/api/phone/events'
])

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function tokensEqual(a, b) {
  if (!a || !b) {
    return false
  }
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) {
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

function httpError(statusCode, message) {
  const err = new Error(message)
  err.statusCode = statusCode
  return err
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  })
  res.end(body)
}

function sendNoContent(res) {
  res.writeHead(204)
  res.end()
}

export function isValidWalkthroughKey(key) {
  return typeof key === 'string' && WALKTHROUGH_KEY_RE.test(key)
}

export function isValidGameKey(key) {
  return typeof key === 'string' && GAME_KEY_RE.test(key) && !key.includes('..')
}

function safeGameKeyFilename(gameKey) {
  return gameKey.replace(/:/g, '%3A')
}

function sha1Hex(text) {
  return createHash('sha1').update(text).digest('hex')
}

function compareIsoTimestamps(a, b) {
  const strA = typeof a === 'string' ? a.trim() : ''
  const strB = typeof b === 'string' ? b.trim() : ''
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

function safeDecodeSegment(raw) {
  try {
    return decodeURIComponent(raw)
  } catch {
    return null
  }
}

function safeResolveUnder(rootDir, relativePath) {
  const resolvedRoot = path.resolve(rootDir)
  const resolved = path.resolve(resolvedRoot, relativePath)
  if (
    resolved !== resolvedRoot &&
    !resolved.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    return null
  }
  return resolved
}

async function readJsonFile(filePath, fallback) {
  if (!existsSync(filePath)) {
    return fallback
  }
  try {
    return JSON.parse(await readFile(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

async function writeJsonAtomic(filePath, value) {
  const dir = path.dirname(filePath)
  await mkdir(dir, { recursive: true })
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.${randomUUID()}.tmp`
  )
  try {
    await writeFile(tmpPath, JSON.stringify(value, null, 2), 'utf8')
    await rename(tmpPath, filePath)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }
}

async function readJsonBody(req, maxBytes) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > maxBytes) {
      throw httpError(413, 'Payload too large')
    }
    chunks.push(chunk)
  }
  const text = Buffer.concat(chunks).toString('utf8').trim()
  if (!text) {
    throw httpError(400, 'Empty JSON body')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw httpError(400, 'Invalid JSON body')
  }
}

function parseCookies(cookieHeader) {
  const cookies = new Map()
  if (!cookieHeader || typeof cookieHeader !== 'string') {
    return cookies
  }
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    const key = part.slice(0, idx).trim()
    const rawVal = part.slice(idx + 1).trim()
    if (!key) continue
    try {
      cookies.set(key, decodeURIComponent(rawVal))
    } catch {
      cookies.set(key, rawVal)
    }
  }
  return cookies
}

export async function ensurePhoneToken(dataDir) {
  await mkdir(dataDir, { recursive: true })
  const tokenPath = path.join(dataDir, 'phone-token')
  if (existsSync(tokenPath)) {
    const stored = (await readFile(tokenPath, 'utf8')).trim()
    if (stored) {
      return stored
    }
  }
  const generated = randomBytes(32).toString('base64url')
  const tmpPath = path.join(dataDir, `.phone-token.${randomUUID()}.tmp`)
  try {
    await writeFile(tmpPath, `${generated}\n`, { mode: 0o600 })
    await rename(tmpPath, tokenPath)
  } catch (error) {
    await rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }
  return generated
}

function extractEnglishMap(raw) {
  const out = {}
  if (!isPlainObject(raw)) {
    return out
  }
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === 'string' && typeof v === 'string') {
      out[k] = v
    }
  }
  return out
}

function normalizeProgressRecord(raw) {
  if (!isPlainObject(raw)) {
    return null
  }
  if (typeof raw.url !== 'string' || !Array.isArray(raw.checked)) {
    return null
  }
  const url = raw.url.trim()
  const checkedSet = new Set()
  for (const id of raw.checked) {
    if (typeof id === 'string' && id.trim()) {
      checkedSet.add(id.trim())
    }
  }
  const currentRoute =
    typeof raw.currentRoute === 'number' &&
    Number.isInteger(raw.currentRoute) &&
    raw.currentRoute >= 0
      ? raw.currentRoute
      : undefined
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : ''
  return {
    url,
    checked: [...checkedSet],
    ...(currentRoute !== undefined ? { currentRoute } : {}),
    updatedAt
  }
}

function sanitizeNowPlayingSession(session) {
  if (!isPlainObject(session)) {
    return null
  }
  return {
    gameKey: session.gameKey,
    title: session.title,
    ...(session.coverUrl ? { coverUrl: session.coverUrl } : {}),
    walkthroughKey: session.walkthroughKey ?? null,
    routeText: session.routeText ?? null,
    routeIndex:
      typeof session.routeIndex === 'number' &&
      Number.isInteger(session.routeIndex) &&
      session.routeIndex >= 0
        ? session.routeIndex
        : null,
    device: session.device,
    startedAt: session.startedAt
  }
}

function pickActiveSession(sessionsMap) {
  if (!isPlainObject(sessionsMap)) {
    return null
  }
  let best = null
  for (const raw of Object.values(sessionsMap)) {
    if (!isPlainObject(raw) || typeof raw.gameKey !== 'string') continue
    if (!best) {
      best = raw
      continue
    }
    const cmp = compareIsoTimestamps(raw.startedAt, best.startedAt)
    if (
      cmp > 0 ||
      (cmp === 0 && compareIsoTimestamps(raw._updatedAt, best._updatedAt) > 0)
    ) {
      best = raw
    }
  }
  return best ? sanitizeNowPlayingSession(best) : null
}

function sanitizeRecentList(rawRecent) {
  if (!Array.isArray(rawRecent)) {
    return []
  }
  return rawRecent
    .filter((item) => isPlainObject(item) && typeof item.gameKey === 'string')
    .slice(0, MAX_RECENT_GAMES)
    .map((item) => ({
      gameKey: item.gameKey,
      title: String(item.title || item.gameKey),
      ...(typeof item.coverUrl === 'string' && item.coverUrl
        ? { coverUrl: item.coverUrl }
        : {}),
      ...(typeof item.walkthroughKey === 'string' &&
      isValidWalkthroughKey(item.walkthroughKey)
        ? { walkthroughKey: item.walkthroughKey }
        : {}),
      lastPlayedAt: String(item.lastPlayedAt || '')
    }))
}

export function createWalkthroughHub(options) {
  const dataDir = path.resolve(options.dataDir)
  const walkthroughsDir = path.join(dataDir, 'walkthroughs')
  const progressDir = path.join(dataDir, 'progress')
  const nowPlayingPath = path.join(dataDir, 'now-playing.json')
  const phoneTokenPath = path.join(dataDir, 'phone-token')
  const phoneDir = options.phoneDir
    ? path.resolve(options.phoneDir)
    : fileURLToPath(new URL('./phone', import.meta.url))
  const ssePingMs =
    typeof options.ssePingMs === 'number' && options.ssePingMs > 0
      ? options.ssePingMs
      : DEFAULT_SSE_PING_MS

  const fixedPhoneToken =
    typeof options.phoneToken === 'string' && options.phoneToken.trim()
      ? options.phoneToken.trim()
      : null

  let cachedPhoneToken = fixedPhoneToken
  let phoneTokenInitPromise = fixedPhoneToken
    ? Promise.resolve(fixedPhoneToken)
    : ensurePhoneToken(dataDir)
        .then((t) => {
          cachedPhoneToken = t
          return t
        })
        .catch(() => null)

  async function getPhoneToken() {
    if (fixedPhoneToken) {
      return fixedPhoneToken
    }
    if (phoneTokenInitPromise) {
      const initial = await phoneTokenInitPromise
      phoneTokenInitPromise = null
      if (initial && existsSync(phoneTokenPath)) {
        cachedPhoneToken = initial
        return initial
      }
    }
    if (cachedPhoneToken && existsSync(phoneTokenPath)) {
      return cachedPhoneToken
    }
    cachedPhoneToken = await ensurePhoneToken(dataDir)
    return cachedPhoneToken
  }

  const locks = new Map()
  function withLock(lockKey, fn) {
    const prev = locks.get(lockKey) ?? Promise.resolve()
    const next = prev.then(fn, fn)
    const cleanup = next.finally(() => {
      if (locks.get(lockKey) === cleanup) {
        locks.delete(lockKey)
      }
    })
    locks.set(lockKey, cleanup)
    return next
  }

  function walkthroughFilePath(key) {
    return safeResolveUnder(walkthroughsDir, `${key}.json`)
  }

  function progressFilePath(gameKey) {
    return safeResolveUnder(progressDir, `${safeGameKeyFilename(gameKey)}.json`)
  }

  async function readWalkthrough(key) {
    if (!isValidWalkthroughKey(key)) return null
    const filePath = walkthroughFilePath(key)
    if (!filePath) return null
    return readJsonFile(filePath, null)
  }

  async function readProgress(gameKey) {
    if (!isValidGameKey(gameKey)) return null
    const filePath = progressFilePath(gameKey)
    if (!filePath) return null
    const raw = await readJsonFile(filePath, null)
    return normalizeProgressRecord(raw)
  }

  async function readNowPlayingStore() {
    const raw = await readJsonFile(nowPlayingPath, {})
    return {
      sessions: isPlainObject(raw?.sessions) ? raw.sessions : {},
      recent: sanitizeRecentList(raw?.recent)
    }
  }

  async function buildPhoneState(requestedGameKey = null) {
    const store = await readNowPlayingStore()
    const active = pickActiveSession(store.sessions)
    const recent = store.recent

    let targetGameKey = null
    let targetWalkthroughKey = null

    if (requestedGameKey) {
      targetGameKey = requestedGameKey
      if (active && active.gameKey === requestedGameKey) {
        targetWalkthroughKey = active.walkthroughKey ?? null
      } else {
        const recentEntry = recent.find((r) => r.gameKey === requestedGameKey)
        targetWalkthroughKey = recentEntry?.walkthroughKey ?? null
      }
    } else if (active) {
      targetGameKey = active.gameKey
      targetWalkthroughKey = active.walkthroughKey ?? null
    }

    const progress = targetGameKey ? await readProgress(targetGameKey) : null

    if (!targetWalkthroughKey && progress?.url) {
      targetWalkthroughKey = sha1Hex(progress.url)
    }

    const walkthrough = targetWalkthroughKey
      ? await readWalkthrough(targetWalkthroughKey)
      : null

    return {
      active,
      recent,
      walkthrough,
      progress
    }
  }

  const sseClients = new Set()

  function writeSseEvent(res, eventName, data) {
    if (res.destroyed || res.writableEnded) {
      return false
    }
    try {
      res.write(`event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`)
      return true
    } catch {
      return false
    }
  }

  async function notifySseClients(change = { kind: 'now-playing' }) {
    if (sseClients.size === 0) {
      return
    }
    const store = await readNowPlayingStore()
    const active = pickActiveSession(store.sessions)

    for (const client of [...sseClients]) {
      const targetGameKey = client.gameKey ?? active?.gameKey ?? null
      let shouldNotify = change.kind === 'now-playing'

      if (!shouldNotify && change.kind === 'progress') {
        shouldNotify = Boolean(
          targetGameKey && targetGameKey === change.gameKey
        )
      }

      if (!shouldNotify && change.kind === 'walkthrough') {
        let targetWtKey = null
        if (client.gameKey) {
          if (active && active.gameKey === client.gameKey) {
            targetWtKey = active.walkthroughKey ?? null
          } else {
            targetWtKey =
              store.recent.find((r) => r.gameKey === client.gameKey)
                ?.walkthroughKey ?? null
          }
        } else if (active) {
          targetWtKey = active.walkthroughKey ?? null
        }
        if (!targetWtKey && targetGameKey) {
          const prog = await readProgress(targetGameKey)
          if (prog?.url) {
            targetWtKey = sha1Hex(prog.url)
          }
        }
        shouldNotify = Boolean(
          targetWtKey && targetWtKey === change.walkthroughKey
        )
      }

      if (!shouldNotify) {
        continue
      }

      try {
        const state = await buildPhoneState(client.gameKey)
        if (!writeSseEvent(client.res, 'state', state)) {
          client.cleanup()
        }
      } catch {
        client.cleanup()
      }
    }
  }

  function closeAllSseClients() {
    for (const client of [...sseClients]) {
      client.cleanup()
      if (!client.res.destroyed && !client.res.writableEnded) {
        client.res.end()
      }
    }
  }

  function isPhoneScopedPath(pathname) {
    return PHONE_SCOPED_ROUTES.has(pathname)
  }

  async function hasValidPhoneAuth(req, url) {
    const phoneToken = await getPhoneToken()
    const queryToken = url.searchParams.get('t') || ''
    if (queryToken && tokensEqual(queryToken, phoneToken)) {
      return { ok: true, phoneToken }
    }
    const cookies = parseCookies(req.headers.cookie)
    const cookieToken = cookies.get('sk_phone') || ''
    if (cookieToken && tokensEqual(cookieToken, phoneToken)) {
      return { ok: true, phoneToken }
    }
    return { ok: false, phoneToken }
  }

  async function handlePhoneScopedRequest(req, res, url, hasBearer) {
    const pathname = url.pathname
    const method = req.method || 'GET'
    const phoneAuth = await hasValidPhoneAuth(req, url)

    if (!hasBearer && !phoneAuth.ok) {
      sendJson(res, 401, { error: 'Unauthorized' })
      return true
    }

    const staticSpec = PHONE_STATIC_FILES.get(pathname)
    if (staticSpec && method === 'GET') {
      const targetPath = safeResolveUnder(phoneDir, staticSpec.file)
      if (!targetPath || !existsSync(targetPath)) {
        sendJson(res, 404, { error: 'Not found' })
        return true
      }
      const contents = await readFile(targetPath)
      const headers = {
        'Content-Type': staticSpec.contentType,
        'Content-Length': contents.length,
        'Cache-Control': 'no-store'
      }
      if (pathname === '/m') {
        headers['Set-Cookie'] =
          `sk_phone=${phoneAuth.phoneToken}; HttpOnly; SameSite=Strict; Path=/`
      }
      res.writeHead(200, headers)
      res.end(contents)
      return true
    }

    if (pathname === '/api/phone/state' && method === 'GET') {
      const gameKeyParam = url.searchParams.get('gameKey')
      if (gameKeyParam !== null && gameKeyParam !== '') {
        if (!isValidGameKey(gameKeyParam)) {
          sendJson(res, 400, { error: 'Invalid game key' })
          return true
        }
        const state = await buildPhoneState(gameKeyParam)
        sendJson(res, 200, state)
        return true
      }
      const state = await buildPhoneState(null)
      sendJson(res, 200, state)
      return true
    }

    if (pathname === '/api/phone/progress' && method === 'POST') {
      const body = await readJsonBody(req, MAX_PROGRESS_BYTES)
      if (!isPlainObject(body)) {
        sendJson(res, 400, { error: 'Invalid payload' })
        return true
      }
      const { gameKey, url: wtUrl, stepId, checked } = body
      if (!isValidGameKey(gameKey)) {
        sendJson(res, 400, { error: 'Invalid game key' })
        return true
      }
      if (typeof wtUrl !== 'string' || !wtUrl.trim()) {
        sendJson(res, 400, { error: 'Invalid walkthrough url' })
        return true
      }
      if (typeof stepId !== 'string' || !stepId.trim()) {
        sendJson(res, 400, { error: 'Invalid stepId' })
        return true
      }
      if (typeof checked !== 'boolean') {
        sendJson(res, 400, { error: 'Invalid checked flag' })
        return true
      }

      const trimmedUrl = wtUrl.trim()
      const trimmedStepId = stepId.trim()
      const filePath = progressFilePath(gameKey)
      if (!filePath) {
        sendJson(res, 400, { error: 'Invalid game key' })
        return true
      }

      const saved = await withLock(`progress:${gameKey}`, async () => {
        const existing = await readProgress(gameKey)
        const baseChecked =
          existing && existing.url === trimmedUrl ? existing.checked : []
        const baseRoute =
          existing && existing.url === trimmedUrl
            ? existing.currentRoute
            : undefined
        const nextChecked = baseChecked.filter((id) => id !== trimmedStepId)
        if (checked) {
          nextChecked.push(trimmedStepId)
        }
        const record = {
          url: trimmedUrl,
          checked: nextChecked,
          ...(baseRoute !== undefined ? { currentRoute: baseRoute } : {}),
          updatedAt: new Date().toISOString()
        }
        await writeJsonAtomic(filePath, record)
        return record
      })

      void notifySseClients({ kind: 'progress', gameKey })
      sendJson(res, 200, saved)
      return true
    }

    if (pathname === '/api/phone/route' && method === 'POST') {
      const body = await readJsonBody(req, MAX_PROGRESS_BYTES)
      if (!isPlainObject(body)) {
        sendJson(res, 400, { error: 'Invalid payload' })
        return true
      }
      const { gameKey, url: wtUrl, currentRoute } = body
      if (!isValidGameKey(gameKey)) {
        sendJson(res, 400, { error: 'Invalid game key' })
        return true
      }
      if (typeof wtUrl !== 'string' || !wtUrl.trim()) {
        sendJson(res, 400, { error: 'Invalid walkthrough url' })
        return true
      }
      const validRoute =
        currentRoute === null || currentRoute === undefined
          ? undefined
          : typeof currentRoute === 'number' &&
              Number.isInteger(currentRoute) &&
              currentRoute >= 0
            ? currentRoute
            : null
      if (validRoute === null) {
        sendJson(res, 400, { error: 'Invalid currentRoute' })
        return true
      }

      const trimmedUrl = wtUrl.trim()
      const filePath = progressFilePath(gameKey)
      if (!filePath) {
        sendJson(res, 400, { error: 'Invalid game key' })
        return true
      }

      const saved = await withLock(`progress:${gameKey}`, async () => {
        const existing = await readProgress(gameKey)
        const baseChecked =
          existing && existing.url === trimmedUrl ? existing.checked : []
        const record = {
          url: trimmedUrl,
          checked: baseChecked,
          ...(validRoute !== undefined ? { currentRoute: validRoute } : {}),
          updatedAt: new Date().toISOString()
        }
        await writeJsonAtomic(filePath, record)
        return record
      })

      void notifySseClients({ kind: 'progress', gameKey })
      sendJson(res, 200, saved)
      return true
    }

    if (pathname === '/api/phone/events' && method === 'GET') {
      const gameKeyParam = url.searchParams.get('gameKey')
      let watchedGameKey = null
      if (gameKeyParam !== null && gameKeyParam !== '') {
        if (!isValidGameKey(gameKeyParam)) {
          sendJson(res, 400, { error: 'Invalid game key' })
          return true
        }
        watchedGameKey = gameKeyParam
      }

      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no'
      })
      res.flushHeaders?.()

      let cleaned = false
      const pingTimer = setInterval(() => {
        if (!writeSseEvent(res, 'ping', {})) {
          cleanup()
        }
      }, ssePingMs)
      pingTimer.unref?.()

      const client = {
        res,
        gameKey: watchedGameKey,
        cleanup
      }

      function cleanup() {
        if (cleaned) return
        cleaned = true
        clearInterval(pingTimer)
        sseClients.delete(client)
      }

      sseClients.add(client)
      req.on('close', cleanup)
      res.on('close', cleanup)
      res.on('error', cleanup)

      const initialState = await buildPhoneState(watchedGameKey)
      if (!cleaned && !writeSseEvent(res, 'state', initialState)) {
        cleanup()
      }
      return true
    }

    sendJson(res, 405, { error: 'Method not allowed' })
    return true
  }

  async function handleBearerRequest(req, res, url, deviceName) {
    const pathname = url.pathname
    const method = req.method || 'GET'

    if (pathname === '/api/phone/link' && method === 'GET') {
      const phoneToken = await getPhoneToken()
      const host = req.headers.host || 'localhost'
      const proto =
        req.headers['x-forwarded-proto'] === 'https' ? 'https' : 'http'
      sendJson(res, 200, {
        url: `${proto}://${host}/m?t=${encodeURIComponent(phoneToken)}`
      })
      return true
    }

    const wtMatch = pathname.match(/^\/api\/walkthroughs\/([^/]+)$/)
    if (wtMatch) {
      const key = safeDecodeSegment(wtMatch[1])
      if (!key || !isValidWalkthroughKey(key)) {
        sendJson(res, 400, { error: 'Invalid walkthrough key' })
        return true
      }
      const filePath = walkthroughFilePath(key)
      if (!filePath) {
        sendJson(res, 400, { error: 'Invalid walkthrough key' })
        return true
      }

      if (method === 'GET') {
        const stored = await readJsonFile(filePath, null)
        if (!stored) {
          sendJson(res, 404, { error: 'Walkthrough not found' })
          return true
        }
        sendJson(res, 200, stored)
        return true
      }

      if (method === 'PUT') {
        const body = await readJsonBody(req, MAX_WALKTHROUGH_BYTES)
        if (
          !isPlainObject(body) ||
          typeof body.url !== 'string' ||
          !body.url.trim() ||
          !Array.isArray(body.routes)
        ) {
          sendJson(res, 400, { error: 'Invalid walkthrough payload' })
          return true
        }

        await withLock(`walkthrough:${key}`, async () => {
          const existing = await readJsonFile(filePath, null)
          const mergedEnglish = {
            ...extractEnglishMap(existing?.english),
            ...extractEnglishMap(body.english)
          }
          const translated =
            typeof body.translated === 'boolean'
              ? body.translated
              : typeof existing?.translated === 'boolean'
                ? existing.translated
                : undefined
          const next = {
            source: body.source,
            title: typeof body.title === 'string' ? body.title : body.url,
            url: body.url,
            routes: body.routes,
            ...(translated !== undefined ? { translated } : {}),
            ...(Object.keys(mergedEnglish).length > 0
              ? { english: mergedEnglish }
              : {})
          }
          await writeJsonAtomic(filePath, next)
        })

        void notifySseClients({ kind: 'walkthrough', walkthroughKey: key })
        sendNoContent(res)
        return true
      }
    }

    const progMatch = pathname.match(/^\/api\/walkthrough-progress\/([^/]+)$/)
    if (progMatch) {
      const gameKey = safeDecodeSegment(progMatch[1])
      if (!gameKey || !isValidGameKey(gameKey)) {
        sendJson(res, 400, { error: 'Invalid game key' })
        return true
      }
      const filePath = progressFilePath(gameKey)
      if (!filePath) {
        sendJson(res, 400, { error: 'Invalid game key' })
        return true
      }

      if (method === 'GET') {
        const existing = await readProgress(gameKey)
        if (!existing) {
          sendJson(res, 404, { error: 'Progress not found' })
          return true
        }
        sendJson(res, 200, existing)
        return true
      }

      if (method === 'PUT') {
        const body = await readJsonBody(req, MAX_PROGRESS_BYTES)
        const incoming = normalizeProgressRecord(body)
        if (!incoming) {
          sendJson(res, 400, { error: 'Invalid progress payload' })
          return true
        }

        const { winner, changed } = await withLock(
          `progress:${gameKey}`,
          async () => {
            const existing = await readProgress(gameKey)
            if (
              !existing ||
              compareIsoTimestamps(incoming.updatedAt, existing.updatedAt) > 0
            ) {
              await writeJsonAtomic(filePath, incoming)
              return { winner: incoming, changed: true }
            }
            return { winner: existing, changed: false }
          }
        )

        if (changed) {
          void notifySseClients({ kind: 'progress', gameKey })
        }
        sendJson(res, 200, winner)
        return true
      }
    }

    if (pathname === '/api/now-playing') {
      if (method === 'GET') {
        const store = await readNowPlayingStore()
        sendJson(res, 200, {
          active: pickActiveSession(store.sessions),
          recent: store.recent
        })
        return true
      }

      if (method === 'PUT') {
        const body = await readJsonBody(req, MAX_NOW_PLAYING_BYTES)
        if (!isPlainObject(body)) {
          sendJson(res, 400, { error: 'Invalid now-playing payload' })
          return true
        }
        const gameKey = body.gameKey
        const title = typeof body.title === 'string' ? body.title.trim() : ''
        const device =
          (typeof body.device === 'string' ? body.device.trim() : '') ||
          (deviceName && deviceName !== 'unknown' ? deviceName : '')
        const startedAt =
          typeof body.startedAt === 'string' && body.startedAt.trim()
            ? body.startedAt.trim()
            : typeof body.startedAt === 'number' &&
                Number.isFinite(body.startedAt)
              ? new Date(body.startedAt).toISOString()
              : ''

        if (!isValidGameKey(gameKey) || !title || !device || !startedAt) {
          sendJson(res, 400, {
            error: 'Missing or invalid gameKey, title, device, or startedAt'
          })
          return true
        }

        let walkthroughKey = null
        if (body.walkthroughKey !== undefined && body.walkthroughKey !== null) {
          if (!isValidWalkthroughKey(body.walkthroughKey)) {
            sendJson(res, 400, { error: 'Invalid walkthroughKey' })
            return true
          }
          walkthroughKey = body.walkthroughKey
        }

        let routeIndex = null
        if (body.routeIndex !== undefined && body.routeIndex !== null) {
          if (
            typeof body.routeIndex !== 'number' ||
            !Number.isInteger(body.routeIndex) ||
            body.routeIndex < 0
          ) {
            sendJson(res, 400, { error: 'Invalid routeIndex' })
            return true
          }
          routeIndex = body.routeIndex
        }

        const routeText =
          typeof body.routeText === 'string' && body.routeText.trim()
            ? body.routeText.trim()
            : null
        const coverUrl =
          typeof body.coverUrl === 'string' && body.coverUrl.trim()
            ? body.coverUrl.trim()
            : undefined

        const now = new Date().toISOString()

        await withLock('now-playing', async () => {
          const store = await readNowPlayingStore()
          store.sessions[device] = {
            gameKey,
            title,
            ...(coverUrl ? { coverUrl } : {}),
            walkthroughKey,
            routeText,
            routeIndex,
            device,
            startedAt,
            _updatedAt: now
          }

          const existingRecent = store.recent.find(
            (item) => item.gameKey === gameKey
          )
          const recentEntry = {
            gameKey,
            title,
            ...(coverUrl
              ? { coverUrl }
              : existingRecent?.coverUrl
                ? { coverUrl: existingRecent.coverUrl }
                : {}),
            ...(walkthroughKey
              ? { walkthroughKey }
              : existingRecent?.walkthroughKey
                ? { walkthroughKey: existingRecent.walkthroughKey }
                : {}),
            lastPlayedAt: now
          }
          store.recent = [
            recentEntry,
            ...store.recent.filter((item) => item.gameKey !== gameKey)
          ].slice(0, MAX_RECENT_GAMES)

          await writeJsonAtomic(nowPlayingPath, store)
        })

        void notifySseClients({ kind: 'now-playing' })
        sendNoContent(res)
        return true
      }

      if (method === 'DELETE') {
        const device =
          (url.searchParams.get('device') || '').trim() ||
          (deviceName && deviceName !== 'unknown' ? deviceName : '')
        if (!device) {
          sendJson(res, 400, { error: 'Missing device parameter' })
          return true
        }

        const now = new Date().toISOString()
        const hadSession = await withLock('now-playing', async () => {
          const store = await readNowPlayingStore()
          const ended = store.sessions[device]
          if (!ended) {
            return false
          }
          delete store.sessions[device]
          const existingRecent = store.recent.find(
            (item) => item.gameKey === ended.gameKey
          )
          const recentEntry = {
            gameKey: ended.gameKey,
            title: ended.title,
            ...(ended.coverUrl
              ? { coverUrl: ended.coverUrl }
              : existingRecent?.coverUrl
                ? { coverUrl: existingRecent.coverUrl }
                : {}),
            ...(ended.walkthroughKey
              ? { walkthroughKey: ended.walkthroughKey }
              : existingRecent?.walkthroughKey
                ? { walkthroughKey: existingRecent.walkthroughKey }
                : {}),
            lastPlayedAt: now
          }
          store.recent = [
            recentEntry,
            ...store.recent.filter((item) => item.gameKey !== ended.gameKey)
          ].slice(0, MAX_RECENT_GAMES)
          await writeJsonAtomic(nowPlayingPath, store)
          return true
        })

        if (hadSession) {
          void notifySseClients({ kind: 'now-playing' })
        }
        sendNoContent(res)
        return true
      }
    }

    return false
  }

  return {
    getPhoneToken,
    isPhoneScopedPath,
    handlePhoneScopedRequest,
    handleBearerRequest,
    closeAllSseClients,
    getSseClientCount: () => sseClients.size
  }
}
