// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import { createHash } from 'crypto'
import type { Filter, VisualNovel } from 'vndb-kana-api'
import CacheStore from 'backend/cache'
import { tsStore } from 'backend/constants/key_value_stores'
import { logError, LogPrefix } from 'backend/logger'
import {
  DEFAULT_NETWORK_TIMEOUT_MS,
  InFlightDeduper,
  withRequestTimeout
} from 'backend/utils/swr'
import type {
  VndbRecommendation,
  VndbRecommendationsResult,
  VndbUserListsResult
} from 'common/types/readingLog'
import type { VndbGameMatch } from 'common/types/vndb'
import { refreshVndbClientApiToken, vndbClient } from './client'
import { getAllStoredMatches } from './matches'
import { getVndbFeatureSettings } from './shared'
import { getVndbUserLists } from './userLists'

// VNDB built-in user list label IDs representing played/started VNs:
// 1 = Playing, 2 = Finished, 3 = Stalled, 4 = Dropped (5 = Wishlist is not excluded).
const PLAYED_LIST_LABEL_IDS = new Set([1, 2, 3, 4])

const SEED_LIMIT = 200
const MIN_VOTE_SEEDS = 2
const SEED_BATCH_SIZE = 100
const TASTE_SHORTLIST = 60
const TASTE_SIZE = 25
const TASTE_SHOWN = 8
const TAG_BATCH_SIZE = 50
const SEARCHED_TAGS = 10
const TAG_SEARCH_PAGES = 2
const SEARCHED_STUDIOS = 5
const SEARCHED_STAFF = 6
const RESULTS_PER_SEARCH = 100
const MIN_VOTES = 100
const VNS_ON_VNDB = 60000
const UNKNOWN_TAG_COUNT = 3000
const MIN_TAG_LEVEL = 1.5
const RANK_DAMPING = 60
const TASTE_WEIGHT = 3.0
const STUDIO_WEIGHT = 1.0
const STAFF_WEIGHT = 1.0
const VOICE_WEIGHT = 0.5
const CREATOR_PRIOR = 3.0
const VOTE_PRIOR_VALUE = 60
const VOTE_PRIOR_COUNT = 2
const WRITING_ROLES = new Set(['scenario', 'director'])

const NOT_A_TASTE =
  /heroine|protagonist|hero\b|loli|shota|breast|hair|twin tail|zettai|student|uniform|glasses|\bage\b|\bages\b|teen|adult|under the same roof|route|branching|nukige|sexual|\bsex\b|nudity|voiced|\badv\b|\bnvl\b|brothel|brother\/sister|sister|incest|rape|prostitut/i

export const RECOMMENDATIONS_TTL_MS = 6 * 60 * 60 * 1000 // 6 hours

// Persist without automatic expiration so stale entries can be served
// immediately while refreshing in the background (stale-while-revalidate).
const recommendationsCache = new CacheStore<VndbRecommendationsResult>(
  'vndb-recommendations-v2',
  null
)

const inflightRecommendations = new InFlightDeduper<VndbRecommendationsResult>()
let recommendationsTimeoutMs = DEFAULT_NETWORK_TIMEOUT_MS

export const testingExportsRecommendations = {
  setRequestTimeoutMs: (ms: number) => {
    recommendationsTimeoutMs = ms
  },
  resetRequestTimeoutMs: () => {
    recommendationsTimeoutMs = DEFAULT_NETWORK_TIMEOUT_MS
  },
  clearInFlight: () => {
    inflightRecommendations.clear()
  }
}

const SEED_FIELDS = [
  'id',
  'title',
  'developers{id,name}',
  'staff{id,name,role}',
  'va{staff{id,name}}',
  'tags{id,name,category,rating,spoiler,lie}'
].join(',')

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
  'developers{id,name}',
  'staff{id,name,role}',
  'va{staff{id,name}}',
  'tags{id,name,category,rating,spoiler,lie}'
].join(',')

export type CreatorKind = 'studio' | 'staff' | 'voice'

export interface RecommendationSeed {
  id: string
  vote: number
  weight: number
}

export interface TasteEntry {
  id: string
  name: string
  score: number
  count: number
  value: number
}

export interface VnTagData {
  id: string
  name: string
  category?: string
  rating?: number
  spoiler?: number
  lie?: boolean
}

export type RecommendationCandidate = Partial<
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
  >
> & {
  id: string
  title: string
  developers?: Array<{ id?: string; name?: string }>
  staff?: Array<{ id?: string; name?: string; role?: string }>
  va?: Array<{ staff?: { id?: string; name?: string } | null }> | null
  tags?: VnTagData[]
}

export interface ReadVn {
  id: string
  title: string
  weight: number
  feeling: number
  tags: VnTagData[]
  raw: RecommendationCandidate
}

export interface TasteProfile {
  ownedVndbIds: Set<string>
  tagWeights: Map<string, { id: string; name: string; weight: number }>
  developerWeights: Map<string, number>
  topTags: Array<{ id: string; name: string; weight: number }>
  topDevelopers: Array<{ name: string; weight: number }>
}

export function voteSeedWeight(vote: number): number {
  if (vote >= 60) {
    return (vote - 50) / 50
  }
  return 0
}

export function computeFeeling(
  seed: Pick<RecommendationSeed, 'vote' | 'weight'>,
  averageVote: number
): number {
  if (seed.vote > 0) {
    return Math.max(-2, Math.min(2, (seed.vote - averageVote) / 15))
  }
  return seed.weight
}

export function tagCountsAsTaste(tag: VnTagData): boolean {
  return (
    tag.category === 'cont' &&
    !tag.lie &&
    (tag.spoiler ?? 0) === 0 &&
    (tag.rating ?? 0) >= MIN_TAG_LEVEL &&
    !NOT_A_TASTE.test(tag.name ?? '')
  )
}

function tasteTags(vn: RecommendationCandidate): VnTagData[] {
  return (vn.tags ?? []).filter(tagCountsAsTaste)
}

export function creatorsOf(
  vn: RecommendationCandidate,
  kind: CreatorKind
): Array<{ id: string; name: string }> {
  const byId = new Map<string, string>()

  if (kind === 'studio') {
    for (const dev of vn.developers ?? []) {
      const id = dev.id?.trim() ?? ''
      if (!id) continue
      const name = dev.name?.trim() ?? ''
      if (!byId.has(id) || (!byId.get(id) && name)) {
        byId.set(id, name)
      }
    }
  } else if (kind === 'staff') {
    for (const member of vn.staff ?? []) {
      if (!member.role || !WRITING_ROLES.has(member.role)) continue
      const id = member.id?.trim() ?? ''
      if (!id) continue
      const name = member.name?.trim() ?? ''
      if (!byId.has(id) || (!byId.get(id) && name)) {
        byId.set(id, name)
      }
    }
  } else {
    for (const credit of vn.va ?? []) {
      const id = credit.staff?.id?.trim() ?? ''
      if (!id) continue
      const name = credit.staff?.name?.trim() ?? ''
      if (!byId.has(id) || (!byId.get(id) && name)) {
        byId.set(id, name)
      }
    }
  }

  return [...byId.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([id, name]) => ({ id, name }))
}

export function shortlistTaste(read: ReadVn[]): TasteEntry[] {
  const byId = new Map<string, TasteEntry>()

  for (const vn of read) {
    if (vn.weight <= 0) continue
    for (const tag of vn.tags) {
      const existing = byId.get(tag.id)
      const add = (vn.weight * (tag.rating ?? 0)) / 3
      if (existing) {
        existing.score += add
        existing.count += 1
      } else {
        byId.set(tag.id, {
          id: tag.id,
          name: tag.name,
          score: add,
          count: 1,
          value: 0
        })
      }
    }
  }

  const all = [...byId.values()]
  const repeated = all.filter((t) => t.count >= 2)
  const list = repeated.length > 0 ? repeated : all
  list.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
  return list.slice(0, TASTE_SHORTLIST)
}

export function weighByRarity(
  tastes: TasteEntry[],
  counts: Map<string, number>
): TasteEntry[] {
  for (const taste of tastes) {
    const count = Math.max(1, counts.get(taste.id) ?? UNKNOWN_TAG_COUNT)
    taste.value = taste.score * Math.max(0, Math.log(VNS_ON_VNDB / count))
  }
  tastes.sort((a, b) => b.value - a.value || a.id.localeCompare(b.id))
  return tastes
}

export function creatorAffinity(
  read: ReadVn[],
  kind: CreatorKind
): Map<string, number> {
  const totals = new Map<string, { sum: number; count: number }>()

  for (const vn of read) {
    for (const { id } of creatorsOf(vn.raw, kind)) {
      const current = totals.get(id)
      if (current) {
        current.sum += vn.feeling
        current.count += 1
      } else {
        totals.set(id, { sum: vn.feeling, count: 1 })
      }
    }
  }

  const affinity = new Map<string, number>()
  for (const [id, { sum, count }] of totals.entries()) {
    const value =
      (sum / (count + CREATOR_PRIOR)) * Math.min(1, count / CREATOR_PRIOR)
    affinity.set(id, value)
  }
  return affinity
}

export function creatorScore(
  vn: RecommendationCandidate,
  kind: CreatorKind,
  affinity: Map<string, number>
): number {
  const scores = creatorsOf(vn, kind).map(({ id }) =>
    Math.max(0, affinity.get(id) ?? 0)
  )
  scores.sort((a, b) => b - a)
  return scores.slice(0, 3).reduce((acc, value) => acc + value, 0)
}

export function favoriteCreators(
  read: ReadVn[],
  kind: CreatorKind,
  limit: number
): string[] {
  const totals = new Map<string, number>()
  for (const vn of read) {
    if (vn.weight <= 0 || vn.feeling <= 0) continue
    for (const { id } of creatorsOf(vn.raw, kind)) {
      totals.set(id, (totals.get(id) ?? 0) + vn.feeling)
    }
  }

  return [...totals.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([id]) => id)
}

function placeScores(scores: number[], weight: number, totals: number[]): void {
  const order = scores.map((_, index) => index)
  order.sort((a, b) => scores[b] - scores[a] || a - b)
  for (let place = 0; place < order.length; place += 1) {
    const index = order[place]
    if (scores[index] > 0) {
      totals[index] += weight / (RANK_DAMPING + place)
    }
  }
}

function matchedCreatorNames(
  vn: RecommendationCandidate,
  kind: CreatorKind,
  affinity: Map<string, number>,
  limit = 3
): string[] {
  const matched = creatorsOf(vn, kind)
    .map(({ id, name }) => ({
      name,
      score: affinity.get(id) ?? 0
    }))
    .filter((entry) => entry.score > 0 && entry.name.length > 0)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name))

  const seenNames = new Set<string>()
  const names: string[] = []
  for (const entry of matched) {
    if (seenNames.has(entry.name)) continue
    seenNames.add(entry.name)
    names.push(entry.name)
    if (names.length >= limit) break
  }
  return names
}

export function rankCandidates(
  candidates: RecommendationCandidate[],
  tastes: TasteEntry[],
  read: ReadVn[]
): VndbRecommendation[] {
  const byId = new Map<string, TasteEntry>(tastes.map((t) => [t.id, t]))
  const totalTasteValue = tastes.reduce((sum, t) => sum + t.value, 0)
  if (totalTasteValue <= 0) {
    return []
  }

  const partsByCandidate = candidates.map((vn) => {
    const parts: Array<{ id: string; name: string; part: number }> = []
    for (const tag of tasteTags(vn)) {
      const taste = byId.get(tag.id)
      if (!taste) continue
      const part = (taste.value * (tag.rating ?? 0)) / 3
      parts.push({ id: tag.id, name: taste.name, part })
    }
    parts.sort((a, b) => b.part - a.part || a.id.localeCompare(b.id))
    return parts
  })

  const totals = new Array<number>(candidates.length).fill(0)

  const tasteScores = candidates.map((vn, index) => {
    const parts = partsByCandidate[index]
    if (parts.length === 0) return 0
    const fit = parts.reduce((sum, p) => sum + p.part, 0) / totalTasteValue
    return fit * 0.75 + ((vn.rating ?? 0) / 100) * 0.25
  })
  placeScores(tasteScores, TASTE_WEIGHT, totals)

  const studioAffinity = creatorAffinity(read, 'studio')
  const staffAffinity = creatorAffinity(read, 'staff')
  const voiceAffinity = creatorAffinity(read, 'voice')

  const studioScores = candidates.map((vn) =>
    creatorScore(vn, 'studio', studioAffinity)
  )
  const staffScores = candidates.map((vn) =>
    creatorScore(vn, 'staff', staffAffinity)
  )
  const voiceScores = candidates.map((vn) =>
    creatorScore(vn, 'voice', voiceAffinity)
  )

  placeScores(studioScores, STUDIO_WEIGHT, totals)
  placeScores(staffScores, STAFF_WEIGHT, totals)
  placeScores(voiceScores, VOICE_WEIGHT, totals)

  const ranked: Array<{ rawScore: number; rec: VndbRecommendation }> = []

  for (let index = 0; index < candidates.length; index += 1) {
    const rawScore = totals[index]
    if (rawScore <= 0) continue

    const vn = candidates[index]
    const parts = partsByCandidate[index]
    const developers = (vn.developers ?? [])
      .map((d) => d.name?.trim() ?? '')
      .filter(Boolean)

    ranked.push({
      rawScore,
      rec: {
        id: vn.id,
        title: vn.title,
        originalTitle: vn.alttitle || undefined,
        imageUrl: vn.image?.url,
        imageSexual: vn.image?.sexual,
        imageViolence: vn.image?.violence,
        rating: vn.rating,
        votecount: vn.votecount,
        length: vn.length,
        lengthMinutes: vn.length_minutes,
        released: vn.released,
        developers,
        description: vn.description,
        matchedTags: parts.slice(0, 4).map((p) => p.name),
        matchedDevelopers: matchedCreatorNames(vn, 'studio', studioAffinity),
        matchedStaff: matchedCreatorNames(vn, 'staff', staffAffinity),
        matchedVoiceActors: matchedCreatorNames(vn, 'voice', voiceAffinity),
        score: Math.round(rawScore * 1e6) / 1e6
      }
    })
  }

  ranked.sort(
    (a, b) => b.rawScore - a.rawScore || a.rec.id.localeCompare(b.rec.id)
  )
  return ranked.map((entry) => entry.rec)
}

function either(filters: Filter[]): Filter {
  if (filters.length === 1) {
    return filters[0]
  }
  return ['or', ...filters] as Filter
}

function anyOf(field: string, ids: string[]): Filter {
  return either(ids.map((id) => [field, '=', id] as Filter))
}

function creatorFilter(field: string, ids: string[]): Filter {
  return either(ids.map((id) => [field, '=', ['id', '=', id]] as Filter))
}

function chunkArray<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size) {
    chunks.push(items.slice(i, i + size))
  }
  return chunks
}

function computePlaytimeWeight(
  match: VndbGameMatch,
  playtimeMinutesByApp: Record<string, number>
): number {
  const playedMins = playtimeMinutesByApp[match.appName] ?? 0
  // Weight VNs higher when the user has actually read them and/or they are
  // well-rated on VNDB.
  const playtimeFactor = 1 + Math.min(3, Math.log1p(playedMins / 60))
  const ratingFactor = match.rating ? Math.max(0.6, match.rating / 75) : 1
  return playtimeFactor * ratingFactor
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

    const gameWeight = computePlaytimeWeight(match, playtimeMinutesByApp)

    for (const tag of match.tags ?? []) {
      if (!tagCountsAsTaste(tag)) {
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
    .slice(0, TASTE_SHOWN)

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
    candidate.developers
      ?.map((d) => d.name?.trim() ?? '')
      .filter((name): name is string => Boolean(name)) ?? []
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
    matchedStaff: [],
    matchedVoiceActors: [],
    score: Math.round(score * 100) / 100
  }
}

interface SelectedSeeds {
  mode: 'votes' | 'playtime'
  seeds: RecommendationSeed[]
  averageVote: number
}

function selectSeeds(
  matches: VndbGameMatch[],
  playtimeByApp: Record<string, number>,
  userLists: VndbUserListsResult
): SelectedSeeds {
  const voteSeedsById = new Map<string, RecommendationSeed>()

  if (userLists.hasToken) {
    for (const entry of userLists.entries) {
      if (
        typeof entry.vote === 'number' &&
        Number.isFinite(entry.vote) &&
        entry.vote > 0
      ) {
        const weight = voteSeedWeight(entry.vote)
        const existing = voteSeedsById.get(entry.id)
        if (!existing || entry.vote > existing.vote) {
          voteSeedsById.set(entry.id, {
            id: entry.id,
            vote: entry.vote,
            weight
          })
        }
      }
    }
  }

  const voteSeeds = [...voteSeedsById.values()]
  const likedVoteCount = voteSeeds.filter((s) => s.weight > 0).length

  if (
    userLists.hasToken &&
    (likedVoteCount >= MIN_VOTE_SEEDS ||
      (likedVoteCount > 0 && matches.length === 0))
  ) {
    const sumVotes = voteSeeds.reduce((sum, s) => sum + s.vote, 0)
    // Bayesian shrinkage toward VOTE_PRIOR_VALUE (60) converges to the reader's
    // raw average on larger lists while avoiding zero/cancelling feelings on
    // small lists of only high votes.
    const averageVote =
      (sumVotes + VOTE_PRIOR_VALUE * VOTE_PRIOR_COUNT) /
      (voteSeeds.length + VOTE_PRIOR_COUNT)

    voteSeeds.sort(
      (a, b) =>
        b.weight - a.weight || b.vote - a.vote || a.id.localeCompare(b.id)
    )
    return {
      mode: 'votes',
      seeds: voteSeeds.slice(0, SEED_LIMIT),
      averageVote
    }
  }

  const playtimeSeedsById = new Map<string, RecommendationSeed>()
  for (const match of matches) {
    if (!match.vndbId) continue
    const weight = computePlaytimeWeight(match, playtimeByApp)
    const existing = playtimeSeedsById.get(match.vndbId)
    if (!existing || weight > existing.weight) {
      playtimeSeedsById.set(match.vndbId, {
        id: match.vndbId,
        vote: 0,
        weight
      })
    }
  }

  const playtimeSeeds = [...playtimeSeedsById.values()].sort(
    (a, b) => b.weight - a.weight || a.id.localeCompare(b.id)
  )

  return {
    mode: 'playtime',
    seeds: playtimeSeeds.slice(0, SEED_LIMIT),
    averageVote: 0
  }
}

function buildSeedCacheKey(
  mode: 'votes' | 'playtime',
  seeds: RecommendationSeed[],
  excludedIds: Set<string>,
  limit: number
): string {
  const seedSig = seeds
    .map((s) => `${s.id}:${s.vote}:${s.weight.toFixed(4)}`)
    .join(',')
  const excludedSig = [...excludedIds].sort().join(',')
  const hash = createHash('sha1')
    .update(`${mode}|${seedSig}|${excludedSig}`)
    .digest('hex')
    .slice(0, 16)
  return `${mode}:${hash}:${limit}`
}

function buildTopDevelopers(
  read: ReadVn[],
  studioAffinity: Map<string, number>
): Array<{ name: string; weight: number }> {
  const namesById = new Map<string, string>()
  for (const vn of read) {
    for (const { id, name } of creatorsOf(vn.raw, 'studio')) {
      if (name && !namesById.has(id)) {
        namesById.set(id, name)
      }
    }
  }

  const byName = new Map<string, number>()
  for (const [id, value] of studioAffinity.entries()) {
    if (value <= 0) continue
    const name = namesById.get(id)
    if (!name) continue
    byName.set(name, (byName.get(name) ?? 0) + value)
  }

  if (byName.size === 0) {
    for (const vn of read) {
      if (vn.weight <= 0) continue
      for (const dev of vn.raw.developers ?? []) {
        const name = dev.name?.trim()
        if (!name) continue
        byName.set(name, (byName.get(name) ?? 0) + vn.weight)
      }
    }
  }

  return [...byName.entries()]
    .map(([name, weight]) => ({
      name,
      weight: Math.round(weight * 1000) / 1000
    }))
    .sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name))
    .slice(0, 6)
}

function matchToFallbackCandidate(
  match: VndbGameMatch
): RecommendationCandidate {
  return {
    id: match.vndbId,
    title: match.vndbTitle || match.title,
    developers: (match.developers ?? []).map((name) => ({ name })),
    tags: match.tags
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
  const playtimeByApp: Record<string, number> = {}
  for (const [appName, entry] of Object.entries(tsStore.raw_store)) {
    const totalPlayed = (entry as { totalPlayed?: unknown })?.totalPlayed
    if (typeof totalPlayed === 'number' && Number.isFinite(totalPlayed)) {
      playtimeByApp[appName] = totalPlayed
    }
  }

  const ownedVndbIds = new Set<string>()
  const matchByVndbId = new Map<string, VndbGameMatch>()
  for (const match of matches) {
    if (match.vndbId) {
      ownedVndbIds.add(match.vndbId)
      if (!matchByVndbId.has(match.vndbId)) {
        matchByVndbId.set(match.vndbId, match)
      }
    }
    if (match.mainVndbId) {
      ownedVndbIds.add(match.mainVndbId)
    }
    if (match.mainRelation?.id) {
      ownedVndbIds.add(match.mainRelation.id)
    }
  }

  let userLists: VndbUserListsResult = {
    hasToken: false,
    labels: [],
    entries: []
  }
  const playedVndbIds = new Set<string>()
  try {
    userLists = await withRequestTimeout(
      () => getVndbUserLists(),
      recommendationsTimeoutMs
    )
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

  const { mode, seeds, averageVote } = selectSeeds(
    matches,
    playtimeByApp,
    userLists
  )
  if (!seeds.length) {
    return empty
  }

  const excludedIds = new Set<string>([...ownedVndbIds, ...playedVndbIds])
  const cacheKey = buildSeedCacheKey(mode, seeds, excludedIds, limit)

  const computeFresh = async (): Promise<VndbRecommendationsResult> => {
    let topTags: Array<{ id: string; name: string; weight: number }> = []
    let topDevelopers: Array<{ name: string; weight: number }> = []

    try {
      refreshVndbClientApiToken()

      const seedsById = new Map<string, RecommendationSeed>(
        seeds.map((seed) => [seed.id, seed])
      )
      const fetchedSeedVns = new Map<string, RecommendationCandidate>()

      for (const batch of chunkArray(seeds, SEED_BATCH_SIZE)) {
        const ids = batch.map((seed) => seed.id)
        const response = await withRequestTimeout(
          () =>
            vndbClient.getVisualNovels({
              filters: anyOf('id', ids),
              fields: SEED_FIELDS,
              results: SEED_BATCH_SIZE
            }),
          recommendationsTimeoutMs
        )
        for (const vn of (response.results ??
          []) as RecommendationCandidate[]) {
          if (vn?.id && seedsById.has(vn.id)) {
            fetchedSeedVns.set(vn.id, vn)
          }
        }
      }

      const read: ReadVn[] = []
      for (const seed of seeds) {
        let vn = fetchedSeedVns.get(seed.id)
        if (!vn && mode === 'playtime') {
          const localMatch = matchByVndbId.get(seed.id)
          if (localMatch) {
            vn = matchToFallbackCandidate(localMatch)
          }
        }
        if (!vn) continue
        read.push({
          id: vn.id,
          title: vn.title,
          weight: seed.weight,
          feeling: computeFeeling(seed, averageVote),
          tags: tasteTags(vn),
          raw: vn
        })
      }

      const studioAffinity = creatorAffinity(read, 'studio')
      topDevelopers = buildTopDevelopers(read, studioAffinity)

      const shortlisted = shortlistTaste(read)
      if (!shortlisted.length) {
        return {
          topTags: [],
          topDevelopers,
          items: [],
          generatedAt: new Date().toISOString()
        }
      }

      const tagCounts = new Map<string, number>()
      if (typeof vndbClient.getTags === 'function') {
        for (const batch of chunkArray(shortlisted, TAG_BATCH_SIZE)) {
          try {
            const ids = batch.map((t) => t.id)
            const tagResponse = await withRequestTimeout(
              () =>
                vndbClient.getTags({
                  filters: anyOf('id', ids),
                  fields: 'id,vn_count',
                  results: TAG_BATCH_SIZE
                }),
              recommendationsTimeoutMs
            )
            for (const tag of tagResponse.results ?? []) {
              if (tag?.id && typeof tag.vn_count === 'number') {
                tagCounts.set(tag.id, tag.vn_count)
              }
            }
          } catch (error) {
            logError(
              [
                'Failed to fetch VNDB tag counts for recommendations:',
                String(error)
              ],
              LogPrefix.Backend
            )
          }
        }
      }

      const tastes = weighByRarity(shortlisted, tagCounts).slice(0, TASTE_SIZE)
      topTags = tastes.slice(0, TASTE_SHOWN).map((t) => ({
        id: t.id,
        name: t.name,
        weight: Math.round(t.value * 100) / 100
      }))

      const candidatesById = new Map<string, RecommendationCandidate>()
      let partial = false

      const collectCandidates = (results: RecommendationCandidate[]) => {
        for (const vn of results) {
          if (!vn?.id || excludedIds.has(vn.id)) continue
          candidatesById.set(vn.id, vn)
        }
      }

      const runCandidateSearch = async (filters: Filter, page: number) => {
        return withRequestTimeout(
          () =>
            vndbClient.getVisualNovels({
              filters,
              fields: RECOMMENDATION_FIELDS,
              sort: 'rating',
              reverse: true,
              results: RESULTS_PER_SEARCH,
              page
            }),
          recommendationsTimeoutMs
        )
      }

      const searchedTastes = tastes.slice(0, SEARCHED_TAGS)
      if (searchedTastes.length > 0) {
        const tagFilters = searchedTastes.map(
          (taste) => ['tag', '=', [taste.id, 0, MIN_TAG_LEVEL]] as Filter
        )
        const combinedTagFilter: Filter = [
          'and',
          either(tagFilters),
          ['votecount', '>=', MIN_VOTES]
        ]

        for (let page = 1; page <= TAG_SEARCH_PAGES; page += 1) {
          try {
            const response = await runCandidateSearch(combinedTagFilter, page)
            collectCandidates(
              (response.results ?? []) as RecommendationCandidate[]
            )
            if (!response.more) {
              break
            }
          } catch (error) {
            if (candidatesById.size > 0) {
              logError(
                [
                  'Partial failure searching VNDB tag candidates for recommendations:',
                  String(error)
                ],
                LogPrefix.Backend
              )
              partial = true
              break
            }
            throw error
          }
        }
      }

      const creatorQueries: Array<{
        field: 'developer' | 'staff'
        ids: string[]
      }> = []
      const topStudios = favoriteCreators(
        read,
        'studio',
        SEARCHED_STUDIOS
      ).filter((id) => /^p\d+$/.test(id))
      if (topStudios.length > 0) {
        creatorQueries.push({ field: 'developer', ids: topStudios })
      }

      const topStaff = favoriteCreators(read, 'staff', SEARCHED_STAFF).filter(
        (id) => /^s\d+$/.test(id)
      )
      if (topStaff.length > 0) {
        creatorQueries.push({ field: 'staff', ids: topStaff })
      }

      for (const query of creatorQueries) {
        try {
          const response = await runCandidateSearch(
            creatorFilter(query.field, query.ids),
            1
          )
          collectCandidates(
            (response.results ?? []) as RecommendationCandidate[]
          )
        } catch (error) {
          if (candidatesById.size > 0) {
            logError(
              [
                `Partial failure searching VNDB ${query.field} candidates for recommendations:`,
                String(error)
              ],
              LogPrefix.Backend
            )
            partial = true
            break
          }
          throw error
        }
      }

      const candidates = [...candidatesById.values()].sort((a, b) =>
        a.id.localeCompare(b.id)
      )
      const items = rankCandidates(candidates, tastes, read).slice(0, limit)

      const result: VndbRecommendationsResult = {
        topTags,
        topDevelopers,
        items,
        generatedAt: new Date().toISOString()
      }

      if (!partial) {
        recommendationsCache.set(cacheKey, result)
      }
      return result
    } catch (error) {
      logError(
        ['Failed to compute VNDB recommendations:', String(error)],
        LogPrefix.Backend
      )
      return {
        topTags,
        topDevelopers,
        items: [],
        generatedAt: new Date().toISOString()
      }
    }
  }

  if (!options?.forceRefresh) {
    const cached = recommendationsCache.get(cacheKey)
    if (cached) {
      const generatedMs = Date.parse(cached.generatedAt)
      const isFresh =
        Number.isFinite(generatedMs) &&
        Date.now() - generatedMs < RECOMMENDATIONS_TTL_MS
      if (!isFresh) {
        void inflightRecommendations.run(cacheKey, computeFresh).catch(() => {})
      }
      return cached
    }
  }

  return inflightRecommendations.run(cacheKey, computeFresh)
}
