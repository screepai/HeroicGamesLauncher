import { promises as fs } from 'fs'
import { sep } from 'path'

import { open as openZip, type Entry, type ZipFile } from 'yauzl'

import type { LocalLibraryArchiveEntry } from 'common/types'

const ZIP_UTF8_FLAG = 0x0800
const ZIP_ENCRYPTED_FLAG = 0x0001
const DOS_DIRECTORY_ATTRIBUTE = 0x10
const UNIX_FILE_TYPE_MASK = 0o170000
const UNIX_DIRECTORY_MODE = 0o040000

const CP437_HIGH_BYTES = [
  '\u00C7',
  '\u00FC',
  '\u00E9',
  '\u00E2',
  '\u00E4',
  '\u00E0',
  '\u00E5',
  '\u00E7',
  '\u00EA',
  '\u00EB',
  '\u00E8',
  '\u00EF',
  '\u00EE',
  '\u00EC',
  '\u00C4',
  '\u00C5',
  '\u00C9',
  '\u00E6',
  '\u00C6',
  '\u00F4',
  '\u00F6',
  '\u00F2',
  '\u00FB',
  '\u00F9',
  '\u00FF',
  '\u00D6',
  '\u00DC',
  '\u00A2',
  '\u00A3',
  '\u00A5',
  '\u20A7',
  '\u0192',
  '\u00E1',
  '\u00ED',
  '\u00F3',
  '\u00FA',
  '\u00F1',
  '\u00D1',
  '\u00AA',
  '\u00BA',
  '\u00BF',
  '\u2310',
  '\u00AC',
  '\u00BD',
  '\u00BC',
  '\u00A1',
  '\u00AB',
  '\u00BB',
  '\u2591',
  '\u2592',
  '\u2593',
  '\u2502',
  '\u2524',
  '\u2561',
  '\u2562',
  '\u2556',
  '\u2555',
  '\u2563',
  '\u2551',
  '\u2557',
  '\u255D',
  '\u255C',
  '\u255B',
  '\u2510',
  '\u2514',
  '\u2534',
  '\u252C',
  '\u251C',
  '\u2500',
  '\u253C',
  '\u255E',
  '\u255F',
  '\u255A',
  '\u2554',
  '\u2569',
  '\u2566',
  '\u2560',
  '\u2550',
  '\u256C',
  '\u2567',
  '\u2568',
  '\u2564',
  '\u2565',
  '\u2559',
  '\u2558',
  '\u2552',
  '\u2553',
  '\u256B',
  '\u256A',
  '\u2518',
  '\u250C',
  '\u2588',
  '\u2584',
  '\u258C',
  '\u2590',
  '\u2580',
  '\u03B1',
  '\u00DF',
  '\u0393',
  '\u03C0',
  '\u03A3',
  '\u03C3',
  '\u00B5',
  '\u03C4',
  '\u03A6',
  '\u0398',
  '\u03A9',
  '\u03B4',
  '\u221E',
  '\u03C6',
  '\u03B5',
  '\u2229',
  '\u2261',
  '\u00B1',
  '\u2265',
  '\u2264',
  '\u2320',
  '\u2321',
  '\u00F7',
  '\u2248',
  '\u00B0',
  '\u2219',
  '\u00B7',
  '\u221A',
  '\u207F',
  '\u00B2',
  '\u25A0',
  '\u00A0'
] as const

export type Cp932RawEntry = {
  rawBytes: Buffer
  cp437Path: string
  isUtf8: boolean
}

export type Cp932RenameLookup = {
  rawChildrenByParent: Map<string, Map<string, string>>
  cp437ChildrenByParent: Map<string, Map<string, string>>
}

export type Cp932ZipInspection = {
  entries: LocalLibraryArchiveEntry[]
  rawEntriesByPath: Map<string, Cp932RawEntry>
  renameLookup: Cp932RenameLookup
}

function hasHighByte(bytes: Uint8Array): boolean {
  for (let index = 0; index < bytes.length; index++) {
    if (bytes[index] >= 0x80) {
      return true
    }
  }
  return false
}

function isShiftJisLeadByte(byte: number): boolean {
  return (byte >= 0x81 && byte <= 0x9f) || (byte >= 0xe0 && byte <= 0xfc)
}

export function decodeCp437(bytes: Uint8Array): string {
  let result = ''
  for (let index = 0; index < bytes.length; index++) {
    const byte = bytes[index]
    result +=
      byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH_BYTES[byte - 0x80]
  }
  return result
}

function splitRawZipPath(rawName: Buffer, isUtf8: boolean): Buffer[] {
  const segments: Buffer[] = []
  let start = 0

  for (let index = 0; index < rawName.length; index++) {
    const byte = rawName[index]
    if (!isUtf8 && isShiftJisLeadByte(byte) && index + 1 < rawName.length) {
      // Shift_JIS 2-byte characters can end in 0x5C ('\\'); never split on the trail byte.
      index++
      continue
    }

    if (byte === 0x2f || byte === 0x5c) {
      segments.push(rawName.subarray(start, index))
      start = index + 1
    }
  }

  if (start < rawName.length) {
    segments.push(rawName.subarray(start))
  }

  // Drop leading "./" segments and trailing empty segments from directory entries.
  while (
    segments.length > 0 &&
    segments[0].length === 1 &&
    segments[0][0] === 0x2e
  ) {
    segments.shift()
  }
  while (segments.length > 0 && segments[segments.length - 1].length === 0) {
    segments.pop()
  }

  return segments
}

function isZipDirectoryEntry(entry: Entry, decodedName: string): boolean {
  if (decodedName.endsWith('/') || decodedName.endsWith('\\')) {
    return true
  }
  const hostOs = entry.versionMadeBy >> 8
  if (hostOs === 3) {
    return (
      ((entry.externalFileAttributes >>> 16) & UNIX_FILE_TYPE_MASK) ===
      UNIX_DIRECTORY_MODE
    )
  }
  return (entry.externalFileAttributes & DOS_DIRECTORY_ATTRIBUTE) !== 0
}

function readZipCentralDirectory(archivePath: string): Promise<Entry[]> {
  return new Promise((resolve, reject) => {
    openZip(
      archivePath,
      { lazyEntries: true, decodeStrings: false },
      (openError: Error | null, zipFile?: ZipFile) => {
        if (openError || !zipFile) {
          reject(openError ?? new Error('Unable to open zip archive'))
          return
        }

        const entries: Entry[] = []
        zipFile.on('entry', (entry: Entry) => {
          entries.push(entry)
          zipFile.readEntry()
        })
        zipFile.on('error', (error: Error) => {
          zipFile.close()
          reject(error)
        })
        zipFile.on('end', () => {
          zipFile.close()
          resolve(entries)
        })
        zipFile.readEntry()
      }
    )
  })
}

function addChildMapping(
  map: Map<string, Map<string, string>>,
  parentPath: string,
  fromKey: string,
  toName: string
): void {
  let children = map.get(parentPath)
  if (!children) {
    children = new Map<string, string>()
    map.set(parentPath, children)
  }
  children.set(fromKey, toName)
}

export async function inspectZipCp932(
  archivePath: string,
  normalizePath: (entryPath: string) => string
): Promise<Cp932ZipInspection | undefined> {
  if (!archivePath.toLowerCase().endsWith('.zip')) {
    return undefined
  }

  let rawEntries: Entry[]
  try {
    rawEntries = await readZipCentralDirectory(archivePath)
  } catch {
    return undefined
  }

  const shiftJisDecoder = new TextDecoder('shift_jis', { fatal: true })
  const utf8Decoder = new TextDecoder('utf-8', { fatal: false })
  let cp932EntryCount = 0

  const decodedItems: Array<{
    entry: Entry
    rawBytes: Buffer
    isUtf8: boolean
    decodedRawName: string
  }> = []

  for (const entry of rawEntries) {
    const rawBytes = Buffer.isBuffer(entry.fileNameRaw)
      ? entry.fileNameRaw
      : Buffer.from(entry.fileName, 'binary')
    const isUtf8 = (entry.generalPurposeBitFlag & ZIP_UTF8_FLAG) !== 0

    if (!isUtf8 && hasHighByte(rawBytes)) {
      try {
        const decodedRawName = shiftJisDecoder.decode(rawBytes)
        cp932EntryCount++
        decodedItems.push({ entry, rawBytes, isUtf8, decodedRawName })
      } catch {
        return undefined
      }
    } else {
      decodedItems.push({
        entry,
        rawBytes,
        isUtf8,
        decodedRawName: utf8Decoder.decode(rawBytes)
      })
    }
  }

  if (cp932EntryCount === 0) {
    return undefined
  }

  const entriesMap = new Map<string, LocalLibraryArchiveEntry>()
  const rawEntriesByPath = new Map<string, Cp932RawEntry>()
  const renameLookup: Cp932RenameLookup = {
    rawChildrenByParent: new Map(),
    cp437ChildrenByParent: new Map()
  }

  for (const { entry, rawBytes, isUtf8, decodedRawName } of decodedItems) {
    const normalizedPath = normalizePath(decodedRawName)
    const isDirectory = isZipDirectoryEntry(entry, decodedRawName)
    const isEncrypted = (entry.generalPurposeBitFlag & ZIP_ENCRYPTED_FLAG) !== 0

    entriesMap.set(normalizedPath, {
      path: normalizedPath,
      isDirectory,
      size: isDirectory ? 0 : entry.uncompressedSize,
      ...(isEncrypted ? { isEncrypted: true } : {})
    })

    // Add implicit parent directories just like parseArchiveListing.
    const parts = normalizedPath.split('/')
    parts.pop()
    while (parts.length > 0) {
      const parentPath = parts.join('/')
      if (!entriesMap.has(parentPath)) {
        entriesMap.set(parentPath, {
          path: parentPath,
          isDirectory: true,
          size: 0
        })
      }
      parts.pop()
    }

    const rawSegments = splitRawZipPath(rawBytes, isUtf8)
    const decodedSegments = normalizedPath.split('/')
    const cp437Segments = rawSegments.map((segment) =>
      isUtf8 ? utf8Decoder.decode(segment) : decodeCp437(segment)
    )
    const cp437Path = isUtf8
      ? decodedRawName
      : decodeCp437(rawBytes).replaceAll('\\', '/').replace(/\/+$/, '')

    rawEntriesByPath.set(normalizedPath, {
      rawBytes,
      cp437Path,
      isUtf8
    })

    if (rawSegments.length === decodedSegments.length) {
      for (let depth = 0; depth < decodedSegments.length; depth++) {
        const parentPath = decodedSegments.slice(0, depth).join('/')
        const targetName = decodedSegments[depth]
        addChildMapping(
          renameLookup.rawChildrenByParent,
          parentPath,
          rawSegments[depth].toString('hex'),
          targetName
        )
        addChildMapping(
          renameLookup.cp437ChildrenByParent,
          parentPath,
          cp437Segments[depth],
          targetName
        )
      }
    }
  }

  const entries = [...entriesMap.values()].sort((left, right) => {
    const depthDifference =
      left.path.split('/').length - right.path.split('/').length
    return depthDifference || left.path.localeCompare(right.path)
  })

  return {
    entries,
    rawEntriesByPath,
    renameLookup
  }
}

export async function renameCp932ExtractedTree(
  stagingPath: string,
  lookup: Cp932RenameLookup
): Promise<void> {
  const sepBuffer = Buffer.from(sep, 'utf8')

  async function renameDirectoryBottomUp(
    currentDirBuffer: Buffer,
    parentDecodedPath: string
  ): Promise<void> {
    const entryNameBuffers = await fs.readdir(currentDirBuffer, {
      encoding: 'buffer'
    })

    const rawChildMap = lookup.rawChildrenByParent.get(parentDecodedPath)
    const cp437ChildMap = lookup.cp437ChildrenByParent.get(parentDecodedPath)

    for (const nameBuffer of entryNameBuffers) {
      const targetName =
        rawChildMap?.get(nameBuffer.toString('hex')) ??
        cp437ChildMap?.get(nameBuffer.toString('utf8'))

      const decodedSegment = targetName ?? nameBuffer.toString('utf8')
      const childDecodedPath = parentDecodedPath
        ? `${parentDecodedPath}/${decodedSegment}`
        : decodedSegment

      const childFullBuffer = Buffer.concat([
        currentDirBuffer,
        sepBuffer,
        nameBuffer
      ])
      const stats = await fs.lstat(childFullBuffer)
      if (stats.isDirectory()) {
        await renameDirectoryBottomUp(childFullBuffer, childDecodedPath)
      }

      if (targetName !== undefined) {
        const targetNameBuffer = Buffer.from(targetName, 'utf8')
        if (!nameBuffer.equals(targetNameBuffer)) {
          const targetFullBuffer = Buffer.concat([
            currentDirBuffer,
            sepBuffer,
            targetNameBuffer
          ])
          await fs.rename(childFullBuffer, targetFullBuffer)
        }
      }
    }
  }

  await renameDirectoryBottomUp(Buffer.from(stagingPath, 'utf8'), '')
}
