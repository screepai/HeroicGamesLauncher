import type { TFunction } from 'i18next'
import type { VndbRecommendation } from 'common/types/readingLog'
import {
  getRecommendationReasons,
  MAX_RECOMMENDATION_REASONS
} from '../recommendationReasons'

const t = ((_key: string, fallback: string) => fallback) as unknown as TFunction

function recommendation(
  overrides: Partial<VndbRecommendation>
): VndbRecommendation {
  return {
    id: 'v1',
    title: 'Test',
    developers: [],
    matchedTags: [],
    matchedDevelopers: [],
    matchedStaff: [],
    matchedVoiceActors: [],
    score: 1,
    ...overrides
  }
}

describe('getRecommendationReasons', () => {
  it('orders developers, staff, voice actors, then tags', () => {
    const reasons = getRecommendationReasons(
      recommendation({
        matchedDevelopers: ['Dev'],
        matchedStaff: ['Writer'],
        matchedVoiceActors: ['Actor'],
        matchedTags: ['Tag']
      }),
      t
    )

    expect(reasons.map((reason) => reason.label)).toEqual([
      'Dev',
      'Writer',
      'Actor',
      'Tag'
    ])
    expect(reasons[1].title).toBe('Writer or director you rated highly')
    expect(reasons[2].title).toBe('Voice actor you rated highly')
  })

  it('caps the badges per card', () => {
    const reasons = getRecommendationReasons(
      recommendation({
        matchedTags: Array.from({ length: 12 }, (_, i) => `tag-${i}`)
      }),
      t
    )

    expect(reasons).toHaveLength(MAX_RECOMMENDATION_REASONS)
  })
})
