/**
 * Memoised Intl formatters. Building one costs far more than calling it, and
 * list/file/status views used to build several per row on every render.
 * Keyed by locale plus options, so equal requests share an instance.
 */

const numberFormats = new Map<string, Intl.NumberFormat>()
const relativeTimeFormats = new Map<string, Intl.RelativeTimeFormat>()
const dateTimeFormats = new Map<string, Intl.DateTimeFormat>()
const displayNames = new Map<string, Intl.DisplayNames | null>()

const cacheKey = (locale: string | undefined, options: unknown): string =>
  `${locale ?? ''}|${options ? JSON.stringify(options) : ''}`

function memo<T>(
  cache: Map<string, T>,
  key: string,
  create: () => T,
  limit = 64
): T {
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  const created = create()
  // Locales are few; the cap only guards against unbounded option variants.
  if (cache.size >= limit) cache.clear()
  cache.set(key, created)
  return created
}

export function getNumberFormat(
  locale?: string,
  options?: Intl.NumberFormatOptions
): Intl.NumberFormat {
  return memo(
    numberFormats,
    cacheKey(locale, options),
    () => new Intl.NumberFormat(locale, options)
  )
}

export function getRelativeTimeFormat(
  locale?: string,
  options?: Intl.RelativeTimeFormatOptions
): Intl.RelativeTimeFormat {
  return memo(
    relativeTimeFormats,
    cacheKey(locale, options),
    () => new Intl.RelativeTimeFormat(locale, options)
  )
}

export function getDateTimeFormat(
  locale?: string,
  options?: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat {
  return memo(
    dateTimeFormats,
    cacheKey(locale, options),
    () => new Intl.DateTimeFormat(locale, options)
  )
}

/** Localised language name ("ja" -> "Japanese"); the code itself on failure. */
export function getLanguageLabel(language: string, locale: string): string {
  if (language === 'unknown') {
    return 'Unknown language'
  }

  const normalizedLocale = locale.replace('_', '-')
  let names: Intl.DisplayNames | null
  if (displayNames.has(normalizedLocale)) {
    names = displayNames.get(normalizedLocale) ?? null
  } else {
    try {
      names = new Intl.DisplayNames([normalizedLocale, 'en'], {
        type: 'language'
      })
    } catch {
      names = null
    }
    displayNames.set(normalizedLocale, names)
  }
  if (!names) return language

  try {
    return names.of(language) ?? language
  } catch {
    return language
  }
}
