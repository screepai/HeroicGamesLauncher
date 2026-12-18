import { createHash } from 'crypto'
import { readdirSync, unlinkSync } from 'graceful-fs'
import { join } from 'path'
import { nativeImage } from 'electron'

const MIN_RESIZE_WIDTH = 16
const MAX_RESIZE_WIDTH = 4096
const RESIZED_JPEG_QUALITY = 85

export interface ParsedImageCacheUrl {
  realUrl: string
  width: number | null
}

/**
 * Parses `imagecache://<encodeURIComponent(realUrl)>[?w=<px>]`.
 * Splits on an unencoded `?` before decoding so `?` inside the encoded
 * target URL (`%3F`) is preserved while `?w=320` is extracted as a width hint.
 */
export function parseImageCacheUrl(url: string): ParsedImageCacheUrl {
  const raw = url.startsWith('imagecache://')
    ? url.slice('imagecache://'.length)
    : url

  const safeDecode = (value: string): string => {
    try {
      return decodeURIComponent(value)
    } catch {
      return value
    }
  }

  const queryIdx = raw.indexOf('?')
  if (queryIdx === -1) {
    return { realUrl: safeDecode(raw), width: null }
  }

  const encodedTarget = raw.slice(0, queryIdx)
  const queryString = raw.slice(queryIdx + 1)
  const params = new URLSearchParams(queryString)
  const rawWidth = params.get('w')
  if (rawWidth === null) {
    // Legacy unencoded URL that has its own query string without `w`
    return { realUrl: safeDecode(raw), width: null }
  }

  const parsed = Number.parseInt(rawWidth, 10)
  const width =
    Number.isFinite(parsed) && parsed > 0
      ? Math.min(MAX_RESIZE_WIDTH, Math.max(MIN_RESIZE_WIDTH, parsed))
      : null

  return { realUrl: safeDecode(encodedTarget), width }
}

export function detectResizableMimeType(
  data: Buffer
): 'image/jpeg' | 'image/png' | null {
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
  return null
}

export function getResizedCachePath(
  baseCachePath: string,
  width: number
): string {
  return `${baseCachePath}.w${width}`
}

export function getLocalResizedCachePath(
  imagesCachePath: string,
  realUrl: string,
  mtimeMs: number,
  size: number,
  width: number
): string {
  const digest = createHash('sha256')
    .update(`${realUrl}:${mtimeMs}:${size}`)
    .digest('hex')
  return join(imagesCachePath, `${digest}.w${width}`)
}

/**
 * Downscales JPEG/PNG buffers to `targetWidth` preserving aspect ratio.
 * Returns null (caller falls back to original) for unsupported formats (such as
 * WebP/GIF/AVIF/SVG), decode errors, or when the source is already <= targetWidth
 * (never upscales).
 */
export function downscaleImageBuffer(
  data: Buffer,
  targetWidth: number
): { data: Buffer; contentType: 'image/jpeg' | 'image/png' } | null {
  const mime = detectResizableMimeType(data)
  if (!mime) {
    return null
  }
  if (typeof nativeImage?.createFromBuffer !== 'function') {
    return null
  }

  try {
    const image = nativeImage.createFromBuffer(data)
    if (!image || image.isEmpty()) {
      return null
    }

    const { width: origWidth, height: origHeight } = image.getSize()
    if (origWidth <= 0 || origHeight <= 0 || origWidth <= targetWidth) {
      return null
    }

    const resized = image.resize({ width: targetWidth, quality: 'good' })
    if (!resized || resized.isEmpty()) {
      return null
    }

    const encoded =
      mime === 'image/jpeg'
        ? resized.toJPEG(RESIZED_JPEG_QUALITY)
        : resized.toPNG()
    if (!encoded || encoded.length === 0) {
      return null
    }

    return { data: encoded, contentType: mime }
  } catch {
    return null
  }
}

export function removeResizedVariants(
  imagesCachePath: string,
  digest: string
): void {
  const prefix = `${digest}.w`
  try {
    for (const entry of readdirSync(imagesCachePath)) {
      if (entry.startsWith(prefix)) {
        try {
          unlinkSync(join(imagesCachePath, entry))
        } catch {
          // ignore cleanup failure
        }
      }
    }
  } catch {
    // ignore missing dir
  }
}
