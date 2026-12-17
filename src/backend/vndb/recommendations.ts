import type { Filter, VisualNovel } from 'vndb-kana-api'
import CacheStore from 'backend/cache'
import { tsStore } from 'backend/constants/key_value_stores'
import { logError, LogPrefix } from 'backend/logger'
import type {
  VndbRecommendation,
  VndbRecommendationsResult
} from 'common/types/readingLog'
import type { VndbGameMatch } from 'common/types/vndb'
import { refreshVndbClientApiToken, vndbClient } from './client'
import { getAllStoredMatches } from './matches'
import { getVndbFeatureSettings } from './shared'
import { getVndbUserLists } from './userLists'

// VNDB built-in user list label IDs representing played/started VNs:
// 1 = Playing, 2 = Finished, 3 = Stalled, 4 = Dropped (5 = Wishlist is not excluded).
const PLAYED_LIST_LABEL_IDS = new Set([1, 2, 3, 4])

const recommendationsCache = new CacheStore<VndbRecommendationsResult>(
  'vndb-recommendations-v1',
  60 * 24
)

const RECOMMENDATION_FIELDS = [
  'id',
  'title',
  'alttitle',
  'released',
  'rating',
  'votecount',
  'length',
  'length_minutes',
  'description',
  'image{url,sexual,violence}',
  'developers{name}',
  'tags{id,name,category,rating,spoiler,lie}'
].join(',')

export interface TasteProfile {
  ownedVndbIds: Set<string>
  tagWeights: Map<string, { id: string; name: string; weight: number }>
  developerWeights: Map<string, number>
  topTags: Array<{ id: string; name: string; weight: number }>
  topDevelopers: Array<{ name: string; weight: number }>
}

export function buildTasteProfile(
  matches: VndbGameMatch[],
  playtimeMinutesByApp: Record<string, number>
): TasteProfile {
  const ownedVndbIds = new Set<string>()
  const tagWeights = new Map<
    string,
    { id: string; name: string; weight: number }
  >()
  const developerWeights = new Map<string, number>()

  for (const match of matches) {
    if (match.vndbId) {
      ownedVndbIds.add(match.vndbId)
    }
    if (match.mainVndbId) {
      ownedVndbIds.add(match.mainVndbId)
    }
    if (match.mainRelation?.id) {
      ownedVndbIds.add(match.mainRelation.id)
    }

    const playedMins = playtimeMinutesByApp[match.appName] ?? 0
    // Weight VNs higher when the user has actually read them and/or they are
    // well-rated on VNDB.
    const playtimeFactor = 1 + Math.min(3, Math.log1p(playedMins / 60))
    const ratingFactor = match.rating ? Math.max(0.6, match.rating / 75) : 1
    const gameWeight = playtimeFactor * ratingFactor

    for (const tag of match.tags ?? []) {
      if (tag.lie || tag.spoiler > 0 || tag.category !== 'cont') {
        continue
      }
      if (tag.rating < 1.5) {
        continue
      }
      const add = gameWeight * (tag.rating / 3)
      const existing = tagWeights.get(tag.id)
      if (existing) {
        existing.weight += add
      } else {
        tagWeights.set(tag.id, { id: tag.id, name: tag.name, weight: add })
      }
    }

    for (const developer of match.developers ?? []) {
      const trimmed = developer.trim()
      if (!trimmed) {
        continue
      }
      developerWeights.set(
        trimmed,
        (developerWeights.get(trimmed) ?? 0) + gameWeight * 1.2
      )
    }
  }

  const topTags = [...tagWeights.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 8)

  const topDevelopers = [...developerWeights.entries()]
    .map(([name, weight]) => ({ name, weight }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 6)

  return {
    ownedVndbIds,
    tagWeights,
    developerWeights,
    topTags,
    topDevelopers
  }
}

type RecommendationCandidate = Partial<
  Pick<
    VisualNovel,
    | 'id'
    | 'title'
    | 'alttitle'
    | 'released'
    | 'rating'
    | 'votecount'
    | 'length'
    | 'length_minutes'
    | 'description'
    | 'image'
    | 'developers'
  >
> & {
  id: string
  title: string
  tags?: Array<{
    id: string
    name: string
    category?: string
    rating?: number
    spoiler?: number
    lie?: boolean
  }>
}

export function scoreRecommendationCandidate(
  candidate: RecommendationCandidate,
  profile: TasteProfile
): VndbRecommendation {
  let score = 0
  const matchedTagEntries: Array<{ name: string; weight: number }> = []

  for (const tag of candidate.tags ?? []) {
    if (tag.lie || (tag.spoiler ?? 0) > 0) {
      continue
    }
    const pref = profile.tagWeights.get(tag.id)
    if (!pref) {
      continue
    }
    const contribution = pref.weight * Math.max(0.3, (tag.rating ?? 1) / 3)
    score += contribution
    matchedTagEntries.push({ name: pref.name, weight: contribution })
  }

  const developers =
    candidate.developers?.map((d) => d.name).filter(Boolean) ?? []
  const matchedDevelopers: string[] = []
  for (const dev of developers) {
    const devWeight = profile.developerWeights.get(dev)
    if (devWeight) {
      score += devWeight * 1.5
      matchedDevelopers.push(dev)
    }
  }

  // Slight quality bonus for higher VNDB rating & vote count
  if (typeof candidate.rating === 'number' && candidate.rating > 0) {
    score += candidate.rating / 25
  }

  const matchedTags = matchedTagEntries
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 4)
    .map((entry) => entry.name)

  return {
    id: candidate.id,
    title: candidate.title,
    originalTitle: candidate.alttitle || undefined,
    imageUrl: candidate.image?.url,
    imageSexual: candidate.image?.sexual,
    imageViolence: candidate.image?.violence,
    rating: candidate.rating,
    votecount: candidate.votecount,
    length: candidate.length,
    lengthMinutes: candidate.length_minutes,
    released: candidate.released,
    developers,
    description: candidate.description,
    matchedTags,
    matchedDevelopers,
    score: Math.round(score * 100) / 100
  }
}

export async function getVndbRecommendations(options?: {
  limit?: number
  forceRefresh?: boolean
}): Promise<VndbRecommendationsResult> {
  const limit = Math.min(Math.max(options?.limit ?? 18, 4), 40)
  const empty: VndbRecommendationsResult = {
    topTags: [],
    topDevelopers: [],
    items: [],
    generatedAt: new Date().toISOString()
  }

  if (!getVndbFeatureSettings().enableVndbIntegration) {
    return empty
  }

  const matches = Object.values(getAllStoredMatches())
  if (!matches.length) {
    return empty
  }

  const playtimeByApp: Record<string, number> = {}
  for (const [appName, entry] of Object.entries(tsStore.raw_store)) {
    const totalPlayed = (entry as { totalPlayed?: unknown })?.totalPlayed
    if (typeof totalPlayed === 'number' && Number.isFinite(totalPlayed)) {
      playtimeByApp[appName] = totalPlayed
    }
  }

  const profile = buildTasteProfile(matches, playtimeByApp)
  if (!profile.topTags.length) {
    return empty
  }

  const playedVndbIds = new Set<string>()
  try {
    const userLists = await getVndbUserLists()
    for (const entry of userLists.entries) {
      const hasPlayedLabel = entry.labelIds.some((id) =>
        PLAYED_LIST_LABEL_IDS.has(id)
      )
      if (hasPlayedLabel || typeof entry.vote === 'number') {
        playedVndbIds.add(entry.id)
      }
    }
  } catch (error) {
    logError(
      ['Failed to load VNDB user lists for recommendations:', String(error)],
      LogPrefix.Backend
    )
  }

  const cacheKey = `${profile.topTags.map((t) => t.id).join(',')}:${profile.ownedVndbIds.size}:${playedVndbIds.size}:${limit}`
  if (!options?.forceRefresh) {
    const cached = recommendationsCache.get(cacheKey)
    if (cached) {
      return cached
    }
  }

  try {
    refreshVndbClientApiToken()
    const seedTags = profile.topTags.slice(0, 5)
    const tagFilter: Filter =
      seedTags.length === 1
        ? ['tag', '=', seedTags[0].id]
        : (['or', ...seedTags.map((tag) => ['tag', '=', tag.id])] as Filter)

    const response = await vndbClient.getVisualNovels({
      filters: ['and', tagFilter, ['votecount', '>=', 50]] as Filter,
      fields: RECOMMENDATION_FIELDS,
      sort: 'rating',
      reverse: true,
      results: 100
    })

    const candidates = (response.results ?? []) as RecommendationCandidate[]
    const scored = candidates
      .filter(
        (candidate) =>
          !profile.ownedVndbIds.has(candidate.id) &&
          !playedVndbIds.has(candidate.id)
      )
      .map((candidate) => scoreRecommendationCandidate(candidate, profile))
      .filter(
        (rec) => rec.matchedTags.length > 0 || rec.matchedDevelopers.length > 0
      )
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)

    const result: VndbRecommendationsResult = {
      topTags: profile.topTags,
      topDevelopers: profile.topDevelopers,
      items: scored,
      generatedAt: new Date().toISOString()
    }

    recommendationsCache.set(cacheKey, result)
    return result
  } catch (error) {
    logError(
      ['Failed to compute VNDB recommendations:', String(error)],
      LogPrefix.Backend
    )
    return {
      topTags: profile.topTags,
      topDevelopers: profile.topDevelopers,
      items: [],
      generatedAt: new Date().toISOString()
    }
  }
}
