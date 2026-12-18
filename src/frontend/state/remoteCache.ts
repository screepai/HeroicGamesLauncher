/**
 * A small renderer-side cache for IPC reads that several screens repeat (the
 * whole VNDB match table, the reading-log sessions, the app settings). One
 * request serves every caller until the entry expires or a change event
 * invalidates it. Callers must treat the shared result as read-only.
 */
export interface RemoteCache<T> {
  get: () => Promise<T>
  /** Replace the cached value, e.g. with the payload of a change event. */
  set: (value: T) => void
  invalidate: () => void
}

export interface RemoteCacheOptions<T> {
  fetch: () => Promise<T>
  /** How long a result is reused, in milliseconds. */
  ttlMs: number
  /**
   * Subscribe to the backend's change events. Called once, on first use;
   * `set` and `invalidate` are the actions a handler can take.
   */
  subscribe?: (actions: {
    set: (value: T) => void
    invalidate: () => void
  }) => void
  now?: () => number
}

export function createRemoteCache<T>({
  fetch,
  ttlMs,
  subscribe,
  now = Date.now
}: RemoteCacheOptions<T>): RemoteCache<T> {
  let entry: { promise: Promise<T>; at: number } | undefined
  let subscribed = false

  const set = (value: T) => {
    entry = { promise: Promise.resolve(value), at: now() }
  }
  const invalidate = () => {
    entry = undefined
  }

  return {
    get() {
      if (!subscribed) {
        subscribed = true
        subscribe?.({ set, invalidate })
      }
      if (entry && now() - entry.at < ttlMs) return entry.promise
      const promise = fetch()
      const created = { promise, at: now() }
      entry = created
      // A failed read must not be served again.
      promise.catch(() => {
        if (entry === created) entry = undefined
      })
      return promise
    },
    set,
    invalidate
  }
}
