import { lstat, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, join, posix, relative, resolve, win32 } from 'node:path'
import { getShorekeeperConfig } from 'backend/shorekeeper/client'

const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:/
const WINDOWS_INVALID_SEGMENT_CHARS = /[<>:"|?*]/

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base'
})

export function naturalCompareNames(a: string, b: string): number {
  const primary = naturalCollator.compare(a, b)
  if (primary !== 0) return primary
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

export function normalizePathKey(
  relPath: string,
  caseInsensitive: boolean
): string {
  return caseInsensitive ? relPath.toLowerCase() : relPath
}

export function normalizeRelPath(
  raw: string,
  options?: { allowEmpty?: boolean }
): string {
  const allowEmpty = options?.allowEmpty ?? false

  if (typeof raw !== 'string') {
    throw new Error('Path must be a string')
  }
  if (raw.includes('\0')) {
    throw new Error('Path must not contain NUL characters')
  }

  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === '.') {
    if (allowEmpty) return ''
    throw new Error('Path must not be empty')
  }

  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    WINDOWS_DRIVE_PREFIX.test(trimmed) ||
    isAbsolute(trimmed) ||
    posix.isAbsolute(trimmed) ||
    win32.isAbsolute(trimmed)
  ) {
    throw new Error(`Absolute paths and drive letters are not allowed: ${raw}`)
  }

  const normalized = trimmed.replace(/\\/g, '/')
  const rawSegments = normalized.split('/')
  const segments: string[] = []

  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') {
      continue
    }
    if (segment === '..') {
      throw new Error(
        `Parent directory traversal ("..") is not allowed: ${raw}`
      )
    }
    if (WINDOWS_DRIVE_PREFIX.test(segment) || segment.includes(':')) {
      throw new Error(`Drive letters or colons are not allowed in path: ${raw}`)
    }
    segments.push(segment)
  }

  if (segments.length === 0) {
    if (allowEmpty) return ''
    throw new Error('Path must not be empty')
  }

  return segments.join('/')
}

export function validateSingleSegment(
  name: string,
  caseInsensitive: boolean
): string {
  if (typeof name !== 'string') {
    throw new Error('Name must be a string')
  }
  if (name.includes('\0')) {
    throw new Error('Name must not contain NUL characters')
  }
  if (name.includes('/') || name.includes('\\')) {
    throw new Error(`Name must not contain path separators: ${name}`)
  }
  const trimmed = name.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..') {
    throw new Error(`Invalid name: ${name}`)
  }
  if (WINDOWS_DRIVE_PREFIX.test(trimmed) || trimmed.includes(':')) {
    throw new Error(`Name must not contain drive letters or colons: ${name}`)
  }
  if (caseInsensitive && WINDOWS_INVALID_SEGMENT_CHARS.test(trimmed)) {
    throw new Error(`Name contains characters not allowed on Windows: ${name}`)
  }
  return trimmed
}

export function joinRelPath(relDir: string, name: string): string {
  return relDir ? `${relDir}/${name}` : name
}

export function dirnameRelPath(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx === -1 ? '' : relPath.slice(0, idx)
}

export function basenameRelPath(relPath: string): string {
  const idx = relPath.lastIndexOf('/')
  return idx === -1 ? relPath : relPath.slice(idx + 1)
}

export function isPathInsideOrEqual(
  parentDir: string,
  targetPath: string,
  caseInsensitive: boolean
): boolean {
  const normParent = caseInsensitive
    ? resolve(parentDir).toLowerCase()
    : resolve(parentDir)
  const normTarget = caseInsensitive
    ? resolve(targetPath).toLowerCase()
    : resolve(targetPath)
  const rel = relative(normParent, normTarget)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

export function pathsConflict(
  pathA: string,
  pathB: string,
  caseInsensitive: boolean
): boolean {
  const a = normalizePathKey(pathA, caseInsensitive)
  const b = normalizePathKey(pathB, caseInsensitive)
  if (!a || !b) return true
  if (a === b) return true
  return b.startsWith(`${a}/`) || a.startsWith(`${b}/`)
}

export async function resolveRealRoot(gameRoot: string): Promise<string> {
  if (!gameRoot || !gameRoot.trim()) {
    throw new Error('Game root path is empty')
  }
  if (gameRoot.includes('\0')) {
    throw new Error('Game root path contains NUL characters')
  }
  const realRoot = await realpath(gameRoot)
  const rootStat = await lstat(realRoot)
  if (!rootStat.isDirectory()) {
    throw new Error(`Game root is not a directory: ${gameRoot}`)
  }
  return realRoot
}

export interface ResolveSafePathOptions {
  allowEmpty?: boolean
  mustExist?: boolean
  allowMissingAncestors?: boolean
  caseInsensitive: boolean
}

export async function resolveSafePath(
  realRoot: string,
  rawRelPath: string,
  options: ResolveSafePathOptions
): Promise<{ relPath: string; absPath: string }> {
  const relPath = normalizeRelPath(rawRelPath, {
    allowEmpty: options.allowEmpty
  })

  if (relPath === '') {
    return { relPath: '', absPath: realRoot }
  }

  const segments = relPath.split('/')
  let currentAbs = realRoot

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    const nextAbs = join(currentAbs, seg)
    const isLast = i === segments.length - 1

    if (!isPathInsideOrEqual(realRoot, nextAbs, options.caseInsensitive)) {
      throw new Error(`Path escapes game root: ${rawRelPath}`)
    }

    let entryStat
    try {
      entryStat = await lstat(nextAbs)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT') {
        if (options.mustExist) {
          throw new Error(`Path does not exist: ${relPath}`)
        }
        if (isLast || options.allowMissingAncestors) {
          const remaining = segments.slice(i)
          const finalAbs = join(currentAbs, ...remaining)
          if (
            !isPathInsideOrEqual(realRoot, finalAbs, options.caseInsensitive)
          ) {
            throw new Error(`Path escapes game root: ${rawRelPath}`)
          }
          return { relPath, absPath: finalAbs }
        }
        throw new Error(
          `Parent directory does not exist: ${segments.slice(0, i + 1).join('/')}`
        )
      }
      throw error
    }

    if (entryStat.isSymbolicLink()) {
      let resolvedTarget: string
      try {
        resolvedTarget = await realpath(nextAbs)
      } catch {
        throw new Error(
          `Path traverses a broken or invalid symlink: ${segments.slice(0, i + 1).join('/')}`
        )
      }
      if (
        !isPathInsideOrEqual(realRoot, resolvedTarget, options.caseInsensitive)
      ) {
        throw new Error(
          `Path escapes game root via symlink: ${segments.slice(0, i + 1).join('/')}`
        )
      }
    }

    currentAbs = nextAbs
  }

  return { relPath, absPath: currentAbs }
}

export async function findExistingChildName(
  dirAbs: string,
  name: string,
  caseInsensitive: boolean
): Promise<string | null> {
  let entries: string[]
  try {
    entries = await readdir(dirAbs)
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw error
  }

  if (!caseInsensitive) {
    return entries.includes(name) ? name : null
  }

  const targetLower = name.toLowerCase()
  const exact = entries.find((entry) => entry === name)
  if (exact) return exact
  return entries.find((entry) => entry.toLowerCase() === targetLower) ?? null
}

function normalizeSlashPath(pathValue: string): string {
  return pathValue.trim().replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
}

/**
 * Reuses the same Shorekeeper NAS mount check logic as
 * `src/backend/shorekeeper/install.ts`, additionally checking realpath
 * so symlinks pointing into the NAS mount are also rejected.
 */
export async function isInsideShorekeeperNasMount(
  rootDir: string,
  smbMountPathOverride?: string
): Promise<boolean> {
  const smbMount = (
    smbMountPathOverride !== undefined
      ? smbMountPathOverride
      : getShorekeeperConfig().smbMountPath
  ).trim()

  if (!smbMount) {
    return false
  }

  const rootCandidates = new Set<string>([
    normalizeSlashPath(rootDir),
    normalizeSlashPath(resolve(rootDir))
  ])
  try {
    rootCandidates.add(normalizeSlashPath(await realpath(rootDir)))
  } catch {
    // Ignore if root does not exist yet; lexical checks still run.
  }

  const mountCandidates = new Set<string>([
    normalizeSlashPath(smbMount),
    normalizeSlashPath(resolve(smbMount))
  ])
  try {
    mountCandidates.add(normalizeSlashPath(await realpath(smbMount)))
  } catch {
    // Ignore if mount is offline/unmounted; lexical checks still run.
  }

  for (const candidate of rootCandidates) {
    if (!candidate) continue
    for (const mount of mountCandidates) {
      if (!mount) continue
      if (candidate === mount || candidate.startsWith(`${mount}/`)) {
        return true
      }
    }
  }

  return false
}
