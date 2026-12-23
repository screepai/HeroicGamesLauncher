import { backendEvents } from 'backend/backend_events'
import { sendFrontendMessage } from 'backend/ipc'
import { watchEventStream } from './eventStream'
import { refreshLiveCatalog } from './sync'

/** Applies library, metadata and backup changes made on other devices. */
export function watchShorekeeperCatalog(lifetime: AbortSignal) {
  watchEventStream({
    path: '/api/catalog/events',
    lifetime,
    restartOn: [
      'shorekeeperSmbMountPath',
      'shorekeeperLocalCacheDir',
      'enableLocalLibraryWatcher',
      'detectLocalLibraryArchives',
      'localLibrarySyncPath'
    ],
    onEvents: async (names, signal) => {
      if (names.has('backups')) sendFrontendMessage('shorekeeperBackupsChanged')
      if (!names.has('catalog')) return
      backendEvents.emit('shorekeeperCatalogChanged')
      const changed = await refreshLiveCatalog(
        AbortSignal.any([signal, AbortSignal.timeout(30000)])
      )
      if (changed) sendFrontendMessage('shorekeeperCatalogChanged')
    }
  })
}
