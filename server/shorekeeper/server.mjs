import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual
} from 'node:crypto'
import { createReadStream, createWriteStream, existsSync, watch } from 'node:fs'
import {
  copyFile,
  link,
  lstat,
  mkdir,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  statfs,
  writeFile
} from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import {
  checkRarDecoder,
  clearDirectoryContents,
  extractArchiveWithFallbacks,
  isArchivePasswordError,
  MAX_ARCHIVE_PASSWORD_LENGTH,
  MAX_ARCHIVE_PASSWORDS,
  parseArchivePasswordsEnv
} from './archive.mjs'
import { detectFolderEngine } from './engine.mjs'
import { createGameFilesRoutes } from './gameFiles.mjs'
import { createWalkthroughHub, ensurePhoneToken } from './hub.mjs'
import { createToolsRoutes } from './tools.mjs'

export { ensurePhoneToken }

const ARCHIVE_EXTENSIONS = ['.zip', '.7z', '.rar', '.tar.gz', '.tar.xz']
const EXECUTABLE_EXTENSIONS = ['.exe', '.appimage', '.sh']
const IGNORED_EXECUTABLE_PATTERNS = [
  /unins/i,
  /setup/i,
  /install/i,
  /redist/i,
  /vcredist/i,
  /directx/i,
  /dxsetup/i,
  /crashreport/i,
  /config/i
]

// The standalone daemon ships without the TypeScript client. Match the two
// volume conventions in src/common/local_library_archive.ts.
const archiveParts = Symbol('archiveParts')
const folderFingerprint = Symbol('folderFingerprint')
const launcherIndex = Symbol('launcherIndex')

function archivePart(name) {
  const numbered = /^(.+\.(?:7z|zip|rar|tar\.gz|tar\.xz))\.(\d{3,})$/i.exec(
    name
  )
  if (numbered) {
    return {
      signature: numbered[1].toLowerCase() + '.#',
      number: Number(numbered[2]),
      title: numbered[1].replace(/\.(?:tar\.gz|tar\.xz|zip|7z|rar)$/i, '')
    }
  }
  const part =
    /^(.+)([._ -]part)(\d+)(\.(?:7z|zip|rar|tar\.gz|tar\.xz))$/i.exec(name)
  if (part) {
    return {
      signature: (part[1] + part[2] + '#' + part[4]).toLowerCase(),
      number: Number(part[3]),
      title: part[1]
    }
  }
}

function isArchiveName(name) {
  const part = archivePart(name)
  if (part) return Number.isSafeInteger(part.number) && part.number > 0
  const lower = name.toLowerCase()
  return ARCHIVE_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

function stripArchiveExtension(name) {
  return (
    archivePart(name)?.title ??
    name.replace(/\.(?:tar\.gz|tar\.xz|zip|7z|rar)$/i, '')
  )
}

function groupVolumes(entries) {
  const groups = new Map()
  for (const entry of entries) {
    if (!entry.isFile() || entry.name.startsWith('.')) continue
    const part = archivePart(entry.name)
    if (!part) continue
    if (!groups.has(part.signature)) groups.set(part.signature, [])
    groups.get(part.signature).push({ name: entry.name, number: part.number })
  }
  for (const parts of groups.values()) parts.sort((a, b) => a.number - b.number)
  return groups
}

function completeVolumes(parts) {
  return (
    parts?.length && parts.every((part, index) => part.number === index + 1)
  )
}

// Keep filesystem identity private, including when file records are serialized.
const sourceIdentity = Symbol('sourceIdentity')
async function archiveFiles(libraryDir, names) {
  const files = []
  for (const relativePath of names) {
    const info = await lstat(path.join(libraryDir, relativePath))
    if (!info.isFile())
      throw Object.assign(new Error('Invalid archive volume'), {
        statusCode: 400
      })
    files.push({
      relativePath,
      [sourceIdentity]: [
        info.dev,
        info.ino,
        info.ctimeMs,
        info.mtimeMs,
        info.size
      ].join(':'),
      size: info.size,
      mtimeMs: Math.round(info.mtimeMs)
    })
  }
  return files
}

function archiveItem(name, files) {
  return {
    id: makeStableGameId(name),
    title: stripArchiveExtension(name),
    relativePath: name,
    isArchive: true,
    sizeBytes: files.reduce((sum, file) => sum + file.size, 0),
    fileCount: files.length,
    engine: null,
    isVnEngine: false,
    updatedAt: new Date(
      files.reduce((latest, file) => Math.max(latest, file.mtimeMs), 0)
    ).toISOString(),
    // Keep the allowlist private to the manifest and file routes.
    [archiveParts]: files.map((file) => file.relativePath)
  }
}

function sanitizeArchiveFilename(rawName) {
  const trimmed = String(rawName ?? '').trim()
  if (
    !trimmed ||
    trimmed.startsWith('.') ||
    trimmed.includes('/') ||
    trimmed.includes('\\') ||
    trimmed.includes('\0') ||
    trimmed === '.' ||
    trimmed === '..'
  ) {
    return null
  }
  if (!isArchiveName(trimmed)) {
    return null
  }
  return trimmed
}

function sanitizeFolderName(rawName) {
  const cleaned = String(rawName ?? '')
    .trim()
    .replace(/[\\/\0<>:"|?*]+/g, '_')
    .replace(/^\.+/, '')
    .trim()
  if (!cleaned || cleaned === '.' || cleaned === '..') {
    return null
  }
  return cleaned.slice(0, 140)
}

async function runArchiveExtractor(archivePath, stagingDir, password) {
  return extractArchiveWithFallbacks(archivePath, stagingDir, password)
}

async function verifySafeExtractedTree(rootDir, currentDir = rootDir) {
  const realRoot = await realpath(rootDir)
  const entries = await readdir(currentDir, { withFileTypes: true })
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name)
    const info = await lstat(fullPath)
    if (info.isSymbolicLink()) {
      const err = new Error('Archive contains disallowed symbolic links')
      err.statusCode = 400
      throw err
    }
    if (info.isDirectory()) {
      await verifySafeExtractedTree(rootDir, fullPath)
    } else {
      const resolved = path.resolve(fullPath)
      if (!resolved.startsWith(`${realRoot}${path.sep}`)) {
        const err = new Error('Archive entry escapes destination directory')
        err.statusCode = 400
        throw err
      }
    }
  }
}

function sameFolderFingerprint(a, b) {
  return (
    Boolean(a && b) &&
    a.dirMtimeNs === b.dirMtimeNs &&
    a.latestMtime === b.latestMtime &&
    a.sizeBytes === b.sizeBytes &&
    a.fileCount === b.fileCount &&
    a.executableRelPath === b.executableRelPath
  )
}

async function buildFolderCatalogItem(
  libraryDir,
  folderName,
  previousItem,
  detectEngineFn = detectFolderEngine,
  executables
) {
  const fullPath = path.join(libraryDir, folderName)
  let dirMtimeNs = 0n
  try {
    dirMtimeNs = (await stat(fullPath, { bigint: true })).mtimeNs
  } catch {
    dirMtimeNs = 0n
  }
  let fileCount = 0
  let sizeBytes = 0
  let latestMtime = 0
  let executableRelPath
  let bestScore = -Infinity
  // Catalogs only need a summary. Keep full file lists for manifest requests.
  await visitFiles(fullPath, (file) => {
    fileCount++
    sizeBytes += file.size
    latestMtime = Math.max(latestMtime, file.mtimeMs)
    const score = executableScore(file.relativePath)
    if (Number.isFinite(score)) executables?.add(file.relativePath)
    if (score > bestScore) {
      bestScore = score
      executableRelPath = file.relativePath
    }
  })
  const fingerprint = {
    dirMtimeNs,
    latestMtime,
    sizeBytes,
    fileCount,
    executableRelPath
  }

  let engineResult
  if (
    previousItem &&
    !previousItem.isArchive &&
    sameFolderFingerprint(previousItem[folderFingerprint], fingerprint)
  ) {
    engineResult = {
      engine: previousItem.engine ?? null,
      isVnEngine: Boolean(previousItem.isVnEngine)
    }
  } else {
    engineResult = await detectEngineFn(fullPath, executableRelPath)
  }

  return {
    id: makeStableGameId(folderName),
    title: folderName,
    relativePath: folderName,
    isArchive: false,
    sizeBytes,
    fileCount,
    executableRelPath,
    engine: engineResult.engine,
    isVnEngine: engineResult.isVnEngine,
    updatedAt: new Date(latestMtime || Date.now()).toISOString(),
    [folderFingerprint]: fingerprint
  }
}

function validateExtractPasswords(body) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    const err = new Error('Invalid request body')
    err.statusCode = 400
    throw err
  }

  let explicitPassword = ''
  if (body.password !== undefined) {
    if (
      typeof body.password !== 'string' ||
      body.password.length > MAX_ARCHIVE_PASSWORD_LENGTH
    ) {
      const err = new Error(
        `password must be a string of at most ${MAX_ARCHIVE_PASSWORD_LENGTH} characters`
      )
      err.statusCode = 400
      throw err
    }
    explicitPassword = body.password
  }

  if (body.passwords !== undefined) {
    if (!Array.isArray(body.passwords)) {
      const err = new Error('passwords must be an array of strings')
      err.statusCode = 400
      throw err
    }
    if (body.passwords.length > MAX_ARCHIVE_PASSWORDS) {
      const err = new Error(
        `passwords must contain at most ${MAX_ARCHIVE_PASSWORDS} entries`
      )
      err.statusCode = 400
      throw err
    }
    const seen = new Set()
    const list = []
    for (const entry of body.passwords) {
      if (
        typeof entry !== 'string' ||
        entry.length > MAX_ARCHIVE_PASSWORD_LENGTH
      ) {
        const err = new Error(
          `Each password must be a string of at most ${MAX_ARCHIVE_PASSWORD_LENGTH} characters`
        )
        err.statusCode = 400
        throw err
      }
      if (entry && !seen.has(entry)) {
        seen.add(entry)
        list.push(entry)
      }
    }
    if (explicitPassword && !seen.has(explicitPassword)) {
      list.unshift(explicitPassword)
    }
    return list
  }

  return explicitPassword ? [explicitPassword] : []
}

// Some downloads wrap a single game archive (possibly split) with credits.
// Only unwrap one layer, and never treat a game with bundled assets as a wrapper.
async function findWrappedArchive(root) {
  let dir = root
  for (let depth = 0; depth <= 1; depth++) {
    const entries = (await readdir(dir, { withFileTypes: true })).filter(
      (entry) => !(entry.isFile() && /\.(txt|nfo|gif)$/i.test(entry.name))
    )
    if (entries.length === 1 && entries[0].isDirectory()) {
      dir = path.join(dir, entries[0].name)
      continue
    }
    if (
      !entries.length ||
      !entries.every(
        (entry) =>
          entry.isFile() && sanitizeArchiveFilename(entry.name) === entry.name
      )
    )
      return
    const groups = groupVolumes(entries)
    if (!groups.size && entries.length === 1) {
      return [path.join(dir, entries[0].name)]
    }
    const [parts] = groups.values()
    if (parts?.length !== entries.length) return
    if (!completeVolumes(parts)) {
      throw Object.assign(
        new Error('Missing or duplicate inner archive volumes'),
        { statusCode: 400 }
      )
    }
    return parts.map(({ name }) => path.join(dir, name))
  }
}

async function extractArchiveOnServer({
  libraryDir,
  archiveName,
  volumes,
  destinationName,
  prepareReview,
  publishFolder,
  password,
  passwords,
  deleteArchive,
  extractorFn = runArchiveExtractor
}) {
  const archivePath = safeResolveUnder(libraryDir, archiveName)
  if (!archivePath || !existsSync(archivePath)) {
    const err = new Error('Archive file not found')
    err.statusCode = 404
    throw err
  }

  const files = await archiveFiles(libraryDir, volumes)
  const destName = sanitizeFolderName(
    destinationName || stripArchiveExtension(archiveName)
  )
  if (!destName) {
    const err = new Error('Invalid destination folder name')
    err.statusCode = 400
    throw err
  }

  const destPath = safeResolveUnder(libraryDir, destName)
  if (!destPath) {
    const err = new Error('Invalid destination path')
    err.statusCode = 400
    throw err
  }
  if (!prepareReview && existsSync(destPath)) {
    const err = new Error(`Destination folder "${destName}" already exists`)
    err.statusCode = 409
    throw err
  }

  const stagingDir = path.join(
    libraryDir,
    `.shorekeeper-extract-${randomUUID()}`
  )
  await mkdir(stagingDir)
  let staged = false

  try {
    const passwordAttempts =
      Array.isArray(passwords) && passwords.length > 0
        ? passwords
        : password
          ? [password]
          : ['']

    async function unpack(input, output) {
      for (let i = 0; i < passwordAttempts.length; i++) {
        try {
          await extractorFn(input, output, passwordAttempts[i])
          break
        } catch (err) {
          if (
            !isArchivePasswordError(err) ||
            i === passwordAttempts.length - 1
          ) {
            throw err
          }
          await clearDirectoryContents(output)
        }
      }
      await verifySafeExtractedTree(output)
    }

    await unpack(archivePath, stagingDir)
    const wrapped = await findWrappedArchive(stagingDir)
    if (wrapped) {
      // Isolate retries from the outer files and keep any accompanying credits.
      const output = path.join(
        path.dirname(wrapped[0]),
        '.unpack-' + randomUUID()
      )
      await mkdir(output)
      await unpack(wrapped[0], output)
      const children = await readdir(output)
      if (
        !children.some((name) => !name.startsWith('.') && name !== '__MACOSX')
      ) {
        throw Object.assign(new Error('Inner archive extracted no files'), {
          statusCode: 400
        })
      }
      for (const name of children) {
        const target = path.join(path.dirname(output), name)
        if (existsSync(target)) {
          throw Object.assign(
            new Error('Inner archive conflicts with wrapper files'),
            { statusCode: 400 }
          )
        }
        await rename(path.join(output, name), target)
      }
      await rm(output, { recursive: true })
      for (const file of wrapped) await rm(file)
    }

    const topEntries = (
      await readdir(stagingDir, { withFileTypes: true })
    ).filter(
      (entry) => !entry.name.startsWith('.') && entry.name !== '__MACOSX'
    )
    if (topEntries.length === 0) {
      const err = new Error('Archive extracted no files')
      err.statusCode = 400
      throw err
    }

    if (prepareReview) {
      const review = await prepareReview({
        stagingDir,
        destName,
        files,
        volumes,
        deleteArchive
      })
      staged = true
      return { review }
    }

    // A hidden sibling may contain game data. Keep it alongside the folder.
    const onlyEntry = (await readdir(stagingDir)).length === 1
    // Unwrap single top-level directory so archives like MyVN.zip -> MyVN/game.exe
    // don't end up double-nested as MyVN/MyVN/game.exe
    const sourceToMove =
      onlyEntry && topEntries[0].isDirectory()
        ? path.join(stagingDir, topEntries[0].name)
        : stagingDir

    return await publishFolder(sourceToMove, destName, {
      files,
      volumes,
      deleteArchive
    })
  } finally {
    if (!staged) await rm(stagingDir, { recursive: true, force: true })
  }
}

async function requireSameArchive(libraryDir, { files, volumes }) {
  const part = archivePart(volumes[0])
  if (part) {
    const entries = await readdir(libraryDir, { withFileTypes: true })
    const group = groupVolumes(entries).get(part.signature)
    if (
      group?.length !== volumes.length ||
      group.some((entry, i) => entry.name !== volumes[i])
    )
      throw Object.assign(
        new Error(
          'Archive parts changed. Wait for all parts and extract again.'
        ),
        { statusCode: 409 }
      )
  }
  const current = await archiveFiles(libraryDir, volumes).catch(() => null)
  if (
    !current ||
    current.some((file, i) => file[sourceIdentity] !== files[i][sourceIdentity])
  ) {
    throw Object.assign(
      new Error(
        'Archive changed. Discard this review and extract the new archive.'
      ),
      { statusCode: 409 }
    )
  }
}

// Direct extractions and reviewed selections share one commit point.
function createFolderPublisher(libraryDir, detectEngineFn) {
  const publishing = new Set()
  return async function publishFolder(source, name, job) {
    const key = name.toLowerCase()
    if (publishing.has(key))
      throw Object.assign(new Error('Destination is already being saved.'), {
        statusCode: 409
      })
    publishing.add(key)
    try {
      // Finish the potentially failing scan before making a folder visible
      // or deleting any source. A failed scan can safely be retried.
      const item = await buildFolderCatalogItem(
        path.dirname(source),
        path.basename(source),
        undefined,
        detectEngineFn
      )
      const game = {
        ...item,
        id: makeStableGameId(name),
        title: name,
        relativePath: name
      }
      if (
        (await readdir(libraryDir)).some((entry) => entry.toLowerCase() === key)
      ) {
        throw Object.assign(
          new Error(
            'Destination already exists. Choose a different folder name.'
          ),
          { statusCode: 409 }
        )
      }
      await requireSameArchive(libraryDir, job)
      await rename(source, path.join(libraryDir, name))
      let deletedArchive = false
      if (job.deleteArchive) {
        try {
          await requireSameArchive(libraryDir, job)
          for (const volume of job.volumes)
            await rm(path.join(libraryDir, volume))
          deletedArchive = true
        } catch {
          // The game is already published. Preserve replacement archives.
        }
      }
      return { game, deletedArchive }
    } finally {
      publishing.delete(key)
    }
  }
}

// Keep the unpacked tree out of the catalog while the user chooses a root.
// Only server-enumerated directories can be selected. Never accept a client path.
async function reviewFolders(stagingDir) {
  const folders = []
  async function visit(dir, relativePath) {
    const folder = { relativePath, files: 0, executable: null }
    folders.push(folder)
    let score = -Infinity
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        const child = await visit(
          path.join(dir, entry.name),
          relativePath ? relativePath + '/' + entry.name : entry.name
        )
        folder.files += child.files
        if (child.executable && !entry.name.startsWith('.')) {
          const exe = entry.name + '/' + child.executable
          if (executableScore(exe) > score) {
            score = executableScore(exe)
            folder.executable = exe
          }
        }
      } else if (entry.isFile()) {
        folder.files++
        if (
          !entry.name.startsWith('.') &&
          executableScore(entry.name) > score
        ) {
          score = executableScore(entry.name)
          folder.executable = entry.name
        }
      }
    }
    return folder
  }
  await visit(stagingDir, '')
  return folders.filter(
    ({ relativePath, files }) =>
      files &&
      !relativePath
        .split('/')
        .some(
          (name) =>
            name.startsWith('.') || name === '__MACOSX' || name.includes('\\')
        )
  )
}

function createExtractionReviews(publishFolder, catalog) {
  const jobs = new Map()
  // A successful rename can outlive the HTTP request. Replay the original
  // result for a bounded number of identical retries, never a second move.
  const completed = new Map()
  async function discard(id) {
    const job = jobs.get(id)
    if (!job || job.busy) return
    jobs.delete(id)
    clearTimeout(job.timer)
    await rm(job.stagingDir, { recursive: true, force: true })
  }

  async function prepare(job) {
    const folders = await reviewFolders(job.stagingDir)
    if (!folders.length)
      throw Object.assign(new Error('No files to publish'), { statusCode: 400 })
    const id = randomUUID()
    const timer = setTimeout(
      () => void discard(id).catch(() => {}),
      2 * 60 * 60 * 1000
    )
    timer.unref()
    jobs.set(id, { ...job, folders, timer })
    return { id, folders, destinationName: job.destName }
  }

  async function publish(id, body) {
    const prior = completed.get(id)
    if (prior) {
      if (
        prior.relativePath !== body?.relativePath ||
        prior.name !== body?.destinationName
      )
        throw Object.assign(
          new Error(
            'This review was already saved with a different selection.'
          ),
          { statusCode: 409 }
        )
      return prior.result
    }
    const job = jobs.get(id)
    if (!job)
      throw Object.assign(
        new Error('Folder review expired. Extract the archive again.'),
        { statusCode: 404 }
      )
    if (job.busy)
      throw Object.assign(new Error('Already publishing this folder'), {
        statusCode: 409
      })
    const folder = job.folders.find(
      (f) => f.relativePath === body?.relativePath
    )
    const name = body?.destinationName
    if (
      !folder ||
      typeof name !== 'string' ||
      !name ||
      sanitizeFolderName(name) !== name ||
      /[.]$|[\x00-\x1f]|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(
        name
      ) ||
      Buffer.byteLength(name) > 255
    ) {
      throw Object.assign(
        new Error('Invalid game folder or destination name'),
        { statusCode: 400 }
      )
    }
    job.busy = true
    let published = false
    try {
      const source = path.join(job.stagingDir, folder.relativePath)
      if (
        !(await lstat(job.stagingDir)).isDirectory() ||
        !(await lstat(source)).isDirectory() ||
        (await realpath(source)) !==
          path.join(await realpath(job.stagingDir), folder.relativePath)
      ) {
        throw Object.assign(new Error('Staged folder changed'), {
          statusCode: 409
        })
      }
      await verifySafeExtractedTree(source)
      const result = await publishFolder(source, name, job)
      published = true
      if (completed.size >= 256) completed.delete(completed.keys().next().value)
      completed.set(id, { relativePath: folder.relativePath, name, result })
      return result
    } finally {
      job.busy = false
      if (published) {
        catalog.invalidate()
        await discard(id).catch(() => {})
      }
    }
  }
  return {
    prepare,
    publish,
    discard,
    close() {
      for (const id of jobs.keys()) void discard(id).catch(() => {})
    }
  }
}

function makeStableGameId(relativeName) {
  const slug = relativeName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  const hash = createHash('sha256')
    .update(relativeName)
    .digest('hex')
    .slice(0, 10)
  return `sk-${slug || 'vn'}-${hash}`
}

function safeResolveUnder(rootDir, relativePath) {
  const resolvedRoot = path.resolve(rootDir)
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '')
  const resolved = path.resolve(resolvedRoot, normalized)
  if (
    resolved !== resolvedRoot &&
    !resolved.startsWith(`${resolvedRoot}${path.sep}`)
  ) {
    return null
  }
  return resolved
}

function sanitizeSegment(value) {
  return (
    String(value ?? '')
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 96) || 'item'
  )
}

async function walkDirectory(baseDir) {
  const files = []
  await visitFiles(baseDir, (file) => files.push(file))
  return files
}

async function readFileInfo(baseDir, fullPath) {
  try {
    const info = await stat(fullPath)
    return {
      relativePath: path.relative(baseDir, fullPath).split(path.sep).join('/'),
      size: info.size,
      mtimeMs: Math.round(info.mtimeMs)
    }
  } catch {
    return null
  }
}

async function visitFiles(baseDir, visit, currentDir = baseDir, depth = 0) {
  if (depth > 8) return
  let entries
  try {
    entries = await readdir(currentDir, { withFileTypes: true })
  } catch {
    return
  }
  // Bound outstanding stats and preserve traversal order for manifest entries
  // and equally ranked executables, even when disk reads finish out of order.
  const batch = []
  async function flush() {
    for (const file of await Promise.all(batch)) {
      if (file) visit(file)
    }
    batch.length = 0
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const fullPath = path.join(currentDir, entry.name)
    if (entry.isDirectory()) {
      if (batch.length) await flush()
      await visitFiles(baseDir, visit, fullPath, depth + 1)
    } else if (entry.isFile()) {
      batch.push(readFileInfo(baseDir, fullPath))
      if (batch.length === 4) await flush()
    }
  }
  if (batch.length) await flush()
}

function executableScore(relativePath) {
  const lower = relativePath.toLowerCase()
  if (!EXECUTABLE_EXTENSIONS.some((ext) => lower.endsWith(ext)))
    return -Infinity
  const depth = relativePath.split('/').length
  const base = path.posix.basename(relativePath)
  const ignored = IGNORED_EXECUTABLE_PATTERNS.some((re) => re.test(base))
  return (ignored ? -100 : 0) - depth * 10 + (lower.endsWith('.exe') ? 5 : 0)
}

async function scanLibrary(
  libraryDir,
  previousById,
  detectEngineFn = detectFolderEngine,
  launchers = {}
) {
  if (!existsSync(libraryDir)) {
    return []
  }
  const entries = await readdir(libraryDir, { withFileTypes: true })
  const items = []
  const groups = groupVolumes(entries)
  const reservedNames = new Set(
    Object.values(launchers).flatMap((pins) =>
      Array.isArray(pins) && pins[0]?.idFromFolder ? [pins[0].idFromFolder] : []
    )
  )

  for (const entry of entries) {
    if (entry.name.startsWith('.')) {
      continue
    }
    if (entry.isDirectory()) {
      const pins = Object.hasOwn(launchers, entry.name)
        ? launchers[entry.name]
        : undefined
      if (Array.isArray(pins) && !pins.length) continue
      // After a library rename keep the primary game's metadata and saves.
      const original = Array.isArray(pins) && pins[0]?.idFromFolder
      const id = makeStableGameId(
        typeof original === 'string' && original
          ? original
          : reservedNames.has(entry.name)
            ? entry.name + '/replacement'
            : entry.name
      )
      const executables = new Set()
      const item = await buildFolderCatalogItem(
        libraryDir,
        entry.name,
        previousById?.get(id),
        detectEngineFn,
        pins ? executables : undefined
      )
      if (!Array.isArray(pins)) {
        items.push({ ...item, id })
        continue
      }
      // Only publish files actually found in this folder. Never substitute
      // another edition's launcher or save ID if a pinned file disappears.
      for (const [index, pin] of pins.entries()) {
        if (!executables.delete(pin?.executable)) continue
        const detected =
          pin.executable === item.executableRelPath
            ? item
            : await detectEngineFn(
                path.join(libraryDir, entry.name),
                pin.executable
              )
        items.push({
          ...item,
          [launcherIndex]: index,
          id: index ? makeStableGameId(entry.name + '/' + pin.executable) : id,
          title: pin.title || item.title,
          engine: detected.engine,
          isVnEngine: detected.isVnEngine,
          executableRelPath: pin.executable
        })
      }
    } else if (entry.isFile() && isArchiveName(entry.name)) {
      const part = archivePart(entry.name)
      const group = part && groups.get(part.signature)
      if (part && (part.number !== 1 || !completeVolumes(group))) continue
      const names = group ? group.map((volume) => volume.name) : [entry.name]
      try {
        items.push(
          archiveItem(entry.name, await archiveFiles(libraryDir, names))
        )
      } catch (error) {
        // Cleanup can win the race between listing and stat.
        if (error.code !== 'ENOENT') throw error
      }
    }
  }

  return items.sort((a, b) => a.title.localeCompare(b.title))
}

async function modificationTime(file) {
  try {
    return (await stat(file, { bigint: true })).mtimeNs
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

// Share one pair of directory watchers across all signed-in desktop clients.
// A reconnect always starts with a refresh, including changes made offline.
function createCatalogEvents(libraryDir, dataDir) {
  const clients = new Set()
  const watchers = []
  let pending
  let heartbeat
  function broadcast(message) {
    for (const res of clients) {
      if (!res.write(message)) res.destroy()
    }
  }
  const update = 'event: catalog\ndata: {}\n\n'
  const backupsUpdate = 'event: backups\ndata: {}\n\n'
  const backupsChanged = () => broadcast(backupsUpdate)
  function changed() {
    if (!clients.size || pending) return
    pending = setTimeout(() => {
      pending = undefined
      broadcast(update)
    }, 350)
  }
  function stop() {
    clearTimeout(pending)
    pending = undefined
    clearInterval(heartbeat)
    for (const watcher of watchers.splice(0)) watcher.close()
    for (const res of clients) res.end()
    clients.clear()
  }
  function subscribe(res) {
    if (!clients.size) {
      try {
        // Staging/temporary uploads aren't catalog entries. Publishing or
        // removing a visible file will still produce a real update.
        watchers.push(
          watch(libraryDir, (_, name) => {
            if (!name || !name.startsWith('.')) changed()
          })
        )
        watchers.push(
          watch(dataDir, (_, name) => {
            if (
              !name ||
              name === 'catalog-launchers.json' ||
              name === 'metadata.json'
            )
              changed()
          })
        )
        for (const watcher of watchers) watcher.on('error', stop)
      } catch (error) {
        stop()
        throw error
      }
      heartbeat = setInterval(() => broadcast(': keepalive\n\n'), 20000)
    }
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no'
    })
    clients.add(res)
    res.once('close', () => {
      clients.delete(res)
      if (!clients.size) stop()
    })
    // Covers whatever changed while this client was disconnected.
    res.write(update + backupsUpdate)
  }
  return { subscribe, changed, backupsChanged, stop }
}

// One snapshot per server. Concurrent readers share the walk, and a write
// detaches any in-flight scan so it cannot republish an obsolete snapshot.
function createCatalog(libraryDir, detectEngineFn, dataDir, onChange) {
  const launchersPath = path.join(dataDir, 'catalog-launchers.json')
  let cached
  let lastById
  let pending
  function invalidate() {
    cached = undefined
    pending = undefined
    onChange()
  }
  function read() {
    if (pending) return pending
    const request = (async () => {
      const stamp = await modificationTime(libraryDir)
      const pinsStamp = await modificationTime(launchersPath)
      if (cached && cached.stamp === stamp && cached.pinsStamp === pinsStamp) {
        // Appends to an archive change the file without touching the directory.
        // Recheck only the archive volumes, leaving game trees cached.
        const snapshot = cached
        let current = true
        for (const item of snapshot.items) {
          if (!item.isArchive) continue
          const files = await archiveFiles(
            libraryDir,
            item[archiveParts]
          ).catch((error) => {
            if (error.code !== 'ENOENT') throw error
          })
          if (!files) {
            current = false
            break
          }
          const updated = archiveItem(item.relativePath, files)
          if (
            updated.sizeBytes !== item.sizeBytes ||
            updated.updatedAt !== item.updatedAt
          ) {
            current = false
            break
          }
        }
        if (current) return snapshot
      }
      const launchers =
        pinsStamp !== undefined
          ? JSON.parse(await readFile(launchersPath, 'utf8'))
          : {}
      const items = await scanLibrary(
        libraryDir,
        lastById,
        detectEngineFn,
        launchers
      )
      const byId = new Map(items.map((item) => [item.id, item]))
      if (byId.size !== items.length)
        throw new Error(
          'Duplicate Shorekeeper game ID. Check catalog launcher pins.'
        )
      const snapshot = {
        stamp,
        pinsStamp,
        revision: createHash('sha256')
          .update(JSON.stringify(items))
          .digest('hex'),
        items,
        byId
      }
      lastById = byId
      if (pending === request) cached = snapshot
      return snapshot
    })().finally(() => {
      if (pending === request) pending = undefined
    })
    pending = request
    return request
  }
  return { read, invalidate }
}

async function fileDigest(filename) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(filename)) digest.update(chunk)
  return digest.digest('hex')
}

// A retry may reuse identical bytes. Never replace a different original,
// including when another client completed an upload while this one ran.
async function publishArchive(temp, target) {
  try {
    await link(temp, target)
  } catch (err) {
    if (err.code !== 'EEXIST') throw err
    const existing = await lstat(target)
    if (
      !existing.isFile() ||
      existing.size !== (await stat(temp)).size ||
      (await fileDigest(target)) !== (await fileDigest(temp))
    ) {
      throw Object.assign(
        new Error(
          'An archive with this name already exists on Shorekeeper with different contents. Rename the new file and retry.'
        ),
        { statusCode: 409 }
      )
    }
  }
  await rm(temp)
}

async function receiveFile(req, res, target, publish = rename) {
  const temp = path.join(
    path.dirname(target),
    `.shorekeeper-upload-${randomUUID()}.part`
  )
  const output = createWriteStream(temp, { flags: 'wx' })
  try {
    await pipeline(req, output)
    if (!req.complete || res.destroyed) throw new Error('Upload interrupted')
    await publish(temp, target)
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}

async function readJsonFile(filePath, fallback) {
  if (!existsSync(filePath)) {
    return fallback
  }
  try {
    return JSON.parse(await readFile(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

async function readBodyBuffer(req, maxBytes = 256 * 1024 * 1024) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > maxBytes) {
      throw new Error('Payload too large')
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  })
  res.end(body)
}

const gzipAsync = promisify(gzip)

// Metadata runs to several MB of repetitive JSON, which is slow to pull on
// devices away from home. fetch() asks for gzip and unpacks it by itself.
async function sendCompressedJson(req, res, statusCode, payload) {
  const accepted = String(req.headers['accept-encoding'] || '')
  if (!/\bgzip\b(?!\s*;\s*q=0(?:\.0*)?\s*(?:,|$))/i.test(accepted))
    return sendJson(res, statusCode, payload)
  const body = await gzipAsync(JSON.stringify(payload))
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Encoding': 'gzip',
    'Content-Length': body.length,
    Vary: 'Accept-Encoding'
  })
  res.end(body)
}

function tokensEqual(a, b) {
  const bufA = Buffer.from(a)
  const bufB = Buffer.from(b)
  if (bufA.length !== bufB.length) {
    return false
  }
  return timingSafeEqual(bufA, bufB)
}

function compareTimestamps(a, b) {
  const timeA = Date.parse(a)
  const timeB = Date.parse(b)
  if (!Number.isNaN(timeA) && !Number.isNaN(timeB)) {
    return timeA - timeB
  }
  return a < b ? -1 : a > b ? 1 : 0
}

const VALID_VNDB_LABEL_SYNC_MODES = new Set(['ask', 'automatic', 'disabled'])

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function mergeMetadataPayload(current, incoming, deviceName) {
  const now = new Date().toISOString()
  const incomingDevice = deviceName || 'unknown'
  const mergedMatches = { ...(current.vndbMatches ?? {}) }
  for (const [key, match] of Object.entries(incoming.vndbMatches ?? {})) {
    const prev = mergedMatches[key]
    if (!prev || (match.syncedAt ?? '') >= (prev.syncedAt ?? '')) {
      mergedMatches[key] = match
    }
  }

  const mergedOverrides = {
    ...(current.gameOverrides ?? {}),
    ...(incoming.gameOverrides ?? {})
  }

  const mergedPlaytime = { ...(current.playtime ?? {}) }
  for (const [appName, pt] of Object.entries(incoming.playtime ?? {})) {
    const prev = mergedPlaytime[appName]
    if (!prev) {
      mergedPlaytime[appName] = {
        ...pt,
        ...(pt.lastPlayed ? { lastPlayedDevice: incomingDevice } : {})
      }
    } else {
      const incomingLastWins = Boolean(
        pt.lastPlayed &&
        (!prev.lastPlayed ||
          compareTimestamps(pt.lastPlayed, prev.lastPlayed) > 0)
      )
      const lastPlayed = incomingLastWins
        ? pt.lastPlayed
        : (prev.lastPlayed ?? pt.lastPlayed)
      const lastPlayedDevice = incomingLastWins
        ? incomingDevice
        : prev.lastPlayedDevice
      mergedPlaytime[appName] = {
        firstPlayed:
          prev.firstPlayed && pt.firstPlayed
            ? compareTimestamps(prev.firstPlayed, pt.firstPlayed) < 0
              ? prev.firstPlayed
              : pt.firstPlayed
            : (prev.firstPlayed ?? pt.firstPlayed),
        lastPlayed,
        totalPlayed: Math.max(prev.totalPlayed ?? 0, pt.totalPlayed ?? 0),
        ...(lastPlayedDevice ? { lastPlayedDevice } : {})
      }
    }
  }

  const sessionsById = new Map()
  for (const session of [
    ...(current.readingSessions ?? []),
    ...(incoming.readingSessions ?? [])
  ]) {
    if (session?.id) {
      sessionsById.set(session.id, session)
    }
  }

  const mergedMembership = {}
  const mergedTombstones = {}

  if (isPlainObject(current.categoryTombstones)) {
    for (const [cat, deletedAt] of Object.entries(current.categoryTombstones)) {
      if (typeof deletedAt === 'string' && deletedAt) {
        mergedTombstones[cat] = deletedAt
      }
    }
  }

  if (isPlainObject(current.categoryMembership)) {
    for (const [cat, entries] of Object.entries(current.categoryMembership)) {
      if (!isPlainObject(entries)) continue
      mergedMembership[cat] = {}
      for (const [gameKey, entry] of Object.entries(entries)) {
        if (!isPlainObject(entry) || typeof entry.member !== 'boolean') continue
        mergedMembership[cat][gameKey] = {
          member: entry.member,
          updatedAt:
            typeof entry.updatedAt === 'string' && entry.updatedAt
              ? entry.updatedAt
              : '1970-01-01T00:00:00.000Z',
          device:
            typeof entry.device === 'string' && entry.device
              ? entry.device
              : current.lastDevice || 'unknown'
        }
      }
    }
  } else if (isPlainObject(current.customCategories)) {
    const legacyStamp =
      typeof current.updatedAt === 'string' && current.updatedAt
        ? current.updatedAt
        : '1970-01-01T00:00:00.000Z'
    for (const [cat, games] of Object.entries(current.customCategories)) {
      if (!Array.isArray(games)) continue
      mergedMembership[cat] = {}
      for (const gameKey of games) {
        if (typeof gameKey !== 'string' || !gameKey) continue
        mergedMembership[cat][gameKey] = {
          member: true,
          updatedAt: legacyStamp,
          device: current.lastDevice || 'legacy'
        }
      }
    }
  }

  const hasStructuredCategories =
    isPlainObject(incoming.categoryMembership) ||
    isPlainObject(incoming.categoryTombstones)

  if (hasStructuredCategories) {
    if (isPlainObject(incoming.categoryMembership)) {
      for (const [cat, entries] of Object.entries(
        incoming.categoryMembership
      )) {
        if (!isPlainObject(entries)) continue
        if (!mergedMembership[cat]) {
          mergedMembership[cat] = {}
        }
        for (const [gameKey, entry] of Object.entries(entries)) {
          if (!isPlainObject(entry) || typeof entry.member !== 'boolean') {
            continue
          }
          const incomingEntry = {
            member: entry.member,
            updatedAt:
              typeof entry.updatedAt === 'string' && entry.updatedAt
                ? entry.updatedAt
                : now,
            device:
              typeof entry.device === 'string' && entry.device
                ? entry.device
                : incomingDevice
          }
          const prev = mergedMembership[cat][gameKey]
          if (
            !prev ||
            compareTimestamps(incomingEntry.updatedAt, prev.updatedAt) > 0
          ) {
            mergedMembership[cat][gameKey] = incomingEntry
          }
        }
      }
    }
    if (isPlainObject(incoming.categoryTombstones)) {
      for (const [cat, deletedAt] of Object.entries(
        incoming.categoryTombstones
      )) {
        if (typeof deletedAt !== 'string' || !deletedAt) continue
        const prevDeletedAt = mergedTombstones[cat]
        if (!prevDeletedAt || compareTimestamps(deletedAt, prevDeletedAt) > 0) {
          mergedTombstones[cat] = deletedAt
        }
      }
    }
  } else if (isPlainObject(incoming.customCategories)) {
    // Old client posting plain customCategories only: treat listed games as
    // member=true stamped at request time and never infer removals.
    for (const [cat, games] of Object.entries(incoming.customCategories)) {
      if (!Array.isArray(games)) continue
      if (!mergedMembership[cat]) {
        mergedMembership[cat] = {}
      }
      for (const gameKey of games) {
        if (typeof gameKey !== 'string' || !gameKey) continue
        const prev = mergedMembership[cat][gameKey]
        if (!prev || compareTimestamps(now, prev.updatedAt) > 0) {
          mergedMembership[cat][gameKey] = {
            member: true,
            updatedAt: now,
            device: incomingDevice
          }
        }
      }
    }
  }

  const mergedCategories = {}
  for (const [cat, entries] of Object.entries(mergedMembership)) {
    const tombstoneAt = mergedTombstones[cat]
    const activeGames = []
    for (const [gameKey, entry] of Object.entries(entries)) {
      if (!entry.member) continue
      if (tombstoneAt && compareTimestamps(entry.updatedAt, tombstoneAt) <= 0) {
        continue
      }
      activeGames.push(gameKey)
    }
    if (tombstoneAt && activeGames.length === 0) {
      continue
    }
    mergedCategories[cat] = activeGames
  }

  const currentOrder = Array.isArray(current.customCategoriesOrder)
    ? current.customCategoriesOrder.filter((c) => typeof c === 'string')
    : []
  const currentOrderUpdatedAt =
    typeof current.categoriesOrderUpdatedAt === 'string' &&
    current.categoriesOrderUpdatedAt
      ? current.categoriesOrderUpdatedAt
      : undefined
  const incomingOrder = Array.isArray(incoming.customCategoriesOrder)
    ? incoming.customCategoriesOrder.filter((c) => typeof c === 'string')
    : undefined
  const incomingOrderUpdatedAt =
    typeof incoming.categoriesOrderUpdatedAt === 'string' &&
    incoming.categoriesOrderUpdatedAt
      ? incoming.categoriesOrderUpdatedAt
      : undefined

  let mergedOrderRaw
  let mergedOrderUpdatedAt = currentOrderUpdatedAt
  if (incomingOrder && incomingOrderUpdatedAt) {
    if (
      !currentOrderUpdatedAt ||
      compareTimestamps(incomingOrderUpdatedAt, currentOrderUpdatedAt) > 0
    ) {
      mergedOrderRaw = [...incomingOrder]
      mergedOrderUpdatedAt = incomingOrderUpdatedAt
    } else {
      mergedOrderRaw = [...currentOrder]
    }
  } else if (hasStructuredCategories) {
    mergedOrderRaw = [...currentOrder]
  } else if (incomingOrder) {
    mergedOrderRaw = [...currentOrder, ...incomingOrder]
  } else {
    mergedOrderRaw = [...currentOrder]
  }

  const survivingCategories = Object.keys(mergedCategories)
  const survivingSet = new Set(survivingCategories)
  const orderSet = new Set()
  for (const cat of mergedOrderRaw) {
    if (survivingSet.has(cat)) {
      orderSet.add(cat)
    }
  }
  for (const cat of survivingCategories) {
    orderSet.add(cat)
  }

  const currentSyncMode = VALID_VNDB_LABEL_SYNC_MODES.has(
    current.vndbLabelCategorySyncMode
  )
    ? current.vndbLabelCategorySyncMode
    : undefined
  const currentSyncModeUpdatedAt =
    typeof current.vndbLabelCategorySyncModeUpdatedAt === 'string' &&
    current.vndbLabelCategorySyncModeUpdatedAt
      ? current.vndbLabelCategorySyncModeUpdatedAt
      : undefined
  const incomingSyncMode = VALID_VNDB_LABEL_SYNC_MODES.has(
    incoming.vndbLabelCategorySyncMode
  )
    ? incoming.vndbLabelCategorySyncMode
    : undefined
  const incomingSyncModeUpdatedAt =
    typeof incoming.vndbLabelCategorySyncModeUpdatedAt === 'string' &&
    incoming.vndbLabelCategorySyncModeUpdatedAt
      ? incoming.vndbLabelCategorySyncModeUpdatedAt
      : undefined

  let mergedSyncMode = currentSyncMode
  let mergedSyncModeUpdatedAt = currentSyncModeUpdatedAt
  if (incomingSyncMode) {
    if (!currentSyncMode) {
      mergedSyncMode = incomingSyncMode
      mergedSyncModeUpdatedAt = incomingSyncModeUpdatedAt || now
    } else if (
      incomingSyncModeUpdatedAt &&
      (!currentSyncModeUpdatedAt ||
        compareTimestamps(incomingSyncModeUpdatedAt, currentSyncModeUpdatedAt) >
          0)
    ) {
      mergedSyncMode = incomingSyncMode
      mergedSyncModeUpdatedAt = incomingSyncModeUpdatedAt
    }
  }

  const mergeNamedListMembership = (
    existingList,
    existingMembership,
    incomingList,
    incomingMembership
  ) => {
    const merged = {}
    const legacyStamp =
      typeof current.updatedAt === 'string' && current.updatedAt
        ? current.updatedAt
        : '1970-01-01T00:00:00.000Z'

    if (isPlainObject(existingMembership)) {
      for (const [appName, entry] of Object.entries(existingMembership)) {
        if (
          !appName ||
          !isPlainObject(entry) ||
          typeof entry.member !== 'boolean'
        ) {
          continue
        }
        merged[appName] = {
          member: entry.member,
          title:
            typeof entry.title === 'string' && entry.title
              ? entry.title
              : appName,
          updatedAt:
            typeof entry.updatedAt === 'string' && entry.updatedAt
              ? entry.updatedAt
              : '1970-01-01T00:00:00.000Z',
          device:
            typeof entry.device === 'string' && entry.device
              ? entry.device
              : current.lastDevice || 'unknown'
        }
      }
    } else if (Array.isArray(existingList)) {
      for (const item of existingList) {
        if (!item || typeof item.appName !== 'string' || !item.appName) continue
        merged[item.appName] = {
          member: true,
          title:
            typeof item.title === 'string' && item.title
              ? item.title
              : item.appName,
          updatedAt: legacyStamp,
          device: current.lastDevice || 'legacy'
        }
      }
    }

    if (isPlainObject(incomingMembership)) {
      for (const [appName, entry] of Object.entries(incomingMembership)) {
        if (
          !appName ||
          !isPlainObject(entry) ||
          typeof entry.member !== 'boolean'
        ) {
          continue
        }
        const prev = merged[appName]
        const incomingEntry = {
          member: entry.member,
          title:
            typeof entry.title === 'string' && entry.title
              ? entry.title
              : (prev?.title ?? appName),
          updatedAt:
            typeof entry.updatedAt === 'string' && entry.updatedAt
              ? entry.updatedAt
              : now,
          device:
            typeof entry.device === 'string' && entry.device
              ? entry.device
              : incomingDevice
        }
        if (
          !prev ||
          compareTimestamps(incomingEntry.updatedAt, prev.updatedAt) > 0
        ) {
          merged[appName] = incomingEntry
        }
      }
    } else if (Array.isArray(incomingList)) {
      for (const item of incomingList) {
        if (!item || typeof item.appName !== 'string' || !item.appName) continue
        const prev = merged[item.appName]
        if (!prev || compareTimestamps(now, prev.updatedAt) > 0) {
          merged[item.appName] = {
            member: true,
            title:
              typeof item.title === 'string' && item.title
                ? item.title
                : item.appName,
            updatedAt: now,
            device: incomingDevice
          }
        }
      }
    }

    const active = []
    for (const [appName, entry] of Object.entries(merged)) {
      if (!entry.member) continue
      active.push({ appName, title: entry.title || appName })
    }
    return { active, membership: merged }
  }

  const mergedFavourites = mergeNamedListMembership(
    current.favourites,
    current.favouritesMembership,
    incoming.favourites,
    incoming.favouritesMembership
  )
  const mergedHidden = mergeNamedListMembership(
    current.hidden,
    current.hiddenMembership,
    incoming.hidden,
    incoming.hiddenMembership
  )

  return {
    version: 1,
    updatedAt: now,
    lastDevice: deviceName || 'unknown',
    vndbMatches: mergedMatches,
    gameOverrides: mergedOverrides,
    playtime: mergedPlaytime,
    readingSessions: [...sessionsById.values()].sort((a, b) =>
      String(a.startedAt ?? '').localeCompare(String(b.startedAt ?? ''))
    ),
    customCategories: mergedCategories,
    customCategoriesOrder: [...orderSet],
    categoryMembership: mergedMembership,
    categoryTombstones: mergedTombstones,
    ...(mergedOrderUpdatedAt
      ? { categoriesOrderUpdatedAt: mergedOrderUpdatedAt }
      : {}),
    ...(mergedSyncMode ? { vndbLabelCategorySyncMode: mergedSyncMode } : {}),
    ...(mergedSyncModeUpdatedAt
      ? { vndbLabelCategorySyncModeUpdatedAt: mergedSyncModeUpdatedAt }
      : {}),
    favourites: mergedFavourites.active,
    favouritesMembership: mergedFavourites.membership,
    hidden: mergedHidden.active,
    hiddenMembership: mergedHidden.membership
  }
}

export async function ensureToken(dataDir, providedToken) {
  if (providedToken && providedToken.trim()) {
    return providedToken.trim()
  }
  await mkdir(dataDir, { recursive: true })
  const tokenPath = path.join(dataDir, 'token.txt')
  if (existsSync(tokenPath)) {
    const stored = (await readFile(tokenPath, 'utf8')).trim()
    if (stored) {
      return stored
    }
  }
  const generated = randomBytes(24).toString('hex')
  await writeFile(tokenPath, `${generated}\n`, { mode: 0o600 })
  return generated
}

function createWriteQueue() {
  const pending = new Map()
  return async (key, write) => {
    const previous = pending.get(key) ?? Promise.resolve()
    const next = previous.then(write, write)
    pending.set(key, next)
    try {
      return await next
    } finally {
      if (pending.get(key) === next) pending.delete(key)
    }
  }
}

// Server instances in this process may share the same data directory.
const serializeMetadataWrite = createWriteQueue()

async function readMetadataForUpdate(file) {
  let current
  try {
    current = JSON.parse(await readFile(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw new Error('Cannot read metadata.json', { cause: error })
  }

  // Older files may omit fields. Never merge over a damaged collection.
  const maps = [
    'vndbMatches',
    'gameOverrides',
    'playtime',
    'customCategories',
    'categoryMembership',
    'categoryTombstones',
    'favouritesMembership',
    'hiddenMembership'
  ]
  const lists = [
    'readingSessions',
    'customCategoriesOrder',
    'favourites',
    'hidden'
  ]
  if (
    !isPlainObject(current) ||
    maps.some((key) => key in current && !isPlainObject(current[key])) ||
    lists.some((key) => key in current && !Array.isArray(current[key]))
  ) {
    throw new Error('Invalid metadata.json')
  }
  return current
}

export function createShorekeeperServer(options) {
  const libraryDir = path.resolve(options.libraryDir)
  const dataDir = path.resolve(options.dataDir)
  const token = options.token
  const hostName = options.hostName || os.hostname()
  const smbShareHint = options.smbShareHint || ''
  const autoExtract = Boolean(options.autoExtract)
  const defaultArchivePasswords = Array.isArray(options.archivePasswords)
    ? options.archivePasswords
        .filter(
          (p) =>
            typeof p === 'string' &&
            p.trim().length > 0 &&
            p.trim().length <= MAX_ARCHIVE_PASSWORD_LENGTH
        )
        .map((p) => p.trim())
        .filter((p, idx, arr) => arr.indexOf(p) === idx)
        .slice(0, MAX_ARCHIVE_PASSWORDS)
    : parseArchivePasswordsEnv(
        options.archivePasswords !== undefined
          ? options.archivePasswords
          : process.env.SHOREKEEPER_ARCHIVE_PASSWORDS
      )

  const metadataPath = path.join(dataDir, 'metadata.json')
  const savesDir = path.join(dataDir, 'saves')
  const serializeSaveWrite = createWriteQueue()
  const screenshotsDir = path.join(dataDir, 'screenshots')
  const screenshotsIndexPath = path.join(screenshotsDir, 'index.json')
  const backupsDir = path.join(dataDir, 'backups')

  async function receiveTempSaveZip(
    req,
    res,
    tempPath,
    maxBytes = 128 * 1024 * 1024
  ) {
    const hasher = createHash('sha256')
    let sizeBytes = 0
    const output = createWriteStream(tempPath, { flags: 'wx' })
    try {
      await pipeline(
        req,
        async function* (source) {
          for await (const chunk of source) {
            sizeBytes += chunk.length
            if (sizeBytes > maxBytes) {
              const err = new Error('Payload too large')
              err.statusCode = 413
              throw err
            }
            hasher.update(chunk)
            yield chunk
          }
        },
        output
      )
      if (!req.complete || res.destroyed) {
        throw new Error('Upload interrupted')
      }
      return { hash: hasher.digest('hex'), sizeBytes }
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => {})
      throw error
    }
  }

  async function writeJsonAtomic(targetPath, payload) {
    const tempPath = path.join(
      path.dirname(targetPath),
      `.${path.basename(targetPath)}.${randomUUID()}.tmp`
    )
    try {
      await writeFile(tempPath, JSON.stringify(payload, null, 2), 'utf8')
      await rename(tempPath, targetPath)
    } catch (error) {
      await rm(tempPath, { force: true }).catch(() => {})
      throw error
    }
  }

  function parseBackupFileName(rawName) {
    let decoded = ''
    try {
      decoded = decodeURIComponent(rawName).trim()
    } catch {
      return null
    }
    if (
      !decoded ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('..') ||
      decoded.includes('\0') ||
      decoded.startsWith('.') ||
      !decoded.toLowerCase().endsWith('.zip')
    ) {
      return null
    }
    return decoded
  }

  const detectEngineFn = options.detectEngine ?? detectFolderEngine
  const extractorFn = options.runArchiveExtractor ?? runArchiveExtractor
  const events = createCatalogEvents(libraryDir, dataDir)
  const catalog = createCatalog(
    libraryDir,
    detectEngineFn,
    dataDir,
    events.changed
  )
  const hub = createWalkthroughHub({
    dataDir,
    phoneToken: options.phoneToken,
    phoneDir: options.phoneDir,
    ssePingMs: options.ssePingMs
  })
  // Mounted after the bearer check below; token is passed as a second guard.
  const handleToolsRequest = createToolsRoutes({ dataDir, token })
  const handleGameFilesRequest = createGameFilesRoutes({
    dataDir,
    libraryDir,
    catalog
  })
  const publishFolder = createFolderPublisher(libraryDir, detectEngineFn)
  const reviews = createExtractionReviews(publishFolder, catalog)
  const extracting = new Set()
  async function extract(extractOptions) {
    const key = extractOptions.archiveName
    if (extracting.has(key))
      throw Object.assign(
        new Error('This archive is already being extracted.'),
        { statusCode: 409 }
      )
    extracting.add(key)
    try {
      return await extractArchiveOnServer({
        ...extractOptions,
        publishFolder,
        extractorFn
      })
    } finally {
      extracting.delete(key)
      if (!extractOptions.prepareReview) catalog.invalidate()
    }
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://localhost')
      const pathname = url.pathname
      const method = req.method || 'GET'

      if (pathname === '/api/ping' && method === 'GET') {
        return sendJson(res, 200, { ok: true, service: 'shorekeeper' })
      }

      const authHeader = req.headers.authorization || ''
      const bearer = authHeader.startsWith('Bearer ')
        ? authHeader.slice(7).trim()
        : ''
      const hasBearer = Boolean(bearer && tokensEqual(bearer, token))

      if (hub.isPhoneScopedPath(pathname)) {
        await hub.handlePhoneScopedRequest(req, res, url, hasBearer)
        return
      }

      if (!hasBearer) {
        return sendJson(res, 401, { error: 'Unauthorized' })
      }

      const deviceName = String(req.headers['x-heroic-device'] || 'unknown')

      if (await hub.handleBearerRequest(req, res, url, deviceName)) {
        return
      }

      if (await handleToolsRequest(req, res, pathname, method)) {
        return
      }

      if (await handleGameFilesRequest(req, res, url, method)) {
        return
      }

      if (pathname === '/api/health' && method === 'GET') {
        const { items } = await catalog.read()
        const meta = await readJsonFile(metadataPath, {})
        return sendJson(res, 200, {
          ok: true,
          service: 'shorekeeper',
          version: '1.0.0',
          hostName,
          smbShareHint,
          libraryCount: items.length,
          metadataUpdatedAt: meta.updatedAt ?? null
        })
      }

      if (pathname === '/api/catalog/events' && method === 'GET') {
        return events.subscribe(res)
      }
      if (pathname === '/api/catalog' && method === 'GET') {
        const { items, revision, stamp } = await catalog.read()
        // Duplicate notifications skip both the directory walk and the metadata file.
        if (url.searchParams.get('live') === '1') {
          if (stamp === undefined)
            return sendJson(res, 503, { error: 'Library unavailable' })
          const metaStamp = await modificationTime(metadataPath)
          const etag = `"${revision}-${metaStamp ?? 'none'}"`
          res.setHeader('ETag', etag)
          res.setHeader('Cache-Control', 'private, no-cache')
          if (req.headers['if-none-match'] === etag) {
            res.writeHead(304)
            return res.end()
          }
          const { customCategories, customCategoriesOrder, updatedAt } =
            metaStamp === undefined
              ? {}
              : JSON.parse(await readFile(metadataPath, 'utf8'))
          return sendJson(res, 200, {
            items,
            customCategories,
            customCategoriesOrder,
            metadataUpdatedAt: updatedAt ?? null
          })
        }
        const meta = await readJsonFile(metadataPath, {})
        return sendJson(res, 200, {
          hostName,
          smbShareHint,
          items,
          metadataUpdatedAt: meta.updatedAt ?? null
        })
      }

      const manifestMatch = pathname.match(/^\/api\/games\/([^/]+)\/manifest$/)
      if (manifestMatch && method === 'GET') {
        const gameId = decodeURIComponent(manifestMatch[1])
        const entry = (await catalog.read()).byId.get(gameId)
        if (!entry) {
          return sendJson(res, 404, { error: 'Game not found' })
        }
        const gameFullPath = safeResolveUnder(libraryDir, entry.relativePath)
        if (!gameFullPath || !existsSync(gameFullPath)) {
          return sendJson(res, 404, { error: 'Game path missing' })
        }
        if (entry.isArchive) {
          return sendJson(res, 200, {
            id: entry.id,
            title: entry.title,
            isArchive: true,
            files: await archiveFiles(libraryDir, entry[archiveParts])
          })
        }
        const files = await walkDirectory(gameFullPath)
        // Ordinary catalog and download requests never need to read game
        // contents. Offload asks for fresh digests before deleting a copy.
        if (url.searchParams.get('verify') === '1') {
          for (const file of files) {
            if (res.destroyed) return
            const filename = path.join(gameFullPath, file.relativePath)
            const before = await lstat(filename)
            if (!before.isFile() || before.size !== file.size) {
              return sendJson(res, 409, {
                error: 'Game changed during verification'
              })
            }
            file.sha256 = await fileDigest(filename)
            const after = await lstat(filename)
            if (
              before.ino !== after.ino ||
              before.dev !== after.dev ||
              before.ctimeMs !== after.ctimeMs ||
              before.mtimeMs !== after.mtimeMs ||
              after.size !== before.size
            ) {
              return sendJson(res, 409, {
                error: 'Game changed during verification'
              })
            }
          }
        }
        return sendJson(res, 200, {
          id: entry.id,
          title: entry.title,
          isArchive: false,
          files
        })
      }

      const fileMatch = pathname.match(/^\/api\/games\/([^/]+)\/file$/)
      if (fileMatch && method === 'GET') {
        const gameId = decodeURIComponent(fileMatch[1])
        const relParam = url.searchParams.get('path') || ''
        const entry = (await catalog.read()).byId.get(gameId)
        if (!entry) {
          return sendJson(res, 404, { error: 'Game not found' })
        }
        const gameRoot = entry.isArchive
          ? libraryDir
          : safeResolveUnder(libraryDir, entry.relativePath)
        if (!gameRoot) {
          return sendJson(res, 400, { error: 'Invalid path' })
        }
        const requestedPath =
          relParam || (entry.isArchive ? entry.relativePath : '')
        if (entry.isArchive && !entry[archiveParts].includes(requestedPath)) {
          return sendJson(res, 404, { error: 'Unknown archive volume' })
        }
        const fullFilePath = safeResolveUnder(gameRoot, requestedPath)
        if (!fullFilePath || !existsSync(fullFilePath)) {
          return sendJson(res, 404, { error: 'File not found' })
        }
        const fileStat = await lstat(fullFilePath)
        if (!fileStat.isFile()) {
          return sendJson(res, 400, { error: 'Not a file' })
        }

        const range = req.headers.range
        if (range) {
          const match = range.match(/^bytes=(\d+)-(\d*)$/)
          if (!match) {
            res.writeHead(416, {
              'Content-Range': `bytes */${fileStat.size}`
            })
            return res.end()
          }
          const start = Number(match[1])
          const end = match[2] ? Number(match[2]) : fileStat.size - 1
          if (start >= fileStat.size || end >= fileStat.size || start > end) {
            res.writeHead(416, {
              'Content-Range': `bytes */${fileStat.size}`
            })
            return res.end()
          }
          res.writeHead(206, {
            'Content-Type': 'application/octet-stream',
            'Content-Range': `bytes ${start}-${end}/${fileStat.size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': end - start + 1
          })
          await pipeline(createReadStream(fullFilePath, { start, end }), res)
          return
        }

        res.writeHead(200, {
          'Content-Type': 'application/octet-stream',
          'Accept-Ranges': 'bytes',
          'Content-Length': fileStat.size
        })
        await pipeline(createReadStream(fullFilePath), res)
        return
      }

      if (pathname === '/api/games/upload-manifest' && method === 'GET') {
        const folderName = sanitizeFolderName(
          url.searchParams.get('folder') || ''
        )
        if (!folderName) {
          return sendJson(res, 400, { error: 'Invalid folder name' })
        }
        const gameDir = safeResolveUnder(libraryDir, folderName)
        if (!gameDir) {
          return sendJson(res, 400, { error: 'Invalid folder path' })
        }
        if (!existsSync(gameDir)) {
          return sendJson(res, 200, { folderName, files: [] })
        }
        const files = await walkDirectory(gameDir)
        return sendJson(res, 200, { folderName, files })
      }

      if (pathname === '/api/games/upload-file' && method === 'PUT') {
        const folderName = sanitizeFolderName(
          url.searchParams.get('folder') || ''
        )
        const relParam = url.searchParams.get('path') || ''
        if (!folderName || !relParam) {
          return sendJson(res, 400, {
            error: 'Missing folder or relative file path'
          })
        }
        const gameDir = safeResolveUnder(libraryDir, folderName)
        if (!gameDir) {
          return sendJson(res, 400, { error: 'Invalid folder path' })
        }
        const targetFile = safeResolveUnder(gameDir, relParam)
        if (!targetFile || targetFile === gameDir) {
          return sendJson(res, 400, { error: 'Invalid file path' })
        }
        await mkdir(path.dirname(targetFile), { recursive: true })
        await receiveFile(req, res, targetFile)
        const info = await stat(targetFile)
        return sendJson(res, 200, {
          ok: true,
          relativePath: relParam,
          size: info.size
        })
      }

      if (pathname === '/api/games/upload-finalize' && method === 'POST') {
        const rawBody = await readBodyBuffer(req, 1024 * 1024)
        const body = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {}
        const folderName = sanitizeFolderName(body.folderName || '')
        if (!folderName) {
          return sendJson(res, 400, { error: 'Invalid folder name' })
        }
        const gameDir = safeResolveUnder(libraryDir, folderName)
        if (!gameDir || !existsSync(gameDir)) {
          return sendJson(res, 404, { error: 'Uploaded game folder not found' })
        }
        // Use the same launcher pins and stable IDs as the live catalog.
        // Older clients without a linked game ID may only select the primary.
        catalog.invalidate()
        const { items, byId } = await catalog.read()
        const game = body.gameId
          ? byId.get(body.gameId)
          : items.find(
              (item) => item.relativePath === folderName && !item[launcherIndex]
            )
        if (!game || game.isArchive || game.relativePath !== folderName) {
          return sendJson(res, 409, {
            error:
              'The uploaded folder no longer matches the catalog launcher. Refresh the library before retrying.'
          })
        }
        return sendJson(res, 200, { ok: true, game })
      }

      const reviewMatch = pathname.match(
        /^\/api\/archives\/reviews\/([a-f0-9-]+)$/
      )
      if (reviewMatch && method === 'DELETE') {
        await reviews.discard(reviewMatch[1])
        return sendJson(res, 200, { ok: true })
      }
      if (reviewMatch && method === 'POST') {
        const body = JSON.parse(
          (await readBodyBuffer(req, 65536)).toString('utf8')
        )
        return sendJson(res, 200, {
          ok: true,
          ...(await reviews.publish(reviewMatch[1], body))
        })
      }

      const extractMatch = pathname.match(
        /^\/api\/games\/([^/]+)\/(extract|prepare-extraction)$/
      )
      if (extractMatch && method === 'POST') {
        const gameId = decodeURIComponent(extractMatch[1])
        const entry = (await catalog.read()).byId.get(gameId)
        if (!entry) {
          return sendJson(res, 404, { error: 'Game not found' })
        }
        if (!entry.isArchive) {
          return sendJson(res, 400, { error: 'Game is already extracted' })
        }
        const rawBody = await readBodyBuffer(req, 1024 * 1024)
        const body = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {}
        const passwords = validateExtractPasswords(body)
        const result = await extract({
          libraryDir,
          archiveName: entry.relativePath,
          volumes: entry[archiveParts],
          destinationName: body.destinationName,
          prepareReview:
            extractMatch[2] === 'prepare-extraction'
              ? reviews.prepare
              : undefined,
          passwords,
          deleteArchive: Boolean(body.deleteArchive)
        })
        return sendJson(res, 200, {
          ok: true,
          review: result.review,
          game: result.game,
          deletedArchive: result.deletedArchive
        })
      }

      if (pathname === '/api/archives/preflight' && method === 'POST') {
        const body = JSON.parse(
          (await readBodyBuffer(req, 8192)).toString('utf8')
        )
        const filename = sanitizeArchiveFilename(body.filename)
        if (
          !filename ||
          !Number.isSafeInteger(body.uploadBytes) ||
          body.uploadBytes < 0
        ) {
          return sendJson(res, 400, {
            error: 'Invalid archive preflight request'
          })
        }
        const destination = sanitizeFolderName(stripArchiveExtension(filename))
        if (!destination)
          return sendJson(res, 400, {
            error: 'Invalid destination folder name'
          })
        if (
          body.reviewFolders !== true &&
          existsSync(path.join(libraryDir, destination))
        ) {
          return sendJson(res, 409, {
            error: 'Destination folder "' + destination + '" already exists'
          })
        }
        await mkdir(libraryDir, { recursive: true })
        const { bavail, bsize } = await statfs(libraryDir)
        if (body.uploadBytes > bavail * bsize) {
          return sendJson(res, 507, {
            error: 'Not enough space on Shorekeeper for the archive upload'
          })
        }
        if (body.rarVersion === 5 || body.rarVersion === 4) {
          await checkRarDecoder(body.rarVersion)
        }
        return sendJson(res, 200, { ok: true })
      }

      const archiveUploadMatch = pathname.match(/^\/api\/archives\/([^/]+)$/)
      if (archiveUploadMatch && method === 'PUT') {
        const rawFilename = decodeURIComponent(archiveUploadMatch[1])
        const safeFilename = sanitizeArchiveFilename(rawFilename)
        if (!safeFilename) {
          return sendJson(res, 400, {
            error:
              'Invalid archive filename (must be .zip, .7z, .rar, .tar.gz, .tar.xz, or a numbered volume with no path separators)'
          })
        }
        await mkdir(libraryDir, { recursive: true })
        const finalArchivePath = safeResolveUnder(libraryDir, safeFilename)
        if (!finalArchivePath) {
          return sendJson(res, 400, { error: 'Invalid archive path' })
        }
        const part = archivePart(safeFilename)
        let volumes = [safeFilename]
        if (part?.number === 1) {
          const entries = await readdir(libraryDir, { withFileTypes: true })
          // Validate the proposed set before making the first part visible.
          if (!entries.some((entry) => entry.name === safeFilename)) {
            entries.push({ name: safeFilename, isFile: () => true })
          }
          const group = groupVolumes(entries).get(part.signature)
          const expected = url.searchParams.get('parts')
          if (
            !completeVolumes(group) ||
            (expected && group.length !== Number(expected))
          ) {
            return sendJson(res, 400, {
              error: 'Missing or unexpected archive volumes'
            })
          }
          volumes = group.map((volume) => volume.name)
        }
        await receiveFile(req, res, finalArchivePath, publishArchive)
        catalog.invalidate()
        const uploaded = archiveItem(
          safeFilename,
          await archiveFiles(libraryDir, volumes)
        )

        const extractParam = url.searchParams.get('extract')
        const shouldExtract =
          extractParam === '1' || (extractParam !== '0' && autoExtract)
        if (shouldExtract && (!part || part.number === 1)) {
          const headerPassword = String(req.headers['x-archive-password'] || '')
          const passwords = headerPassword
            ? [headerPassword]
            : defaultArchivePasswords
          const deleteArchive = url.searchParams.get('deleteArchive') === '1'
          const result = await extract({
            libraryDir,
            archiveName: safeFilename,
            volumes,
            passwords,
            deleteArchive
          })
          return sendJson(res, 200, {
            ok: true,
            uploaded,
            extracted: result.game,
            deletedArchive: result.deletedArchive
          })
        }

        return sendJson(res, 200, { ok: true, uploaded })
      }

      if (pathname === '/api/metadata' && method === 'GET') {
        const meta = await readJsonFile(metadataPath, {
          version: 1,
          updatedAt: null,
          vndbMatches: {},
          gameOverrides: {},
          playtime: {},
          readingSessions: [],
          customCategories: {},
          customCategoriesOrder: [],
          categoryMembership: {},
          categoryTombstones: {}
        })
        return await sendCompressedJson(req, res, 200, meta)
      }

      if (pathname === '/api/metadata' && method === 'POST') {
        const body = await readBodyBuffer(req, 32 * 1024 * 1024)
        const incoming = JSON.parse(body.toString('utf8'))
        const merged = await serializeMetadataWrite(metadataPath, async () => {
          const current = await readMetadataForUpdate(metadataPath)
          const updated = mergeMetadataPayload(current, incoming, deviceName)
          await mkdir(dataDir, { recursive: true })
          await writeJsonAtomic(metadataPath, updated)
          events.changed()
          return updated
        })
        return await sendCompressedJson(req, res, 200, merged)
      }

      const saveMetaMatch = pathname.match(/^\/api\/saves\/([^/]+)\/meta$/)
      if (saveMetaMatch && method === 'GET') {
        const appKey = sanitizeSegment(decodeURIComponent(saveMetaMatch[1]))
        const metaFile = path.join(savesDir, `${appKey}.json`)
        const saveMeta = await readJsonFile(metaFile, null)
        if (!saveMeta) {
          return sendJson(res, 404, { error: 'No saves found' })
        }
        return sendJson(res, 200, saveMeta)
      }

      const saveMatch = pathname.match(/^\/api\/saves\/([^/]+)$/)
      if (saveMatch) {
        const appKey = sanitizeSegment(decodeURIComponent(saveMatch[1]))
        const zipFile = path.join(savesDir, `${appKey}.zip`)
        const metaFile = path.join(savesDir, `${appKey}.json`)

        if (method === 'GET') {
          if (!existsSync(zipFile)) {
            return sendJson(res, 404, { error: 'No saves found' })
          }
          const info = await stat(zipFile)
          const saveMeta = await readJsonFile(metaFile, {})
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Length': info.size,
            'X-Save-Hash': saveMeta.hash || '',
            'X-Save-Updated-At': saveMeta.updatedAt || ''
          })
          return createReadStream(zipFile).pipe(res)
        }

        if (method === 'PUT') {
          const baseHash = String(req.headers['x-base-hash'] || '')
          const force = url.searchParams.get('force') === '1'
          const preMeta = await readJsonFile(metaFile, null)
          if (!force && preMeta?.hash && baseHash !== preMeta.hash) {
            return sendJson(res, 409, {
              error: 'Save conflict',
              remote: preMeta
            })
          }

          await mkdir(savesDir, { recursive: true })
          const tempZip = path.join(
            savesDir,
            `.${appKey}.${randomUUID()}.zip.tmp`
          )
          let tempZipMoved = false
          try {
            const { hash, sizeBytes } = await receiveTempSaveZip(
              req,
              res,
              tempZip,
              128 * 1024 * 1024
            )
            const result = await serializeSaveWrite(appKey, async () => {
              const currentMeta = await readJsonFile(metaFile, null)
              if (
                !force &&
                currentMeta?.hash &&
                baseHash !== currentMeta.hash
              ) {
                return {
                  status: 409,
                  body: {
                    error: 'Save conflict',
                    remote: currentMeta
                  }
                }
              }

              const historyDir = path.join(savesDir, 'history', appKey)
              let keptOldCopy = false
              if (existsSync(zipFile)) {
                const oldHash =
                  typeof currentMeta?.hash === 'string' && currentMeta.hash
                    ? currentMeta.hash
                    : createHash('sha256')
                        .update(await readFile(zipFile))
                        .digest('hex')
                if (oldHash !== hash) {
                  const oldUpdatedAt =
                    typeof currentMeta?.updatedAt === 'string' &&
                    currentMeta.updatedAt
                      ? currentMeta.updatedAt
                      : (await stat(zipFile)).mtime.toISOString()
                  const stamp = oldUpdatedAt.replace(/[:.]/g, '-')
                  const historyFile = path.join(
                    historyDir,
                    `${stamp}-${oldHash.slice(0, 8)}.zip`
                  )
                  await mkdir(historyDir, { recursive: true })
                  const historyTemp = path.join(
                    historyDir,
                    `.${appKey}.${randomUUID()}.zip.tmp`
                  )
                  try {
                    await copyFile(zipFile, historyTemp)
                    await rename(historyTemp, historyFile)
                    keptOldCopy = true
                  } catch (error) {
                    await rm(historyTemp, { force: true }).catch(() => {})
                    throw error
                  }
                }
              }

              const prevMs =
                typeof currentMeta?.updatedAt === 'string'
                  ? Date.parse(currentMeta.updatedAt)
                  : Number.NaN
              const nowMs = Date.now()
              const nextMs =
                !Number.isNaN(prevMs) && prevMs >= nowMs ? prevMs + 1 : nowMs
              const nextMeta = {
                appName: decodeURIComponent(saveMatch[1]),
                hash,
                sizeBytes,
                updatedAt: new Date(nextMs).toISOString(),
                deviceName
              }

              await rename(tempZip, zipFile)
              tempZipMoved = true
              await writeJsonAtomic(metaFile, nextMeta)

              if (keptOldCopy) {
                const historyEntries = (
                  await readdir(historyDir, { withFileTypes: true })
                )
                  .filter(
                    (entry) =>
                      entry.isFile() &&
                      !entry.name.startsWith('.') &&
                      entry.name.endsWith('.zip')
                  )
                  .map((entry) => entry.name)
                  .sort()
                while (historyEntries.length > 10) {
                  const oldest = historyEntries.shift()
                  if (oldest) {
                    await rm(path.join(historyDir, oldest), { force: true })
                  }
                }
              }

              return { status: 200, body: nextMeta }
            })
            if (!res.destroyed && !res.headersSent) {
              return sendJson(res, result.status, result.body)
            }
            return
          } finally {
            if (!tempZipMoved) {
              await rm(tempZip, { force: true }).catch(() => {})
            }
          }
        }
      }

      if (pathname === '/api/screenshots' && method === 'GET') {
        const list = await readJsonFile(screenshotsIndexPath, [])
        return sendJson(res, 200, { items: list })
      }

      const shotFileMatch = pathname.match(
        /^\/api\/screenshots\/([^/]+)\/file$/
      )
      if (shotFileMatch && method === 'GET') {
        const shotId = sanitizeSegment(decodeURIComponent(shotFileMatch[1]))
        const filePath = path.join(screenshotsDir, `${shotId}.png`)
        if (!existsSync(filePath)) {
          return sendJson(res, 404, { error: 'Screenshot not found' })
        }
        const info = await stat(filePath)
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': info.size
        })
        return createReadStream(filePath).pipe(res)
      }

      if (pathname === '/api/screenshots' && method === 'POST') {
        const body = await readBodyBuffer(req, 24 * 1024 * 1024)
        const payload = JSON.parse(body.toString('utf8'))
        if (!payload?.id || !payload?.pngBase64) {
          return sendJson(res, 400, { error: 'Missing id or pngBase64' })
        }
        const shotId = sanitizeSegment(payload.id)
        const pngBuffer = Buffer.from(payload.pngBase64, 'base64')
        await mkdir(screenshotsDir, { recursive: true })
        await writeFile(path.join(screenshotsDir, `${shotId}.png`), pngBuffer)

        const current = await readJsonFile(screenshotsIndexPath, [])
        const filtered = current.filter((item) => item.id !== shotId)
        const record = {
          id: shotId,
          appName: String(payload.appName || ''),
          runner: String(payload.runner || 'sideload'),
          title: String(payload.title || ''),
          fileName: String(payload.fileName || `${shotId}.png`),
          capturedAt: String(payload.capturedAt || new Date().toISOString()),
          width: payload.width,
          height: payload.height,
          deviceName
        }
        const updated = [record, ...filtered]
        await writeFile(
          screenshotsIndexPath,
          JSON.stringify(updated, null, 2),
          'utf8'
        )
        return sendJson(res, 200, record)
      }

      if (pathname === '/api/backups' && method === 'GET') {
        if (!existsSync(backupsDir)) {
          return sendJson(res, 200, { items: [] })
        }
        const entries = await readdir(backupsDir, { withFileTypes: true })
        const items = []
        for (const entry of entries) {
          if (
            !entry.isFile() ||
            entry.name.startsWith('.') ||
            !entry.name.toLowerCase().endsWith('.zip')
          ) {
            continue
          }
          const zipPath = path.join(backupsDir, entry.name)
          const metaPath = `${zipPath}.meta.json`
          const info = await stat(zipPath)
          const meta = await readJsonFile(metaPath, {})
          items.push({
            fileName: entry.name,
            sizeBytes: info.size,
            createdAt:
              typeof meta?.createdAt === 'string'
                ? meta.createdAt
                : info.mtime.toISOString(),
            deviceName:
              typeof meta?.deviceName === 'string'
                ? meta.deviceName
                : undefined,
            platform:
              typeof meta?.platform === 'string' ? meta.platform : undefined,
            heroicVersion:
              typeof meta?.heroicVersion === 'string'
                ? meta.heroicVersion
                : undefined,
            stages: Array.isArray(meta?.stages)
              ? meta.stages.filter((s) => typeof s === 'string')
              : undefined
          })
        }
        items.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        return sendJson(res, 200, { items })
      }

      const backupMatch = pathname.match(/^\/api\/backups\/([^/]+)$/)
      if (backupMatch) {
        const fileName = parseBackupFileName(backupMatch[1])
        if (!fileName) {
          return sendJson(res, 400, { error: 'Invalid backup filename' })
        }
        const zipPath = path.join(backupsDir, fileName)
        const metaPath = `${zipPath}.meta.json`

        if (method === 'PUT') {
          await mkdir(backupsDir, { recursive: true })
          await receiveFile(req, res, zipPath)
          const info = await stat(zipPath)
          const stagesHeader = String(req.headers['x-shorekeeper-stages'] || '')
          const stages = stagesHeader
            .split(',')
            .map((s) => s.trim())
            .filter(Boolean)
          const record = {
            fileName,
            sizeBytes: info.size,
            createdAt: new Date().toISOString(),
            deviceName:
              String(req.headers['x-heroic-device'] || '').trim() || deviceName,
            platform:
              String(req.headers['x-shorekeeper-platform'] || '').trim() ||
              undefined,
            heroicVersion:
              String(req.headers['x-shorekeeper-version'] || '').trim() ||
              undefined,
            stages: stages.length > 0 ? stages : undefined
          }
          await writeFile(metaPath, JSON.stringify(record, null, 2), 'utf8')
          events.backupsChanged()
          return sendJson(res, 201, record)
        }

        if (method === 'GET') {
          if (!existsSync(zipPath)) {
            return sendJson(res, 404, { error: 'Backup not found' })
          }
          const info = await stat(zipPath)
          res.writeHead(200, {
            'Content-Type': 'application/zip',
            'Content-Length': info.size
          })
          return createReadStream(zipPath).pipe(res)
        }

        if (method === 'DELETE') {
          if (!existsSync(zipPath)) {
            return sendJson(res, 404, { error: 'Backup not found' })
          }
          await rm(zipPath, { force: true })
          await rm(metaPath, { force: true })
          events.backupsChanged()
          return sendJson(res, 200, { ok: true, fileName })
        }
      }

      return sendJson(res, 404, { error: 'Not found' })
    } catch (error) {
      if (res.destroyed || res.headersSent) return
      const statusCode =
        typeof error?.statusCode === 'number' ? error.statusCode : 500
      const message = error instanceof Error ? error.message : String(error)
      sendJson(res, statusCode, { error: message })
    }
  })

  // Allow multi-GB streaming uploads/downloads and long 7z extractions without
  // hitting Node's default 5-minute requestTimeout.
  server.requestTimeout = 0
  server.setTimeout(0)
  server.headersTimeout = 60_000
  server.keepAliveTimeout = 65_000

  server.on('close', () => {
    reviews.close()
    events.stop()
    hub.closeAllSseClients()
  })

  return server
}
