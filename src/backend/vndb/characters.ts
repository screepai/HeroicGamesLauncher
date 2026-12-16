import { app } from 'electron'
import type {
  VndbCharacter,
  VndbCharacterRole,
  VndbCharactersResult
} from 'common/types/vndb'
import { logWarning, LogPrefix } from 'backend/logger'

const VNDB_CHARACTER_ENDPOINT = 'https://api.vndb.org/kana/character'
const CACHE_TTL_MS = 30 * 60 * 1000
// Up to 40 character descriptions and portrait URLs per novel.
const MAX_CACHED_NOVELS = 32

interface RawVndbCharacter {
  id: string
  name: string
  original?: string | null
  description?: string | null
  image?: {
    url?: string | null
    sexual?: number | null
    violence?: number | null
  } | null
  vns?: Array<{
    id?: string
    role?: string
    spoiler?: number
  }>
  sex?: [string | null, string | null] | null
  birthday?: [number, number] | null
  height?: number | null
  blood_type?: string | null
}

const ROLE_ORDER: Record<VndbCharacterRole, number> = {
  main: 0,
  primary: 1,
  side: 2,
  appears: 3
}

const characterCache = new Map<
  string,
  { fetchedAt: number; characters: VndbCharacter[] }
>()

export function cleanVndbDescription(
  raw: string | null | undefined,
  revealSpoilers = false
): { text: string; hasSpoilers: boolean } {
  if (!raw) {
    return { text: '', hasSpoilers: false }
  }
  const hasSpoilers = /\[spoiler\]/i.test(raw)
  let cleaned = raw
  if (!revealSpoilers) {
    cleaned = cleaned.replace(
      /\[spoiler\][\s\S]*?\[\/spoiler\]/gi,
      '[spoiler hidden]'
    )
  } else {
    cleaned = cleaned.replace(/\[\/?spoiler\]/gi, '')
  }
  cleaned = cleaned
    .replace(/\[url=[^\]]*\]([\s\S]*?)\[\/url\]/gi, '$1')
    .replace(/\[\/?(?:b|i|u|s|code|quote|raw)\]/gi, '')
    .replace(/\r\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()

  return { text: cleaned, hasSpoilers }
}

function normalizeRole(role: string | undefined): VndbCharacterRole {
  if (
    role === 'main' ||
    role === 'primary' ||
    role === 'side' ||
    role === 'appears'
  ) {
    return role
  }
  return 'side'
}

export function normalizeVndbCharacters(
  vnId: string,
  rawList: RawVndbCharacter[]
): VndbCharacter[] {
  return rawList
    .map((item): VndbCharacter => {
      const vnEntries = (item.vns ?? []).filter((v) => v.id === vnId)
      const bestVnEntry =
        vnEntries.sort(
          (a, b) =>
            (ROLE_ORDER[normalizeRole(a.role)] ?? 9) -
            (ROLE_ORDER[normalizeRole(b.role)] ?? 9)
        )[0] ?? item.vns?.[0]

      const role = normalizeRole(bestVnEntry?.role)
      const spoiler = bestVnEntry?.spoiler ?? 0
      const { text, hasSpoilers } = cleanVndbDescription(
        item.description,
        false
      )
      const sexual = item.image?.sexual ?? 0
      const violence = item.image?.violence ?? 0

      return {
        id: item.id,
        name: item.name,
        original: item.original ?? null,
        role,
        spoiler,
        description: text || null,
        hasDescriptionSpoilers: hasSpoilers,
        imageUrl: item.image?.url ?? undefined,
        imageNsfw: sexual >= 1 || violence >= 1,
        sex: item.sex?.[0] ?? null,
        birthday: item.birthday ?? null,
        height: item.height ?? null,
        bloodType: item.blood_type ?? null
      }
    })
    .sort((a, b) => {
      const roleDiff = ROLE_ORDER[a.role] - ROLE_ORDER[b.role]
      if (roleDiff !== 0) return roleDiff
      if (a.spoiler !== b.spoiler) return a.spoiler - b.spoiler
      return a.name.localeCompare(b.name)
    })
}

export async function getVndbCharacters(
  vnId: string,
  options?: { forceRefresh?: boolean }
): Promise<VndbCharactersResult> {
  if (!vnId || !/^v\d+$/.test(vnId)) {
    return { vnId, characters: [] }
  }

  const cached = characterCache.get(vnId)
  if (
    !options?.forceRefresh &&
    cached &&
    Date.now() - cached.fetchedAt < CACHE_TTL_MS
  ) {
    // Move a cache hit to the end without extending its freshness.
    characterCache.delete(vnId)
    characterCache.set(vnId, cached)
    return { vnId, characters: cached.characters }
  }

  try {
    const res = await fetch(VNDB_CHARACTER_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': `HeroicGamesLauncher/${app.getVersion()}`
      },
      body: JSON.stringify({
        filters: ['vn', '=', ['id', '=', vnId]],
        fields:
          'id, name, original, description, image.url, image.sexual, image.violence, vns.id, vns.role, vns.spoiler, sex, birthday, height, blood_type',
        sort: 'id',
        results: 40
      })
    })

    if (!res.ok) {
      throw new Error(`VNDB character lookup failed (HTTP ${res.status})`)
    }

    const data = (await res.json()) as { results?: RawVndbCharacter[] }
    const characters = normalizeVndbCharacters(vnId, data.results ?? [])
    const fetchedAt = Date.now()
    for (const [key, entry] of characterCache) {
      if (key === vnId || fetchedAt - entry.fetchedAt >= CACHE_TTL_MS) {
        characterCache.delete(key)
      }
    }
    if (characterCache.size >= MAX_CACHED_NOVELS) {
      const oldest = characterCache.keys().next().value
      if (oldest) characterCache.delete(oldest)
    }
    characterCache.set(vnId, { fetchedAt, characters })
    return { vnId, characters }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logWarning(
      ['VNDB character fetch failed:', vnId, message],
      LogPrefix.Backend
    )
    return { vnId, characters: [], error: message }
  }
}
