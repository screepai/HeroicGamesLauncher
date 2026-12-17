import type { LucideIcon } from 'lucide-react'
import { Mic, PenLine } from 'lucide-react'
import type { TFunction } from 'i18next'
import type { VndbRecommendation } from 'common/types/readingLog'

export const MAX_RECOMMENDATION_REASONS = 6

interface RecommendationReason {
  key: string
  label: string
  variant: 'strong' | 'neutral' | 'accent'
  glyph?: LucideIcon
  title?: string
}

// Developers first, then staff and voice actors, then tags. Capped so a card
// with many matches does not grow tall.
export function getRecommendationReasons(
  item: VndbRecommendation,
  t: TFunction
): RecommendationReason[] {
  const reasons: RecommendationReason[] = [
    ...item.matchedDevelopers.map(
      (dev): RecommendationReason => ({
        key: `dev-${dev}`,
        label: dev,
        variant: 'strong'
      })
    ),
    ...item.matchedStaff.map(
      (name): RecommendationReason => ({
        key: `staff-${name}`,
        label: name,
        variant: 'accent',
        glyph: PenLine,
        title: t(
          'vnHub.forYou.matchedStaff',
          'Writer or director you rated highly'
        )
      })
    ),
    ...item.matchedVoiceActors.map(
      (name): RecommendationReason => ({
        key: `va-${name}`,
        label: name,
        variant: 'accent',
        glyph: Mic,
        title: t(
          'vnHub.forYou.matchedVoiceActor',
          'Voice actor you rated highly'
        )
      })
    ),
    ...item.matchedTags.map(
      (tag): RecommendationReason => ({
        key: `tag-${tag}`,
        label: tag,
        variant: 'neutral'
      })
    )
  ]

  return reasons.slice(0, MAX_RECOMMENDATION_REASONS)
}
