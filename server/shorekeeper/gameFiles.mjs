import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream, existsSync } from 'node:fs'
import {
  copyFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  utimes,
  writeFile
} from 'node:fs/promises'
import path from 'node:path'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

export const MAX_LIST_ENTRIES = 5000
export const DEFAULT_MAX_HISTORY_OPS = 50
export const MAX_STAGED_FILE_BYTES = 4 * 1024 * 1024 * 1024 // 4 GiB
export const DEFAULT_STALE_STAGING_MAX_AGE_MS = 24 * 60 * 60 * 1000 // 24 hours

const MAX_JSON_BODY_BYTES = 16 * 1024 * 1024
const MTIME_TOLERANCE_MS = 0.5
const MAX_DIR_SNAPSHOT_ENTRIES = 10_000
const YIELD_EVERY = 64
const OP_ID_PATTERN = /^[A-Za-z0-9-]{8,64}$/
const SHA256_HEX_PATTERN = /^[a-f0-9]{64}$/i
const WINDOWS_DRIVE_PREFIX = /^[a-zA-Z]:/
const WINDOWS_INVALID_SEGMENT_CHARS = /[<>:"|?*]/

const naturalCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base'
})

function naturalCompareNames(a, b) {
  const primary = naturalCollator.compare(a, b)
  if (primary !== 0) return primary
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

function yieldToEventLoop() {
  return new Promise((done) => setImmediate(done))
}

function httpError(statusCode, message) {
  const err = new Error(message)
  err.statusCode = statusCode
  return err
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  })
  res.end(body)
}

function normalizePathKey(relPath, caseInsensitive = true) {
  return caseInsensitive ? relPath.toLowerCase() : relPath
}

function joinRelPath(relDir, name) {
  return relDir ? `${relDir}/${name}` : name
}

function dirnameRelPath(relPath) {
  const idx = relPath.lastIndexOf('/')
  return idx === -1 ? '' : relPath.slice(0, idx)
}

function basenameRelPath(relPath) {
  const idx = relPath.lastIndexOf('/')
  return idx === -1 ? relPath : relPath.slice(idx + 1)
}

function sanitizeStorageSegment(value) {
  const cleaned = String(value ?? '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/\.{2,}/g, '_')
  return cleaned || 'unknown'
}

function isPathInsideOrEqual(parentDir, targetPath) {
  const normParent = path.resolve(parentDir)
  const normTarget = path.resolve(targetPath)
  const rel = path.relative(normParent, normTarget)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function safeResolveUnder(rootDir, relativePath) {
  const resolvedRoot = path.resolve(rootDir)
  const normalized = String(relativePath ?? '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
  const resolved = path.resolve(resolvedRoot, normalized)
  if (
    resolved !== resolvedRoot &&
    !resolved.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    return null
  }
  return resolved
}

function normalizeRelPath(raw, { allowEmpty = false } = {}) {
  if (typeof raw !== 'string') {
    throw httpError(400, 'Path must be a string')
  }
  if (raw.includes('\0')) {
    throw httpError(400, 'Path must not contain NUL characters')
  }

  const trimmed = raw.trim()
  if (trimmed === '' || trimmed === '.') {
    if (allowEmpty) return ''
    throw httpError(400, 'Path must not be empty')
  }

  if (
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    WINDOWS_DRIVE_PREFIX.test(trimmed) ||
    path.isAbsolute(trimmed) ||
    path.posix.isAbsolute(trimmed) ||
    path.win32.isAbsolute(trimmed)
  ) {
    throw httpError(
      400,
      `Absolute paths and drive letters are not allowed: ${raw}`
    )
  }

  const normalized = trimmed.replace(/\\/g, '/')
  const rawSegments = normalized.split('/')
  const segments = []

  for (const segment of rawSegments) {
    if (segment === '' || segment === '.') {
      continue
    }
    if (segment === '..') {
      throw httpError(
        400,
        `Parent directory traversal ("..") is not allowed: ${raw}`
      )
    }
    if (WINDOWS_DRIVE_PREFIX.test(segment) || segment.includes(':')) {
      throw httpError(
        400,
        `Drive letters or colons are not allowed in path: ${raw}`
      )
    }
    segments.push(segment)
  }

  if (segments.length === 0) {
    if (allowEmpty) return ''
    throw httpError(400, 'Path must not be empty')
  }

  return segments.join('/')
}

function validateSingleSegment(name, caseInsensitive = true) {
  if (typeof name !== 'string') {
    throw httpError(400, 'Name must be a string')
  }
  if (name.includes('\0')) {
    throw httpError(400, 'Name must not contain NUL characters')
  }
  if (name.includes('/') || name.includes('\\')) {
    throw httpError(400, `Name must not contain path separators: ${name}`)
  }
  const trimmed = name.trim()
  if (!trimmed || trimmed === '.' || trimmed === '..') {
    throw httpError(400, `Invalid name: ${name}`)
  }
  if (WINDOWS_DRIVE_PREFIX.test(trimmed) || trimmed.includes(':')) {
    throw httpError(
      400,
      `Name must not contain drive letters or colons: ${name}`
    )
  }
  if (caseInsensitive && WINDOWS_INVALID_SEGMENT_CHARS.test(trimmed)) {
    throw httpError(
      400,
      `Name contains characters not allowed on Windows: ${name}`
    )
  }
  return trimmed
}

function validateRelPathSegments(relPath) {
  const normalized = normalizeRelPath(relPath, { allowEmpty: false })
  const segments = normalized.split('/')
  const validated = segments.map((seg) => validateSingleSegment(seg, true))
  return validated.join('/')
}

function pathsConflict(pathA, pathB, caseInsensitive = true) {
  const a = normalizePathKey(pathA, caseInsensitive)
  const b = normalizePathKey(pathB, caseInsensitive)
  if (!a || !b) return true
  if (a === b) return true
  return b.startsWith(`${a}/`) || a.startsWith(`${b}/`)
}

async function lstatOrNull(targetPath) {
  try {
    return await lstat(targetPath)
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

async function resolveSafePath(
  realRoot,
  rawRelPath,
  { allowEmpty = false, mustExist = false, allowMissingAncestors = false } = {}
) {
  const relPath = normalizeRelPath(rawRelPath, { allowEmpty })
  if (relPath === '') {
    return { relPath: '', absPath: realRoot }
  }

  const segments = relPath.split('/')
  let currentAbs = realRoot

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i]
    const nextAbs = path.join(currentAbs, seg)
    const isLast = i === segments.length - 1

    if (!isPathInsideOrEqual(realRoot, nextAbs)) {
      throw httpError(400, `Path escapes game root: ${rawRelPath}`)
    }

    let entryStat
    try {
      entryStat = await lstat(nextAbs)
    } catch (error) {
      if (error?.code === 'ENOENT') {
        if (mustExist) {
          throw httpError(404, `Path does not exist: ${relPath}`)
        }
        if (isLast || allowMissingAncestors) {
          const remaining = segments.slice(i)
          const finalAbs = path.join(currentAbs, ...remaining)
          if (!isPathInsideOrEqual(realRoot, finalAbs)) {
            throw httpError(400, `Path escapes game root: ${rawRelPath}`)
          }
          return { relPath, absPath: finalAbs }
        }
        throw httpError(
          404,
          `Parent directory does not exist: ${segments.slice(0, i + 1).join('/')}`
        )
      }
      throw error
    }

    if (entryStat.isSymbolicLink()) {
      let resolvedTarget
      try {
        resolvedTarget = await realpath(nextAbs)
      } catch {
        throw httpError(
          400,
          `Path traverses a broken or invalid symlink: ${segments.slice(0, i + 1).join('/')}`
        )
      }
      if (!isPathInsideOrEqual(realRoot, resolvedTarget)) {
        throw httpError(
          400,
          `Path escapes game root via symlink: ${segments.slice(0, i + 1).join('/')}`
        )
      }
    }

    currentAbs = nextAbs
  }

  return { relPath, absPath: currentAbs }
}

async function findExistingChildName(dirAbs, name, caseInsensitive = true) {
  let entries
  try {
    entries = await readdir(dirAbs)
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return null
    throw error
  }

  if (!caseInsensitive) {
    return entries.includes(name) ? name : null
  }

  const exact = entries.find((entry) => entry === name)
  if (exact) return exact
  const targetLower = name.toLowerCase()
  return entries.find((entry) => entry.toLowerCase() === targetLower) ?? null
}

async function readJsonBody(req, maxBytes = MAX_JSON_BODY_BYTES) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      throw httpError(413, 'Request body too large')
    }
    chunks.push(buf)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  if (!text.trim()) {
    throw httpError(400, 'Empty JSON body')
  }
  try {
    return JSON.parse(text)
  } catch {
    throw httpError(400, 'Invalid JSON body')
  }
}

async function computeFileSha256(filePath) {
  const hash = createHash('sha256')
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', resolve)
    stream.on('error', reject)
  })
  return hash.digest('hex')
}

async function moveFileAcrossFs(srcPath, destPath) {
  try {
    await rename(srcPath, destPath)
  } catch (error) {
    if (error?.code === 'EXDEV') {
      await copyFile(srcPath, destPath)
      await rm(srcPath, { force: true })
      return
    }
    throw error
  }
}

function createOpId() {
  return `${Date.now()}-${randomUUID().slice(0, 8)}`
}

function toPublicOp(record) {
  return {
    id: record.id,
    kind: record.kind,
    at: record.at,
    summary: record.summary,
    undoable: !record.undone,
    undone: record.undone
  }
}

function toHistoryOp(record) {
  const base = toPublicOp(record)
  if (record.kind === 'copy-in' && record.copyIn) {
    return {
      ...base,
      destRelDir: record.copyIn.destRelDir,
      writtenFiles: [
        ...record.copyIn.createdFiles,
        ...record.copyIn.overwrittenFiles.map((entry) => entry.relPath)
      ],
      createdDirs: [...record.copyIn.createdDirs]
    }
  }
  return base
}

function formatCopyInSummary(
  sourceLabels,
  destRelDir,
  createdCount,
  overwrittenCount,
  createdDirCount
) {
  const target = destRelDir ? `"${destRelDir}"` : 'game root'
  const label =
    sourceLabels.length === 1
      ? `"${sourceLabels[0]}"`
      : `${sourceLabels.length} items`
  const details = []
  if (createdCount > 0) details.push(`${createdCount} new`)
  if (overwrittenCount > 0) details.push(`${overwrittenCount} overwritten`)
  if (createdCount === 0 && overwrittenCount === 0 && createdDirCount > 0) {
    details.push(`${createdDirCount} folder(s)`)
  }
  return details.length > 0
    ? `Copy ${label} into ${target} (${details.join(', ')})`
    : `Copy ${label} into ${target}`
}

async function capturePathSnapshots(realRoot, relPath, isDir) {
  const snapshots = []
  let truncated = false
  const rootAbs = path.join(realRoot, ...relPath.split('/'))

  if (!isDir) {
    const st = await lstat(rootAbs)
    snapshots.push({
      relPath,
      isDir: false,
      size: st.size,
      mtimeMs: st.mtimeMs
    })
    return { snapshots, truncated }
  }

  const stack = [relPath]
  let visited = 0
  while (stack.length > 0) {
    const currentRel = stack.pop()
    visited += 1
    if (visited % YIELD_EVERY === 0) {
      await yieldToEventLoop()
    }
    if (snapshots.length >= MAX_DIR_SNAPSHOT_ENTRIES) {
      truncated = true
      break
    }

    const currentAbs = path.join(realRoot, ...currentRel.split('/'))
    const st = await lstat(currentAbs)
    if (st.isSymbolicLink()) continue

    snapshots.push({
      relPath: currentRel,
      isDir: st.isDirectory(),
      size: st.isFile() ? st.size : 0,
      mtimeMs: st.mtimeMs
    })

    if (st.isDirectory()) {
      const children = await readdir(currentAbs)
      for (const child of children) {
        stack.push(joinRelPath(currentRel, child))
      }
    }
  }

  return { snapshots, truncated }
}

async function cleanupGameStaleStaging(
  gameStorageDir,
  maxAgeMs,
  excludeOpId = null
) {
  const stagingRoot = path.join(gameStorageDir, 'staging')
  let entries
  try {
    entries = await readdir(stagingRoot, { withFileTypes: true })
  } catch {
    return
  }

  const cutoff = Date.now() - maxAgeMs
  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    if (excludeOpId && entry.name === excludeOpId) continue
    const opDir = path.join(stagingRoot, entry.name)
    try {
      const st = await stat(opDir)
      if (st.mtimeMs < cutoff) {
        await rm(opDir, { recursive: true, force: true })
      }
    } catch {
      // Ignore cleanup errors for individual staging dirs.
    }
  }
}

async function cleanupAllStaleStaging(gameFilesRootDir, maxAgeMs) {
  let gameDirs
  try {
    gameDirs = await readdir(gameFilesRootDir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of gameDirs) {
    if (!entry.isDirectory()) continue
    await cleanupGameStaleStaging(
      path.join(gameFilesRootDir, entry.name),
      maxAgeMs
    )
  }
}

export function createGameFilesRoutes({
  dataDir,
  libraryDir,
  catalog,
  maxHistoryOps = DEFAULT_MAX_HISTORY_OPS,
  maxStagedFileBytes = MAX_STAGED_FILE_BYTES,
  staleStagingMaxAgeMs = DEFAULT_STALE_STAGING_MAX_AGE_MS
}) {
  const resolvedDataDir = path.resolve(dataDir)
  const resolvedLibraryDir = path.resolve(libraryDir)
  const gameFilesRootDir = path.join(resolvedDataDir, 'game-files')
  const effectiveMaxHistoryOps = Math.max(1, maxHistoryOps)
  const gameLocks = new Map()

  // Remove stale staging directories on startup without blocking route creation.
  void cleanupAllStaleStaging(gameFilesRootDir, staleStagingMaxAgeMs).catch(
    () => undefined
  )

  function withGameLock(gameId, task) {
    const prev = gameLocks.get(gameId) ?? Promise.resolve()
    const next = prev.then(task, task)
    const settled = next.then(
      () => undefined,
      () => undefined
    )
    gameLocks.set(gameId, settled)
    void settled.finally(() => {
      if (gameLocks.get(gameId) === settled) {
        gameLocks.delete(gameId)
      }
    })
    return next
  }

  function getGameStorageDir(gameId) {
    return path.join(gameFilesRootDir, sanitizeStorageSegment(gameId))
  }

  function getJournalPath(gameId) {
    return path.join(getGameStorageDir(gameId), 'journal.json')
  }

  function getOpBackupDir(gameId, opId) {
    return path.join(getGameStorageDir(gameId), 'backups', opId)
  }

  function getOpStagingDir(gameId, opId) {
    return path.join(getGameStorageDir(gameId), 'staging', opId)
  }

  async function readJournal(gameId) {
    const journalPath = getJournalPath(gameId)
    let raw
    try {
      raw = await readFile(journalPath, 'utf8')
    } catch (error) {
      if (error?.code === 'ENOENT') {
        return { version: 1, ops: [] }
      }
      throw error
    }
    try {
      const parsed = JSON.parse(raw)
      if (!parsed || !Array.isArray(parsed.ops)) {
        return { version: 1, ops: [] }
      }
      return { version: 1, ops: parsed.ops }
    } catch {
      return { version: 1, ops: [] }
    }
  }

  async function writeJournal(gameId, journal) {
    const storageDir = getGameStorageDir(gameId)
    await mkdir(storageDir, { recursive: true })
    const journalPath = getJournalPath(gameId)
    const tmpPath = `${journalPath}.${process.pid}.${Date.now()}.${randomUUID().slice(0, 6)}.tmp`
    await writeFile(tmpPath, JSON.stringify(journal, null, 2), 'utf8')
    await rename(tmpPath, journalPath)
  }

  async function appendJournalOp(gameId, record) {
    const journal = await readJournal(gameId)
    journal.ops.push(record)

    const evicted = []
    while (journal.ops.length > effectiveMaxHistoryOps) {
      const oldest = journal.ops.shift()
      if (oldest) evicted.push(oldest)
    }

    await writeJournal(gameId, journal)

    for (const oldOp of evicted) {
      await rm(getOpBackupDir(gameId, oldOp.id), {
        recursive: true,
        force: true
      }).catch(() => undefined)
    }
  }

  async function resolveGameRoot(gameId) {
    const snapshot = await catalog.read()
    const entry = snapshot.byId.get(gameId)
    if (!entry) {
      throw httpError(404, 'Game not found')
    }
    if (entry.isArchive) {
      throw httpError(409, 'Game is stored as an archive on the NAS')
    }
    const candidate = safeResolveUnder(resolvedLibraryDir, entry.relativePath)
    if (!candidate) {
      throw httpError(400, 'Invalid game path')
    }
    if (!existsSync(candidate)) {
      throw httpError(404, 'Game path missing')
    }

    const realLibrary = await realpath(resolvedLibraryDir)
    const realRoot = await realpath(candidate)
    if (!isPathInsideOrEqual(realLibrary, realRoot)) {
      throw httpError(403, 'Game root escapes library directory')
    }
    const rootStat = await lstat(realRoot)
    if (!rootStat.isDirectory()) {
      throw httpError(409, 'Game root is not a directory')
    }
    return { entry, realRoot }
  }

  async function rollbackCopyIn(
    realRoot,
    opBackupDir,
    createdDirs,
    createdFiles,
    overwrittenFiles
  ) {
    for (const rel of createdFiles) {
      await rm(path.join(realRoot, ...rel.split('/')), { force: true }).catch(
        () => undefined
      )
    }

    for (const entry of overwrittenFiles) {
      try {
        const backupAbs = path.join(opBackupDir, entry.backupRelPath)
        const originalAbs = path.join(
          realRoot,
          ...entry.originalRelPath.split('/')
        )
        await copyFile(backupAbs, originalAbs)
        const mtimeSec = entry.originalMtimeMs / 1000
        await utimes(originalAbs, mtimeSec, mtimeSec).catch(() => undefined)
      } catch {
        // Best-effort restore during rollback.
      }
    }

    for (let i = createdDirs.length - 1; i >= 0; i -= 1) {
      const rel = createdDirs[i]
      await rmdir(path.join(realRoot, ...rel.split('/'))).catch(() => undefined)
    }

    await rm(opBackupDir, { recursive: true, force: true }).catch(
      () => undefined
    )
  }

  async function verifyUnchangedForUndo(gameId, realRoot, record) {
    const changed = new Set()

    if (record.kind === 'copy-in' && record.copyIn) {
      const opBackupDir = getOpBackupDir(gameId, record.id)
      for (const entry of record.copyIn.overwrittenFiles) {
        const backupAbs = path.join(opBackupDir, entry.backupRelPath)
        const backupStat = await lstatOrNull(backupAbs)
        if (!backupStat || !backupStat.isFile()) {
          changed.add(`${entry.relPath} (backup missing)`)
        }
      }

      for (const snap of record.postSnapshots) {
        const abs = path.join(realRoot, ...snap.relPath.split('/'))
        const current = await lstatOrNull(abs)
        if (
          !current ||
          current.isSymbolicLink() ||
          current.isDirectory() !== snap.isDir ||
          current.size !== snap.size ||
          Math.abs(current.mtimeMs - snap.mtimeMs) > MTIME_TOLERANCE_MS
        ) {
          changed.add(snap.relPath)
        }
      }

      return Array.from(changed)
    }

    if (record.kind === 'create-folder' && record.createFolder) {
      const rel = record.createFolder.relPath
      const abs = path.join(realRoot, ...rel.split('/'))
      const current = await lstatOrNull(abs)
      if (!current || current.isSymbolicLink() || !current.isDirectory()) {
        changed.add(rel)
      } else {
        const children = await readdir(abs)
        if (children.length > 0) {
          changed.add(rel)
        }
      }
      return Array.from(changed)
    }

    const movePayload =
      record.kind === 'move'
        ? record.move
        : record.kind === 'rename'
          ? record.rename
          : undefined

    if (movePayload) {
      const { fromRel, toRel, isDir } = movePayload

      const expectedKeys = new Set()
      for (const snap of record.postSnapshots) {
        expectedKeys.add(normalizePathKey(snap.relPath, true))
        const abs = path.join(realRoot, ...snap.relPath.split('/'))
        const current = await lstatOrNull(abs)
        if (
          !current ||
          current.isSymbolicLink() ||
          current.isDirectory() !== snap.isDir
        ) {
          changed.add(snap.relPath)
          continue
        }
        if (
          !snap.isDir &&
          (current.size !== snap.size ||
            Math.abs(current.mtimeMs - snap.mtimeMs) > MTIME_TOLERANCE_MS)
        ) {
          changed.add(snap.relPath)
        }
      }

      if (isDir && !movePayload.snapshotTruncated) {
        const toAbs = path.join(realRoot, ...toRel.split('/'))
        const toStat = await lstatOrNull(toAbs)
        if (toStat && toStat.isDirectory() && !toStat.isSymbolicLink()) {
          const stack = [toRel]
          while (stack.length > 0) {
            const currentRel = stack.pop()
            if (!expectedKeys.has(normalizePathKey(currentRel, true))) {
              changed.add(currentRel)
              continue
            }
            const currentAbs = path.join(realRoot, ...currentRel.split('/'))
            const st = await lstatOrNull(currentAbs)
            if (st && st.isDirectory() && !st.isSymbolicLink()) {
              const children = await readdir(currentAbs)
              for (const child of children) {
                stack.push(joinRelPath(currentRel, child))
              }
            }
          }
        }
      }

      const isCaseOnlyRename =
        record.kind === 'rename' &&
        normalizePathKey(fromRel, true) === normalizePathKey(toRel, true)

      if (!isCaseOnlyRename) {
        const fromParentRel = dirnameRelPath(fromRel)
        const fromParentAbs = fromParentRel
          ? path.join(realRoot, ...fromParentRel.split('/'))
          : realRoot
        const fromParentStat = await lstatOrNull(fromParentAbs)
        if (
          !fromParentStat ||
          fromParentStat.isSymbolicLink() ||
          !fromParentStat.isDirectory()
        ) {
          changed.add(fromParentRel || '.')
        } else {
          const occupying = await findExistingChildName(
            fromParentAbs,
            basenameRelPath(fromRel),
            true
          )
          if (occupying) {
            changed.add(fromRel)
          }
        }
      }

      return Array.from(changed)
    }

    return Array.from(changed)
  }

  async function executeUndo(gameId, realRoot, record) {
    if (record.kind === 'copy-in' && record.copyIn) {
      const opBackupDir = getOpBackupDir(gameId, record.id)

      for (const rel of record.copyIn.createdFiles) {
        const resolved = await resolveSafePath(realRoot, rel, {
          allowEmpty: false,
          mustExist: false
        })
        await rm(resolved.absPath, { force: true })
      }

      for (const entry of record.copyIn.overwrittenFiles) {
        const resolved = await resolveSafePath(
          realRoot,
          entry.originalRelPath,
          {
            allowEmpty: false,
            mustExist: false
          }
        )
        const backupAbs = path.join(opBackupDir, entry.backupRelPath)
        await copyFile(backupAbs, resolved.absPath)
        const mtimeSec = entry.originalMtimeMs / 1000
        await utimes(resolved.absPath, mtimeSec, mtimeSec).catch(
          () => undefined
        )
      }

      for (let i = record.copyIn.createdDirs.length - 1; i >= 0; i -= 1) {
        const rel = record.copyIn.createdDirs[i]
        const resolved = await resolveSafePath(realRoot, rel, {
          allowEmpty: false,
          mustExist: false
        })
        try {
          await rmdir(resolved.absPath)
        } catch (error) {
          const code = error?.code
          if (code !== 'ENOENT' && code !== 'ENOTEMPTY' && code !== 'EEXIST') {
            throw error
          }
        }
      }

      await rm(opBackupDir, { recursive: true, force: true }).catch(
        () => undefined
      )
      return
    }

    if (record.kind === 'create-folder' && record.createFolder) {
      const resolved = await resolveSafePath(
        realRoot,
        record.createFolder.relPath,
        {
          allowEmpty: false,
          mustExist: true
        }
      )
      await rmdir(resolved.absPath)
      return
    }

    const movePayload =
      record.kind === 'move'
        ? record.move
        : record.kind === 'rename'
          ? record.rename
          : undefined

    if (movePayload) {
      const resolvedTo = await resolveSafePath(realRoot, movePayload.toRel, {
        allowEmpty: false,
        mustExist: true
      })
      const resolvedFrom = await resolveSafePath(
        realRoot,
        movePayload.fromRel,
        {
          allowEmpty: false,
          mustExist: false
        }
      )
      await rename(resolvedTo.absPath, resolvedFrom.absPath)
    }
  }

  function invalidateAfterMutation() {
    if (catalog && typeof catalog.invalidate === 'function') {
      catalog.invalidate()
    }
  }

  return async function handleGameFilesRequest(
    req,
    res,
    urlOrPathname,
    method
  ) {
    const url =
      urlOrPathname instanceof URL
        ? urlOrPathname
        : new URL(req.url || String(urlOrPathname || '/'), 'http://localhost')
    const pathname = url.pathname

    const match = pathname.match(
      /^\/api\/games\/([^/]+)\/files(?:\/(staging|commit|move|rename|mkdir|undo|history|raw))?$/
    )
    if (!match) {
      return false
    }

    const action = match[2] || 'list'
    const isValidMethod =
      (action === 'list' && method === 'GET') ||
      (action === 'staging' && method === 'PUT') ||
      (action === 'commit' && method === 'POST') ||
      (action === 'move' && method === 'POST') ||
      (action === 'rename' && method === 'POST') ||
      (action === 'mkdir' && method === 'POST') ||
      (action === 'undo' && method === 'POST') ||
      (action === 'history' && method === 'GET') ||
      (action === 'raw' && method === 'GET')

    if (!isValidMethod) {
      return false
    }

    let gameId
    try {
      gameId = decodeURIComponent(match[1])
    } catch {
      sendJson(res, 400, { error: 'Invalid game ID' })
      return true
    }

    try {
      const { realRoot } = await resolveGameRoot(gameId)

      if (action === 'list') {
        const rawDir = url.searchParams.get('dir') || ''
        const resolved = await resolveSafePath(realRoot, rawDir, {
          allowEmpty: true,
          mustExist: true
        })

        const dirStat = await lstat(resolved.absPath)
        if (dirStat.isSymbolicLink()) {
          throw httpError(
            400,
            `Refusing to follow symlink directory: ${resolved.relPath}`
          )
        }
        if (!dirStat.isDirectory()) {
          throw httpError(
            400,
            `Path is not a directory: ${resolved.relPath || '.'}`
          )
        }

        const dirents = await readdir(resolved.absPath, {
          withFileTypes: true
        })

        const classified = []
        for (let i = 0; i < dirents.length; i += 1) {
          if (i > 0 && i % YIELD_EVERY === 0) {
            await yieldToEventLoop()
          }
          const entry = dirents[i]
          let isDir = false
          if (entry.isSymbolicLink()) {
            isDir = false
          } else if (entry.isDirectory()) {
            isDir = true
          } else if (!entry.isFile()) {
            try {
              const st = await lstat(path.join(resolved.absPath, entry.name))
              isDir = !st.isSymbolicLink() && st.isDirectory()
            } catch {
              continue
            }
          }
          classified.push({ name: entry.name, isDir })
        }

        classified.sort((a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
          return naturalCompareNames(a.name, b.name)
        })

        const truncated = classified.length > MAX_LIST_ENTRIES
        const limited = truncated
          ? classified.slice(0, MAX_LIST_ENTRIES)
          : classified

        const entries = []
        for (let i = 0; i < limited.length; i += 1) {
          if (i > 0 && i % YIELD_EVERY === 0) {
            await yieldToEventLoop()
          }
          const item = limited[i]
          const absChild = path.join(resolved.absPath, item.name)
          let st
          try {
            st = await lstat(absChild)
          } catch {
            continue
          }
          const isSymlink = st.isSymbolicLink()
          const isDir = !isSymlink && st.isDirectory()
          const size = !isSymlink && st.isFile() ? st.size : 0
          entries.push({
            name: item.name,
            relPath: joinRelPath(resolved.relPath, item.name),
            isDir,
            size,
            mtimeMs: st.mtimeMs
          })
        }

        sendJson(res, 200, {
          relDir: resolved.relPath,
          entries,
          truncated
        })
        return true
      }

      if (action === 'staging') {
        const opId = url.searchParams.get('op') || ''
        if (!OP_ID_PATTERN.test(opId)) {
          throw httpError(
            400,
            'Invalid opId (must match /^[A-Za-z0-9-]{8,64}$/)'
          )
        }
        const rawPath = url.searchParams.get('path') || ''
        const relPath = validateRelPathSegments(rawPath)

        const contentLengthHeader = req.headers['content-length']
        if (contentLengthHeader !== undefined) {
          const declaredLen = Number(contentLengthHeader)
          if (
            Number.isFinite(declaredLen) &&
            declaredLen > maxStagedFileBytes
          ) {
            req.resume()
            throw httpError(413, 'Staged file exceeds size limit')
          }
        }

        const opStagingDir = getOpStagingDir(gameId, opId)
        const stagedAbs = safeResolveUnder(opStagingDir, relPath)
        if (!stagedAbs || stagedAbs === opStagingDir) {
          throw httpError(400, `Invalid staged file path: ${rawPath}`)
        }

        await mkdir(path.dirname(stagedAbs), { recursive: true })
        const tempAbs = `${stagedAbs}.${randomUUID().slice(0, 8)}.part`
        const hash = createHash('sha256')
        let size = 0

        const counter = new Transform({
          transform(chunk, _encoding, callback) {
            size += chunk.length
            if (size > maxStagedFileBytes) {
              callback(httpError(413, 'Staged file exceeds size limit'))
              return
            }
            hash.update(chunk)
            callback(null, chunk)
          }
        })

        const output = createWriteStream(tempAbs, { flags: 'wx' })
        try {
          await pipeline(req, counter, output)
          if (!req.complete || res.destroyed) {
            throw httpError(400, 'Upload interrupted')
          }
          await rename(tempAbs, stagedAbs)
        } catch (error) {
          await rm(tempAbs, { force: true }).catch(() => undefined)
          throw error
        }

        sendJson(res, 200, {
          ok: true,
          opId,
          relPath,
          size,
          sha256: hash.digest('hex')
        })
        return true
      }

      if (action === 'commit') {
        const body = await readJsonBody(req)
        const opId = typeof body?.opId === 'string' ? body.opId : ''
        if (!OP_ID_PATTERN.test(opId)) {
          throw httpError(
            400,
            'Invalid opId (must match /^[A-Za-z0-9-]{8,64}$/)'
          )
        }

        const rawDestRelDir =
          typeof body?.destRelDir === 'string' ? body.destRelDir : ''
        const rawFiles = body?.files === undefined ? [] : body.files
        const rawDirs = body?.dirs === undefined ? [] : body.dirs

        if (!Array.isArray(rawFiles) || !Array.isArray(rawDirs)) {
          throw httpError(400, 'files and dirs must be arrays')
        }
        if (rawFiles.length === 0 && rawDirs.length === 0) {
          throw httpError(
            400,
            'Commit must include at least one file or folder'
          )
        }

        const op = await withGameLock(gameId, async () => {
          const existingJournal = await readJournal(gameId)
          if (existingJournal.ops.some((entry) => entry.id === opId)) {
            throw httpError(409, `Operation already committed: ${opId}`)
          }

          const destDir = await resolveSafePath(realRoot, rawDestRelDir, {
            allowEmpty: true,
            mustExist: true
          })
          const destStat = await lstat(destDir.absPath)
          if (destStat.isSymbolicLink() || !destStat.isDirectory()) {
            throw httpError(
              400,
              `Destination is not a directory: ${destDir.relPath || '.'}`
            )
          }

          const opStagingDir = getOpStagingDir(gameId, opId)

          // Validate declared files and dirs before touching anything on disk.
          const seenFileKeys = new Set()
          const normalizedFiles = []
          for (const entry of rawFiles) {
            if (!entry || typeof entry !== 'object') {
              throw httpError(400, 'Invalid file entry in commit payload')
            }
            const relPath = validateRelPathSegments(entry.relPath)
            const expectedSize = Number(entry.size)
            if (
              !Number.isInteger(expectedSize) ||
              expectedSize < 0 ||
              expectedSize > maxStagedFileBytes
            ) {
              throw httpError(400, `Invalid file size for ${relPath}`)
            }
            if (
              typeof entry.sha256 !== 'string' ||
              !SHA256_HEX_PATTERN.test(entry.sha256.trim())
            ) {
              throw httpError(400, `Invalid sha256 for ${relPath}`)
            }
            const key = normalizePathKey(relPath, true)
            if (seenFileKeys.has(key)) {
              throw httpError(400, `Duplicate file in commit: ${relPath}`)
            }
            seenFileKeys.add(key)
            normalizedFiles.push({
              relPath,
              size: expectedSize,
              sha256: entry.sha256.trim().toLowerCase()
            })
          }

          const dirRelSet = new Map()
          const addDirWithAncestors = (rel) => {
            const parts = rel.split('/')
            for (let i = 1; i <= parts.length; i += 1) {
              const sub = parts.slice(0, i).join('/')
              const key = normalizePathKey(sub, true)
              if (!dirRelSet.has(key)) {
                dirRelSet.set(key, sub)
              }
            }
          }

          for (const rawDir of rawDirs) {
            const validDir = validateRelPathSegments(rawDir)
            addDirWithAncestors(validDir)
          }
          for (const file of normalizedFiles) {
            const parent = dirnameRelPath(file.relPath)
            if (parent) {
              addDirWithAncestors(parent)
            }
          }

          const orderedDirs = Array.from(dirRelSet.values()).sort((a, b) => {
            const depthDiff = a.split('/').length - b.split('/').length
            if (depthDiff !== 0) return depthDiff
            return naturalCompareNames(a, b)
          })

          // Verify every staged file exists, matches size, and matches SHA-256.
          const verifiedFiles = []
          for (const file of normalizedFiles) {
            const stagedAbs = safeResolveUnder(opStagingDir, file.relPath)
            if (!stagedAbs || stagedAbs === opStagingDir) {
              throw httpError(400, `Invalid staged file path: ${file.relPath}`)
            }
            const st = await lstatOrNull(stagedAbs)
            if (!st || st.isSymbolicLink() || !st.isFile()) {
              throw httpError(400, `Missing staged file: ${file.relPath}`)
            }
            if (st.size !== file.size) {
              throw httpError(
                400,
                `Size mismatch for staged file ${file.relPath}: expected ${file.size}, got ${st.size}`
              )
            }
            const actualHash = await computeFileSha256(stagedAbs)
            if (actualHash !== file.sha256) {
              throw httpError(
                400,
                `SHA-256 mismatch for staged file ${file.relPath}`
              )
            }
            verifiedFiles.push({ ...file, stagedAbs })
          }

          // Pre-plan directory and file mappings under realRoot (case-insensitive SMB resolution).
          const dirMap = new Map()
          dirMap.set('', destDir.relPath)

          const opBackupDir = getOpBackupDir(gameId, opId)
          const createdDirs = []
          const createdFiles = []
          const overwrittenFiles = []
          let backupIndex = 0

          try {
            for (let i = 0; i < orderedDirs.length; i += 1) {
              if (i > 0 && i % YIELD_EVERY === 0) {
                await yieldToEventLoop()
              }
              const subRel = orderedDirs[i]
              const parentSub = dirnameRelPath(subRel)
              const segName = basenameRelPath(subRel)
              const mappedParentRel =
                dirMap.get(normalizePathKey(parentSub, true)) ??
                joinRelPath(destDir.relPath, parentSub)
              const mappedParentAbs = mappedParentRel
                ? path.join(realRoot, ...mappedParentRel.split('/'))
                : realRoot

              const existingName = await findExistingChildName(
                mappedParentAbs,
                segName,
                true
              )
              const targetRel = joinRelPath(
                mappedParentRel,
                existingName ?? segName
              )
              const resolvedTarget = await resolveSafePath(
                realRoot,
                targetRel,
                {
                  allowEmpty: false,
                  mustExist: false
                }
              )

              const existingStat = await lstatOrNull(resolvedTarget.absPath)
              if (existingStat) {
                if (existingStat.isSymbolicLink()) {
                  throw httpError(
                    400,
                    `Refusing to write through symlink: ${targetRel}`
                  )
                }
                if (!existingStat.isDirectory()) {
                  throw httpError(
                    409,
                    `Cannot overwrite existing file "${targetRel}" with a folder`
                  )
                }
                dirMap.set(normalizePathKey(subRel, true), targetRel)
                continue
              }

              await mkdir(resolvedTarget.absPath)
              createdDirs.push(targetRel)
              dirMap.set(normalizePathKey(subRel, true), targetRel)
            }

            for (let i = 0; i < verifiedFiles.length; i += 1) {
              if (i > 0 && i % YIELD_EVERY === 0) {
                await yieldToEventLoop()
              }
              const file = verifiedFiles[i]
              const parentSub = dirnameRelPath(file.relPath)
              const segName = basenameRelPath(file.relPath)
              const mappedParentRel =
                dirMap.get(normalizePathKey(parentSub, true)) ??
                joinRelPath(destDir.relPath, parentSub)
              const mappedParentAbs = mappedParentRel
                ? path.join(realRoot, ...mappedParentRel.split('/'))
                : realRoot

              const existingName = await findExistingChildName(
                mappedParentAbs,
                segName,
                true
              )
              const targetRel = joinRelPath(
                mappedParentRel,
                existingName ?? segName
              )
              const resolvedDest = await resolveSafePath(realRoot, targetRel, {
                allowEmpty: false,
                mustExist: false
              })

              const existingStat = await lstatOrNull(resolvedDest.absPath)
              if (existingStat) {
                if (existingStat.isSymbolicLink()) {
                  throw httpError(
                    400,
                    `Refusing to overwrite symlink: ${targetRel}`
                  )
                }
                if (existingStat.isDirectory()) {
                  throw httpError(
                    409,
                    `Cannot overwrite existing folder "${targetRel}" with a file`
                  )
                }

                const backupRelPath = path.join(
                  String(backupIndex++),
                  basenameRelPath(targetRel)
                )
                const backupAbs = path.join(opBackupDir, backupRelPath)
                await mkdir(path.dirname(backupAbs), { recursive: true })
                await copyFile(resolvedDest.absPath, backupAbs)

                overwrittenFiles.push({
                  relPath: targetRel,
                  originalRelPath: targetRel,
                  backupRelPath,
                  originalMtimeMs: existingStat.mtimeMs
                })
              } else {
                createdFiles.push(targetRel)
              }

              await moveFileAcrossFs(file.stagedAbs, resolvedDest.absPath)
            }

            const postSnapshots = []
            const touchedFileRels = [
              ...createdFiles,
              ...overwrittenFiles.map((entry) => entry.relPath)
            ]
            for (let i = 0; i < touchedFileRels.length; i += 1) {
              if (i > 0 && i % YIELD_EVERY === 0) {
                await yieldToEventLoop()
              }
              const rel = touchedFileRels[i]
              const st = await lstat(path.join(realRoot, ...rel.split('/')))
              postSnapshots.push({
                relPath: rel,
                isDir: false,
                size: st.size,
                mtimeMs: st.mtimeMs
              })
            }

            const touchedPaths = Array.from(
              new Set([...createdDirs, ...touchedFileRels])
            )
            const topLabels = Array.from(
              new Set([
                ...rawDirs.map((d) => validateRelPathSegments(d).split('/')[0]),
                ...normalizedFiles.map((f) => f.relPath.split('/')[0])
              ])
            )
            const summary = formatCopyInSummary(
              topLabels,
              destDir.relPath,
              createdFiles.length,
              overwrittenFiles.length,
              createdDirs.length
            )

            const record = {
              id: opId,
              kind: 'copy-in',
              at: new Date().toISOString(),
              summary,
              undone: false,
              touchedPaths,
              postSnapshots,
              copyIn: {
                destRelDir: destDir.relPath,
                createdDirs,
                createdFiles,
                overwrittenFiles
              }
            }

            await appendJournalOp(gameId, record)
            await rm(opStagingDir, { recursive: true, force: true }).catch(
              () => undefined
            )
            await cleanupGameStaleStaging(
              getGameStorageDir(gameId),
              staleStagingMaxAgeMs,
              opId
            )
            invalidateAfterMutation()

            return toPublicOp(record)
          } catch (error) {
            await rollbackCopyIn(
              realRoot,
              opBackupDir,
              createdDirs,
              createdFiles,
              overwrittenFiles
            )
            throw error
          }
        })

        sendJson(res, 200, op)
        return true
      }

      if (action === 'move') {
        const body = await readJsonBody(req)
        const fromRel = typeof body?.fromRel === 'string' ? body.fromRel : ''
        const toRelDir = typeof body?.toRelDir === 'string' ? body.toRelDir : ''

        const op = await withGameLock(gameId, async () => {
          const source = await resolveSafePath(realRoot, fromRel, {
            allowEmpty: false,
            mustExist: true
          })
          const targetDir = await resolveSafePath(realRoot, toRelDir, {
            allowEmpty: true,
            mustExist: true
          })

          const sourceStat = await lstat(source.absPath)
          if (sourceStat.isSymbolicLink()) {
            throw httpError(400, `Refusing to move symlink: ${source.relPath}`)
          }
          const targetDirStat = await lstat(targetDir.absPath)
          if (targetDirStat.isSymbolicLink() || !targetDirStat.isDirectory()) {
            throw httpError(
              400,
              `Destination is not a directory: ${targetDir.relPath || '.'}`
            )
          }

          const name = basenameRelPath(source.relPath)
          const toRel = joinRelPath(targetDir.relPath, name)

          if (
            normalizePathKey(source.relPath, true) ===
            normalizePathKey(toRel, true)
          ) {
            throw httpError(
              400,
              `Source and destination are the same: ${source.relPath}`
            )
          }

          if (
            sourceStat.isDirectory() &&
            (normalizePathKey(targetDir.relPath, true) ===
              normalizePathKey(source.relPath, true) ||
              normalizePathKey(targetDir.relPath, true).startsWith(
                `${normalizePathKey(source.relPath, true)}/`
              ))
          ) {
            throw httpError(
              400,
              `Cannot move folder "${source.relPath}" into itself`
            )
          }

          const existingCollision = await findExistingChildName(
            targetDir.absPath,
            name,
            true
          )
          if (existingCollision) {
            throw httpError(
              409,
              `Target already exists: ${joinRelPath(targetDir.relPath, existingCollision)}`
            )
          }

          const toAbs = path.join(targetDir.absPath, name)
          await rename(source.absPath, toAbs)

          const { snapshots, truncated } = await capturePathSnapshots(
            realRoot,
            toRel,
            sourceStat.isDirectory()
          )

          const record = {
            id: createOpId(),
            kind: 'move',
            at: new Date().toISOString(),
            summary: `Move "${source.relPath}" to "${toRel}"`,
            undone: false,
            touchedPaths: [source.relPath, toRel],
            postSnapshots: snapshots,
            move: {
              fromRel: source.relPath,
              toRel,
              isDir: sourceStat.isDirectory(),
              snapshotTruncated: truncated
            }
          }

          await appendJournalOp(gameId, record)
          invalidateAfterMutation()
          return toPublicOp(record)
        })

        sendJson(res, 200, op)
        return true
      }

      if (action === 'rename') {
        const body = await readJsonBody(req)
        const rel = typeof body?.rel === 'string' ? body.rel : ''
        const newName = typeof body?.newName === 'string' ? body.newName : ''

        const op = await withGameLock(gameId, async () => {
          const source = await resolveSafePath(realRoot, rel, {
            allowEmpty: false,
            mustExist: true
          })
          const validatedName = validateSingleSegment(newName, true)

          const sourceStat = await lstat(source.absPath)
          if (sourceStat.isSymbolicLink()) {
            throw httpError(
              400,
              `Refusing to rename symlink: ${source.relPath}`
            )
          }

          const oldName = basenameRelPath(source.relPath)
          if (validatedName === oldName) {
            throw httpError(
              400,
              `New name is the same as the current name: ${oldName}`
            )
          }

          const parentRel = dirnameRelPath(source.relPath)
          const parentAbs = path.dirname(source.absPath)
          const toRel = joinRelPath(parentRel, validatedName)
          const toAbs = path.join(parentAbs, validatedName)

          const isCaseOnlyRename =
            oldName.toLowerCase() === validatedName.toLowerCase()

          if (!isCaseOnlyRename) {
            const existingCollision = await findExistingChildName(
              parentAbs,
              validatedName,
              true
            )
            if (existingCollision) {
              throw httpError(
                409,
                `Target already exists: ${joinRelPath(parentRel, existingCollision)}`
              )
            }
          }

          await rename(source.absPath, toAbs)

          const { snapshots, truncated } = await capturePathSnapshots(
            realRoot,
            toRel,
            sourceStat.isDirectory()
          )

          const record = {
            id: createOpId(),
            kind: 'rename',
            at: new Date().toISOString(),
            summary: `Rename "${source.relPath}" to "${validatedName}"`,
            undone: false,
            touchedPaths: [source.relPath, toRel],
            postSnapshots: snapshots,
            rename: {
              fromRel: source.relPath,
              toRel,
              isDir: sourceStat.isDirectory(),
              snapshotTruncated: truncated
            }
          }

          await appendJournalOp(gameId, record)
          invalidateAfterMutation()
          return toPublicOp(record)
        })

        sendJson(res, 200, op)
        return true
      }

      if (action === 'mkdir') {
        const body = await readJsonBody(req)
        const relDir = typeof body?.relDir === 'string' ? body.relDir : ''
        const name = typeof body?.name === 'string' ? body.name : ''

        const op = await withGameLock(gameId, async () => {
          const parent = await resolveSafePath(realRoot, relDir, {
            allowEmpty: true,
            mustExist: true
          })
          const validatedName = validateSingleSegment(name, true)

          const parentStat = await lstat(parent.absPath)
          if (parentStat.isSymbolicLink() || !parentStat.isDirectory()) {
            throw httpError(
              400,
              `Parent path is not a directory: ${parent.relPath || '.'}`
            )
          }

          const existingCollision = await findExistingChildName(
            parent.absPath,
            validatedName,
            true
          )
          if (existingCollision) {
            throw httpError(
              409,
              `Target already exists: ${joinRelPath(parent.relPath, existingCollision)}`
            )
          }

          const targetRel = joinRelPath(parent.relPath, validatedName)
          const targetAbs = path.join(parent.absPath, validatedName)
          await mkdir(targetAbs)

          const st = await lstat(targetAbs)
          const record = {
            id: createOpId(),
            kind: 'create-folder',
            at: new Date().toISOString(),
            summary: `Create folder "${targetRel}"`,
            undone: false,
            touchedPaths: [targetRel],
            postSnapshots: [
              {
                relPath: targetRel,
                isDir: true,
                size: st.size,
                mtimeMs: st.mtimeMs
              }
            ],
            createFolder: {
              relPath: targetRel
            }
          }

          await appendJournalOp(gameId, record)
          invalidateAfterMutation()
          return toPublicOp(record)
        })

        sendJson(res, 200, op)
        return true
      }

      if (action === 'undo') {
        const body = await readJsonBody(req)
        const opId = typeof body?.opId === 'string' ? body.opId : ''
        if (!opId) {
          throw httpError(400, 'Missing opId')
        }

        const op = await withGameLock(gameId, async () => {
          const journal = await readJournal(gameId)
          const idx = journal.ops.findIndex((entry) => entry.id === opId)
          if (idx === -1) {
            throw httpError(404, `Operation not found: ${opId}`)
          }

          const target = journal.ops[idx]
          if (target.undone) {
            throw httpError(
              409,
              `Operation "${target.summary}" (${target.id}) has already been undone`
            )
          }

          // Ordering rule: later non-undone ops with overlapping paths must be undone first.
          for (let i = journal.ops.length - 1; i > idx; i -= 1) {
            const later = journal.ops[i]
            if (later.undone) continue
            const conflicts = target.touchedPaths.some((p1) =>
              later.touchedPaths.some((p2) => pathsConflict(p1, p2, true))
            )
            if (conflicts) {
              throw httpError(
                409,
                `Cannot undo "${target.summary}" (${target.id}) because later operation "${later.summary}" (${later.id}) touched overlapping paths. Undo "${later.summary}" (${later.id}) first.`
              )
            }
          }

          const changedPaths = await verifyUnchangedForUndo(
            gameId,
            realRoot,
            target
          )
          if (changedPaths.length > 0) {
            throw httpError(
              409,
              `Cannot undo "${target.summary}" because the following path(s) changed since the operation: ${changedPaths.join(', ')}`
            )
          }

          await executeUndo(gameId, realRoot, target)

          target.undone = true
          await writeJournal(gameId, journal)
          invalidateAfterMutation()
          return toPublicOp(target)
        })

        sendJson(res, 200, op)
        return true
      }

      if (action === 'history') {
        const journal = await readJournal(gameId)
        const ops = [...journal.ops].reverse().map(toHistoryOp)
        sendJson(res, 200, { ops })
        return true
      }

      if (action === 'raw') {
        const rawPath = url.searchParams.get('path') || ''
        const resolved = await resolveSafePath(realRoot, rawPath, {
          allowEmpty: false,
          mustExist: true
        })

        const st = await lstat(resolved.absPath)
        if (st.isSymbolicLink()) {
          throw httpError(400, `Refusing to read symlink: ${resolved.relPath}`)
        }
        if (!st.isFile()) {
          throw httpError(
            400,
            `Path is not a regular file: ${resolved.relPath}`
          )
        }

        const realFile = await realpath(resolved.absPath)
        if (!isPathInsideOrEqual(realRoot, realFile)) {
          throw httpError(400, `Path escapes game root: ${resolved.relPath}`)
        }

        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Content-Length': st.size
        })
        await pipeline(createReadStream(resolved.absPath), res)
        return true
      }

      return false
    } catch (error) {
      if (res.destroyed || res.headersSent) return true
      const statusCode =
        typeof error?.statusCode === 'number' ? error.statusCode : 500
      const message = error instanceof Error ? error.message : String(error)
      sendJson(res, statusCode, { error: message })
      return true
    }
  }
}
