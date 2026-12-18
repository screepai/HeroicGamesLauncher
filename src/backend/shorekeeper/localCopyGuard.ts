import { realpath as realpathCallback } from 'node:fs'
import { realpath, statfs } from 'node:fs/promises'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type { GameInfo } from 'common/types'
import { isWindows } from 'backend/constants/environment'
import { libraryStore as sideloadLibraryStore } from 'backend/storeManagers/sideload/electronStores'
import { getUnsafeGameFolderReason } from 'backend/storeManagers/sideload/safeFolders'

// Linux statfs f_type magic constants for network filesystems
const LINUX_NETWORK_FS_TYPES = new Set<number>([
  0xff534d42, // CIFS
  0xfe534d42, // SMB2
  0x517b, // SMB
  0x6969 // NFS
])

const LINUX_GVFS_PATH_PATTERN = /^\/run\/user\/[^/]+\/gvfs(?:\/|$)/

const realpathNative = promisify(realpathCallback.native)

function normalizeForContainment(pathValue: string): string {
  const resolved = resolve(pathValue)
  return isWindows ? resolved.toLowerCase() : resolved
}

/**
 * True when `targetDir` is equal to or nested inside `parentDir`.
 * Handles names like `..foo` without misreading them as parent traversal.
 */
export function isPathInsideOrEqual(
  parentDir: string,
  targetDir: string
): boolean {
  const trimmedParent = parentDir.trim()
  const trimmedTarget = targetDir.trim()
  if (!trimmedParent || !trimmedTarget) {
    return false
  }
  const rel = relative(
    normalizeForContainment(trimmedParent),
    normalizeForContainment(trimmedTarget)
  )
  return (
    rel === '' ||
    (rel !== '..' &&
      !rel.startsWith(`..${sep}`) &&
      !rel.startsWith('../') &&
      !rel.startsWith('..\\') &&
      !isAbsolute(rel))
  )
}

function resolveGameInstallFolder(game: GameInfo): string {
  const installPath = game.install?.install_path?.trim()
  if (installPath && isAbsolute(installPath)) {
    return installPath
  }
  const folderName = game.folder_name?.trim()
  if (folderName && isAbsolute(folderName)) {
    return folderName
  }
  const executable = game.install?.executable?.trim()
  if (executable && isAbsolute(executable)) {
    return dirname(executable)
  }
  return installPath || folderName || ''
}

export async function isNetworkFilesystem(realPath: string): Promise<boolean> {
  if (isWindows || process.platform === 'win32') {
    const nativePath = await realpathNative(realPath)
    return nativePath.startsWith('\\\\')
  }
  if (process.platform === 'linux') {
    if (LINUX_GVFS_PATH_PATTERN.test(realPath)) {
      return true
    }
    const stats = await statfs(realPath)
    const fsType = Number(stats.type) >>> 0
    return LINUX_NETWORK_FS_TYPES.has(fsType)
  }
  return false
}

// Exported hook object so tests can mock only network-filesystem detection via jest.spyOn.
export const networkFilesystemDetector = {
  isNetworkFilesystem
}

export interface LocalDeleteBlockerOptions {
  appName: string
  smbMountPath?: string
  checkNetworkFs?: boolean
}

/**
 * Returns a human-readable refusal reason if `folder` must NOT be deleted,
 * or `undefined` when every safety check passes.
 */
export async function getLocalDeleteBlocker(
  folder: string,
  options: LocalDeleteBlockerOptions
): Promise<string | undefined> {
  const trimmedFolder = folder.trim()

  // (a) Built-in unsafe/protected folder check
  const unsafeReason = getUnsafeGameFolderReason(trimmedFolder)
  if (unsafeReason) {
    return unsafeReason
  }

  const smbMountPath = options.smbMountPath?.trim() ?? ''

  // (b) Plain configured-path comparison (also protects when mount is unreachable)
  if (smbMountPath && isPathInsideOrEqual(smbMountPath, trimmedFolder)) {
    return 'Refusing to delete files inside the Shorekeeper NAS share mount'
  }

  // Resolve realpath of target folder; refuse if verification cannot complete
  let realFolder: string
  try {
    realFolder = await realpath(trimmedFolder)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return `Cannot verify local folder path "${trimmedFolder}": ${message}`
  }

  // (a) Re-check unsafe/protected folder against resolved realpath (catches symlinks into ~)
  const realUnsafeReason = getUnsafeGameFolderReason(realFolder)
  if (realUnsafeReason) {
    return realUnsafeReason
  }

  // (b) Realpath comparison against configured smbMountPath and its realpath
  if (smbMountPath) {
    if (isPathInsideOrEqual(smbMountPath, realFolder)) {
      return 'Refusing to delete files inside the Shorekeeper NAS share mount'
    }
    try {
      const realSmbMount = await realpath(smbMountPath)
      if (isPathInsideOrEqual(realSmbMount, realFolder)) {
        return 'Refusing to delete files inside the Shorekeeper NAS share mount'
      }
    } catch {
      // Mount may be unreachable; plain path check already ran above and rule (c) checks FS type.
    }
  }

  // (c) Network filesystem check (enabled by default)
  if (options.checkNetworkFs ?? true) {
    try {
      if (await networkFilesystemDetector.isNetworkFilesystem(realFolder)) {
        return 'Refusing to delete files on a network filesystem'
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return `Cannot verify whether folder is on a network filesystem: ${message}`
    }
  }

  // (d) Shared or nested install folder with another installed sideload game
  const games = sideloadLibraryStore.get('games', [])
  for (const other of games) {
    if (other.app_name === options.appName || !other.is_installed) {
      continue
    }
    const otherDir = resolveGameInstallFolder(other)
    if (!otherDir) {
      continue
    }
    const otherLabel =
      other.overrides?.title?.trim() || other.title || other.app_name
    if (
      isPathInsideOrEqual(trimmedFolder, otherDir) ||
      isPathInsideOrEqual(otherDir, trimmedFolder) ||
      isPathInsideOrEqual(realFolder, otherDir) ||
      isPathInsideOrEqual(otherDir, realFolder)
    ) {
      return `Folder is shared with another installed game ("${otherLabel}")`
    }
    try {
      const otherReal = await realpath(otherDir)
      if (
        isPathInsideOrEqual(realFolder, otherReal) ||
        isPathInsideOrEqual(otherReal, realFolder)
      ) {
        return `Folder is shared with another installed game ("${otherLabel}")`
      }
    } catch {
      // Unreachable/missing folder for another game; plain path check already ran above.
    }
  }

  return undefined
}
