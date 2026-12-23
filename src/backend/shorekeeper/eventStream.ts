import { backendEvents } from 'backend/backend_events'
import {
  getShorekeeperConfig,
  hasStoredShorekeeperToken,
  shorekeeperFetch
} from './client'

interface EventStreamOptions {
  /** Server path of the event stream. */
  path: string
  /**
   * Receives the names of the events in each chunk. The next chunk is read
   * after it settles, and a rejection drops the connection and reconnects.
   */
  onEvents: (names: Set<string>, signal: AbortSignal) => Promise<void> | void
  lifetime: AbortSignal
  /** App settings, besides the connection itself, that need a fresh start. */
  restartOn?: string[]
}

async function subscribe(
  { path, onEvents }: EventStreamOptions,
  lifetime: AbortSignal
) {
  const idle = new AbortController()
  const signal = AbortSignal.any([lifetime, idle.signal])
  // Missing several server heartbeats usually means a sleeping or lost link.
  const watchdog = setTimeout(() => idle.abort(), 65000)
  try {
    const response = await shorekeeperFetch(path, {
      headers: { Accept: 'text/event-stream' },
      signal
    })
    if (
      !response.ok ||
      !response.body ||
      !response.headers.get('content-type')?.startsWith('text/event-stream')
    ) {
      await response.body?.cancel()
      throw new Error(`Event stream unavailable (${response.status})`)
    }
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    try {
      while (!signal.aborted) {
        const { done, value } = await reader.read()
        if (done) return
        watchdog.refresh()
        buffer += decoder.decode(value, { stream: true })
        const messages = buffer.split(/\r?\n\r?\n/)
        buffer = messages.pop()!
        const names = new Set<string>()
        for (const message of messages) {
          const name = /^event: *(\S+)\r?$/m.exec(message)?.[1]
          if (name) names.add(name)
        }
        if (names.size) await onEvents(names, signal)
      }
    } finally {
      await reader.cancel()
    }
  } finally {
    clearTimeout(watchdog)
  }
}

/**
 * Keeps a Shorekeeper event stream open until `lifetime` ends, reconnecting
 * after outages. Servers send an event on connection, so treat events as
 * invalidations: a dropped connection then cannot lose a change.
 */
export function watchEventStream(options: EventStreamOptions) {
  const { lifetime, restartOn = [] } = options
  if (lifetime.aborted) return
  let connection: AbortController | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let delay = 1000

  async function connect() {
    const cfg = getShorekeeperConfig()
    if (
      lifetime.aborted ||
      !cfg.enabled ||
      !cfg.url ||
      !hasStoredShorekeeperToken()
    )
      return
    connection = new AbortController()
    const { signal } = connection
    const started = Date.now()
    try {
      await subscribe(options, signal)
    } catch {
      // Keep the last good data during outages. Only reconnect on failure.
    }
    if (signal.aborted) return
    if (Date.now() - started > 30000) delay = 1000
    timer = setTimeout(connect, delay)
    delay = Math.min(delay * 2, 60000)
  }

  function onSetting({ key }: { key: string }) {
    if (
      ![
        'shorekeeperEnabled',
        'shorekeeperUrl',
        'shorekeeperToken',
        ...restartOn
      ].includes(key)
    )
      return
    connection?.abort()
    clearTimeout(timer)
    delay = 1000
    timer = setTimeout(connect, 200)
  }

  backendEvents.on('settingChanged', onSetting)
  lifetime.addEventListener(
    'abort',
    () => {
      backendEvents.off('settingChanged', onSetting)
      clearTimeout(timer)
      connection?.abort()
    },
    { once: true }
  )
  void connect()
}
