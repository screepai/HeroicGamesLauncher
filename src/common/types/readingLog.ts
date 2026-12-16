import type { Runner } from '../types'

export interface ReadingSession {
  id: string
  appName: string
  runner: Runner
  title: string
  vndbId?: string
  startedAt: string
  endedAt: string
  durationMinutes: number
  /** YYYY-MM-DD in the local timezone where the session ended. */
  localDate: string
}

export interface ReadingGameSummary {
  key: string
  appName: string
  runner: Runner
  title: string
  vndbId?: string
  totalMinutes: number
  sessions: number
  lastReadAt: string
}

export interface ReadingSummary {
  totalMinutes: number
  totalSessions: number
  activeDays: number
  currentStreak: number
  longestStreak: number
  thisWeekMinutes: number
  thisMonthMinutes: number
  dailyMinutes: Record<string, number>
  byGame: ReadingGameSummary[]
}

export interface VndbRecommendation {
  id: string
  title: string
  originalTitle?: string
  imageUrl?: string
  imageSexual?: number
  imageViolence?: number
  rating?: number | null
  votecount?: number
  length?: number | null
  lengthMinutes?: number | null
  released?: string | null
  developers: string[]
  description?: string | null
  matchedTags: string[]
  matchedDevelopers: string[]
  score: number
}

export interface VndbRecommendationsResult {
  topTags: Array<{ id: string; name: string; weight: number }>
  topDevelopers: Array<{ name: string; weight: number }>
  items: VndbRecommendation[]
  generatedAt: string
}

export interface VndbUserListEntryItem {
  id: string
  title: string
  imageUrl?: string
  imageSexual?: number
  imageViolence?: number
  rating?: number | null
  lengthMinutes?: number | null
  released?: string | null
  vote?: number | null
  started?: string | null
  finished?: string | null
  labelIds: number[]
  notes?: string | null
}

export interface VndbUserListsResult {
  hasToken: boolean
  username?: string
  labels: Array<{
    id: number
    label: string
    private?: boolean
    count?: number
  }>
  entries: VndbUserListEntryItem[]
}
