import { spawn } from 'node:child_process'
import { access } from 'node:fs/promises'
import { dirname, join, relative, sep } from 'node:path'
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  writeSync
} from 'graceful-fs'
import { userDataPath } from 'backend/constants/paths'
import { logInfo, LogPrefix, logWarning } from 'backend/logger'
import type { GameInfo } from 'common/types'
import { getShorekeeperConfig } from './client'
import { isPathInsideOrEqual } from './localCopyGuard'

// The smart drive is an rclone mount of the same folder as the SMB share. It
// answers file lookups from memory and keeps what a game reads on this device,
// so a VN does not wait a network round trip for each of its files.
const CONTROL_URL = 'http://127.0.0.1:5572'
const WARM_UP_WAIT_MS = 10_000

type VfsStats = {
  opt?: { CacheMode?: number | string }
  diskCache?: { uploadsInProgress?: number; uploadsQueued?: number }
}

// Install folder on the smart drive, for games launched from it.
const activeFolders = new Map<string, { mount: string; drive: string }>()

// rclone only refreshes folders for callers that log in. Written as
// "user:password" when the drive is set up on this device.
function controlLogin(): Record<string, string> {
  try {
    const file = join(userDataPath, 'smart-drive-login')
    const login = readFileSync(file, 'utf-8').trim()
    return { Authorization: `Basic ${btoa(login)}` }
  } catch {
    return {}
  }
}

async function control<T>(command: string, body: object, timeoutMs: number) {
  try {
    const response = await fetch(`${CONTROL_URL}/${command}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...controlLogin() },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (response.ok) return (await response.json()) as T
    logWarning(
      `Smart NAS drive refused ${command} (${response.status})`,
      LogPrefix.Backend
    )
    return undefined
  } catch {
    return undefined
  }
}

// Games whose saves may still be waiting in the drive's cache. Kept on disk:
// the drive can stop, or the device sleep, before they reach the NAS.
// With `all` set, every game may have saves waiting except the listed ones.
type PendingSaves = { all: boolean; games: string[] }

const pendingFile = () => join(userDataPath, 'smart-drive-pending.json')

function readPending(): PendingSaves {
  try {
    const parsed = JSON.parse(
      readFileSync(pendingFile(), 'utf-8')
    ) as PendingSaves
    if (
      typeof parsed.all === 'boolean' &&
      Array.isArray(parsed.games) &&
      parsed.games.every((name) => typeof name === 'string')
    )
      return parsed
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { all: false, games: [] }
  }
  // Nothing is known, so each game waits until its own saves are confirmed.
  logWarning(
    `${pendingFile()} is damaged, checking every game's saves again`,
    LogPrefix.Backend
  )
  return { all: true, games: [] }
}

// The user's choice to give up on a game's saves, if it could not be recorded.
const givenUp = new Set<string>()

function isPending(appName: string) {
  if (givenUp.has(appName)) return false
  const { all, games } = readPending()
  return games.includes(appName) !== all
}

/** Returns false if the mark could not be saved; the old one then stands. */
function setPending(appName: string, waiting: boolean): boolean {
  const { all, games } = readPending()
  if ((games.includes(appName) !== all) === waiting) return true
  const others = games.filter((name) => name !== appName)
  const next = { all, games: waiting === all ? others : [...others, appName] }
  const temporary = `${pendingFile()}.tmp`
  try {
    const file = openSync(temporary, 'w')
    try {
      writeSync(file, JSON.stringify(next))
      fsyncSync(file)
    } finally {
      closeSync(file)
    }
    renameSync(temporary, pendingFile())
    return true
  } catch (error) {
    logWarning(
      ['Could not update the smart NAS drive record:', error],
      LogPrefix.Backend
    )
    return false
  }
}

/**
 * Waits until the saves a game wrote through the smart drive are on the NAS.
 * Resolves false when that cannot be confirmed: the share may then hold older
 * saves than the drive, so this game's saves must not be synced or replaced.
 */
export async function settleSmartDrive(
  appName: string,
  timeoutMs: number
): Promise<boolean> {
  if (!isPending(appName)) return true
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const stats = await control<VfsStats>('vfs/stats', {}, 5000)
    // Only two reported zeros count, a missing number proves nothing.
    if (
      stats?.diskCache?.uploadsInProgress === 0 &&
      stats.diskCache.uploadsQueued === 0
    ) {
      // A running game stays marked, it can write again.
      if (!activeFolders.has(appName)) setPending(appName, false)
      return true
    }
    if (Date.now() >= deadline) return false
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

/** Call when a game has closed, so its mark clears once its saves arrive. */
export function closeSmartDriveGame(appName: string) {
  activeFolders.delete(appName)
}

/** Gives up on saves still in the drive. Only for when the user chose to. */
export function forgetSmartDriveSaves(appName: string) {
  activeFolders.delete(appName)
  if (!setPending(appName, false)) givenUp.add(appName)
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
async function keepsReads() {
  const stats = await control<VfsStats>('vfs/stats', {}, 5000)
  const mode = stats?.opt?.CacheMode
  return mode !== 2 && mode !== 'writes'
}

/**
 * Readies the smart drive for a game played from the NAS. `share` means the
 * game launches from the SMB share as usual, `blocked` that its latest saves
 * may still be in the unreachable drive and the share would show older ones.
 */
export async function prepareSmartDrive(
  gameInfo: GameInfo
): Promise<'smart' | 'share' | 'blocked'> {
  const { app_name, install, shorekeeper } = gameInfo
  activeFolders.delete(app_name)
  const { smbMountPath: mount, smartDrivePath: root } = getShorekeeperConfig()
  const executable = install.executable
  if (!shorekeeper) return 'share'
  if (
    !root ||
    shorekeeper.mode !== 'nas-direct' ||
    !mount ||
    !executable ||
    !isPathInsideOrEqual(mount, executable)
  )
    // Not played from the drive now, but its last session may have been.
    return (await settleSmartDrive(app_name, 0)) ? 'share' : 'blocked'

  const fallback = () => {
    logWarning(
      `Smart NAS drive is not available for ${gameInfo.title}`,
      LogPrefix.Backend
    )
    return isPending(app_name) ? 'blocked' : 'share'
  }

  const startedAt = Date.now()
  const inShare = relative(mount, executable)
  const folder = inShare.split(sep)[0]
  // Other devices may have changed the game since the drive last looked.
  const refresh = async (body: object) =>
    control<{ result?: Record<string, string> }>('vfs/refresh', body, 30_000)
  const game = { dir: folder, recursive: 'true' }
  let refreshed = await refresh(game)
  // A game added since the library itself was last listed is still unknown.
  if (refreshed && refreshed.result?.[folder] !== 'OK' && (await refresh({})))
    refreshed = await refresh(game)
  if (refreshed?.result?.[folder] !== 'OK') return fallback()
  try {
    await access(join(root, inShare))
  } catch {
    return fallback()
  }

  if (!setPending(app_name, true)) return fallback()
  givenUp.delete(app_name)
  activeFolders.set(app_name, { mount, drive: root })
  // A launcher directly in the library root has no folder of its own.
  if (dirname(inShare) !== '.' && (await keepsReads()))
    await warmUp(join(root, folder))
  logInfo(
    `Smart NAS drive ready for ${gameInfo.title} in ${Date.now() - startedAt} ms`,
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
