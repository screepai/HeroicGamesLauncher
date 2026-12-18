// Bounds hung requests (the old default was 30 s) without cutting off slow
// but working ones; the UI already offers "taking longer… Retry" at 8 s.
export const DEFAULT_NETWORK_TIMEOUT_MS = 15_000

/**
 * Races an async operation against an AbortSignal.timeout(timeoutMs) deadline.
 */
export function withRequestTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number = DEFAULT_NETWORK_TIMEOUT_MS
): Promise<T> {
  const signal = AbortSignal.timeout(timeoutMs)
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(
        signal.reason instanceof Error
          ? signal.reason
          : new DOMException('Request timed out', 'TimeoutError')
      )
    }

    if (signal.aborted) {
      onAbort()
      return
    }

    signal.addEventListener('abort', onAbort, { once: true })
    task(signal).then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    )
  })
}

export function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  const name = (error as { name?: unknown }).name
  const code = (error as { code?: unknown }).code
  return (
    name === 'TimeoutError' ||
    name === 'AbortError' ||
    code === 'ECONNABORTED' ||
    code === 'ETIMEDOUT'
  )
}

/**
 * Shares one in-flight promise across concurrent callers with the same key.
 */
export class InFlightDeduper<T> {
  private readonly inflight = new Map<string, Promise<T>>()

  public run(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inflight.get(key)
    if (existing) {
      return existing
    }
    const promise = fn().finally(() => {
      if (this.inflight.get(key) === promise) {
        this.inflight.delete(key)
      }
    })
    this.inflight.set(key, promise)
    return promise
  }

  public has(key: string): boolean {
    return this.inflight.has(key)
  }

  public clear(): void {
    this.inflight.clear()
  }
}
