import { existsSync } from 'graceful-fs'
import type Store from 'electron-store'

const DISALLOWED_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function getDotPathSegments(path: string): string[] {
  const rawParts = path.split('.')
  const segments: string[] = []

  for (let i = 0; i < rawParts.length; i += 1) {
    let segment = rawParts[i]
    while (segment.endsWith('\\') && rawParts[i + 1] !== undefined) {
      segment = segment.slice(0, -1) + '.' + rawParts[++i]
    }
    if (DISALLOWED_KEYS.has(segment)) {
      return []
    }
    segments.push(segment)
  }

  return segments
}

export function deleteDotPath(
  root: Record<string, unknown>,
  path: string
): boolean {
  const segments = getDotPathSegments(path)
  if (segments.length === 0) {
    return false
  }

  let cursor: Record<string, unknown> = root
  for (let i = 0; i < segments.length - 1; i += 1) {
    const next = cursor[segments[i]]
    if (!isPlainRecord(next)) {
      return false
    }
    cursor = next
  }

  const leaf = segments[segments.length - 1]
  if (!(leaf in cursor)) {
    return false
  }
  delete cursor[leaf]
  return true
}

/**
 * Writes value and timestamp in a single electron-store transaction (1 atomic
 * write + fsync instead of 2) while preserving the exact on-disk JSON schema.
 */
export function setStoreEntry<ValueType>(
  store: Store,
  key: string,
  value: ValueType,
  timestamp: string
): void {
  store.set({
    [key]: value,
    [`__timestamp.${key}`]: timestamp
  })
}

/**
 * Removes value and timestamp in a single write, skipping disk I/O completely
 * when neither key exists.
 */
export function deleteStoreEntry(store: Store, key: string): void {
  if (!existsSync(store.path)) {
    return
  }
  const data = store.store
  const removedValue = deleteDotPath(data, key)
  const removedTimestamp = deleteDotPath(data, `__timestamp.${key}`)
  if (removedValue || removedTimestamp) {
    store.store = data
  }
}

/**
 * Clears the backing electron-store only when the file exists and has keys,
 * avoiding pointless fsyncs on empty stores during startup clearCache().
 */
export function clearStoreIfNonEmpty(store: Store): void {
  if (!existsSync(store.path)) {
    return
  }
  if (store.size === 0) {
    return
  }
  store.clear()
}
