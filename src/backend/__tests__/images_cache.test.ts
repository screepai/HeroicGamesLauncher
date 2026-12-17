import { createHash } from 'crypto'
import { existsSync, mkdirSync, writeFileSync } from 'graceful-fs'
import { join } from 'path'
import { net } from 'electron'
import { appFolder } from '../constants/paths'
import {
  clearImagesCache,
  getImageFromCache,
  initImagesCache
} from '../images_cache'

const imagesCachePath = join(appFolder, 'images-cache')
const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])

function imageCacheUrl(url: string): string {
  return `imagecache://${encodeURIComponent(url)}`
}

function digestOf(url: string): string {
  return createHash('sha256').update(url).digest('hex')
}

async function flushMicrotasks(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 25))
}

describe('images_cache', () => {
  let mockFetch: jest.SpyInstance

  beforeEach(() => {
    jest.clearAllMocks()
    mockFetch = jest.spyOn(net, 'fetch')
    initImagesCache()
    clearImagesCache()
  })

  afterAll(() => {
    clearImagesCache()
  })

  it('fetches via Electron net.fetch, returns immutable cached response immediately, and persists to disk', async () => {
    const url = 'https://t.vndb.org/sf/90/190.jpg'
    mockFetch.mockResolvedValueOnce(
      new Response(new Uint8Array(jpegBytes), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' }
      })
    )

    const res = await getImageFromCache(imageCacheUrl(url))
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('image/jpeg')
    expect(res.headers.get('cache-control')).toContain('immutable')
    expect(Buffer.from(await res.arrayBuffer())).toEqual(jpegBytes)
    expect(mockFetch).toHaveBeenCalledTimes(1)

    await flushMicrotasks()
    expect(existsSync(join(imagesCachePath, digestOf(url)))).toBe(true)

    // Second request serves straight from disk cache without another fetch
    const cachedRes = await getImageFromCache(imageCacheUrl(url))
    expect(cachedRes.status).toBe(200)
    expect(Buffer.from(await cachedRes.arrayBuffer())).toEqual(jpegBytes)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('self-heals corrupt 0-byte cached files by re-fetching', async () => {
    const url = 'https://t.vndb.org/sf/90/empty.jpg'
    mkdirSync(imagesCachePath, { recursive: true })
    writeFileSync(join(imagesCachePath, digestOf(url)), Buffer.alloc(0))

    mockFetch.mockResolvedValueOnce(
      new Response(new Uint8Array(jpegBytes), {
        status: 200,
        headers: { 'content-type': 'image/jpeg' }
      })
    )

    const res = await getImageFromCache(imageCacheUrl(url))
    expect(res.status).toBe(200)
    expect(Buffer.from(await res.arrayBuffer())).toEqual(jpegBytes)
    expect(mockFetch).toHaveBeenCalledTimes(1)
  })

  it('does not write permanent .err disk markers for transient 503/network errors, but does for 404', async () => {
    const transientUrl = 'https://t.vndb.org/sf/90/transient.jpg'
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 503 }))

    const res503 = await getImageFromCache(imageCacheUrl(transientUrl))
    expect(res503.status).toBe(404)
    await flushMicrotasks()
    expect(
      existsSync(`${join(imagesCachePath, digestOf(transientUrl))}.err`)
    ).toBe(false)

    const notFoundUrl = 'https://t.vndb.org/sf/90/missing.jpg'
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 404 }))

    const res404 = await getImageFromCache(imageCacheUrl(notFoundUrl))
    expect(res404.status).toBe(404)
    await flushMicrotasks()
    expect(
      existsSync(`${join(imagesCachePath, digestOf(notFoundUrl))}.err`)
    ).toBe(true)
  })

  it('drops aborted requests out of the queue without blocking subsequent fetches', async () => {
    const resolvers: Array<() => void> = []
    mockFetch.mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          resolvers.push(() =>
            resolve(
              new Response(new Uint8Array(jpegBytes), {
                status: 200,
                headers: { 'content-type': 'image/jpeg' }
              })
            )
          )
        })
    )

    // Saturate all 16 concurrent slots
    const activePromises = Array.from({ length: 16 }, (_, i) =>
      getImageFromCache(imageCacheUrl(`https://t.vndb.org/sf/active-${i}.jpg`))
    )

    // Queue a 17th request and abort it immediately
    const controller = new AbortController()
    const queuedAborted = getImageFromCache(
      imageCacheUrl('https://t.vndb.org/sf/queued-aborted.jpg'),
      controller.signal
    )
    controller.abort()

    const abortedRes = await queuedAborted
    expect(abortedRes.status).toBe(499)

    // Release active fetches cleanly
    for (const resolve of resolvers) resolve()
    const results = await Promise.all(activePromises)
    expect(results.every((r) => r.status === 200)).toBe(true)
    expect(mockFetch).toHaveBeenCalledTimes(16)
  })
})
