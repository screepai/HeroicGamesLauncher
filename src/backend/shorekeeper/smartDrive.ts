import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { logInfo, LogPrefix, logWarning } from 'backend/logger'
import type { GameInfo } from 'common/types'
import { isPathInsideOrEqual } from './localCopyGuard'
import {
  control,
  finishHoldingSaves,
  holdsSaves,
  locateNasGame,
  startedOffline,
  startHoldingSaves,
  type VfsStats
} from './smartDriveSaves'

export {
  getSaveConflict,
  isNasGameRunning,
  settleSmartDrive
} from './smartDriveSaves'

// The smart drive is an rclone mount of the same folder as the SMB share. It
// answers file lookups from memory and keeps what a game reads on this device,
// so a VN does not wait a network round trip for each of its files.
const WARM_UP_WAIT_MS = 10_000

// Install folder on the smart drive, for games launched from it.
const activeFolders = new Map<string, { mount: string; drive: string }>()

/** Call when a game has closed. See finishHoldingSaves for `mayStillRun`. */
export function closeSmartDriveGame(appName: string, mayStillRun = false) {
  activeFolders.delete(appName)
  finishHoldingSaves(appName, mayStillRun)
}

// Runs in its own process: Node reads only four files at a time by default,
// and Heroic needs those slots itself.
const WARM_UP_SCRIPT = `
const fs = require('node:fs/promises'), path = require('node:path')
;(async () => {
  const root = process.argv[1], files = []
  for (const entry of await fs.readdir(root, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath ?? entry.path, entry.name)
    const { size } = await fs.stat(file)
    if (size < 8e6) files.push({ file, size })
  }
  files.sort((a, b) => a.size - b.size)
  let budget = 4e8
  const next = files.values()
  await Promise.all(Array.from({ length: 32 }, async () => {
    for (const { file, size } of next) {
      if ((budget -= size) < 0) return
      await fs.readFile(file).catch(() => {})
    }
  }))
})()`

// Fetches a game's small files together. A slow connection only delays the
// launch briefly; the rest keeps loading behind the game.
function warmUp(folder: string) {
  return new Promise<void>((resolve) => {
    const child = spawn(process.execPath, ['-e', WARM_UP_SCRIPT, folder], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        UV_THREADPOOL_SIZE: '32'
      },
      stdio: 'ignore',
      windowsHide: true,
      timeout: 120_000
    })
    child.once('error', () => resolve())
    child.once('exit', () => resolve())
    setTimeout(resolve, WARM_UP_WAIT_MS).unref()
  })
}

// In this mode (2 in rclone's numbering) the drive keeps writes but not reads,
// so fetching files early would only delay the launch.
function keepsReads(stats: VfsStats | undefined) {
  const mode = stats?.opt?.CacheMode
  return mode !== 2 && mode !== 'writes'
}

/**
 * Readies the smart drive for a game this PC has claimed. `share` means the
 * game launches from the SMB share as usual.
 */
export async function prepareSmartDrive(
  gameInfo: GameInfo
): Promise<'smart' | 'share'> {
  const { app_name, title } = gameInfo
  activeFolders.delete(app_name)
  const place = locateNasGame(gameInfo)
  if (!place) return 'share'
  const { mount, drive, inShare, folder } = place

  const fallback = (reason: string) => {
    logWarning(
      `Smart NAS drive is not used for ${title}: ${reason}`,
      LogPrefix.Backend
    )
    return 'share' as const
  }

  const startedAt = Date.now()
  const stats = await control<VfsStats>('vfs/stats', {}, 5000)
  if (!stats) return fallback('it does not answer')
  // An older setup would upload saves before Heroic can compare them.
  if (!holdsSaves(stats)) return fallback('it does not hold saves back')

  const offline = startedOffline(app_name)
  // Other devices may have changed the game since the drive last looked.
  const refresh = async (body: object) =>
    control<{ result?: Record<string, string> }>('vfs/refresh', body, 30_000)
  const game = { dir: folder, recursive: 'true' }
  const refreshed = offline ? undefined : await refresh(game)
  // A game added since the library itself was last listed is still unknown.
  if (refreshed && refreshed.result?.[folder] !== 'OK' && (await refresh({})))
    await refresh(game)
  if (!(await startHoldingSaves(app_name, drive)))
    return fallback('its files could not be listed')
  try {
    await access(join(drive, inShare))
  } catch {
    return fallback('the game is not on it')
  }

  activeFolders.set(app_name, { mount, drive })
  if (keepsReads(stats) && !offline) await warmUp(join(drive, folder))
  logInfo(
    `Smart NAS drive ready for ${title} in ${Date.now() - startedAt} ms`,
    LogPrefix.Backend
  )
  return 'smart'
}

/** Maps a path on the share to the smart drive if the game launches from it. */
export function toSmartDrivePath(appName: string, path: string): string {
  const active = activeFolders.get(appName)
  if (!active || !isPathInsideOrEqual(active.mount, path)) return path
  return join(active.drive, relative(active.mount, path))
}
