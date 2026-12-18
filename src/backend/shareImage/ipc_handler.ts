import { net, nativeImage } from 'electron'
import { addHandler } from 'backend/ipc'

const MAX_CACHE_ENTRIES = 50
const MAX_SOURCE_BYTES = 15 * 1024 * 1024
const FETCH_TIMEOUT_MS = 10_000

// Insertion-ordered Map used as a small LRU: re-inserting on read keeps the
// most recently used entries at the end, the oldest is evicted first.
const coverCache = new Map<string, string>()

function cacheGet(key: string): string | undefined {
  const hit = coverCache.get(key)
  if (hit !== undefined) {
    coverCache.delete(key)
    coverCache.set(key, hit)
  }
  return hit
}

function cacheSet(key: string, value: string) {
  coverCache.delete(key)
  coverCache.set(key, value)
  while (coverCache.size > MAX_CACHE_ENTRIES) {
    const oldest = coverCache.keys().next().value
    if (oldest === undefined) break
    coverCache.delete(oldest)
  }
}

async function loadCoverDataUrl(
  url: string,
  maxWidth: number
): Promise<string | null> {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const response = await net.fetch(url, {
      signal: controller.signal,
      redirect: 'follow'
    })
    if (!response.ok) return null
    const data = Buffer.from(await response.arrayBuffer())
    if (data.length === 0 || data.length > MAX_SOURCE_BYTES) return null

    let image = nativeImage.createFromBuffer(data)
    if (image.isEmpty()) return null
    if (image.getSize().width > maxWidth) {
      image = image.resize({ width: maxWidth, quality: 'good' })
    }

    const isPng = response.headers.get('content-type')?.includes('png') ?? false
    return isPng
      ? `data:image/png;base64,${image.toPNG().toString('base64')}`
      : `data:image/jpeg;base64,${image.toJPEG(90).toString('base64')}`
  } catch {
    return null
  } finally {
    clearTimeout(timeout)
  }
}

/**
 * Remote covers taint a canvas, which blocks PNG export. The renderer asks
 * for a same-origin data URL instead; null means "draw a placeholder".
 */
addHandler('shareImage.coverDataUrl', async (_event, url, maxWidth) => {
  if (typeof url !== 'string' || !/^(https?|file):\/\//i.test(url)) return null
  const width = Math.min(1600, Math.max(32, Math.round(Number(maxWidth) || 0)))
  const cacheKey = `${width}|${url}`
  const cached = cacheGet(cacheKey)
  if (cached) return cached

  const dataUrl = await loadCoverDataUrl(url, width)
  if (dataUrl) cacheSet(cacheKey, dataUrl)
  return dataUrl
})
