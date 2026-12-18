export function addPassword(list: readonly string[], value: string): string[] {
  const password = value.trim()
  if (!password || list.includes(password)) {
    return [...list]
  }
  return [...list, password]
}

export function removePassword(
  list: readonly string[],
  index: number
): string[] {
  return list.filter((_, position) => position !== index)
}

/** Moves an entry one place up (-1) or down (1); out of range is a no-op. */
export function movePassword(
  list: readonly string[],
  index: number,
  direction: -1 | 1
): string[] {
  const target = index + direction
  if (
    index < 0 ||
    index >= list.length ||
    target < 0 ||
    target >= list.length
  ) {
    return [...list]
  }
  const next = [...list]
  ;[next[index], next[target]] = [next[target], next[index]]
  return next
}
