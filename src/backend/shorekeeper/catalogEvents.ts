import { backendEvents } from 'backend/backend_events'
import {
  getShorekeeperConfig,
  hasStoredShorekeeperToken,
  shorekeeperFetch
} from './client'
import { refreshLiveCatalog } from './sync'

// The server sends a catalog event on connection and after mutations. Treat
// it as an invalidation, so a dropped connection cannot lose a delta.
async function subscribe(lifetime: AbortSignal) {
  const idle = new AbortController()
  const signal = AbortSignal.any([lifetime, idle.signal])
  // Missing three server heartbeats usually means a sleeping or lost link.
  const watchdog = setTimeout(() => idle.abort(), 65000)
  try {
    await readEvents(signal, () => watchdog.refresh())
  } finally {
    clearTimeout(watchdog)
  }
}

async function readEvents(signal: AbortSignal, onData: () => void) {
  const response = await shorekeeperFetch('/api/catalog/events', {
    headers: { Accept: 'text/event-stream' },
    signal
  })
  if (
    !response.ok ||
    !response.body ||
    !response.headers.get('content-type')?.startsWith('text/event-stream')
  ) {
    await response.body?.cancel()
    throw new Error(`Catalog stream unavailable (${response.status})`)
  }
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read()
      if (done) return
      onData()
      buffer += decoder.decode(value, { stream: true })
      const messages = buffer.split(/\r?\n\r?\n/)
      buffer = messages.pop()!
      if (messages.some((message) => /^event: *catalog\r?$/m.test(message))) {
        backendEvents.emit('shorekeeperCatalogChanged')
        await refreshLiveCatalog(
          AbortSignal.any([signal, AbortSignal.timeout(30000)])
        )
      }
    }
  } finally {
    await reader.cancel()
  }
}

export function watchShorekeeperCatalog(lifetime: AbortSignal) {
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
      await subscribe(signal)
    } catch {
      // Keep the last good library during outages. Only reconnect on failure.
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
        'shorekeeperSmbMountPath',
        'shorekeeperLocalCacheDir',
        'enableLocalLibraryWatcher',
        'detectLocalLibraryArchives',
        'localLibrarySyncPath'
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
