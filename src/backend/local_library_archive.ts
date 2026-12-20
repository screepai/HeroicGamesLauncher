import { randomUUID } from 'crypto'
import { promises as fs } from 'fs'
import { tmpdir } from 'os'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep
} from 'path'

import { path7z } from '7zip-bin-full'
import { filesize } from 'filesize'
import sanitizeFilename from 'sanitize-filename'

import {
  getArchivePart,
  getArchiveExtension,
  getArchivePasswordCandidates,
  getArchiveTitle,
  isCompressedTarArchive
} from 'common/local_library_archive'
import type {
  LocalLibraryArchiveEntry,
  LocalLibraryArchiveExtractionProgress,
  LocalLibraryArchiveInfo,
  LocalLibraryArchiveSpaceCheck,
  LocalLibraryWatchEntry
} from 'common/types'

import { archiveSourceSignature } from './archive/source'
import { runTwoStageTarCommand } from './archive/tarPipeline'
import {
  inspectZipCp932,
  renameCp932ExtractedTree,
  type Cp932ZipInspection
} from './archive/zipEncoding'
import { GlobalConfig } from './config'
import { fixAsarPath } from './constants/paths'
import { logWarning, LogPrefix } from './logger'
import { spawnAsync } from './utils'

type ExtractArchiveOptions = {
  archivePath: string
  cleanupPath?: string
  destinationDirectory?: string
  destinationName: string
  password?: string
  rootPath?: string
  selectedPaths: string[]
  onBeforePathCreated?: (path: string) => void
  onProgress?: (progress: LocalLibraryArchiveExtractionProgress) => void
}

type ArchiveExtractionPlan = {
  archivePath: string
  cleanupPath?: string
  cp932?: Cp932ZipInspection
  destinationName: string
  destinationPath: string
  entries: LocalLibraryArchiveEntry[]
  isCompressedTar: boolean
  rawPathsByPath: Map<string, string>
  rootPath?: string
  selectedPaths: Set<string>
  stagingPath: string
}

type DetailedArchiveListing = {
  archiveInfo: LocalLibraryArchiveInfo
  cp932?: Cp932ZipInspection
  entries: LocalLibraryArchiveEntry[]
  isCompressedTar: boolean
  rawPathsByPath: Map<string, string>
}

const PASSWORD_ERROR_PATTERN =
  /cannot open encrypted archive|wrong password|data error in encrypted file/i
const INCOMPLETE_ARCHIVE_ERROR_PATTERN =
  /unexpected end of archive|missing volume|cannot find volume/i
const BACKSPACE_CHARACTER = String.fromCharCode(8)
const EXTRACTION_CANCELLED_MESSAGE = 'Archive extraction was cancelled'
const SPACE_CHECK_HEADROOM_FACTOR = 1.05
const SPACE_CHECK_SAFETY_MARGIN_BYTES = 256 * 1024 * 1024
const MAX_REMEMBERED_ARCHIVE_PASSWORDS = 100

type ArchivePasswordSource = 'saved' | 'entered'
type RememberedArchivePassword = {
  password: string
  source: ArchivePasswordSource
}

const rememberedArchivePasswords = new Map<string, RememberedArchivePassword>()

function rememberArchivePassword(
  resolvedFirstPartPath: string,
  password: string,
  source: ArchivePasswordSource
): void {
  if (!password) {
    return
  }
  rememberedArchivePasswords.delete(resolvedFirstPartPath)
  rememberedArchivePasswords.set(resolvedFirstPartPath, { password, source })
  while (rememberedArchivePasswords.size > MAX_REMEMBERED_ARCHIVE_PASSWORDS) {
    const oldestKey = rememberedArchivePasswords.keys().next().value
    if (oldestKey === undefined) {
      break
    }
    rememberedArchivePasswords.delete(oldestKey)
  }
}

async function getLocalLibraryArchivePasswordSource(
  archivePath: string
): Promise<ArchivePasswordSource | null> {
  const directKey = resolve(archivePath)
  const directHit = rememberedArchivePasswords.get(directKey)
  if (directHit) {
    return directHit.source
  }
  try {
    const archiveInfo = await inspectLocalLibraryArchive(archivePath)
    return (
      rememberedArchivePasswords.get(resolve(archiveInfo.archivePath))
        ?.source ?? null
    )
  } catch {
    return null
  }
}

function clearRememberedArchivePasswords(): void {
  rememberedArchivePasswords.clear()
}

function isPasswordErrorOutput(stdout: string, stderr: string): boolean {
  return PASSWORD_ERROR_PATTERN.test(`${stdout}\n${stderr}`)
}

function getSavedArchivePasswordCandidates(): string[] {
  return getArchivePasswordCandidates(
    GlobalConfig.get().getSettings().archivePasswords
  )
}

// SECURITY NOTE: 7-Zip only accepts the password through the `-p` switch in
// non-interactive mode. Reading it from a piped stdin does not work reliably:
// 7z.exe on Windows reads the password prompt from the console device (not
// from stdin), so a piped password is ignored and the archive is reported as
// "Wrong password". As a result the password is visible in the process
// argument list (e.g. `ps` or Task Manager) for the lifetime of the 7z child
// process. Do not log these arguments.
function getArchivePasswordArgument(password?: string): string {
  return `-p${password ?? ''}`
}

function getArchiveCommandError(
  stdout: string,
  stderr: string,
  fallbackMessage: string
): Error {
  const commandOutput = stderr.trim() || stdout.trim()
  const combinedOutput = `${stdout}\n${stderr}`
  if (PASSWORD_ERROR_PATTERN.test(combinedOutput)) {
    return new Error('Archive password is required or incorrect')
  }
  if (INCOMPLETE_ARCHIVE_ERROR_PATTERN.test(combinedOutput)) {
    return new Error(
      'The archive is incomplete. Add the remaining parts and try again.'
    )
  }

  return new Error(commandOutput || fallbackMessage)
}

async function inspectLocalLibraryArchive(
  archivePath: string
): Promise<LocalLibraryArchiveInfo> {
  const archiveStats = await fs.stat(archivePath)
  if (!archiveStats.isFile() || !getArchiveExtension(archivePath)) {
    throw new Error('The selected path is not a supported archive')
  }

  const selectedPart = getArchivePart(basename(archivePath))
  if (!selectedPart) {
    const cp932Inspection = await inspectZipCp932(
      archivePath,
      normalizeArchiveEntryPath
    )
    return {
      archivePath,
      isMultipart: false,
      missingParts: [],
      partPaths: [archivePath],
      ...(cp932Inspection ? { nameEncoding: 'cp932' as const } : {})
    }
  }

  const archiveDirectory = dirname(archivePath)
  const directoryEntries = await fs.readdir(archiveDirectory, {
    withFileTypes: true
  })
  const parts = directoryEntries
    .filter((entry) => entry.isFile())
    .map((entry) => ({
      entry,
      part: getArchivePart(entry.name)
    }))
    .filter(
      (
        candidate
      ): candidate is {
        entry: (typeof directoryEntries)[number]
        part: NonNullable<ReturnType<typeof getArchivePart>>
      } => candidate.part?.signature === selectedPart.signature
    )
    .sort((left, right) => left.part.partNumber - right.part.partNumber)

  // A filename such as game.7z.999999999 must not size an array or a dialog.
  const missingParts: number[] = []
  let expected = 1
  for (const { part } of parts) {
    if (!Number.isSafeInteger(part.partNumber) || part.partNumber < expected) {
      throw new Error('Invalid or duplicate archive volume number')
    }
    if (missingParts.length + part.partNumber - expected > 1000) {
      throw new Error(
        `The archive is incomplete. First missing part: ${missingParts[0] ?? expected}`
      )
    }
    while (expected < part.partNumber) missingParts.push(expected++)
    expected++
  }
  const firstPart = parts.find(({ part }) => part.partNumber === 1)

  return {
    archivePath: firstPart
      ? join(archiveDirectory, firstPart.entry.name)
      : archivePath,
    isMultipart: true,
    missingParts,
    partPaths: parts.map(({ entry }) => join(archiveDirectory, entry.name))
  }
}

function normalizeArchiveEntryPath(entryPath: string): string {
  const normalizedPath = entryPath
    .replaceAll('\\', '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+$/, '')
  const pathParts = normalizedPath.split('/')

  if (
    !normalizedPath ||
    normalizedPath.includes('\0') ||
    normalizedPath.startsWith('/') ||
    /^[a-z]:/i.test(normalizedPath) ||
    pathParts.some((part) => !part || part === '.' || part === '..')
  ) {
    throw new Error(`Archive contains an unsafe path: ${entryPath}`)
  }

  return pathParts.join('/')
}

function parseArchiveListingBlock(
  block: string
): { entry: LocalLibraryArchiveEntry; rawPath: string } | undefined {
  const values = new Map<string, string>()
  for (const line of block.split(/\r?\n/)) {
    const separatorIndex = line.indexOf(' = ')
    if (separatorIndex !== -1) {
      values.set(line.slice(0, separatorIndex), line.slice(separatorIndex + 3))
    }
  }

  const listedPath = values.get('Path')
  if (!listedPath) {
    return
  }

  const isDirectory =
    values.get('Folder') === '+' ||
    values.get('Attributes')?.startsWith('D') === true
  if (
    isDirectory &&
    (listedPath === '.' || listedPath === './' || listedPath === '.\\')
  ) {
    return
  }

  const path = normalizeArchiveEntryPath(listedPath)
  const size = Number.parseInt(values.get('Size') ?? '0', 10)
  return {
    rawPath: listedPath,
    entry: {
      path,
      isDirectory,
      size: Number.isFinite(size) ? size : 0,
      ...(values.get('Encrypted') === '+' ? { isEncrypted: true } : {})
    }
  }
}

function addImplicitParentDirectories(
  entries: Map<string, LocalLibraryArchiveEntry>,
  entryPath: string
): void {
  const pathParts = entryPath.split('/')
  pathParts.pop()
  while (pathParts.length > 0) {
    const parentPath = pathParts.join('/')
    if (!entries.has(parentPath)) {
      entries.set(parentPath, {
        path: parentPath,
        isDirectory: true,
        size: 0
      })
    }
    pathParts.pop()
  }
}

function parseArchiveListingDetailed(output: string): {
  entries: LocalLibraryArchiveEntry[]
  rawPathsByPath: Map<string, string>
} {
  const entries = new Map<string, LocalLibraryArchiveEntry>()
  const rawPathsByPath = new Map<string, string>()

  for (const block of output.split(/\r?\n\r?\n/)) {
    const parsed = parseArchiveListingBlock(block)
    if (parsed) {
      entries.set(parsed.entry.path, parsed.entry)
      rawPathsByPath.set(parsed.entry.path, parsed.rawPath)
      addImplicitParentDirectories(entries, parsed.entry.path)
    }
  }

  return {
    entries: [...entries.values()].sort((left, right) => {
      const depthDifference =
        left.path.split('/').length - right.path.split('/').length
      return depthDifference || left.path.localeCompare(right.path)
    }),
    rawPathsByPath
  }
}

function parseArchiveListing(output: string): LocalLibraryArchiveEntry[] {
  return parseArchiveListingDetailed(output).entries
}

async function listLocalLibraryArchiveDetailed(
  archivePath: string,
  password?: string
): Promise<DetailedArchiveListing> {
  const archiveInfo = await inspectLocalLibraryArchive(archivePath)
  if (archiveInfo.missingParts.length > 0) {
    throw new Error(
      `Archive parts are missing: ${archiveInfo.missingParts.join(', ')}`
    )
  }

  const isCompressedTar = isCompressedTarArchive(
    basename(archiveInfo.archivePath)
  )

  if (isCompressedTar) {
    const { code, stdout, stderr } = await runTwoStageTarCommand({
      bin7z: fixAsarPath(path7z),
      outerArgs: ['x', '-so', '-y', '--', archiveInfo.archivePath],
      innerArgs: ['l', '-si', '-ttar', '-slt', '-ba', '-sccUTF-8']
    })

    if (code !== 0) {
      throw getArchiveCommandError(stdout, stderr, 'Unable to read the archive')
    }

    const { entries, rawPathsByPath } = parseArchiveListingDetailed(stdout)
    if (entries.length === 0) {
      throw new Error('The archive does not contain any files or directories')
    }

    return {
      archiveInfo,
      entries,
      isCompressedTar: true,
      rawPathsByPath
    }
  }

  if (archiveInfo.nameEncoding === 'cp932') {
    const cp932 = await inspectZipCp932(
      archiveInfo.archivePath,
      normalizeArchiveEntryPath
    )
    if (cp932) {
      if (cp932.entries.length === 0) {
        throw new Error('The archive does not contain any files or directories')
      }
      return {
        archiveInfo,
        cp932,
        entries: cp932.entries,
        isCompressedTar: false,
        rawPathsByPath: new Map()
      }
    }
  }

  const cacheKey = resolve(archiveInfo.archivePath)
  const runList = (candidatePassword?: string) =>
    spawnAsync(
      fixAsarPath(path7z),
      [
        'l',
        '-slt',
        '-ba',
        '-sccUTF-8',
        getArchivePasswordArgument(candidatePassword),
        '--',
        archiveInfo.archivePath
      ],
      { windowsHide: true },
      undefined,
      { captureAllOutput: true }
    )

  const hasExplicitPassword =
    typeof password === 'string' && password.length > 0
  let result: { code: number | null; stdout: string; stderr: string }

  if (hasExplicitPassword) {
    result = await runList(password)
    if (result.code !== 0) {
      if (isPasswordErrorOutput(result.stdout, result.stderr)) {
        rememberedArchivePasswords.delete(cacheKey)
      }
      throw getArchiveCommandError(
        result.stdout,
        result.stderr,
        'Unable to read the archive'
      )
    }
  } else {
    const remembered = rememberedArchivePasswords.get(cacheKey)
    result = await runList(remembered?.password)
    if (
      result.code !== 0 &&
      isPasswordErrorOutput(result.stdout, result.stderr)
    ) {
      if (remembered) {
        rememberedArchivePasswords.delete(cacheKey)
      }
      for (const candidate of getSavedArchivePasswordCandidates()) {
        if (candidate === remembered?.password) {
          continue
        }
        const attempt = await runList(candidate)
        if (attempt.code === 0) {
          rememberArchivePassword(cacheKey, candidate, 'saved')
          result = attempt
          break
        }
        result = attempt
        if (!isPasswordErrorOutput(attempt.stdout, attempt.stderr)) {
          break
        }
      }
    }

    if (result.code !== 0) {
      throw getArchiveCommandError(
        result.stdout,
        result.stderr,
        'Unable to read the archive'
      )
    }
  }

  const { entries, rawPathsByPath } = parseArchiveListingDetailed(result.stdout)
  if (entries.length === 0) {
    throw new Error('The archive does not contain any files or directories')
  }

  if (hasExplicitPassword && entries.some((entry) => entry.isEncrypted)) {
    rememberArchivePassword(cacheKey, password, 'entered')
  }

  return {
    archiveInfo,
    entries,
    isCompressedTar: false,
    rawPathsByPath
  }
}

async function listLocalLibraryArchive(
  archivePath: string,
  password?: string
): Promise<LocalLibraryArchiveEntry[]> {
  const { entries } = await listLocalLibraryArchiveDetailed(
    archivePath,
    password
  )
  return entries
}

function validateDestinationName(destinationName: string): string {
  const normalizedName = destinationName.trim()
  if (
    !normalizedName ||
    normalizedName === '.' ||
    normalizedName === '..' ||
    basename(normalizedName) !== normalizedName ||
    sanitizeFilename(normalizedName) !== normalizedName
  ) {
    throw new Error('Enter a valid folder name')
  }

  return normalizedName
}

function isPathInside(parentPath: string, childPath: string): boolean {
  const pathDifference = relative(parentPath, childPath)
  return (
    pathDifference.length > 0 &&
    pathDifference !== '..' &&
    !pathDifference.startsWith(`..${sep}`) &&
    !isAbsolute(pathDifference)
  )
}

async function deleteLocalLibraryArchive(
  archivePath: string,
  expected: string | undefined
): Promise<void> {
  const archiveInfo = await inspectLocalLibraryArchive(archivePath)
  if (
    !expected ||
    expected !== (await archiveSourceSignature(archiveInfo.partPaths))
  ) {
    throw new Error(
      'The original archive or its parts changed. No files were deleted.'
    )
  }
  await Promise.all(
    archiveInfo.partPaths.map((partPath) => fs.unlink(partPath))
  )
  rememberedArchivePasswords.delete(resolve(archiveInfo.archivePath))
}

function expandSelectedPaths(
  entries: LocalLibraryArchiveEntry[],
  selectedPaths: string[]
): { paths: Set<string>; hasMatchingEntry: boolean } {
  const entriesByPath = new Map(entries.map((entry) => [entry.path, entry]))
  const selected = new Set<string>()
  let hasMatchingEntry = false

  for (const selectedPath of selectedPaths) {
    const normalizedPath = normalizeArchiveEntryPath(selectedPath)
    const selectedEntry = entriesByPath.get(normalizedPath)

    selected.add(normalizedPath)
    if (!selectedEntry) {
      continue
    }

    hasMatchingEntry = true
    if (selectedEntry.isDirectory) {
      for (const entry of entries) {
        if (entry.path.startsWith(`${normalizedPath}/`)) {
          selected.add(entry.path)
        }
      }
    }
  }

  for (const selectedPath of [...selected]) {
    const pathParts = selectedPath.split('/')
    pathParts.pop()
    while (pathParts.length > 0) {
      selected.add(pathParts.join('/'))
      pathParts.pop()
    }
  }

  return { paths: selected, hasMatchingEntry }
}

function validateExtractionRoot(
  entries: LocalLibraryArchiveEntry[],
  rootPath?: string
): string | undefined {
  if (!rootPath) {
    return
  }

  const normalizedRootPath = normalizeArchiveEntryPath(rootPath)
  const rootEntry = entries.find((entry) => entry.path === normalizedRootPath)
  if (!rootEntry?.isDirectory) {
    throw new Error('The selected final folder is not a directory')
  }

  return normalizedRootPath
}

async function pruneExtractedTree(
  rootPath: string,
  selectedPaths: Set<string>,
  relativePath = ''
): Promise<void> {
  const entries = await fs.readdir(join(rootPath, relativePath), {
    withFileTypes: true
  })

  for (const entry of entries) {
    const entryPath = relativePath
      ? `${relativePath}/${entry.name}`
      : entry.name
    const fullPath = join(rootPath, ...entryPath.split('/'))

    if (!selectedPaths.has(entryPath)) {
      await fs.rm(fullPath, { recursive: true, force: true })
      continue
    }

    if (entry.isDirectory()) {
      await pruneExtractedTree(rootPath, selectedPaths, entryPath)
    }
  }
}

async function removeStagingPath(stagingPath: string): Promise<void> {
  // Retries cover handles that are still being released (for example right
  // after the 7z child was killed on Windows).
  await fs
    .rm(stagingPath, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 100
    })
    .catch(() => {})
}

async function moveExtractionResult(
  stagingPath: string,
  destinationPath: string,
  archivePath: string,
  rootPath?: string
): Promise<void> {
  if (rootPath) {
    await fs.rename(join(stagingPath, ...rootPath.split('/')), destinationPath)
    await removeStagingPath(stagingPath)
    return
  }

  const topLevelEntries = await fs.readdir(stagingPath, {
    withFileTypes: true
  })

  if (topLevelEntries.length === 1 && topLevelEntries[0].isDirectory()) {
    let extractionRoot = join(stagingPath, topLevelEntries[0].name)
    const archiveTitle = getArchiveTitle(basename(archivePath))

    if (
      topLevelEntries[0].name.localeCompare(archiveTitle, undefined, {
        sensitivity: 'accent'
      }) === 0
    ) {
      const wrapperEntries = await fs.readdir(extractionRoot, {
        withFileTypes: true
      })
      if (wrapperEntries.length === 1 && wrapperEntries[0].isDirectory()) {
        extractionRoot = join(extractionRoot, wrapperEntries[0].name)
      }
    }

    await fs.rename(extractionRoot, destinationPath)
    await removeStagingPath(stagingPath)
    return
  }

  await fs.rename(stagingPath, destinationPath)
}

function getFileSystemErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined
}

async function requireDirectory(
  directoryPath: string,
  invalidMessage: string
): Promise<void> {
  try {
    const stats = await fs.stat(directoryPath)
    if (stats.isDirectory()) {
      return
    }
  } catch (error) {
    if (getFileSystemErrorCode(error) !== 'ENOENT') {
      throw error
    }
  }

  throw new Error(invalidMessage)
}

async function ensureDestinationDoesNotExist(
  destinationPath: string,
  destinationName: string
): Promise<void> {
  try {
    await fs.access(destinationPath)
  } catch (error) {
    if (getFileSystemErrorCode(error) === 'ENOENT') {
      return
    }
    throw error
  }

  throw new Error(`The folder "${destinationName}" already exists`)
}

function validateSelectedArchivePaths(
  selectedPaths: Set<string>,
  hasMatchingEntry: boolean,
  rootPath?: string
): void {
  if (selectedPaths.size === 0) {
    throw new Error('Select at least one file or directory to extract')
  }
  if (!hasMatchingEntry) {
    throw new Error('The selected archive entries no longer exist')
  }
  if (
    rootPath &&
    ![...selectedPaths].some(
      (selectedPath) =>
        selectedPath === rootPath || selectedPath.startsWith(`${rootPath}/`)
    )
  ) {
    throw new Error('Select at least one item inside the final folder')
  }
}

function getRequiredBytesWithMargin(requiredBytes: number): number {
  return Math.ceil(
    requiredBytes * SPACE_CHECK_HEADROOM_FACTOR +
      SPACE_CHECK_SAFETY_MARGIN_BYTES
  )
}

function formatSpaceSize(bytes: number): string {
  return filesize(bytes, { base: 2 })
}

function calculateRequiredBytes(
  entries: LocalLibraryArchiveEntry[],
  selectedPaths?: Set<string>
): number {
  let requiredBytes = 0
  for (const entry of entries) {
    if (entry.isDirectory) {
      continue
    }
    if (!selectedPaths || selectedPaths.has(entry.path)) {
      requiredBytes += entry.size
    }
  }
  return requiredBytes
}

async function getFreeBytesForDirectory(
  directoryPath: string
): Promise<number | null> {
  try {
    const stats = await fs.statfs(directoryPath)
    const freeBytes = Number(stats.bavail) * Number(stats.bsize)
    return Number.isFinite(freeBytes) && freeBytes >= 0 ? freeBytes : null
  } catch {
    return null
  }
}

async function evaluateArchiveSpace(
  entries: LocalLibraryArchiveEntry[],
  destinationDirectory: string,
  selectedPaths?: Set<string>
): Promise<LocalLibraryArchiveSpaceCheck> {
  const requiredBytes = calculateRequiredBytes(entries, selectedPaths)
  const freeBytes = await getFreeBytesForDirectory(destinationDirectory)
  const enough =
    freeBytes === null ||
    freeBytes >=
      requiredBytes * SPACE_CHECK_HEADROOM_FACTOR +
        SPACE_CHECK_SAFETY_MARGIN_BYTES

  return {
    requiredBytes,
    freeBytes,
    enough
  }
}

async function checkLocalLibraryArchiveSpace(options: {
  archivePath: string
  password?: string
  destinationDirectory?: string
  selectedPaths?: string[]
}): Promise<LocalLibraryArchiveSpaceCheck> {
  const { archiveInfo, entries } = await listLocalLibraryArchiveDetailed(
    options.archivePath,
    options.password
  )
  const selectedSet =
    options.selectedPaths && options.selectedPaths.length > 0
      ? expandSelectedPaths(entries, options.selectedPaths).paths
      : undefined
  const destinationDirectory = resolve(
    options.destinationDirectory ?? dirname(archiveInfo.archivePath)
  )

  return evaluateArchiveSpace(entries, destinationDirectory, selectedSet)
}

async function createArchiveExtractionPlan(
  options: ExtractArchiveOptions
): Promise<ArchiveExtractionPlan> {
  const { archiveInfo, cp932, entries, isCompressedTar, rawPathsByPath } =
    await listLocalLibraryArchiveDetailed(options.archivePath, options.password)
  const archivePath = archiveInfo.archivePath
  const { paths: selectedPaths, hasMatchingEntry } = expandSelectedPaths(
    entries,
    options.selectedPaths
  )
  const rootPath = validateExtractionRoot(entries, options.rootPath)
  validateSelectedArchivePaths(selectedPaths, hasMatchingEntry, rootPath)

  const destinationName = validateDestinationName(options.destinationName)
  const destinationDirectory = resolve(
    options.destinationDirectory ?? dirname(archivePath)
  )
  await requireDirectory(
    destinationDirectory,
    'The extraction destination must be an existing directory'
  )

  const destinationPath = join(destinationDirectory, destinationName)
  const cleanupPath = options.cleanupPath
    ? resolve(options.cleanupPath)
    : undefined
  if (cleanupPath) {
    await requireDirectory(cleanupPath, 'The cleanup path must be a directory')
    const [realArchivePath, realCleanupPath, realDestinationDirectory] =
      await Promise.all([
        fs.realpath(archivePath),
        fs.realpath(cleanupPath),
        fs.realpath(destinationDirectory)
      ])
    const realDestinationPath = join(realDestinationDirectory, destinationName)

    if (!isPathInside(realCleanupPath, realArchivePath)) {
      throw new Error('The archive must be inside the cleanup folder')
    }
    if (
      realDestinationPath === realCleanupPath ||
      isPathInside(realCleanupPath, realDestinationPath)
    ) {
      throw new Error(
        'The extraction folder must be outside the cleanup folder'
      )
    }
  }

  await ensureDestinationDoesNotExist(destinationPath, destinationName)

  const spaceCheck = await evaluateArchiveSpace(
    entries,
    destinationDirectory,
    selectedPaths
  )
  if (!spaceCheck.enough && spaceCheck.freeBytes !== null) {
    throw new Error(
      `Not enough space: needs ${formatSpaceSize(getRequiredBytesWithMargin(spaceCheck.requiredBytes))}, ${formatSpaceSize(spaceCheck.freeBytes)} free`
    )
  }

  return {
    archivePath,
    cleanupPath,
    cp932,
    destinationName,
    destinationPath,
    entries,
    isCompressedTar,
    rawPathsByPath,
    rootPath,
    selectedPaths,
    stagingPath: join(destinationDirectory, `.heroic-extract-${randomUUID()}`)
  }
}

async function createSelectionListFile(
  plan: ArchiveExtractionPlan
): Promise<{ listFilePath: string; args: string[] } | undefined> {
  const isStrictSubset = plan.entries.some(
    (entry) => !plan.selectedPaths.has(entry.path)
  )
  if (!isStrictSubset) {
    return undefined
  }

  // Only include selected files and selected empty directories. Including a
  // non-empty ancestor directory in `-i@` makes 7-Zip extract unselected
  // siblings beneath it.
  const nonEmptyDirectories = new Set<string>()
  for (const entry of plan.entries) {
    let slashIndex = entry.path.lastIndexOf('/')
    while (slashIndex !== -1) {
      const parent = entry.path.slice(0, slashIndex)
      if (nonEmptyDirectories.has(parent)) {
        break
      }
      nonEmptyDirectories.add(parent)
      slashIndex = parent.lastIndexOf('/')
    }
  }

  const targetEntries = plan.entries.filter(
    (entry) =>
      plan.selectedPaths.has(entry.path) &&
      (!entry.isDirectory || !nonEmptyDirectories.has(entry.path))
  )

  if (targetEntries.length === 0) {
    return undefined
  }

  const listFilePath = join(tmpdir(), `heroic-extract-list-${randomUUID()}.txt`)

  if (plan.cp932) {
    const rawItems = targetEntries
      .map((entry) => plan.cp932?.rawEntriesByPath.get(entry.path))
      .filter((item): item is NonNullable<typeof item> => item !== undefined)
    if (rawItems.length === 0) {
      return undefined
    }

    if (process.platform === 'win32') {
      // On Windows 7zz honours -mcp=437, so match CP437-decoded UTF-8 names.
      await fs.writeFile(
        listFilePath,
        `${rawItems.map((item) => item.cp437Path).join('\n')}\n`,
        'utf8'
      )
      return {
        listFilePath,
        args: ['-spd', '-scsUTF-8', `-i@${listFilePath}`]
      }
    }

    // On POSIX 7zz ignores -mcp=437 and matches non-UTF8 ZIP names as raw
    // bytes; -scsWIN passes those raw bytes through without UTF-8 rejection.
    const newline = Buffer.from('\n')
    const chunks: Buffer[] = []
    for (const item of rawItems) {
      chunks.push(item.rawBytes, newline)
    }
    await fs.writeFile(listFilePath, Buffer.concat(chunks))
    return {
      listFilePath,
      args: ['-spd', '-scsWIN', `-i@${listFilePath}`]
    }
  }

  const rawPaths = targetEntries
    .map((entry) => plan.rawPathsByPath.get(entry.path))
    .filter((rawPath): rawPath is string => rawPath !== undefined)
  if (rawPaths.length === 0) {
    return undefined
  }

  await fs.writeFile(listFilePath, `${rawPaths.join('\n')}\n`, 'utf8')
  return {
    listFilePath,
    args: ['-spd', '-scsUTF-8', `-i@${listFilePath}`]
  }
}

function parseExtractionProgressLine(
  outputLine: string,
  currentProgress: LocalLibraryArchiveExtractionProgress
): LocalLibraryArchiveExtractionProgress {
  const line = outputLine.replaceAll(BACKSPACE_CHARACTER, '').trim()
  const percentMatch = /(\d{1,3})%/.exec(line)
  const fileMatch = /(?:^|\s)-\s+(.+)$/.exec(line)
  const extractedPath = fileMatch?.[1]
  const parsedPercent =
    line === 'Everything is Ok'
      ? 100
      : percentMatch
        ? Math.min(Number.parseInt(percentMatch[1], 10), 100)
        : currentProgress.percent
  const percent = Math.max(currentProgress.percent, parsedPercent)
  const file =
    extractedPath && !/[\\/]$/.test(extractedPath)
      ? extractedPath
      : currentProgress.file

  return { percent, file }
}

function createExtractionProgressReporter(
  onProgress?: (progress: LocalLibraryArchiveExtractionProgress) => void
) {
  let outputBuffer = ''
  let progress: LocalLibraryArchiveExtractionProgress = { percent: 0 }

  return {
    start: () => {
      onProgress?.(progress)
    },
    handleOuterProgress: (data: string) => {
      const cleaned = data.replaceAll(BACKSPACE_CHARACTER, '')
      let maxPercent = progress.percent
      for (const match of cleaned.matchAll(/(\d{1,3})%/g)) {
        const value = Math.min(Number.parseInt(match[1], 10), 100)
        if (value > maxPercent) {
          maxPercent = value
        }
      }
      if (maxPercent !== progress.percent) {
        progress = { ...progress, percent: maxPercent }
        onProgress?.(progress)
      }
    },
    handleOutput: (data: string) => {
      outputBuffer += data
      const lines = outputBuffer.split(/\r\n|\r|\n/)
      outputBuffer = lines.pop() ?? ''

      for (const line of lines) {
        const nextProgress = parseExtractionProgressLine(line, progress)
        if (
          nextProgress.percent !== progress.percent ||
          nextProgress.file !== progress.file
        ) {
          progress = nextProgress
          onProgress?.(progress)
        }
      }
    },
    complete: () => {
      onProgress?.({ ...progress, percent: 100 })
    }
  }
}

async function findLocalLibraryNestedArchives(
  folderPath: string
): Promise<LocalLibraryWatchEntry[]> {
  const resolvedFolderPath = resolve(folderPath)
  const folderStats = await fs.stat(resolvedFolderPath)
  if (!folderStats.isDirectory()) {
    return []
  }

  const entries = await fs.readdir(resolvedFolderPath, { withFileTypes: true })
  const archiveGroups = new Map<
    string,
    { archiveName?: string; entryNames: Set<string> }
  >()

  for (const entry of entries) {
    if (!entry.isFile() || !getArchiveExtension(entry.name)) {
      continue
    }

    const archivePart = getArchivePart(entry.name)
    const groupKey =
      archivePart?.signature ?? `file:${entry.name.toLowerCase()}`
    const group = archiveGroups.get(groupKey) ?? { entryNames: new Set() }
    group.entryNames.add(entry.name)
    if (!archivePart || archivePart.partNumber === 1) {
      group.archiveName = entry.name
    }
    archiveGroups.set(groupKey, group)
  }

  return [...archiveGroups.values()]
    .filter(
      (group): group is { archiveName: string; entryNames: Set<string> } =>
        group.archiveName !== undefined
    )
    .sort((left, right) => left.archiveName.localeCompare(right.archiveName))
    .map(({ archiveName, entryNames }) => {
      const shouldKeepWrapper = entries.some(
        (entry) => !entryNames.has(entry.name)
      )

      return {
        ...(shouldKeepWrapper
          ? {}
          : { cleanupAfterExtractionPath: resolvedFolderPath }),
        extractionDestinationDirectory: shouldKeepWrapper
          ? resolvedFolderPath
          : dirname(resolvedFolderPath),
        folderPath: join(resolvedFolderPath, archiveName),
        isArchive: true,
        title: getArchiveTitle(archiveName)
      }
    })
}

const activeExtractions = new Map<string, AbortController>()

/**
 * Cancels a running extraction started with the same `archivePath` that was
 * passed to `extractLocalLibraryArchive`. Returns whether one was running.
 */
function cancelLocalLibraryArchiveExtraction(archivePath: string): boolean {
  const controller = activeExtractions.get(archivePath)
  if (!controller) {
    return false
  }

  controller.abort()
  return true
}

function cancelAllLocalLibraryArchiveExtractions(): void {
  activeExtractions.forEach((controller) => controller.abort())
}

function findSmallestEncryptedFile(
  entries: LocalLibraryArchiveEntry[]
): LocalLibraryArchiveEntry | undefined {
  let smallest: LocalLibraryArchiveEntry | undefined
  for (const entry of entries) {
    if (entry.isDirectory || !entry.isEncrypted) {
      continue
    }
    if (
      !smallest ||
      entry.size < smallest.size ||
      (entry.size === smallest.size &&
        entry.path.localeCompare(smallest.path) < 0)
    ) {
      smallest = entry
    }
  }
  return smallest
}

async function probeArchiveEntryPassword(
  plan: ArchiveExtractionPlan,
  targetEntry: LocalLibraryArchiveEntry,
  candidate: string,
  signal?: AbortSignal
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const bin7z = fixAsarPath(path7z)

  if (plan.cp932) {
    const rawItem = plan.cp932.rawEntriesByPath.get(targetEntry.path)
    if (rawItem) {
      if (process.platform === 'win32') {
        return spawnAsync(
          bin7z,
          [
            'x',
            '-so',
            '-spd',
            '-sccUTF-8',
            '-mcp=437',
            getArchivePasswordArgument(candidate),
            '--',
            plan.archivePath,
            rawItem.cp437Path
          ],
          { windowsHide: true, signal }
        )
      }

      const hasHighByte = rawItem.rawBytes.some((byte) => byte >= 0x80)
      if (!rawItem.isUtf8 && hasHighByte) {
        const listFilePath = join(
          tmpdir(),
          `heroic-probe-list-${randomUUID()}.txt`
        )
        await fs.writeFile(
          listFilePath,
          Buffer.concat([rawItem.rawBytes, Buffer.from('\n')])
        )
        try {
          return await spawnAsync(
            bin7z,
            [
              'x',
              '-so',
              '-spd',
              '-sccUTF-8',
              '-scsWIN',
              `-i@${listFilePath}`,
              getArchivePasswordArgument(candidate),
              '--',
              plan.archivePath
            ],
            { windowsHide: true, signal }
          )
        } finally {
          await fs.rm(listFilePath, { force: true }).catch(() => {})
        }
      }
    }
  }

  const rawPath = plan.rawPathsByPath.get(targetEntry.path) ?? targetEntry.path
  return spawnAsync(
    bin7z,
    [
      'x',
      '-so',
      '-spd',
      '-sccUTF-8',
      getArchivePasswordArgument(candidate),
      '--',
      plan.archivePath,
      rawPath
    ],
    { windowsHide: true, signal }
  )
}

async function resolveExtractionPassword(
  plan: ArchiveExtractionPlan,
  explicitPassword: string | undefined,
  signal?: AbortSignal
): Promise<string | undefined> {
  if (plan.isCompressedTar) {
    return explicitPassword
  }

  if (typeof explicitPassword === 'string' && explicitPassword.length > 0) {
    return explicitPassword
  }

  const cacheKey = resolve(plan.archivePath)
  const remembered = rememberedArchivePasswords.get(cacheKey)
  if (remembered) {
    return remembered.password
  }

  const smallestEncryptedFile = findSmallestEncryptedFile(plan.entries)
  if (!smallestEncryptedFile) {
    return undefined
  }

  const candidates = getSavedArchivePasswordCandidates()
  if (candidates.length === 0) {
    throw new Error('Archive password is required or incorrect')
  }

  let lastResult:
    | { code: number | null; stdout: string; stderr: string }
    | undefined

  for (const candidate of candidates) {
    if (signal?.aborted) {
      throw new Error(EXTRACTION_CANCELLED_MESSAGE)
    }
    const result = await probeArchiveEntryPassword(
      plan,
      smallestEncryptedFile,
      candidate,
      signal
    )
    if (result.code === 0) {
      rememberArchivePassword(cacheKey, candidate, 'saved')
      return candidate
    }
    lastResult = result
    if (!isPasswordErrorOutput(result.stdout, result.stderr)) {
      throw getArchiveCommandError(
        result.stdout,
        result.stderr,
        'Unable to extract the archive'
      )
    }
  }

  throw getArchiveCommandError(
    lastResult?.stdout ?? '',
    lastResult?.stderr ?? '',
    'Archive password is required or incorrect'
  )
}

async function extractLocalLibraryArchive(
  options: ExtractArchiveOptions
): Promise<{ folderPath: string; title: string }> {
  const { onBeforePathCreated, onProgress, password } = options
  if (activeExtractions.has(options.archivePath)) {
    throw new Error('This archive is already being extracted')
  }

  const abortController = new AbortController()
  const { signal } = abortController
  activeExtractions.set(options.archivePath, abortController)

  try {
    const plan = await createArchiveExtractionPlan(options)
    if (signal.aborted) {
      throw new Error(EXTRACTION_CANCELLED_MESSAGE)
    }

    const effectivePassword = await resolveExtractionPassword(
      plan,
      password,
      signal
    )
    if (signal.aborted) {
      throw new Error(EXTRACTION_CANCELLED_MESSAGE)
    }

    const progressReporter = createExtractionProgressReporter(onProgress)

    onBeforePathCreated?.(plan.stagingPath)
    onBeforePathCreated?.(plan.destinationPath)
    await fs.mkdir(plan.stagingPath)

    let selectionListFile: { listFilePath: string; args: string[] } | undefined
    try {
      progressReporter.start()
      selectionListFile = await createSelectionListFile(plan)
      const listArgs = selectionListFile?.args ?? []

      const { code, stdout, stderr } = plan.isCompressedTar
        ? await runTwoStageTarCommand({
            bin7z: fixAsarPath(path7z),
            outerArgs: ['x', '-so', '-y', '-bsp2', '--', plan.archivePath],
            innerArgs: [
              'x',
              '-si',
              '-ttar',
              '-y',
              '-bb1',
              '-bsp1',
              '-sccUTF-8',
              ...listArgs,
              `-o${plan.stagingPath}`
            ],
            signal,
            onOuterOutput: progressReporter.handleOuterProgress,
            onInnerOutput: progressReporter.handleOutput
          })
        : await spawnAsync(
            fixAsarPath(path7z),
            [
              'x',
              '-y',
              '-bb1',
              '-bsp1',
              '-sccUTF-8',
              ...(plan.cp932 ? ['-mcp=437'] : []),
              getArchivePasswordArgument(effectivePassword),
              ...listArgs,
              `-o${plan.stagingPath}`,
              '--',
              plan.archivePath
            ],
            { windowsHide: true, signal },
            progressReporter.handleOutput
          )
      progressReporter.handleOutput('\n')

      if (code !== 0) {
        if (isPasswordErrorOutput(stdout, stderr)) {
          rememberedArchivePasswords.delete(resolve(plan.archivePath))
        }
        throw getArchiveCommandError(
          stdout,
          stderr,
          'Unable to extract the archive'
        )
      }

      if (typeof password === 'string' && password.length > 0) {
        rememberArchivePassword(resolve(plan.archivePath), password, 'entered')
      }

      if (plan.cp932) {
        await renameCp932ExtractedTree(
          plan.stagingPath,
          plan.cp932.renameLookup
        )
      }

      await pruneExtractedTree(plan.stagingPath, plan.selectedPaths)
      await moveExtractionResult(
        plan.stagingPath,
        plan.destinationPath,
        plan.archivePath,
        plan.rootPath
      )
    } catch (error) {
      await removeStagingPath(plan.stagingPath)
      throw error
    } finally {
      if (selectionListFile) {
        await fs
          .rm(selectionListFile.listFilePath, { force: true })
          .catch(() => {})
      }
    }

    // The extraction already succeeded and the result is in place. Failing to
    // remove the source folder must not turn that into an error (and must not
    // trigger a staging cleanup of a path that no longer exists).
    if (plan.cleanupPath) {
      try {
        await fs.rm(plan.cleanupPath, { recursive: true, force: true })
      } catch (error) {
        logWarning(
          [
            `Extracted "${plan.archivePath}" but could not remove "${plan.cleanupPath}":`,
            error
          ],
          LogPrefix.Backend
        )
      }
    }
    progressReporter.complete()

    return {
      folderPath: plan.destinationPath,
      title: plan.destinationName
    }
  } catch (error) {
    if (signal.aborted) {
      throw new Error(EXTRACTION_CANCELLED_MESSAGE)
    }
    throw error
  } finally {
    activeExtractions.delete(options.archivePath)
  }
}

export {
  cancelAllLocalLibraryArchiveExtractions,
  cancelLocalLibraryArchiveExtraction,
  checkLocalLibraryArchiveSpace,
  clearRememberedArchivePasswords,
  deleteLocalLibraryArchive,
  extractLocalLibraryArchive,
  findLocalLibraryNestedArchives,
  getArchiveExtension,
  getArchivePart,
  getArchiveTitle,
  getLocalLibraryArchivePasswordSource,
  inspectLocalLibraryArchive,
  isPathInside,
  listLocalLibraryArchive,
  parseArchiveListing,
  validateDestinationName
}
