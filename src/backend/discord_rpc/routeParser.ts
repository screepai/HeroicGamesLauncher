// Shiori COMMON_CLEANERS rules adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.
const STEAM_SUFFIX_PATTERN = /\s*[-–—]\s*steam\s*$/gi

const ENGINE_NOISE_PATTERNS = [
  /\s*\[ver\.[^\]]*\]/gi,
  /\s*[[(]\s*v?\d+(?:[.;]\d+)+[a-z]?\s*[\])]/gi,
  /\s*[[(（【][^\])）】]*\b(?:edition|hd|remaster(?:ed)?|english|steam|uncensored|full\s*voice|patch(?:ed)?|translat\w*)\b[^\])）】]*[\])）】]/gi,
  /[([（【]?\bR[-\s]?18\+?(?!\d)(?:版|\s*edition)?[)\]）】]?(?:版|\s*edition)?[@＠]*/gi,
  STEAM_SUFFIX_PATTERN,
  /\b(?:ver(?:sion)?\.?\s*\d+(?:\.\d+)*[a-z]?)\b/gi,
  /\bv\d+(?:\.\d+)+[a-z]?\b/gi,
  /\b\d{3,4}\s*[x×]\s*\d{3,4}\b/gi,
  /\b\d+(?:\.\d+)?\s*fps\b/gi,
  /\b(?:kirikiri\s*[2z]?|kag\d?|ren'?py|artemis(?:\s+engine)?|siglus(?:engine)?|qlie|catsystem2|bgi|ethornell|majiro|yuris|real\s*live|wine\s*desktop)\b/gi,
  /[[(（【]\s*[\])）】]/g
]

const IGNORED_SEGMENTS = new Set([
  'main menu',
  'title',
  'title screen',
  'loading',
  'loading...',
  'config',
  'settings',
  'options',
  'system',
  'save',
  'load',
  'gallery',
  'cg',
  'music',
  'extra',
  'extras',
  'window',
  'fullscreen',
  'full screen',
  'direct3d',
  'opengl',
  'vulkan',
  'x64',
  'x86',
  '32-bit',
  '64-bit',
  'unicode',
  'english',
  'japanese'
])

function normalizeForCompare(value: string): string {
  return value
    .toLocaleLowerCase()
    .replace(/['’"`~!?.,:;()[\]{}【】「」『』\-—–|/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function cleanSegment(segment: string): string {
  let cleaned = segment
  for (const pattern of ENGINE_NOISE_PATTERNS) {
    cleaned = cleaned.replace(pattern, ' ')
  }
  return cleaned
    .replace(/^[\s\-—–:|/\\[\]()【】「」『』]+/, '')
    .replace(/[\s\-—–:|/\\[\]()【】「」『』]+$/, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

function isMeaningfulRoute(
  candidate: string,
  normalizedTitles: string[]
): boolean {
  if (candidate.length < 2) {
    return false
  }
  if (/^\d+$/.test(candidate)) {
    return false
  }
  const normalized = normalizeForCompare(candidate)
  if (!normalized || IGNORED_SEGMENTS.has(normalized)) {
    return false
  }
  if (
    normalizedTitles.some(
      (title) =>
        title === normalized ||
        (title.length >= 4 && normalized.includes(title)) ||
        (normalized.length >= 4 && title.includes(normalized))
    )
  ) {
    return false
  }
  return true
}

const CHAPTER_LIKE_SUFFIX_PATTERN =
  /(?:\b(?:chapter|ch\.?|episode|ep\.?|part|act|day|vol\.?|volume|scene|stage|phase|route)|(?:第(?:\s*\d+\s*[章話])?))$/i

function stripTrailingStandaloneNumber(
  route: string,
  normalizedTitles: string[]
): string {
  const match = route.match(/^(.*?)\s+\d+$/)
  if (!match) {
    return route
  }

  const withoutNumber = match[1].trim()
  if (
    !withoutNumber ||
    CHAPTER_LIKE_SUFFIX_PATTERN.test(withoutNumber) ||
    !isMeaningfulRoute(withoutNumber, normalizedTitles)
  ) {
    return route
  }

  return withoutNumber
}

export interface ParseRouteOptions {
  fromGameWindow?: boolean
}

/**
 * Extracts a chapter, route, or scene label from a running visual novel's
 * active window title, stripping the game title itself and engine/version noise.
 */
export function parseRouteFromWindowTitle(
  windowTitle: string | null | undefined,
  knownTitles: Array<string | null | undefined>,
  options?: ParseRouteOptions
): string | null {
  const raw = windowTitle?.trim()
  if (!raw) {
    return null
  }

  const titles = knownTitles
    .map((t) => t?.trim())
    .filter((t): t is string => Boolean(t))
    .sort((a, b) => b.length - a.length)

  const normalizedTitles = titles
    .map(normalizeForCompare)
    .filter((t) => t.length > 0)

  if (!options?.fromGameWindow) {
    // Verify the active window actually looks related to the running VN when
    // known titles exist (prevents leaking unrelated browser/chat window titles).
    const normalizedWindow = normalizeForCompare(raw)
    const matchesKnownTitle =
      normalizedTitles.length === 0 ||
      normalizedTitles.some(
        (title) =>
          title.length >= 3 &&
          (normalizedWindow.includes(title) ||
            title
              .split(' ')
              .filter((word) => word.length >= 4)
              .some((word) => normalizedWindow.includes(word)))
      )

    if (!matchesKnownTitle) {
      return null
    }
  }

  // First check CJK bracketed route/chapter labels like 【Chapter 2】 or 「真紅ルート」
  const bracketMatches = [...raw.matchAll(/[【「『]([^】」』]{2,80})[】」』]/g)]
  for (let i = bracketMatches.length - 1; i >= 0; i -= 1) {
    const candidate = cleanSegment(bracketMatches[i][0])
    if (isMeaningfulRoute(candidate, normalizedTitles)) {
      return stripTrailingStandaloneNumber(candidate, normalizedTitles)
    }
  }

  // Strip known titles directly from the beginning/end
  let remainder = raw
  for (const title of titles) {
    const escaped = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    remainder = remainder.replace(new RegExp(escaped, 'gi'), ' | ')
  }
  remainder = remainder.replace(STEAM_SUFFIX_PATTERN, '')

  const segments = remainder
    .split(/\s+(?:[-—–|/:]+)\s+|[|—–]/)
    .map(cleanSegment)
    .filter((segment) => isMeaningfulRoute(segment, normalizedTitles))

  if (!segments.length) {
    return null
  }

  return stripTrailingStandaloneNumber(
    segments[segments.length - 1],
    normalizedTitles
  )
}
