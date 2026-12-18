import { createHash } from 'crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'graceful-fs'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { nativeImage, net } from 'electron'
import { appFolder } from '../constants/paths'
import {
  clearImagesCache,
  getImageFromCache,
  initImagesCache,
  removeImageFromCache
} from '../images_cache'
import { parseImageCacheUrl } from '../images_cache_resize'

const imagesCachePath = join(appFolder, 'images-cache')
const jpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const resizedJpegBytes = Buffer.from([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x01])
const pngBytes = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00
])
const resizedPngBytes = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01
])
const webpBytes = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x00
])

function imageCacheUrl(url: string): string {
  return `imagecache://${encodeURIComponent(url)}`
}

function digestOf(url: string): string {
  return createHash('sha256').update(url).digest('hex')
}

async function waitForFile(
  filePath: string,
  timeoutMs = 500
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (existsSync(filePath)) {
      return true
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  return existsSync(filePath)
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

    expect(await waitForFile(join(imagesCachePath, digestOf(url)))).toBe(true)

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

  it('does not cache a download that ended before its Content-Length', async () => {
    const url = 'https://t.vndb.org/cv/31/79031.jpg'
    const respond = (length: number) =>
      new Response(new Uint8Array(jpegBytes), {
        status: 200,
        headers: {
          'content-type': 'image/jpeg',
          'content-length': String(length)
        }
      })
    mockFetch.mockResolvedValueOnce(respond(jpegBytes.length + 1))

    const cut = await getImageFromCache(imageCacheUrl(url))
    expect(cut.status).toBe(404)
    expect(await waitForFile(join(imagesCachePath, digestOf(url)), 100)).toBe(
      false
    )

    removeImageFromCache(url) // forget the one-minute retry delay
    mockFetch.mockResolvedValueOnce(respond(jpegBytes.length))
    const full = await getImageFromCache(imageCacheUrl(url))
    expect(full.status).toBe(200)
  })

  it('does not write permanent .err disk markers for transient 503/network errors, but does for 404', async () => {
    const transientUrl = 'https://t.vndb.org/sf/90/transient.jpg'
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 503 }))

    const res503 = await getImageFromCache(imageCacheUrl(transientUrl))
    expect(res503.status).toBe(404)
    await new Promise((resolve) => setTimeout(resolve, 40))
    expect(
      existsSync(`${join(imagesCachePath, digestOf(transientUrl))}.err`)
    ).toBe(false)

    const notFoundUrl = 'https://t.vndb.org/sf/90/missing.jpg'
    mockFetch.mockResolvedValueOnce(new Response(null, { status: 404 }))

    const res404 = await getImageFromCache(imageCacheUrl(notFoundUrl))
    expect(res404.status).toBe(404)
    expect(
      await waitForFile(`${join(imagesCachePath, digestOf(notFoundUrl))}.err`)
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

  it('releases an active slot only after the last reader leaves, without marking a network failure', async () => {
    const url = imageCacheUrl('https://test.invalid/shared.jpg')
    const first = new AbortController()
    const second = new AbortController()
    let network!: AbortSignal
    mockFetch.mockImplementationOnce(
      (_url: string, { signal }: { signal: AbortSignal }) => {
        network = signal
        return new Promise<Response>((_, reject) => {
          signal.addEventListener('abort', () => reject(new Error('aborted')))
        })
      }
    )
    const a = getImageFromCache(url, first.signal)
    const b = getImageFromCache(url + '?w=320', second.signal)
    await Promise.resolve()
    expect(mockFetch).toHaveBeenCalledTimes(1)
    first.abort()
    expect((await a).status).toBe(499)
    expect(network.aborted).toBe(false)
    second.abort()
    expect((await b).status).toBe(499)
    expect(network.aborted).toBe(true)
    mockFetch.mockResolvedValueOnce(new Response(new Uint8Array(jpegBytes)))
    expect((await getImageFromCache(url)).status).toBe(200)
    expect(mockFetch).toHaveBeenCalledTimes(2)
  })

  describe('width hint downscaling (?w=)', () => {
    let createFromBufferMock: jest.Mock
    const origCreateFromBuffer = (
      nativeImage as unknown as { createFromBuffer?: unknown }
    ).createFromBuffer

    beforeEach(() => {
      createFromBufferMock = jest.fn()
      ;(
        nativeImage as unknown as { createFromBuffer: jest.Mock }
      ).createFromBuffer = createFromBufferMock
    })

    afterEach(() => {
      ;(
        nativeImage as unknown as { createFromBuffer?: unknown }
      ).createFromBuffer = origCreateFromBuffer
    })

    it('parses ?w=<px> without mangling encoded query strings in target URLs', () => {
      const target = 'https://example.com/cover.jpg?size=large&v=2'
      expect(
        parseImageCacheUrl(`imagecache://${encodeURIComponent(target)}?w=320`)
      ).toEqual({ realUrl: target, width: 320 })

      expect(
        parseImageCacheUrl(`imagecache://${encodeURIComponent(target)}`)
      ).toEqual({ realUrl: target, width: null })

      expect(
        parseImageCacheUrl(
          `imagecache://${encodeURIComponent('file:///tmp/cover.png')}?w=480`
        )
      ).toEqual({ realUrl: 'file:///tmp/cover.png', width: 480 })
    })

    it('downscales JPEG on first ?w= request, caches .w<width> on disk, and serves from disk thereafter', async () => {
      const url = 'https://t.vndb.org/sf/90/large-cover.jpg'
      mockFetch.mockResolvedValueOnce(
        new Response(new Uint8Array(jpegBytes), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' }
        })
      )

      const resizeMock = jest.fn().mockReturnValue({
        isEmpty: () => false,
        toJPEG: () => resizedJpegBytes,
        toPNG: () => resizedPngBytes
      })
      createFromBufferMock.mockReturnValue({
        isEmpty: () => false,
        getSize: () => ({ width: 800, height: 1200 }),
        resize: resizeMock
      })

      const res = await getImageFromCache(`${imageCacheUrl(url)}?w=320`)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('image/jpeg')
      expect(Buffer.from(await res.arrayBuffer())).toEqual(resizedJpegBytes)
      expect(resizeMock).toHaveBeenCalledWith({ width: 320, quality: 'good' })
      expect(createFromBufferMock).toHaveBeenCalledTimes(1)

      const resizedDiskPath = join(imagesCachePath, `${digestOf(url)}.w320`)
      expect(await waitForFile(resizedDiskPath)).toBe(true)

      // Second request serves directly from cached .w320 without re-decoding
      const cachedRes = await getImageFromCache(`${imageCacheUrl(url)}?w=320`)
      expect(cachedRes.status).toBe(200)
      expect(Buffer.from(await cachedRes.arrayBuffer())).toEqual(
        resizedJpegBytes
      )
      expect(createFromBufferMock).toHaveBeenCalledTimes(1)

      // removeImageFromCache removes both original and resized variant
      removeImageFromCache(url)
      expect(existsSync(resizedDiskPath)).toBe(false)
    })

    it('never upscales when source width <= requested width', async () => {
      const url = 'https://t.vndb.org/sf/90/small-cover.png'
      mockFetch.mockResolvedValueOnce(
        new Response(new Uint8Array(pngBytes), {
          status: 200,
          headers: { 'content-type': 'image/png' }
        })
      )

      const resizeMock = jest.fn()
      createFromBufferMock.mockReturnValue({
        isEmpty: () => false,
        getSize: () => ({ width: 200, height: 300 }),
        resize: resizeMock
      })

      const res = await getImageFromCache(`${imageCacheUrl(url)}?w=320`)
      expect(res.status).toBe(200)
      expect(Buffer.from(await res.arrayBuffer())).toEqual(pngBytes)
      expect(resizeMock).not.toHaveBeenCalled()
      await new Promise((resolve) => setTimeout(resolve, 40))
      expect(existsSync(join(imagesCachePath, `${digestOf(url)}.w320`))).toBe(
        false
      )
    })

    it('detects WebP and falls back to original without calling nativeImage', async () => {
      const url = 'https://t.vndb.org/sf/90/cover.webp'
      mockFetch.mockResolvedValueOnce(
        new Response(new Uint8Array(webpBytes), {
          status: 200,
          headers: { 'content-type': 'image/webp' }
        })
      )

      const res = await getImageFromCache(`${imageCacheUrl(url)}?w=320`)
      expect(res.status).toBe(200)
      expect(res.headers.get('content-type')).toBe('image/webp')
      expect(Buffer.from(await res.arrayBuffer())).toEqual(webpBytes)
      expect(createFromBufferMock).not.toHaveBeenCalled()
    })

    it('falls back to original if nativeImage decode fails or throws', async () => {
      const url = 'https://t.vndb.org/sf/90/corrupt-decode.jpg'
      mockFetch.mockResolvedValueOnce(
        new Response(new Uint8Array(jpegBytes), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' }
        })
      )
      createFromBufferMock.mockReturnValue({
        isEmpty: () => true,
        getSize: () => ({ width: 0, height: 0 })
      })

      const res = await getImageFromCache(`${imageCacheUrl(url)}?w=320`)
      expect(res.status).toBe(200)
      expect(Buffer.from(await res.arrayBuffer())).toEqual(jpegBytes)
    })

    it('downscales and caches local file:// PNG covers with ?w=', async () => {
      const localFile = join(appFolder, 'test-local-cover.png')
      writeFileSync(localFile, pngBytes)
      try {
        createFromBufferMock.mockReturnValue({
          isEmpty: () => false,
          getSize: () => ({ width: 600, height: 800 }),
          resize: () => ({
            isEmpty: () => false,
            toPNG: () => resizedPngBytes,
            toJPEG: () => resizedJpegBytes
          })
        })

        const fileUrl = pathToFileURL(localFile).href
        const reqUrl = `${imageCacheUrl(fileUrl)}?w=320`

        const first = await getImageFromCache(reqUrl)
        expect(first.status).toBe(200)
        expect(first.headers.get('content-type')).toBe('image/png')
        expect(Buffer.from(await first.arrayBuffer())).toEqual(resizedPngBytes)
        expect(createFromBufferMock).toHaveBeenCalledTimes(1)

        await new Promise((resolve) => setTimeout(resolve, 60))

        // Second request serves from cached resized copy without re-decoding
        const second = await getImageFromCache(reqUrl)
        expect(second.status).toBe(200)
        expect(Buffer.from(await second.arrayBuffer())).toEqual(resizedPngBytes)
        expect(createFromBufferMock).toHaveBeenCalledTimes(1)
      } finally {
        rmSync(localFile, { force: true })
      }
    })
  })
})
