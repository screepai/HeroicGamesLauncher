export function getStoredStringArray(key: string): string[] {
  const value = window.localStorage.getItem(key)
  if (!value) {
    return []
  }

  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) &&
      parsed.every((item) => typeof item === 'string')
      ? parsed
      : []
  } catch {
    return []
  }
}
