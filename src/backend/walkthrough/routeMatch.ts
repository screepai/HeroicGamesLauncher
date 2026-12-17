import type { VndbCharacter, VndbCharacterRole } from 'common/types/vndb'
import type { Route } from 'common/types/walkthrough'

const ROUTE_JP_REGEX = /ルート|√/g
const ROUTE_WORD_REGEX = /\b(?:ending|route|end)\b/gi
const SEPARATOR_REGEX = /[\p{P}\p{S}\s]+/gu
const POSSESSIVE_REGEX = /['’]s\b/gi
const ASCII_ONLY_REGEX = /^[\x20-\x7e]+$/
const DIGITS_ONLY_REGEX = /^\d+$/

export function normalizeRouteLabel(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(POSSESSIVE_REGEX, '')
    .replace(ROUTE_JP_REGEX, ' ')
    .replace(SEPARATOR_REGEX, ' ')
    .replace(ROUTE_WORD_REGEX, ' ')
    .replace(/\s+/g, '')
}

function extractTokens(value: string): string[] {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(POSSESSIVE_REGEX, '')
    .replace(ROUTE_JP_REGEX, ' ')
    .replace(SEPARATOR_REGEX, ' ')
    .replace(ROUTE_WORD_REGEX, ' ')
    .split(/\s+/)
    .filter((token) => token.length > 0)
}

function isTooShortForSubstring(needle: string): boolean {
  if (needle.length === 0) return true
  if (DIGITS_ONLY_REGEX.test(needle)) return true
  if (ASCII_ONLY_REGEX.test(needle) && needle.length < 2) return true
  return false
}

function isMainOrPrimary(role: VndbCharacterRole): boolean {
  return role === 'main' || role === 'primary'
}

interface CandidateMatch {
  routeIndex: number
  textMatchTier: number
  roleTier: number
  origMatchTier: number
}

function compareRank(a: CandidateMatch, b: CandidateMatch): number {
  if (a.textMatchTier !== b.textMatchTier) {
    return a.textMatchTier - b.textMatchTier
  }
  if (a.roleTier !== b.roleTier) {
    return a.roleTier - b.roleTier
  }
  return a.origMatchTier - b.origMatchTier
}

function matchByDirectName(
  normalizedRoutes: string[],
  normalizedText: string
): { resolved: true; index: number | null } | { resolved: false } {
  if (!normalizedText) {
    return { resolved: false }
  }

  const exactMatches: number[] = []
  const containMatches: number[] = []

  for (let i = 0; i < normalizedRoutes.length; i += 1) {
    const nr = normalizedRoutes[i]
    if (!nr) continue

    if (nr === normalizedText) {
      exactMatches.push(i)
      continue
    }

    const shorter = nr.length <= normalizedText.length ? nr : normalizedText
    if (
      !isTooShortForSubstring(shorter) &&
      (nr.includes(normalizedText) || normalizedText.includes(nr))
    ) {
      containMatches.push(i)
    }
  }

  if (exactMatches.length === 1) {
    return { resolved: true, index: exactMatches[0] }
  }
  if (exactMatches.length > 1) {
    return { resolved: true, index: null }
  }
  if (containMatches.length === 1) {
    return { resolved: true, index: containMatches[0] }
  }
  if (containMatches.length > 1) {
    return { resolved: true, index: null }
  }

  return { resolved: false }
}

function matchCharacterAgainstRouteText(
  character: VndbCharacter,
  routeTokenSet: Set<string>,
  normalizedText: string
): number | null {
  const charTokens = extractTokens(character.name)
  if (charTokens.length === 0) {
    return null
  }

  const charFull = charTokens.join('')
  if (
    charTokens.length >= 2 &&
    (charTokens.every((token) => routeTokenSet.has(token)) ||
      (charFull.length >= 3 && normalizedText.includes(charFull)))
  ) {
    return 0
  }

  if (charFull.length >= 2 && normalizedText === charFull) {
    return 1
  }

  if (charTokens.some((part) => part.length >= 3 && routeTokenSet.has(part))) {
    return 1
  }

  return null
}

function matchOriginalAgainstRoute(
  fullOriginal: string,
  givenOriginal: string | null,
  normalizedRoute: string
): number | null {
  if (!normalizedRoute) {
    return null
  }

  if (
    fullOriginal.length > 0 &&
    (normalizedRoute === fullOriginal ||
      (!isTooShortForSubstring(fullOriginal) &&
        normalizedRoute.includes(fullOriginal)))
  ) {
    return 0
  }

  if (givenOriginal) {
    if (normalizedRoute === givenOriginal) {
      return 1
    }
    if (
      !isTooShortForSubstring(givenOriginal) &&
      normalizedRoute.includes(givenOriginal)
    ) {
      return 2
    }
  }

  return null
}

export function matchWalkthroughRoute(
  routes: Route[],
  routeText: string,
  characters: VndbCharacter[]
): number | null {
  if (!routes.length || !routeText || !routeText.trim()) {
    return null
  }

  const normalizedRoutes = routes.map((route) =>
    normalizeRouteLabel(route.name)
  )
  const normalizedText = normalizeRouteLabel(routeText)

  const direct = matchByDirectName(normalizedRoutes, normalizedText)
  if (direct.resolved) {
    return direct.index
  }

  if (!characters.length) {
    return null
  }

  const routeTokenSet = new Set(extractTokens(routeText))
  if (routeTokenSet.size === 0 && !normalizedText) {
    return null
  }

  const candidates: CandidateMatch[] = []

  for (const character of characters) {
    if (!character.original?.trim()) {
      continue
    }

    const textMatchTier = matchCharacterAgainstRouteText(
      character,
      routeTokenSet,
      normalizedText
    )
    if (textMatchTier === null) {
      continue
    }

    const fullOriginal = normalizeRouteLabel(character.original)
    const origParts = character.original
      .normalize('NFKC')
      .trim()
      .split(/[\s\u3000・]+/)
      .map(normalizeRouteLabel)
      .filter((part) => part.length > 0)
    const givenOriginal =
      origParts.length >= 2 ? origParts[origParts.length - 1] : null

    const roleTier = isMainOrPrimary(character.role) ? 0 : 1

    for (let i = 0; i < normalizedRoutes.length; i += 1) {
      const origMatchTier = matchOriginalAgainstRoute(
        fullOriginal,
        givenOriginal,
        normalizedRoutes[i]
      )
      if (origMatchTier !== null) {
        candidates.push({
          routeIndex: i,
          textMatchTier,
          roleTier,
          origMatchTier
        })
      }
    }
  }

  if (candidates.length === 0) {
    return null
  }

  let best = candidates[0]
  for (let i = 1; i < candidates.length; i += 1) {
    if (compareRank(candidates[i], best) < 0) {
      best = candidates[i]
    }
  }

  const winningRoutes = new Set<number>()
  for (const candidate of candidates) {
    if (compareRank(candidate, best) === 0) {
      winningRoutes.add(candidate.routeIndex)
    }
  }

  if (winningRoutes.size !== 1) {
    return null
  }

  return winningRoutes.values().next().value ?? null
}
