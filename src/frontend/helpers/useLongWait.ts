import { useEffect, useState } from 'react'

/** After this long a pending request offers a retry instead of waiting silently. */
export const LONG_WAIT_MS = 8000

/**
 * True once `waiting` has been true for `delayMs` without interruption.
 * Resets as soon as `waiting` turns false. `resetKey` restarts the clock
 * (e.g. when the user retries).
 */
export function useLongWait(
  waiting: boolean,
  resetKey: unknown = 0,
  delayMs: number = LONG_WAIT_MS
): boolean {
  const [slow, setSlow] = useState(false)

  useEffect(() => {
    setSlow(false)
    if (!waiting) return
    const timer = window.setTimeout(() => setSlow(true), delayMs)
    return () => window.clearTimeout(timer)
  }, [waiting, resetKey, delayMs])

  return slow
}
