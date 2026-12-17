const mockCacheMap = new Map<string, unknown>()
const mockGetVisualNovels = jest.fn()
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
  tsStore: { raw_store: {} }
}))
jest.mock('backend/logger', () => ({
  logError: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))
jest.mock('../client', () => ({
  refreshVndbClientApiToken: mockRefreshVndbClientApiToken,
  vndbClient: { getVisualNovels: mockGetVisualNovels }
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
  getVndbRecommendations,
  scoreRecommendationCandidate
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
        tags: [
          {
            id: 'g1',
            name: 'Drama',
            category: 'cont',
            rating: 3,
            spoiler: 0,
            lie: false
          }
        ]
      },
      profile
    )

    const tagOnly = scoreRecommendationCandidate(
      {
        id: 'v101',
        title: 'Other',
        rating: 80,
        developers: [{ id: 'p2', name: 'Other Studio' } as never],
        tags: [
          {
            id: 'g1',
            name: 'Drama',
            category: 'cont',
            rating: 3,
            spoiler: 0,
            lie: false
          }
        ]
      },
      profile
    )

    expect(devAndTag.score).toBeGreaterThan(tagOnly.score)
    expect(devAndTag.matchedDevelopers).toEqual(['Key'])
    expect(devAndTag.matchedTags).toEqual(['Drama'])
  })

  describe('getVndbRecommendations user-list filtering', () => {
    const makeCandidate = (id: string, title: string) => ({
      id,
      title,
      rating: 82,
      votecount: 200,
      developers: [{ id: 'p1', name: 'Key' }],
      tags: [
        {
          id: 'g1',
          name: 'Drama',
          category: 'cont',
          rating: 3,
          spoiler: 0,
          lie: false
        }
      ]
    })

    beforeEach(() => {
      jest.clearAllMocks()
      mockCacheMap.clear()
      mockGetVndbFeatureSettings.mockReturnValue({
        enableVndbIntegration: true
      })
      mockGetAllStoredMatches.mockReturnValue({
        vn1: makeMatch({ appName: 'vn1', vndbId: 'v1' })
      })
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
})
