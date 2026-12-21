import { relative } from 'node:path'
import type { AppSettings } from 'common/types'

// Only the exact mount is mirrored by the server's catalog. Subdirectories
// and unrelated local libraries still need normal folder discovery.
export function watchesShorekeeperShare(settings: AppSettings) {
  const root = settings.localLibrarySyncPath?.trim()
  const mount = settings.shorekeeperSmbMountPath?.trim()
  return Boolean(
    settings.enableLocalLibraryWatcher &&
    root &&
    mount &&
    settings.shorekeeperEnabled &&
    settings.shorekeeperUrl?.trim() &&
    settings.shorekeeperToken &&
    relative(root, mount) === ''
  )
}

export function watcherHandlesArchives(settings: AppSettings) {
  return Boolean(
    settings.detectLocalLibraryArchives && watchesShorekeeperShare(settings)
  )
}
