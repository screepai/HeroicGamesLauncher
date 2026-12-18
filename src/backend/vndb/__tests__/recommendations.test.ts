const mockCacheMap = new Map<string, unknown>()
const mockTsRawStore: Record<string, unknown> = {}
const mockGetVisualNovels = jest.fn()
const mockGetTags = jest.fn()
const mockRefreshVndbClientApiToken = jest.fn()
const mockGetAllStoredMatches = jest.fn()
const mockGetVndbFeatureSettings = jest.fn()
const mockGetVndbUserLists = jest.fn()

jest.mock('backend/cache', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({
    get: (key: string) => mockCacheMap.get(key),
    set: (key: string, value: unknown) => mockCacheMap.set(key, value)
  }))
}))
jest.mock('backend/constants/key_value_stores', () => ({
  tsStore: {
    get raw_store() {
      return mockTsRawStore
    }
  }
}))
jest.mock('backend/logger', () => ({
  logError: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))
jest.mock('../client', () => ({
  refreshVndbClientApiToken: mockRefreshVndbClientApiToken,
  vndbClient: {
    getVisualNovels: mockGetVisualNovels,
    getTags: mockGetTags
  }
}))
jest.mock('../matches', () => ({
  getAllStoredMatches: mockGetAllStoredMatches
}))
jest.mock('../shared', () => ({
  getVndbFeatureSettings: mockGetVndbFeatureSettings
}))
jest.mock('../userLists', () => ({
  getVndbUserLists: mockGetVndbUserLists
}))

import type { VndbGameMatch } from 'common/types/vndb'
import {
  buildTasteProfile,
  computeFeeling,
  creatorAffinity,
  creatorScore,
  creatorsOf,
  favoriteCreators,
  getVndbRecommendations,
  rankCandidates,
  RECOMMENDATIONS_TTL_MS,
  scoreRecommendationCandidate,
  tagCountsAsTaste,
  testingExportsRecommendations,
  voteSeedWeight,
  weighByRarity
} from '../recommendations'

const makeMatch = (overrides: Partial<VndbGameMatch>): VndbGameMatch => ({
  appName: 'vn1',
  runner: 'sideload',
  title: 'VN',
  vndbId: 'v1',
  vndbTitle: 'VN',
  developers: ['Key'],
  rating: 85,
  tags: [
    {
      id: 'g1',
      name: 'Drama',
      category: 'cont',
      rating: 3,
      spoiler: 0,
      lie: false
    },
    {
      id: 'g2',
      name: 'Spoiler Twist',
      category: 'cont',
      rating: 3,
      spoiler: 2,
      lie: false
    },
    {
      id: 'g3',
      name: 'ADV',
      category: 'tech',
      rating: 3,
      spoiler: 0,
      lie: false
    }
  ],
  syncedAt: '2026-01-01T00:00:00.000Z',
  ...overrides
})

const makeTag = (id: string, name: string, rating = 3) => ({
  id,
  name,
  category: 'cont',
  rating,
  spoiler: 0,
  lie: false
})

const resetTsRawStore = () => {
  for (const key of Object.keys(mockTsRawStore)) {
    delete mockTsRawStore[key]
  }
}

describe('vndb recommendations', () => {
  it('builds taste profile ignoring spoiler/lie/non-content tags and weights by playtime', () => {
    const profile = buildTasteProfile(
      [
        makeMatch({ appName: 'short', vndbId: 'v1', developers: ['Studio A'] }),
        makeMatch({
          appName: 'long',
          vndbId: 'v2',
          developers: ['Key'],
          tags: [
            {
              id: 'g10',
              name: 'Mystery',
              category: 'cont',
              rating: 3,
              spoiler: 0,
              lie: false
            }
          ]
        })
      ],
      { short: 30, long: 3000 }
    )

    expect(profile.ownedVndbIds.has('v1')).toBe(true)
    expect(profile.ownedVndbIds.has('v2')).toBe(true)
    expect(profile.topTags.map((t) => t.id)).toEqual(['g10', 'g1'])
    expect(profile.topDevelopers[0].name).toBe('Key')
  })

  it('scores candidates higher when both tags and developer match', () => {
    const profile = buildTasteProfile([makeMatch({})], { vn1: 600 })

    const devAndTag = scoreRecommendationCandidate(
      {
        id: 'v100',
        title: 'Air',
        rating: 80,
        developers: [{ id: 'p1', name: 'Key' } as never],
        tags: [makeTag('g1', 'Drama', 3)]
      },
      profile
    )

    const tagOnly = scoreRecommendationCandidate(
      {
        id: 'v101',
        title: 'Other',
        rating: 80,
        developers: [{ id: 'p2', name: 'Other Studio' } as never],
        tags: [makeTag('g1', 'Drama', 3)]
      },
      profile
    )

    expect(devAndTag.score).toBeGreaterThan(tagOnly.score)
    expect(devAndTag.matchedDevelopers).toEqual(['Key'])
    expect(devAndTag.matchedTags).toEqual(['Drama'])
    expect(devAndTag.matchedStaff).toEqual([])
    expect(devAndTag.matchedVoiceActors).toEqual([])
  })

  describe('Shiori scoring primitives', () => {
    it('weights votes with reco.rs threshold and computes feelings relative to average', () => {
      expect(voteSeedWeight(100)).toBe(1.0)
      expect(voteSeedWeight(70)).toBeCloseTo(0.4)
      expect(voteSeedWeight(60)).toBeCloseTo(0.2)
      expect(voteSeedWeight(59)).toBe(0)
      expect(voteSeedWeight(40)).toBe(0)

      expect(computeFeeling({ vote: 85, weight: 0.7 }, 70)).toBe(1.0)
      expect(computeFeeling({ vote: 40, weight: 0 }, 70)).toBe(-2.0)
      expect(computeFeeling({ vote: 0, weight: 0.5 }, 70)).toBe(0.5)
    })

    it('filters taste tags to story/theme content tags above MIN_TAG_LEVEL', () => {
      expect(tagCountsAsTaste(makeTag('g1', 'Time Travel', 2.0))).toBe(true)
      expect(tagCountsAsTaste(makeTag('g2', 'High School', 2.0))).toBe(true)
      for (const name of [
        'Male Protagonist',
        'Loli Heroine',
        'Twin Tail Heroine',
        'High School Student Heroine',
        'Brother/Sister Romance'
      ]) {
        expect(tagCountsAsTaste(makeTag('g3', name, 3.0))).toBe(false)
      }
      expect(tagCountsAsTaste(makeTag('g1', 'Time Travel', 1.0))).toBe(false)
      expect(
        tagCountsAsTaste({ ...makeTag('g1', 'Time Travel', 3.0), spoiler: 2 })
      ).toBe(false)
      expect(
        tagCountsAsTaste({ ...makeTag('g1', 'Time Travel', 3.0), lie: true })
      ).toBe(false)
      expect(
        tagCountsAsTaste({
          ...makeTag('g1', 'Time Travel', 3.0),
          category: 'tech'
        })
      ).toBe(false)
    })

    it('weights rarer tags above common tags using IDF', () => {
      const tastes = [
        { id: 'common', name: 'Comedy', score: 1.0, count: 2, value: 0 },
        { id: 'rare', name: 'Time Loop', score: 1.0, count: 2, value: 0 }
      ]
      const counts = new Map<string, number>([
        ['common', 30000],
        ['rare', 300]
      ])

      weighByRarity(tastes, counts)
      expect(tastes[0].id).toBe('rare')
      expect(tastes[0].value).toBeGreaterThan(tastes[1].value)
    })

    it('deduplicates creators and only counts scenario/director roles for staff', () => {
      const vn = {
        id: 'v1',
        title: 'Test VN',
        developers: [{ id: 'p1', name: 'Key' }],
        staff: [
          { id: 's1', name: 'Jun Maeda', role: 'scenario' },
          { id: 's1', name: 'Jun Maeda', role: 'director' },
          { id: 's2', name: 'Artist', role: 'art' }
        ],
        va: [
          { staff: { id: 's3', name: 'Kana Hanazawa' } },
          { staff: { id: 's3', name: 'Kana Hanazawa' } }
        ]
      }

      expect(creatorsOf(vn, 'studio')).toEqual([{ id: 'p1', name: 'Key' }])
      expect(creatorsOf(vn, 'staff')).toEqual([{ id: 's1', name: 'Jun Maeda' }])
      expect(creatorsOf(vn, 'voice')).toEqual([
        { id: 's3', name: 'Kana Hanazawa' }
      ])
    })

    it('applies CREATOR_PRIOR shrinkage and ignores disliked creators in scores', () => {
      const by = (id: string) => ({
        id: `vn-${id}`,
        title: id,
        developers: [{ id, name: id }]
      })
      const read = [
        {
          id: 'v1',
          title: 'A',
          weight: 1,
          feeling: 1,
          tags: [],
          raw: by('p1')
        },
        {
          id: 'v2',
          title: 'B',
          weight: 1,
          feeling: 1,
          tags: [],
          raw: by('p1')
        },
        {
          id: 'v3',
          title: 'C',
          weight: 1,
          feeling: 1,
          tags: [],
          raw: by('p1')
        },
        {
          id: 'v4',
          title: 'D',
          weight: 1,
          feeling: 1,
          tags: [],
          raw: by('p2')
        },
        {
          id: 'v5',
          title: 'E',
          weight: 0,
          feeling: -1,
          tags: [],
          raw: by('p3')
        }
      ]

      const affinity = creatorAffinity(read, 'studio')
      expect(affinity.get('p1')!).toBeGreaterThan(affinity.get('p2')!)
      expect(affinity.get('p2')!).toBeGreaterThan(0)
      expect(affinity.get('p3')!).toBeLessThan(0)
      expect(creatorScore(by('p3'), 'studio', affinity)).toBe(0)
      expect(favoriteCreators(read, 'studio', 1)).toEqual(['p1'])
    })

    it('boosts score and populates matchedStaff and matchedVoiceActors', () => {
      const writer = [{ id: 's1', name: 'Great Writer', role: 'scenario' }]
      const artist = [{ id: 's2', name: 'Some Artist', role: 'art' }]
      const va = [{ staff: { id: 's20', name: 'Favorite VA' } }]
      const tastes = [
        { id: 'g1', name: 'Time Loop', score: 2, count: 2, value: 3.0 }
      ]
      const read = [
        {
          id: 'r1',
          title: 'Seed 1',
          weight: 1,
          feeling: 1,
          tags: [makeTag('g1', 'Time Loop', 3)],
          raw: {
            id: 'r1',
            title: 'Seed 1',
            staff: [...writer, ...artist],
            va,
            tags: [makeTag('g1', 'Time Loop', 3)]
          }
        },
        {
          id: 'r2',
          title: 'Seed 2',
          weight: 1,
          feeling: 1,
          tags: [makeTag('g1', 'Time Loop', 3)],
          raw: {
            id: 'r2',
            title: 'Seed 2',
            staff: writer,
            va,
            tags: [makeTag('g1', 'Time Loop', 3)]
          }
        }
      ]

      const candidates = [
        {
          id: 'v1',
          title: 'Tags Only',
          rating: 80,
          staff: artist,
          tags: [makeTag('g1', 'Time Loop', 2)]
        },
        {
          id: 'v2',
          title: 'Tags + Writer',
          rating: 80,
          staff: writer,
          tags: [makeTag('g1', 'Time Loop', 2)]
        },
        {
          id: 'v3',
          title: 'Tags + VA',
          rating: 80,
          va,
          tags: [makeTag('g1', 'Time Loop', 2)]
        },
        {
          id: 'v4',
          title: 'Tags + Writer + VA',
          rating: 80,
          staff: writer,
          va,
          tags: [makeTag('g1', 'Time Loop', 2)]
        }
      ]

      const ranked = rankCandidates(candidates, tastes, read)
      const byId = new Map(ranked.map((r) => [r.id, r]))

      expect(ranked[0].id).toBe('v4')
      expect(byId.get('v4')?.matchedStaff).toEqual(['Great Writer'])
      expect(byId.get('v4')?.matchedVoiceActors).toEqual(['Favorite VA'])

      expect(byId.get('v2')?.matchedStaff).toEqual(['Great Writer'])
      expect(byId.get('v2')?.matchedVoiceActors).toEqual([])
      expect(byId.get('v2')!.score).toBeGreaterThan(byId.get('v1')!.score)

      expect(byId.get('v3')?.matchedStaff).toEqual([])
      expect(byId.get('v3')?.matchedVoiceActors).toEqual(['Favorite VA'])
      expect(byId.get('v3')!.score).toBeGreaterThan(byId.get('v1')!.score)

      // Artist role is not a writing role and must not appear in matchedStaff
      expect(byId.get('v1')?.matchedStaff).toEqual([])
    })
  })

  describe('getVndbRecommendations user-list filtering', () => {
    const makeCandidate = (id: string, title: string) => ({
      id,
      title,
      rating: 82,
      votecount: 200,
      developers: [{ id: 'p1', name: 'Key' }],
      tags: [makeTag('g1', 'Drama', 3)]
    })

    beforeEach(() => {
      jest.clearAllMocks()
      mockCacheMap.clear()
      resetTsRawStore()
      mockGetVndbFeatureSettings.mockReturnValue({
        enableVndbIntegration: true
      })
      mockGetAllStoredMatches.mockReturnValue({
        vn1: makeMatch({ appName: 'vn1', vndbId: 'v1' })
      })
      mockGetTags.mockResolvedValue({ results: [] })
      mockGetVisualNovels.mockResolvedValue({
        results: [
          makeCandidate('v1', 'Owned VN'),
          makeCandidate('v200', 'Finished VN'),
          makeCandidate('v201', 'Voted VN'),
          makeCandidate('v202', 'Wishlist VN'),
          makeCandidate('v203', 'Fresh VN')
        ]
      })
    })

    it('excludes Finished (2) and voted candidates while keeping Wishlist-only (5) candidates', async () => {
      mockGetVndbUserLists.mockResolvedValue({
        hasToken: true,
        labels: [],
        entries: [
          { id: 'v200', title: 'Finished VN', labelIds: [2], vote: null },
          { id: 'v201', title: 'Voted VN', labelIds: [], vote: 85 },
          { id: 'v202', title: 'Wishlist VN', labelIds: [5], vote: null }
        ]
      })

      const result = await getVndbRecommendations()

      expect(mockGetVisualNovels).toHaveBeenCalledWith(
        expect.objectContaining({ results: 100 })
      )
      expect(result.items.map((item) => item.id)).toEqual(['v202', 'v203'])
    })

    it('preserves behaviour when no VNDB token is configured', async () => {
      mockGetVndbUserLists.mockResolvedValue({
        hasToken: false,
        labels: [],
        entries: []
      })

      const result = await getVndbRecommendations()

      expect(result.items.map((item) => item.id)).toEqual([
        'v200',
        'v201',
        'v202',
        'v203'
      ])
    })
  })

  describe('getVndbRecommendations Shiori pipeline', () => {
    beforeEach(() => {
      jest.clearAllMocks()
      mockCacheMap.clear()
      resetTsRawStore()
      mockGetVndbFeatureSettings.mockReturnValue({
        enableVndbIntegration: true
      })
    })

    it('uses vote-seeded profile when VNDB votes exist, ignoring local playtime seeds while still excluding owned/played VNs', async () => {
      mockGetAllStoredMatches.mockReturnValue({
        localOwned: makeMatch({
          appName: 'localOwned',
          vndbId: 'v1',
          developers: ['Local Studio'],
          tags: [makeTag('g99', 'Cooking', 3)]
        })
      })
      mockTsRawStore.localOwned = { totalPlayed: 5000 }

      mockGetVndbUserLists.mockResolvedValue({
        hasToken: true,
        labels: [],
        entries: [
          { id: 'v10', title: 'Loved 1', labelIds: [2], vote: 95 },
          { id: 'v11', title: 'Loved 2', labelIds: [2], vote: 85 },
          { id: 'v12', title: 'Disliked', labelIds: [4], vote: 40 },
          { id: 'v13', title: 'Playing', labelIds: [1], vote: null }
        ]
      })

      const seedVns = [
        {
          id: 'v10',
          title: 'Loved 1',
          developers: [{ id: 'p10', name: 'Voted Studio' }],
          staff: [{ id: 's10', name: 'Star Writer', role: 'scenario' }],
          va: [{ staff: { id: 's20', name: 'Star VA' } }],
          tags: [makeTag('g10', 'Time Loop', 3)]
        },
        {
          id: 'v11',
          title: 'Loved 2',
          developers: [{ id: 'p10', name: 'Voted Studio' }],
          staff: [{ id: 's10', name: 'Star Writer', role: 'director' }],
          va: [{ staff: { id: 's20', name: 'Star VA' } }],
          tags: [makeTag('g10', 'Time Loop', 3)]
        },
        {
          id: 'v12',
          title: 'Disliked',
          developers: [{ id: 'p99', name: 'Bad Studio' }],
          tags: [makeTag('g50', 'Slapstick', 3)]
        }
      ]

      const candidateVns = [
        // Must be excluded: owned locally
        {
          id: 'v1',
          title: 'Owned VN',
          rating: 90,
          votecount: 500,
          tags: [makeTag('g10', 'Time Loop', 3)]
        },
        // Must be excluded: voted / played
        {
          id: 'v10',
          title: 'Loved 1',
          rating: 90,
          votecount: 500,
          tags: [makeTag('g10', 'Time Loop', 3)]
        },
        {
          id: 'v13',
          title: 'Playing VN',
          rating: 90,
          votecount: 500,
          tags: [makeTag('g10', 'Time Loop', 3)]
        },
        // Eligible: tag only
        {
          id: 'v300',
          title: 'Tag Only Match',
          rating: 82,
          votecount: 300,
          developers: [{ id: 'p50', name: 'Other Studio' }],
          tags: [makeTag('g10', 'Time Loop', 3)]
        },
        // Eligible: tag + writer + VA + studio
        {
          id: 'v301',
          title: 'Full Creator Match',
          rating: 82,
          votecount: 300,
          developers: [{ id: 'p10', name: 'Voted Studio' }],
          staff: [{ id: 's10', name: 'Star Writer', role: 'scenario' }],
          va: [{ staff: { id: 's20', name: 'Star VA' } }],
          tags: [makeTag('g10', 'Time Loop', 3)]
        }
      ]

      mockGetTags.mockResolvedValue({
        results: [{ id: 'g10', vn_count: 250 }]
      })

      mockGetVisualNovels.mockImplementation(
        (query: { fields?: string; sort?: string; filters?: unknown }) => {
          if (query.fields && !query.sort) {
            // Seed fetch query must only request voted seed IDs, not local v1
            const filterStr = JSON.stringify(query.filters)
            expect(filterStr).toContain('v10')
            expect(filterStr).toContain('v11')
            expect(filterStr).not.toContain('"v1"')
            return Promise.resolve({ results: seedVns, more: false })
          }
          return Promise.resolve({ results: candidateVns, more: false })
        }
      )

      const result = await getVndbRecommendations()

      expect(result.topTags.map((t) => t.name)).toEqual(['Time Loop'])
      expect(result.topDevelopers.map((d) => d.name)).toEqual(['Voted Studio'])
      expect(result.items.map((i) => i.id)).toEqual(['v301', 'v300'])
      expect(result.items[0].matchedDevelopers).toEqual(['Voted Studio'])
      expect(result.items[0].matchedStaff).toEqual(['Star Writer'])
      expect(result.items[0].matchedVoiceActors).toEqual(['Star VA'])
      expect(result.items[0].score).toBeGreaterThan(result.items[1].score)
    })

    it('falls back to playtime-weighted local seeds when no token is configured', async () => {
      mockGetVndbUserLists.mockResolvedValue({
        hasToken: false,
        labels: [],
        entries: []
      })
      mockGetAllStoredMatches.mockReturnValue({
        shortGame: makeMatch({
          appName: 'shortGame',
          vndbId: 'v1',
          developers: ['Small Studio'],
          tags: [makeTag('g1', 'Slice of Life', 3)]
        }),
        longGame: makeMatch({
          appName: 'longGame',
          vndbId: 'v2',
          developers: ['Big Studio'],
          tags: [makeTag('g2', 'Cyberpunk', 3)]
        })
      })
      mockTsRawStore.shortGame = { totalPlayed: 15 }
      mockTsRawStore.longGame = { totalPlayed: 3600 }

      mockGetTags.mockResolvedValue({
        results: [
          { id: 'g1', vn_count: 1000 },
          { id: 'g2', vn_count: 1000 }
        ]
      })

      mockGetVisualNovels.mockImplementation((query: { sort?: string }) => {
        if (!query.sort) {
          return Promise.resolve({
            results: [
              {
                id: 'v1',
                title: 'Short Game',
                developers: [{ id: 'p1', name: 'Small Studio' }],
                tags: [makeTag('g1', 'Slice of Life', 3)]
              },
              {
                id: 'v2',
                title: 'Long Game',
                developers: [{ id: 'p2', name: 'Big Studio' }],
                tags: [makeTag('g2', 'Cyberpunk', 3)]
              }
            ],
            more: false
          })
        }
        return Promise.resolve({
          results: [
            {
              id: 'v401',
              title: 'Slice Match',
              rating: 80,
              votecount: 200,
              tags: [makeTag('g1', 'Slice of Life', 3)]
            },
            {
              id: 'v402',
              title: 'Cyberpunk Match',
              rating: 80,
              votecount: 200,
              tags: [makeTag('g2', 'Cyberpunk', 3)]
            }
          ],
          more: false
        })
      })

      const result = await getVndbRecommendations()

      expect(result.topTags.map((t) => t.name)).toEqual([
        'Cyberpunk',
        'Slice of Life'
      ])
      expect(result.items[0].id).toBe('v402')
    })

    it('ranks candidates matching rare tags above candidates matching common tags via tag vn_count IDF', async () => {
      mockGetAllStoredMatches.mockReturnValue({})
      mockGetVndbUserLists.mockResolvedValue({
        hasToken: true,
        labels: [],
        entries: [
          { id: 'v10', title: 'Seed 1', labelIds: [2], vote: 90 },
          { id: 'v11', title: 'Seed 2', labelIds: [2], vote: 85 }
        ]
      })

      mockGetTags.mockResolvedValue({
        results: [
          { id: 'gCommon', vn_count: 30000 },
          { id: 'gRare', vn_count: 150 }
        ]
      })

      mockGetVisualNovels.mockImplementation((query: { sort?: string }) => {
        if (!query.sort) {
          return Promise.resolve({
            results: [
              {
                id: 'v10',
                title: 'Seed 1',
                tags: [
                  makeTag('gCommon', 'Comedy', 3),
                  makeTag('gRare', 'Time Loop', 3)
                ]
              },
              {
                id: 'v11',
                title: 'Seed 2',
                tags: [
                  makeTag('gCommon', 'Comedy', 3),
                  makeTag('gRare', 'Time Loop', 3)
                ]
              }
            ],
            more: false
          })
        }
        return Promise.resolve({
          results: [
            {
              id: 'v501',
              title: 'Common Tag VN',
              rating: 85,
              votecount: 400,
              tags: [makeTag('gCommon', 'Comedy', 3)]
            },
            {
              id: 'v502',
              title: 'Rare Tag VN',
              rating: 85,
              votecount: 400,
              tags: [makeTag('gRare', 'Time Loop', 3)]
            }
          ],
          more: false
        })
      })

      const result = await getVndbRecommendations()

      expect(result.topTags.map((t) => t.id)).toEqual(['gRare', 'gCommon'])
      expect(result.items.map((i) => i.id)).toEqual(['v502', 'v501'])
      expect(result.items[0].score).toBeGreaterThan(result.items[1].score)
    })

    it('caps seeds at SEED_LIMIT (200) and keeps total VNDB requests per refresh under 15', async () => {
      mockGetAllStoredMatches.mockReturnValue({})

      // Create 260 voted entries to verify SEED_LIMIT=200 capping
      const entries = Array.from({ length: 260 }, (_, idx) => ({
        id: `v${idx + 1}`,
        title: `VN ${idx + 1}`,
        labelIds: [2],
        vote: 90 - (idx % 30)
      }))

      mockGetVndbUserLists.mockResolvedValue({
        hasToken: true,
        labels: [],
        entries
      })

      // 65 unique content tags across seeds to exercise TASTE_SHORTLIST=60 & tag batching
      const seedTags = Array.from({ length: 65 }, (_, idx) =>
        makeTag(`g${idx + 1}`, `Theme ${idx + 1}`, 3)
      )

      mockGetTags.mockImplementation((query: { filters?: unknown }) => {
        const filterStr = JSON.stringify(query.filters)
        const ids = [...filterStr.matchAll(/"(g\d+)"/g)].map((m) => m[1])
        return Promise.resolve({
          results: ids.map((id, i) => ({ id, vn_count: 200 + i * 50 })),
          more: false
        })
      })

      const fetchedSeedIds: string[] = []
      mockGetVisualNovels.mockImplementation(
        (query: { sort?: string; filters?: unknown; page?: number }) => {
          if (!query.sort) {
            const filterStr = JSON.stringify(query.filters)
            const ids = [...filterStr.matchAll(/"(v\d+)"/g)].map((m) => m[1])
            fetchedSeedIds.push(...ids)
            return Promise.resolve({
              results: ids.map((id) => ({
                id,
                title: `VN ${id}`,
                developers: [{ id: 'p1', name: 'Key' }],
                staff: [{ id: 's1', name: 'Writer', role: 'scenario' }],
                va: [{ staff: { id: 's2', name: 'VA' } }],
                tags: seedTags
              })),
              more: false
            })
          }
          return Promise.resolve({
            results: [
              {
                id: 'v9999',
                title: 'Recommended VN',
                rating: 88,
                votecount: 600,
                developers: [{ id: 'p1', name: 'Key' }],
                staff: [{ id: 's1', name: 'Writer', role: 'scenario' }],
                va: [{ staff: { id: 's2', name: 'VA' } }],
                tags: [seedTags[0]]
              }
            ],
            more: query.page === 1
          })
        }
      )

      const result = await getVndbRecommendations({ forceRefresh: true })

      expect(fetchedSeedIds.length).toBe(200)
      const totalVndbRequests =
        mockGetVisualNovels.mock.calls.length + mockGetTags.mock.calls.length
      expect(totalVndbRequests).toBeLessThanOrEqual(15)
      expect(totalVndbRequests).toBeGreaterThanOrEqual(4)
      expect(result.items.map((i) => i.id)).toEqual(['v9999'])
      expect(result.items[0].matchedStaff).toEqual(['Writer'])
      expect(result.items[0].matchedVoiceActors).toEqual(['VA'])

      // Second call without forceRefresh should hit cache with zero new requests
      const beforeCachedCall = totalVndbRequests
      const cached = await getVndbRecommendations()
      expect(cached.items.map((i) => i.id)).toEqual(['v9999'])
      expect(
        mockGetVisualNovels.mock.calls.length + mockGetTags.mock.calls.length
      ).toBe(beforeCachedCall)
    })

    it('deduplicates concurrent in-flight recommendation requests', async () => {
      mockGetVndbUserLists.mockResolvedValue({
        hasToken: false,
        labels: [],
        entries: []
      })
      mockGetAllStoredMatches.mockReturnValue({
        vn1: makeMatch({ appName: 'vn1', vndbId: 'v1' })
      })
      mockGetTags.mockResolvedValue({ results: [] })

      let releaseSeeds!: () => void
      const seedGate = new Promise<void>((resolve) => {
        releaseSeeds = resolve
      })
      mockGetVisualNovels.mockImplementation(
        async (query: { sort?: string }) => {
          if (!query.sort) {
            await seedGate
            return {
              results: [
                {
                  id: 'v1',
                  title: 'Seed VN',
                  tags: [makeTag('g1', 'Drama', 3)]
                }
              ],
              more: false
            }
          }
          return {
            results: [
              {
                id: 'v900',
                title: 'Fresh Rec',
                rating: 85,
                votecount: 300,
                tags: [makeTag('g1', 'Drama', 3)]
              }
            ],
            more: false
          }
        }
      )

      const p1 = getVndbRecommendations()
      const p2 = getVndbRecommendations()
      await new Promise((resolve) => setTimeout(resolve, 10))
      releaseSeeds()

      const [r1, r2] = await Promise.all([p1, p2])
      expect(r1).toEqual(r2)
      expect(r1.items.map((i) => i.id)).toEqual(['v900'])
      // 1 seed query + 1 tag candidate query = 2 total (not 4)
      expect(mockGetVisualNovels).toHaveBeenCalledTimes(2)
    })

    it('serves stale cached recommendations (>6 h) immediately and refreshes in background', async () => {
      mockGetVndbUserLists.mockResolvedValue({
        hasToken: false,
        labels: [],
        entries: []
      })
      mockGetAllStoredMatches.mockReturnValue({
        vn1: makeMatch({ appName: 'vn1', vndbId: 'v1' })
      })
      mockGetTags.mockResolvedValue({ results: [] })

      let generation = 1
      mockGetVisualNovels.mockImplementation((query: { sort?: string }) => {
        if (!query.sort) {
          return Promise.resolve({
            results: [
              {
                id: 'v1',
                title: 'Seed VN',
                tags: [makeTag('g1', 'Drama', 3)]
              }
            ],
            more: false
          })
        }
        return Promise.resolve({
          results: [
            {
              id: generation === 1 ? 'v701' : 'v702',
              title: generation === 1 ? 'Old Rec' : 'New Rec',
              rating: 85,
              votecount: 300,
              tags: [makeTag('g1', 'Drama', 3)]
            }
          ],
          more: false
        })
      })

      const initial = await getVndbRecommendations()
      expect(initial.items.map((i) => i.id)).toEqual(['v701'])

      // Age the cached entry beyond RECOMMENDATIONS_TTL_MS (6 h)
      expect(RECOMMENDATIONS_TTL_MS).toBe(6 * 60 * 60 * 1000)
      for (const [k, v] of mockCacheMap.entries()) {
        const entry = v as { generatedAt: string }
        mockCacheMap.set(k, {
          ...entry,
          generatedAt: new Date(
            Date.now() - RECOMMENDATIONS_TTL_MS - 60_000
          ).toISOString()
        })
      }

      generation = 2
      const stale = await getVndbRecommendations()
      // Immediate return is the stale value
      expect(stale.items.map((i) => i.id)).toEqual(['v701'])

      // Wait for background SWR refresh to populate cache
      await new Promise((resolve) => setTimeout(resolve, 25))
      const refreshed = await getVndbRecommendations()
      expect(refreshed.items.map((i) => i.id)).toEqual(['v702'])
    })

    it('aborts hung VNDB requests via per-request timeout', async () => {
      testingExportsRecommendations.setRequestTimeoutMs(30)
      try {
        mockGetVndbUserLists.mockResolvedValue({
          hasToken: false,
          labels: [],
          entries: []
        })
        mockGetAllStoredMatches.mockReturnValue({
          vn1: makeMatch({ appName: 'vn1', vndbId: 'v1' })
        })
        mockGetVisualNovels.mockImplementation(
          () => new Promise(() => undefined)
        )

        const result = await getVndbRecommendations()
        expect(result.items).toEqual([])
      } finally {
        testingExportsRecommendations.resetRequestTimeoutMs()
        testingExportsRecommendations.clearInFlight()
      }
    })
  })
})
