import type { VndbGameMatch } from 'common/types/vndb'
import {
  buildTasteProfile,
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
})
