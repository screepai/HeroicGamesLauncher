const LOCAL_LIBRARY_ARCHIVE_EXTENSIONS = [
  '.tar.bz2',
  '.tar.gz',
  '.tar.lz',
  '.tar.lz4',
  '.tar.lzma',
  '.tar.xz',
  '.tar.zst',
  '.tbz2',
  '.zipx',
  '.7z',
  '.ace',
  '.alz',
  '.arc',
  '.arj',
  '.bz',
  '.bz2',
  '.cab',
  '.cpio',
  '.gz',
  '.gzip',
  '.lha',
  '.lzh',
  '.lz',
  '.lz4',
  '.lzma',
  '.rar',
  '.tar',
  '.taz',
  '.tbz',
  '.tgz',
  '.tlz',
  '.txz',
  '.tzst',
  '.xz',
  '.zip',
  '.zst'
] as const

type LocalLibraryArchivePart = {
  archiveExtension: string
  baseName: string
  partNumber: number
  signature: string
}

const COMPRESSED_TAR_EXTENSIONS = new Set<string>([
  '.tar.bz2',
  '.tar.gz',
  '.tar.lz',
  '.tar.lz4',
  '.tar.lzma',
  '.tar.xz',
  '.tar.zst',
  '.taz',
  '.tbz',
  '.tbz2',
  '.tgz',
  '.tlz',
  '.txz',
  '.tzst'
])

function getRegularArchiveExtension(fileName: string): string | undefined {
  const normalizedFileName = fileName.toLowerCase()
  return LOCAL_LIBRARY_ARCHIVE_EXTENSIONS.find((extension) =>
    normalizedFileName.endsWith(extension)
  )
}

function isCompressedTarArchive(fileName: string): boolean {
  const withoutVolume = fileName.replace(/\.\d{3,}$/, '')
  const regularExtension = getRegularArchiveExtension(withoutVolume)
  return (
    regularExtension !== undefined &&
    COMPRESSED_TAR_EXTENSIONS.has(regularExtension)
  )
}

function getArchivePart(fileName: string): LocalLibraryArchivePart | undefined {
  const archiveExtension = getRegularArchiveExtension(fileName)
  if (archiveExtension) {
    const stem = fileName.slice(0, -archiveExtension.length)
    const partMatch = /^(.*)([._ -]part)(\d+)$/i.exec(stem)
    if (!partMatch) {
      return
    }

    return {
      archiveExtension,
      baseName: partMatch[1],
      partNumber: Number.parseInt(partMatch[3], 10),
      signature:
        `${partMatch[1]}${partMatch[2]}#${archiveExtension}`.toLowerCase()
    }
  }

  const volumeMatch = /^(.*)\.(\d{3,})$/.exec(fileName)
  if (!volumeMatch) {
    return
  }

  const baseArchiveExtension = getRegularArchiveExtension(volumeMatch[1])
  if (!baseArchiveExtension) {
    return
  }

  return {
    archiveExtension: `${baseArchiveExtension}.${volumeMatch[2]}`,
    baseName: volumeMatch[1].slice(0, -baseArchiveExtension.length),
    partNumber: Number.parseInt(volumeMatch[2], 10),
    signature: `${volumeMatch[1]}.#`.toLowerCase()
  }
}

function getArchiveExtension(fileName: string): string | undefined {
  return (
    getArchivePart(fileName)?.archiveExtension ??
    getRegularArchiveExtension(fileName)
  )
}

const SUPPORTED_ARCHIVE_SUFFIXES = ['.zip', '.7z', '.rar', '.tar.gz', '.tar.xz']

export function isShorekeeperArchiveName(filename: string): boolean {
  const part = getArchivePart(filename)
  if (part) {
    return (
      SUPPORTED_ARCHIVE_SUFFIXES.includes(
        part.archiveExtension.replace(/\.\d{3,}$/, '')
      ) &&
      Number.isSafeInteger(part.partNumber) &&
      part.partNumber > 0
    )
  }
  const lower = filename.toLowerCase()
  return SUPPORTED_ARCHIVE_SUFFIXES.some((ext) => lower.endsWith(ext))
}

function getArchiveTitle(fileName: string): string {
  const archivePart = getArchivePart(fileName)
  if (archivePart) {
    return archivePart.baseName || fileName
  }

  const archiveExtension = getArchiveExtension(fileName)
  if (!archiveExtension) {
    return fileName
  }

  return fileName.slice(0, -archiveExtension.length) || fileName
}

export {
  getArchivePart,
  getArchiveExtension,
  getArchiveTitle,
  isCompressedTarArchive,
  LOCAL_LIBRARY_ARCHIVE_EXTENSIONS
}
export type { LocalLibraryArchivePart }

/** Most VN archives the owner downloads use this site password. */
export const DEFAULT_ARCHIVE_PASSWORDS: readonly string[] = ['ryuugames.com']

export function getArchivePasswordCandidates(
  configured: string[] | undefined
): string[] {
  const list = configured ?? [...DEFAULT_ARCHIVE_PASSWORDS]
  return [...new Set(list.map((p) => p.trim()).filter(Boolean))]
}
