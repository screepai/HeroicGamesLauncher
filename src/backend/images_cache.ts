import {
  existsSync,
  mkdirSync,
  statSync,
  unlinkSync,
  rmSync
} from 'graceful-fs'
import { createHash } from 'crypto'
import { readFile, rename, stat, unlink, writeFile } from 'fs/promises'
import { extname, join } from 'path'
import { fileURLToPath } from 'url'
import { net, protocol } from 'electron'
import { appFolder } from './constants/paths'
import {
  downscaleImageBuffer,
  getLocalResizedCachePath,
  getResizedCachePath,
  parseImageCacheUrl,
  removeResizedVariants
} from './images_cache_resize'

const imagesCachePath = join(appFolder, 'images-cache')

const localImageMimeTypes: Record<string, string> = {
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp'
}

const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable'
const PERMANENT_FAILED_STATUSES = new Set([400, 403, 404, 410])
const PERMANENT_FAILED_MARKER_TTL_MS = 60 * 60 * 1000 // 1 hour
const TRANSIENT_FAILED_TTL_MS = 60 * 1000 // 1 minute (in-memory only)
const DOWNLOAD_TIMEOUT_MS = 20_000
const MAX_CONCURRENT_DOWNLOADS = 16

function detectImageMimeType(data: Buffer): string {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8) {
    return 'image/jpeg'
  }
  if (
    data.length >= 8 &&
    data[0] === 0x89 &&
    data.subarray(1, 4).toString('ascii') === 'PNG'
  ) {
    return 'image/png'
  }
  if (data.length >= 6 && data.subarray(0, 4).toString('ascii') === 'GIF8') {
    return 'image/gif'
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString('ascii') === 'RIFF' &&
    data.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp'
  }
  if (
    data.length >= 12 &&
    data.subarray(4, 8).toString('ascii') === 'ftyp' &&
    data.subarray(8, 12).toString('ascii').startsWith('avif')
  ) {
    return 'image/avif'
  }
  const start = data.subarray(0, 64).toString('utf8').trim()
  if (start.startsWith('<svg') || start.startsWith('<?xml')) {
    return 'image/svg+xml'
  }
  return 'application/octet-stream'
}

function createImageResponse(
  data: Buffer,
  contentType: string,
  immutable: boolean
): Response {
  // Response copies its input. Pass a view into the exact buffer range.
  const bytes =
    data.buffer instanceof ArrayBuffer
      ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      : new Uint8Array(data)
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Cache-Control': immutable ? IMMUTABLE_CACHE_CONTROL : 'no-cache'
    }
  })
}

async function readImageFile(
  filePath: string
): Promise<{ data: Buffer; contentType: string } | null> {
  try {
    const data = await readFile(filePath)
    if (data.length === 0) {
      return null
    }
    const contentType =
      localImageMimeTypes[extname(filePath).toLowerCase()] ??
      detectImageMimeType(data)
    return { data, contentType }
  } catch {
    return null
  }
}

async function responseFromFile(
  filePath: string,
  immutable: boolean
): Promise<Response | null> {
  const loaded = await readImageFile(filePath)
  if (!loaded) {
    return null
  }
  return createImageResponse(loaded.data, loaded.contentType, immutable)
}

function createMaybeResizedResponse(
  data: Buffer,
  contentType: string,
  width: number | null,
  resizedCachePath: string | null,
  immutable: boolean
): Response {
  if (width !== null && resizedCachePath !== null) {
    const resized = downscaleImageBuffer(data, width)
    if (resized) {
      persistCacheFile(resizedCachePath, resized.data)
      return createImageResponse(resized.data, resized.contentType, immutable)
    }
  }
  return createImageResponse(data, contentType, immutable)
}

export const initImagesCache = () => {
  // make sure we have a folder to store the cache
  if (!existsSync(imagesCachePath)) {
    mkdirSync(imagesCachePath, { recursive: true })
  }

  // use a fake protocol for images we want to cache
  protocol.handle('imagecache', (request) => {
    return getImageFromCache(request.url, request.signal)
  })
}

interface DownloadedImage {
  data: Buffer
  contentType: string
}

interface SlotWaiter {
  grant: () => void
  cancel: () => void
}

interface ImageDownload {
  controller: AbortController
  readers: number
  result: Promise<DownloadedImage | null>
}

const pending = new Map<string, ImageDownload>()
const transientFailures = new Map<string, number>()
let activeDownloads = 0
let tmpFileCounter = 0
const waitQueue: SlotWaiter[] = []

async function acquireSlot(signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) {
    return false
  }
  if (activeDownloads < MAX_CONCURRENT_DOWNLOADS) {
    activeDownloads++
    return true
  }
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      const idx = waitQueue.indexOf(waiter)
      if (idx !== -1) {
        waitQueue.splice(idx, 1)
      }
      resolve(false)
    }
    const waiter: SlotWaiter = {
      grant: () => {
        signal?.removeEventListener('abort', onAbort)
        activeDownloads++
        resolve(true)
      },
      cancel: () => {
        signal?.removeEventListener('abort', onAbort)
        resolve(false)
      }
    }
    waitQueue.push(waiter)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

function releaseSlot(): void {
  activeDownloads = Math.max(0, activeDownloads - 1)
  const next = waitQueue.shift()
  if (next) next.grant()
}

function failedMarkerPath(digest: string): string {
  return `${join(imagesCachePath, digest)}.err`
}

function isRecentlyFailed(digest: string): boolean {
  const transientAt = transientFailures.get(digest)
  if (transientAt !== undefined) {
    if (Date.now() - transientAt < TRANSIENT_FAILED_TTL_MS) {
      return true
    }
    transientFailures.delete(digest)
  }

  const marker = failedMarkerPath(digest)
  if (!existsSync(marker)) return false
  try {
    const { mtimeMs } = statSync(marker)
    return Date.now() - mtimeMs < PERMANENT_FAILED_MARKER_TTL_MS
  } catch {
    return false
  }
}

function markPermanentFailed(digest: string): void {
  writeFile(failedMarkerPath(digest), '').catch(() => {
    // ignore — best-effort marker
  })
}

function markTransientFailed(digest: string): void {
  // Sweep in insertion order, including failures that are never retried.
  const now = Date.now()
  for (const [key, timestamp] of transientFailures) {
    if (now - timestamp < TRANSIENT_FAILED_TTL_MS) break
    transientFailures.delete(key)
  }
  transientFailures.set(digest, now)
}

function persistCacheFile(cachePath: string, data: Buffer): void {
  const tmpPath = `${cachePath}.${process.pid}.${++tmpFileCounter}.tmp`
  writeFile(tmpPath, data)
    .then(() => rename(tmpPath, cachePath))
    .catch(() => {
      unlink(tmpPath).catch(() => {
        // ignore cleanup error
      })
    })
}

function resolveContentType(headerValue: string | null, data: Buffer): string {
  const normalized = headerValue?.split(';')[0]?.trim().toLowerCase()
  if (normalized && normalized.startsWith('image/')) {
    return normalized
  }
  return detectImageMimeType(data)
}

// Fetch via Chromium's network stack (HTTP/2 + IPv6 Happy Eyeballs + pooling)
// and persist atomically to disk in the background so responses aren't blocked
// on a write-then-read round-trip.
async function fetchAndCacheImage(
  realUrl: string,
  digest: string,
  cachePath: string,
  signal: AbortSignal
): Promise<DownloadedImage | null> {
  const marker = failedMarkerPath(digest)
  if (existsSync(marker)) {
    try {
      unlinkSync(marker)
    } catch {
      // ignore
    }
  }
  transientFailures.delete(digest)

  const timeoutController = new AbortController()
  const timeoutId = setTimeout(
    () => timeoutController.abort(),
    DOWNLOAD_TIMEOUT_MS
  )
  try {
    const response = await net.fetch(realUrl, {
      signal: AbortSignal.any([signal, timeoutController.signal]),
      redirect: 'follow'
    })
    if (signal.aborted) return null
    if (!response.ok) {
      if (PERMANENT_FAILED_STATUSES.has(response.status)) {
        markPermanentFailed(digest)
      } else {
        markTransientFailed(digest)
      }
      return null
    }
    const data = Buffer.from(await response.arrayBuffer())
    if (signal.aborted) return null
    // A dropped connection can end the body early without an error. Caching
    // that would show a half-drawn cover for good. (Content-Length counts
    // compressed bytes when there is a Content-Encoding.)
    const expectedLength = response.headers.get('content-encoding')
      ? 0
      : Number(response.headers.get('content-length'))
    if (data.length === 0 || data.length < expectedLength) {
      markTransientFailed(digest)
      return null
    }
    const contentType = resolveContentType(
      response.headers.get('content-type'),
      data
    )
    persistCacheFile(cachePath, data)
    return { data, contentType }
  } catch {
    if (!signal.aborted) markTransientFailed(digest)
    return null
  } finally {
    clearTimeout(timeoutId)
  }
}

// Share queued work as well as active fetches. A virtualized cover and the
// newly opened game page can ask for different widths of the same URL.
async function downloadImage(
  realUrl: string,
  digest: string,
  cachePath: string,
  signal: AbortSignal
) {
  if (!(await acquireSlot(signal))) return null
  try {
    if (signal.aborted) return null
    return await fetchAndCacheImage(realUrl, digest, cachePath, signal)
  } finally {
    releaseSlot()
  }
}

function readDownload(
  digest: string,
  job: ImageDownload,
  signal?: AbortSignal
) {
  job.readers++
  if (!signal) return job.result
  return new Promise<DownloadedImage | null>((resolve, reject) => {
    const onAbort = () => {
      // An abandoned page must not hold the entire download pool until timeout.
      if (--job.readers === 0 && pending.get(digest) === job) {
        pending.delete(digest)
        job.controller.abort()
      }
      resolve(null)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    job.result
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', onAbort))
  })
}

export const getImageFromCache = async (
  url: string,
  signal?: AbortSignal
): Promise<Response> => {
  if (signal?.aborted) return new Response(null, { status: 499 })
  const { realUrl, width } = parseImageCacheUrl(url)

  // Local images can't be loaded directly by the renderer while it's served
  // from the dev server (http origin), so proxy them through this protocol too.
  if (realUrl.startsWith('file://')) {
    try {
      const localPath = fileURLToPath(realUrl)
      let resizedPath: string | null = null
      if (width !== null) {
        const { mtimeMs, size } = await stat(localPath)
        if (signal?.aborted) return new Response(null, { status: 499 })
        resizedPath = getLocalResizedCachePath(
          imagesCachePath,
          realUrl,
          mtimeMs,
          size,
          width
        )
        if (existsSync(resizedPath)) {
          const cachedResized = await responseFromFile(resizedPath, false)
          if (cachedResized) {
            return cachedResized
          }
          try {
            unlinkSync(resizedPath)
          } catch {
            // ignore
          }
        }
      }
      const loaded = await readImageFile(localPath)
      if (signal?.aborted) return new Response(null, { status: 499 })
      if (!loaded) {
        return new Response(null, { status: 404 })
      }
      return createMaybeResizedResponse(
        loaded.data,
        loaded.contentType,
        width,
        resizedPath,
        false
      )
    } catch {
      return new Response(null, { status: 404 })
    }
  }

  // digest of the image url for the file name
  const digest = createHash('sha256').update(realUrl).digest('hex')
  const cachePath = join(imagesCachePath, digest)
  const resizedCachePath =
    width !== null ? getResizedCachePath(cachePath, width) : null

  // Serve resized variant directly from disk cache when requested
  if (resizedCachePath && existsSync(resizedCachePath)) {
    const cachedResized = await responseFromFile(resizedCachePath, true)
    if (cachedResized) {
      return cachedResized
    }
    try {
      unlinkSync(resizedCachePath)
    } catch {
      // ignore
    }
  }

  // Serve from disk cache (self-heal corrupt 0-byte files by re-fetching)
  if (existsSync(cachePath)) {
    const loaded = await readImageFile(cachePath)
    if (signal?.aborted) return new Response(null, { status: 499 })
    if (loaded) {
      return createMaybeResizedResponse(
        loaded.data,
        loaded.contentType,
        width,
        resizedCachePath,
        true
      )
    }
    try {
      unlinkSync(cachePath)
    } catch {
      // ignore
    }
  }

  // Not a downloadable URL
  if (!realUrl.startsWith('http')) {
    return new Response(null, { status: 404 })
  }

  // Skip recently failed downloads
  if (isRecentlyFailed(digest)) {
    return new Response(null, { status: 404 })
  }

  if (signal?.aborted) return new Response(null, { status: 499 })
  let job = pending.get(digest)
  if (!job) {
    const controller = new AbortController()
    const result = downloadImage(
      realUrl,
      digest,
      cachePath,
      controller.signal
    ).finally(() => {
      if (pending.get(digest)?.controller === controller) pending.delete(digest)
    })
    job = { controller, readers: 0, result }
    pending.set(digest, job)
  }
  const result = await readDownload(digest, job, signal)
  if (signal?.aborted) return new Response(null, { status: 499 })
  if (result) {
    return createMaybeResizedResponse(
      result.data,
      result.contentType,
      width,
      resizedCachePath,
      true
    )
  }
  // 404 triggers frontend fallback
  return new Response(null, { status: 404 })
}

// Wipe all cached images
export function clearImagesCache(): void {
  if (!existsSync(imagesCachePath)) return
  try {
    rmSync(imagesCachePath, { recursive: true, force: true })
    mkdirSync(imagesCachePath, { recursive: true })
  } catch {
    // ignore
  }
  for (const job of pending.values()) job.controller.abort()
  pending.clear()
  transientFailures.clear()
  while (waitQueue.length > 0) {
    waitQueue.shift()?.cancel()
  }
}

// Purge one cached image
export function removeImageFromCache(url: string): void {
  const digest = createHash('sha256').update(url).digest('hex')
  transientFailures.delete(digest)
  const cachePath = join(imagesCachePath, digest)
  if (existsSync(cachePath)) {
    try {
      unlinkSync(cachePath)
    } catch {
      // ignore
    }
  }
  const marker = `${cachePath}.err`
  if (existsSync(marker)) {
    try {
      unlinkSync(marker)
    } catch {
      // ignore
    }
  }
  removeResizedVariants(imagesCachePath, digest)
}
