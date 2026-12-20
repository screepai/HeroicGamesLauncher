import { archiveSourceSignature } from '../archive/source'
import { execFile } from 'child_process'
import { randomBytes } from 'crypto'
import { promises as fs } from 'fs'
import { join, sep } from 'path'
import { promisify } from 'util'

import { path7z } from '7zip-bin-full'

import { logWarning } from '../logger'

let mockArchivePasswords: string[] | undefined = ['ryuugames.com']
const spawnedArgsHistory: string[][] = []

jest.mock('../config', () => ({
  GlobalConfig: {
    get: () => ({
      getSettings: () => ({
        archivePasswords: mockArchivePasswords
      })
    })
  }
}))
jest.mock('../logger', () => ({
  logWarning: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))
jest.mock('../utils', () => ({
  spawnAsync: (
    command: string,
    args: string[],
    options: Record<string, unknown>,
    onOutput?: (data: string) => void
  ) => {
    spawnedArgsHistory.push([...args])
    return new Promise((resolve, reject) => {
      const { spawn } =
        jest.requireActual<typeof import('child_process')>('child_process')
      const child = spawn(command, args, options)
      let stdout = ''
      let stderr = ''

      child.stdout?.on('data', (data: Buffer) => {
        const output = data.toString()
        stdout += output
        onOutput?.(output)
      })
      child.stderr?.on('data', (data: Buffer) => {
        const output = data.toString()
        stderr += output
        onOutput?.(output)
      })
      child.on('error', reject)
      child.on('close', (code) => resolve({ code, stdout, stderr }))
    })
  }
}))

import {
  cancelLocalLibraryArchiveExtraction,
  checkLocalLibraryArchiveSpace,
  clearRememberedArchivePasswords,
  deleteLocalLibraryArchive,
  extractLocalLibraryArchive,
  findLocalLibraryNestedArchives,
  getLocalLibraryArchivePasswordSource,
  inspectLocalLibraryArchive,
  isPathInside,
  listLocalLibraryArchive,
  parseArchiveListing,
  validateDestinationName
} from '../local_library_archive'

const execFileAsync = promisify(execFile)

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff
  for (let index = 0; index < buffer.length; index++) {
    crc ^= buffer[index]
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function buildTestZip(
  entries: Array<{ name: Buffer; content: Buffer; flags?: number }>
): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const flags = entry.flags ?? 0
    const checksum = crc32(entry.content)
    const localHeader = Buffer.alloc(30 + entry.name.length)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(flags, 6)
    localHeader.writeUInt16LE(0, 8)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(entry.content.length, 18)
    localHeader.writeUInt32LE(entry.content.length, 22)
    localHeader.writeUInt16LE(entry.name.length, 26)
    entry.name.copy(localHeader, 30)
    localParts.push(localHeader, entry.content)

    const centralHeader = Buffer.alloc(46 + entry.name.length)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(0x0014, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(flags, 8)
    centralHeader.writeUInt16LE(0, 10)
    centralHeader.writeUInt32LE(checksum, 16)
    centralHeader.writeUInt32LE(entry.content.length, 20)
    centralHeader.writeUInt32LE(entry.content.length, 24)
    centralHeader.writeUInt16LE(entry.name.length, 28)
    centralHeader.writeUInt32LE(offset, 42)
    entry.name.copy(centralHeader, 46)
    centralParts.push(centralHeader)

    offset += localHeader.length + entry.content.length
  }

  const centralDirectory = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirectory.length, 12)
  eocd.writeUInt32LE(offset, 16)

  return Buffer.concat([...localParts, centralDirectory, eocd])
}

describe('local library archive', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  describe('isPathInside', () => {
    it('accepts nested paths and names that merely start with two dots', () => {
      expect(isPathInside(join('base'), join('base', 'child'))).toBe(true)
      expect(isPathInside(join('base'), join('base', 'a', 'b'))).toBe(true)
      expect(isPathInside(join('base'), join('base', '..foo'))).toBe(true)
      expect(isPathInside(join('base'), join('base', '...'))).toBe(true)
    })

    it('rejects the parent itself, its parents and siblings', () => {
      expect(isPathInside('base', 'base')).toBe(false)
      expect(isPathInside(join('base', 'child'), 'base')).toBe(false)
      expect(isPathInside('base', `..${sep}other`)).toBe(false)
      expect(isPathInside('base', 'base-other')).toBe(false)
    })
  })

  it('parses files, directories, and implicit parent directories', () => {
    expect(
      parseArchiveListing(`Path = Game\\Data\\config.ini
Size = 8
Attributes = A

Path = Game\\game.exe
Size = 5
Attributes = A
`)
    ).toEqual([
      { path: 'Game', isDirectory: true, size: 0 },
      { path: 'Game/Data', isDirectory: true, size: 0 },
      { path: 'Game/game.exe', isDirectory: false, size: 5 },
      { path: 'Game/Data/config.ini', isDirectory: false, size: 8 }
    ])
  })

  it('rejects unsafe archive paths', () => {
    expect(() =>
      parseArchiveListing(`Path = ..\\outside.exe
Size = 5
Attributes = A
`)
    ).toThrow('Archive contains an unsafe path')
  })

  it.each(['', '.', '..', 'nested/folder', 'invalid?', 'trailing.'])(
    'rejects invalid destination name %p',
    (destinationName) => {
      expect(() => validateDestinationName(destinationName)).toThrow(
        'Enter a valid folder name'
      )
    }
  )

  it('discards an archive-named wrapper and keeps its selected parent folder as the result', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-archive-')
    )
    const sourcePath = join(rootPath, 'Game')
    const archivePath = join(rootPath, 'Game.7z')
    const suppressedPaths: string[] = []
    const extractionProgress: Array<{ percent: number; file?: string }> = []

    try {
      await fs.mkdir(join(sourcePath, 'Keep'), { recursive: true })
      await fs.mkdir(join(sourcePath, 'Delete'), { recursive: true })
      await fs.writeFile(join(sourcePath, 'Keep', 'keep.txt'), 'keep')
      await fs.writeFile(
        join(sourcePath, 'Keep', 'エンジン設定.exe'),
        'unicode'
      )
      await fs.writeFile(join(sourcePath, 'Delete', 'delete.txt'), 'delete')
      await execFileAsync(path7z, ['a', archivePath, 'Game'], {
        cwd: rootPath,
        windowsHide: true
      })
      await fs.rm(sourcePath, { recursive: true, force: true })

      const entries = await listLocalLibraryArchive(archivePath)
      expect(entries.some((entry) => entry.path === 'Game/Keep/keep.txt')).toBe(
        true
      )
      expect(
        entries.some((entry) => entry.path === 'Game/Keep/エンジン設定.exe')
      ).toBe(true)

      const selectedPaths = entries
        .filter(
          (entry) => !entry.isDirectory && entry.path.startsWith('Game/Keep/')
        )
        .map((entry) => entry.path)

      const result = await extractLocalLibraryArchive({
        archivePath,
        destinationName: 'Renamed Game',
        rootPath: 'Game/Keep',
        selectedPaths: [...selectedPaths, 'Game/Keep/no-longer-listed.txt'],
        onBeforePathCreated: (path) => suppressedPaths.push(path),
        onProgress: (progress) => extractionProgress.push(progress)
      })

      expect(result).toEqual({
        folderPath: join(rootPath, 'Renamed Game'),
        title: 'Renamed Game'
      })
      await expect(
        fs.readFile(join(result.folderPath, 'keep.txt'), 'utf8')
      ).resolves.toBe('keep')
      await expect(
        fs.readFile(join(result.folderPath, 'エンジン設定.exe'), 'utf8')
      ).resolves.toBe('unicode')
      await expect(
        fs.access(join(result.folderPath, 'Keep'))
      ).rejects.toMatchObject({ code: 'ENOENT' })
      expect(suppressedPaths).toHaveLength(2)
      expect(suppressedPaths).toContain(result.folderPath)
      expect(extractionProgress.at(-1)?.percent).toBe(100)
      expect(
        extractionProgress.some(
          ({ file }) => file?.replaceAll('\\', '/') === 'Game/Keep/keep.txt'
        )
      ).toBe(true)
      expect(
        extractionProgress.some(
          ({ file }) =>
            file?.replaceAll('\\', '/') === 'Game/Keep/エンジン設定.exe'
        )
      ).toBe(true)
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('lists and extracts a password-protected archive', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-password-archive-')
    )
    const sourcePath = join(rootPath, 'secret.txt')
    const archivePath = join(rootPath, 'secret.7z')

    try {
      await fs.writeFile(sourcePath, 'classified')
      await execFileAsync(
        path7z,
        ['a', archivePath, sourcePath, '-psecret', '-mhe=on'],
        {
          cwd: rootPath,
          windowsHide: true
        }
      )
      await fs.rm(sourcePath)

      await expect(listLocalLibraryArchive(archivePath)).rejects.toThrow(
        'Archive password is required or incorrect'
      )

      const entries = await listLocalLibraryArchive(archivePath, 'secret')
      expect(entries).toEqual([
        {
          path: 'secret.txt',
          isDirectory: false,
          size: 10,
          isEncrypted: true
        }
      ])

      const result = await extractLocalLibraryArchive({
        archivePath,
        destinationName: 'Decrypted',
        password: 'secret',
        selectedPaths: ['secret.txt']
      })

      await expect(
        fs.readFile(join(result.folderPath, 'secret.txt'), 'utf8')
      ).resolves.toBe('classified')
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('finds root-level nested archives and preserves wrappers with other content', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-nested-archive-')
    )
    const wrapperPath = join(rootPath, 'Extracted Wrapper')
    const nestedArchivePath = join(wrapperPath, 'Inner Game.rar')
    const gameFolderPath = join(rootPath, 'Game Folder')

    try {
      await fs.mkdir(wrapperPath)
      await fs.writeFile(nestedArchivePath, 'archive')
      await fs.writeFile(join(wrapperPath, 'readme.txt'), 'sidecar')
      await expect(
        findLocalLibraryNestedArchives(wrapperPath)
      ).resolves.toEqual([
        {
          extractionDestinationDirectory: wrapperPath,
          folderPath: nestedArchivePath,
          isArchive: true,
          title: 'Inner Game'
        }
      ])

      await fs.mkdir(gameFolderPath)
      await fs.writeFile(join(gameFolderPath, 'assets.zip'), 'asset archive')
      await fs.mkdir(join(gameFolderPath, 'GameData'))
      await expect(
        findLocalLibraryNestedArchives(gameFolderPath)
      ).resolves.toEqual([
        {
          extractionDestinationDirectory: gameFolderPath,
          folderPath: join(gameFolderPath, 'assets.zip'),
          isArchive: true,
          title: 'assets'
        }
      ])
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('extracts a nested archive to a selected directory and removes the wrapper', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-nested-extract-')
    )
    const wrapperPath = join(rootPath, 'Extracted Wrapper')
    const sourcePath = join(rootPath, 'payload.txt')
    const nestedArchivePath = join(wrapperPath, 'Inner Game.7z')
    const destinationDirectory = join(rootPath, 'Selected Destination')

    try {
      await fs.mkdir(wrapperPath)
      await fs.mkdir(destinationDirectory)
      await fs.writeFile(sourcePath, 'nested payload')
      await execFileAsync(path7z, ['a', nestedArchivePath, sourcePath], {
        cwd: rootPath,
        windowsHide: true
      })
      await fs.rm(sourcePath)

      const [nestedArchive] = await findLocalLibraryNestedArchives(wrapperPath)
      expect(nestedArchive).toMatchObject({
        cleanupAfterExtractionPath: wrapperPath,
        extractionDestinationDirectory: rootPath,
        folderPath: nestedArchivePath
      })

      await expect(
        extractLocalLibraryArchive({
          archivePath: nestedArchivePath,
          cleanupPath: nestedArchive.cleanupAfterExtractionPath,
          destinationDirectory: wrapperPath,
          destinationName: 'Unsafe Destination',
          selectedPaths: ['payload.txt']
        })
      ).rejects.toThrow(
        'The extraction folder must be outside the cleanup folder'
      )

      const result = await extractLocalLibraryArchive({
        archivePath: nestedArchivePath,
        cleanupPath: nestedArchive.cleanupAfterExtractionPath,
        destinationDirectory,
        destinationName: 'Final Game',
        selectedPaths: ['payload.txt']
      })

      expect(result).toEqual({
        folderPath: join(destinationDirectory, 'Final Game'),
        title: 'Final Game'
      })
      await expect(
        fs.readFile(join(result.folderPath, 'payload.txt'), 'utf8')
      ).resolves.toBe('nested payload')
      await expect(fs.access(wrapperPath)).rejects.toMatchObject({
        code: 'ENOENT'
      })
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('still reports success when removing the cleanup folder fails after the move', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-cleanup-failure-')
    )
    const wrapperPath = join(rootPath, 'Extracted Wrapper')
    const sourcePath = join(rootPath, 'payload.txt')
    const nestedArchivePath = join(wrapperPath, 'Inner Game.7z')
    const destinationDirectory = join(rootPath, 'Destination')

    try {
      await fs.mkdir(wrapperPath)
      await fs.mkdir(destinationDirectory)
      await fs.writeFile(sourcePath, 'kept payload')
      await execFileAsync(path7z, ['a', nestedArchivePath, sourcePath], {
        cwd: rootPath,
        windowsHide: true
      })
      await fs.rm(sourcePath)

      const originalRm = fs.rm.bind(fs)
      jest
        .spyOn(fs, 'rm')
        .mockImplementation(((
          path: string,
          options?: Parameters<typeof fs.rm>[1]
        ) =>
          path === wrapperPath
            ? Promise.reject(
                Object.assign(new Error('folder is in use'), { code: 'EBUSY' })
              )
            : originalRm(path, options)) as typeof fs.rm)

      const result = await extractLocalLibraryArchive({
        archivePath: nestedArchivePath,
        cleanupPath: wrapperPath,
        destinationDirectory,
        destinationName: 'Final Game',
        selectedPaths: ['payload.txt']
      })

      expect(result).toEqual({
        folderPath: join(destinationDirectory, 'Final Game'),
        title: 'Final Game'
      })
      await expect(
        fs.readFile(join(result.folderPath, 'payload.txt'), 'utf8')
      ).resolves.toBe('kept payload')
      expect(logWarning).toHaveBeenCalledWith(
        [expect.stringContaining('could not remove'), expect.anything()],
        'Backend'
      )
      // The source folder is left in place for the user to handle
      await expect(fs.access(nestedArchivePath)).resolves.toBeUndefined()
    } finally {
      jest.restoreAllMocks()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('cancels an extraction that is in progress', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-cancel-extraction-')
    )
    const sourcePath = join(rootPath, 'payload.txt')
    const archivePath = join(rootPath, 'Game.7z')

    try {
      await fs.writeFile(sourcePath, 'payload')
      await execFileAsync(path7z, ['a', archivePath, sourcePath], {
        cwd: rootPath,
        windowsHide: true
      })
      await fs.rm(sourcePath)

      expect(cancelLocalLibraryArchiveExtraction(archivePath)).toBe(false)

      const extraction = extractLocalLibraryArchive({
        archivePath,
        destinationName: 'Cancelled Game',
        selectedPaths: ['payload.txt']
      })
      expect(cancelLocalLibraryArchiveExtraction(archivePath)).toBe(true)

      await expect(extraction).rejects.toThrow(
        'Archive extraction was cancelled'
      )
      await expect(
        fs.access(join(rootPath, 'Cancelled Game'))
      ).rejects.toMatchObject({ code: 'ENOENT' })
      expect(
        (await fs.readdir(rootPath)).filter((name) =>
          name.startsWith('.heroic-extract-')
        )
      ).toEqual([])

      // A cancelled extraction does not block the next attempt
      await expect(
        extractLocalLibraryArchive({
          archivePath,
          destinationName: 'Second Try',
          selectedPaths: ['payload.txt']
        })
      ).resolves.toMatchObject({ title: 'Second Try' })
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('groups multipart candidates and keeps unselected archives and loose files', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-nested-candidates-')
    )
    const wrapperPath = join(rootPath, 'Extracted Wrapper')
    const sourcePath = join(rootPath, 'payload.txt')
    const mainArchivePath = join(wrapperPath, 'Main Game.7z')

    try {
      await fs.mkdir(wrapperPath)
      await fs.writeFile(sourcePath, 'main game')
      await execFileAsync(path7z, ['a', mainArchivePath, sourcePath], {
        cwd: rootPath,
        windowsHide: true
      })
      await fs.rm(sourcePath)
      await fs.writeFile(join(wrapperPath, 'Artbook.zip'), 'artbook')
      await fs.writeFile(join(wrapperPath, 'OST.part1.rar'), 'ost part 1')
      await fs.writeFile(join(wrapperPath, 'OST.part2.rar'), 'ost part 2')
      await fs.writeFile(join(wrapperPath, 'readme.txt'), 'keep me')

      const candidates = await findLocalLibraryNestedArchives(wrapperPath)
      expect(candidates).toEqual([
        {
          extractionDestinationDirectory: wrapperPath,
          folderPath: join(wrapperPath, 'Artbook.zip'),
          isArchive: true,
          title: 'Artbook'
        },
        {
          extractionDestinationDirectory: wrapperPath,
          folderPath: mainArchivePath,
          isArchive: true,
          title: 'Main Game'
        },
        {
          extractionDestinationDirectory: wrapperPath,
          folderPath: join(wrapperPath, 'OST.part1.rar'),
          isArchive: true,
          title: 'OST'
        }
      ])

      const mainCandidate = candidates[1]
      const result = await extractLocalLibraryArchive({
        archivePath: mainCandidate.folderPath,
        cleanupPath: mainCandidate.cleanupAfterExtractionPath,
        destinationDirectory: rootPath,
        destinationName: mainCandidate.title,
        selectedPaths: ['payload.txt']
      })

      expect(result.folderPath).toBe(join(rootPath, 'Main Game'))
      await expect(
        fs.readFile(join(result.folderPath, 'payload.txt'), 'utf8')
      ).resolves.toBe('main game')
      await expect(
        fs.readFile(join(wrapperPath, 'readme.txt'), 'utf8')
      ).resolves.toBe('keep me')
      await expect(fs.access(join(wrapperPath, 'Artbook.zip'))).resolves.toBe(
        undefined
      )
      await expect(fs.access(mainArchivePath)).resolves.toBe(undefined)
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('accepts a complete split archive that only has a first volume', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-single-volume-archive-')
    )
    const sourcePath = join(rootPath, 'small.txt')
    const archiveBasePath = join(rootPath, 'Small Game.7z')
    const firstPartPath = `${archiveBasePath}.001`

    try {
      await fs.writeFile(sourcePath, 'complete')
      await execFileAsync(path7z, ['a', '-v1m', archiveBasePath, sourcePath], {
        cwd: rootPath,
        windowsHide: true
      })
      await fs.rm(sourcePath)

      await expect(fs.readdir(rootPath)).resolves.toEqual(['Small Game.7z.001'])
      await expect(inspectLocalLibraryArchive(firstPartPath)).resolves.toEqual({
        archivePath: firstPartPath,
        isMultipart: true,
        missingParts: [],
        partPaths: [firstPartPath]
      })
      await expect(listLocalLibraryArchive(firstPartPath)).resolves.toEqual([
        {
          path: 'small.txt',
          isDirectory: false,
          size: 8
        }
      ])
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('rejects enormous gaps without allocating one entry per missing part', async () => {
    const rootPath = await fs.mkdtemp(join(process.cwd(), '.tmp-heroic-gap-'))
    try {
      const path = join(rootPath, 'Game.7z.999999999')
      await fs.writeFile(path, 'orphan')
      await expect(inspectLocalLibraryArchive(path)).rejects.toThrow(
        'First missing part: 1'
      )
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('inspects, extracts, and deletes multipart archives from their first volume', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-multipart-archive-')
    )
    const sourcePath = join(rootPath, 'payload.bin')
    const archiveBasePath = join(rootPath, 'Multipart Game.7z')

    try {
      const payload = randomBytes(8 * 1024)
      await fs.writeFile(sourcePath, payload)
      await execFileAsync(path7z, ['a', '-v1k', archiveBasePath, sourcePath], {
        cwd: rootPath,
        windowsHide: true
      })
      await fs.rm(sourcePath)

      const partNames = (await fs.readdir(rootPath))
        .filter((name) => name.startsWith('Multipart Game.7z.'))
        .sort()
      expect(partNames.length).toBeGreaterThan(2)

      const firstPartPath = join(rootPath, partNames[0])
      const secondPartPath = join(rootPath, partNames[1])
      const lastPartPath = join(rootPath, partNames.at(-1)!)
      const lastPartContents = await fs.readFile(lastPartPath)
      await fs.rm(lastPartPath)

      await expect(listLocalLibraryArchive(firstPartPath)).rejects.toThrow(
        'The archive is incomplete. Add the remaining parts and try again.'
      )

      await fs.writeFile(lastPartPath, lastPartContents)
      const secondPartContents = await fs.readFile(secondPartPath)
      await fs.rm(secondPartPath)

      await expect(
        inspectLocalLibraryArchive(lastPartPath)
      ).resolves.toMatchObject({
        archivePath: firstPartPath,
        isMultipart: true,
        missingParts: [2]
      })
      await expect(listLocalLibraryArchive(firstPartPath)).rejects.toThrow(
        'Archive parts are missing: 2'
      )

      await fs.writeFile(secondPartPath, secondPartContents)
      const archiveInfo = await inspectLocalLibraryArchive(lastPartPath)
      expect(archiveInfo).toEqual({
        archivePath: firstPartPath,
        isMultipart: true,
        missingParts: [],
        partPaths: partNames.map((name) => join(rootPath, name))
      })

      const entries = await listLocalLibraryArchive(lastPartPath)
      expect(entries).toEqual([
        {
          path: 'payload.bin',
          isDirectory: false,
          size: payload.length
        }
      ])

      const result = await extractLocalLibraryArchive({
        archivePath: lastPartPath,
        destinationName: 'Extracted Multipart Game',
        selectedPaths: ['payload.bin']
      })
      await expect(
        fs.readFile(join(result.folderPath, 'payload.bin'))
      ).resolves.toEqual(payload)

      await deleteLocalLibraryArchive(
        lastPartPath,
        await archiveSourceSignature(archiveInfo.partPaths)
      )
      await Promise.all(
        archiveInfo.partPaths.map((partPath) =>
          expect(fs.access(partPath)).rejects.toMatchObject({ code: 'ENOENT' })
        )
      )
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('deletes only supported archive files', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-delete-archive-')
    )
    const archivePath = join(rootPath, 'game.zip')
    const ordinaryFilePath = join(rootPath, 'game.exe')

    try {
      await fs.writeFile(archivePath, 'archive')
      await fs.writeFile(ordinaryFilePath, 'game')

      await deleteLocalLibraryArchive(
        archivePath,
        await archiveSourceSignature([archivePath])
      )
      await expect(fs.access(archivePath)).rejects.toMatchObject({
        code: 'ENOENT'
      })
      await expect(
        deleteLocalLibraryArchive(ordinaryFilePath, undefined)
      ).rejects.toThrow('not a supported archive')
      await expect(fs.readFile(ordinaryFilePath, 'utf8')).resolves.toBe('game')
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('lists and extracts .tar.gz archives into real files via two-stage 7z', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-targz-archive-')
    )
    const srcRoot = join(rootPath, 'src')
    const archivePath = join(rootPath, 'Novel.tar.gz')
    const progressEvents: Array<{ percent: number; file?: string }> = []

    try {
      await fs.mkdir(join(srcRoot, 'Novel', 'Data'), { recursive: true })
      await fs.writeFile(join(srcRoot, 'Novel', 'game.exe'), 'exe-bytes')
      await fs.writeFile(
        join(srcRoot, 'Novel', 'Data', 'script.txt'),
        'hello tar'
      )
      await execFileAsync('tar', ['-czf', archivePath, '-C', srcRoot, 'Novel'])
      await fs.rm(srcRoot, { recursive: true, force: true })

      const entries = await listLocalLibraryArchive(archivePath)
      expect(entries.map((entry) => entry.path)).toEqual(
        expect.arrayContaining([
          'Novel',
          'Novel/game.exe',
          'Novel/Data',
          'Novel/Data/script.txt'
        ])
      )
      expect(entries.some((entry) => entry.path.endsWith('.tar'))).toBe(false)

      const result = await extractLocalLibraryArchive({
        archivePath,
        destinationName: 'Extracted Novel',
        selectedPaths: ['Novel'],
        onProgress: (progress) => progressEvents.push(progress)
      })

      expect(result).toEqual({
        folderPath: join(rootPath, 'Extracted Novel'),
        title: 'Extracted Novel'
      })
      await expect(
        fs.readFile(join(result.folderPath, 'game.exe'), 'utf8')
      ).resolves.toBe('exe-bytes')
      await expect(
        fs.readFile(join(result.folderPath, 'Data', 'script.txt'), 'utf8')
      ).resolves.toBe('hello tar')
      expect(progressEvents.at(-1)?.percent).toBe(100)
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('kills both stages when a two-stage .tar.gz extraction is cancelled', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-targz-cancel-')
    )
    const srcRoot = join(rootPath, 'src')
    const archivePath = join(rootPath, 'Large.tar.gz')
    const childProcess =
      jest.requireActual<typeof import('child_process')>('child_process')
    const spawnedChildren: Array<ReturnType<typeof childProcess.spawn>> = []
    const originalSpawn = childProcess.spawn

    try {
      await fs.mkdir(join(srcRoot, 'Large'), { recursive: true })
      // Large random-ish payload so the 2-stage pipeline stays active long enough to cancel.
      await fs.writeFile(
        join(srcRoot, 'Large', 'payload.bin'),
        randomBytes(4 * 1024 * 1024)
      )
      await execFileAsync('tar', ['-czf', archivePath, '-C', srcRoot, 'Large'])
      await fs.rm(srcRoot, { recursive: true, force: true })

      jest.spyOn(childProcess, 'spawn').mockImplementation(((
        ...args: Parameters<typeof originalSpawn>
      ) => {
        const child = originalSpawn(...args)
        spawnedChildren.push(child)
        if (spawnedChildren.length === 2) {
          cancelLocalLibraryArchiveExtraction(archivePath)
        }
        return child
      }) as typeof originalSpawn)

      const extraction = extractLocalLibraryArchive({
        archivePath,
        destinationName: 'Cancelled Tar',
        selectedPaths: ['Large/payload.bin']
      })

      await expect(extraction).rejects.toThrow(
        'Archive extraction was cancelled'
      )
      // At least the 2 listing children + 2 extraction children (or aborted at stage 2)
      expect(spawnedChildren.length).toBeGreaterThanOrEqual(2)
      for (const child of spawnedChildren) {
        expect(child.exitCode !== null || child.signalCode !== null).toBe(true)
      }
      await expect(
        fs.access(join(rootPath, 'Cancelled Tar'))
      ).rejects.toMatchObject({ code: 'ENOENT' })
      expect(
        (await fs.readdir(rootPath)).filter((name) =>
          name.startsWith('.heroic-extract-')
        )
      ).toEqual([])
    } finally {
      jest.restoreAllMocks()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('detects, lists, and extracts CP932 zip names without the UTF-8 flag as UTF-8', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-cp932-zip-')
    )
    const archivePath = join(rootPath, 'JapaneseGame.zip')
    // Shift_JIS (CP932) raw bytes for:
    //   "ゲーム/セーブ.txt"
    //   "ゲーム/削除.txt"
    //   "ゲーム/表.txt" (0x95 0x5C contains trail byte 0x5C '\\')
    const saveNameBytes = Buffer.from([
      0x83, 0x51, 0x81, 0x5b, 0x83, 0x80, 0x2f, 0x83, 0x5a, 0x81, 0x5b, 0x83,
      0x75, 0x2e, 0x74, 0x78, 0x74
    ])
    const skipNameBytes = Buffer.from([
      0x83, 0x51, 0x81, 0x5b, 0x83, 0x80, 0x2f, 0x8d, 0xed, 0x8f, 0x9c, 0x2e,
      0x74, 0x78, 0x74
    ])
    const tableNameBytes = Buffer.from([
      0x83, 0x51, 0x81, 0x5b, 0x83, 0x80, 0x2f, 0x95, 0x5c, 0x2e, 0x74, 0x78,
      0x74
    ])

    try {
      await fs.writeFile(
        archivePath,
        buildTestZip([
          { name: saveNameBytes, content: Buffer.from('save-data'), flags: 0 },
          { name: skipNameBytes, content: Buffer.from('skip-data'), flags: 0 },
          { name: tableNameBytes, content: Buffer.from('table-5c'), flags: 0 }
        ])
      )

      const info = await inspectLocalLibraryArchive(archivePath)
      expect(info.nameEncoding).toBe('cp932')

      const entries = await listLocalLibraryArchive(archivePath)
      expect(entries.map((entry) => entry.path)).toEqual([
        'ゲーム',
        'ゲーム/セーブ.txt',
        'ゲーム/削除.txt',
        'ゲーム/表.txt'
      ])

      // Partial extraction selecting decoded CP932 paths
      const result = await extractLocalLibraryArchive({
        archivePath,
        destinationName: 'JP Extracted',
        selectedPaths: ['ゲーム/セーブ.txt', 'ゲーム/表.txt']
      })

      await expect(
        fs.readFile(join(result.folderPath, 'セーブ.txt'), 'utf8')
      ).resolves.toBe('save-data')
      await expect(
        fs.readFile(join(result.folderPath, '表.txt'), 'utf8')
      ).resolves.toBe('table-5c')
      await expect(
        fs.access(join(result.folderPath, '削除.txt'))
      ).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('leaves UTF-8-flag and pure-ASCII zips untouched', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-utf8-zip-')
    )
    const utf8ZipPath = join(rootPath, 'Utf8Game.zip')
    const asciiZipPath = join(rootPath, 'AsciiGame.zip')

    try {
      await fs.writeFile(
        utf8ZipPath,
        buildTestZip([
          {
            name: Buffer.from('ゲーム/セーブ.txt', 'utf8'),
            content: Buffer.from('utf8-save'),
            flags: 0x0800
          }
        ])
      )
      await fs.writeFile(
        asciiZipPath,
        buildTestZip([
          {
            name: Buffer.from('Game/save.txt', 'ascii'),
            content: Buffer.from('ascii-save'),
            flags: 0
          }
        ])
      )

      const utf8Info = await inspectLocalLibraryArchive(utf8ZipPath)
      expect(utf8Info.nameEncoding).toBeUndefined()
      const asciiInfo = await inspectLocalLibraryArchive(asciiZipPath)
      expect(asciiInfo.nameEncoding).toBeUndefined()

      const utf8Entries = await listLocalLibraryArchive(utf8ZipPath)
      expect(utf8Entries.map((entry) => entry.path)).toEqual([
        'ゲーム',
        'ゲーム/セーブ.txt'
      ])

      const result = await extractLocalLibraryArchive({
        archivePath: utf8ZipPath,
        destinationName: 'UTF8 Extracted',
        selectedPaths: ['ゲーム/セーブ.txt']
      })
      await expect(
        fs.readFile(join(result.folderPath, 'セーブ.txt'), 'utf8')
      ).resolves.toBe('utf8-save')
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('extracts only selected paths without writing unselected files to staging', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-partial-extract-')
    )
    const srcRoot = join(rootPath, 'src')
    const archive7z = join(rootPath, 'Partial.7z')
    const archiveTgz = join(rootPath, 'Partial.tar.gz')

    try {
      await fs.mkdir(join(srcRoot, 'Game', 'Keep'), { recursive: true })
      await fs.mkdir(join(srcRoot, 'Game', 'Skip'), { recursive: true })
      await fs.writeFile(join(srcRoot, 'Game', 'Keep', 'keep.txt'), 'keep')
      await fs.writeFile(
        join(srcRoot, 'Game', 'Keep', 'file [1].txt'),
        'literal-brackets'
      )
      await fs.writeFile(
        join(srcRoot, 'Game', 'Skip', 'big.bin'),
        Buffer.alloc(256 * 1024, 0x58)
      )

      await execFileAsync(path7z, ['a', archive7z, 'Game'], {
        cwd: srcRoot,
        windowsHide: true
      })
      await execFileAsync('tar', ['-czf', archiveTgz, '-C', srcRoot, 'Game'])
      await fs.rm(srcRoot, { recursive: true, force: true })

      for (const [label, archivePath] of [
        ['7z', archive7z],
        ['tgz', archiveTgz]
      ] as const) {
        const rmSpy = jest.spyOn(fs, 'rm')
        const result = await extractLocalLibraryArchive({
          archivePath,
          destinationName: `Partial-${label}`,
          selectedPaths: ['Game/Keep/keep.txt', 'Game/Keep/file [1].txt']
        })

        await expect(
          fs.readFile(join(result.folderPath, 'Keep', 'keep.txt'), 'utf8')
        ).resolves.toBe('keep')
        await expect(
          fs.readFile(join(result.folderPath, 'Keep', 'file [1].txt'), 'utf8')
        ).resolves.toBe('literal-brackets')
        await expect(
          fs.access(join(result.folderPath, 'Skip'))
        ).rejects.toMatchObject({ code: 'ENOENT' })

        // pruneExtractedTree must never have had to delete Skip or big.bin because 7zz never wrote them.
        const removedPaths = rmSpy.mock.calls.map(([target]) => String(target))
        expect(
          removedPaths.some(
            (target) => target.includes('Skip') || target.includes('big.bin')
          )
        ).toBe(false)
        rmSpy.mockRestore()
      }
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('computes space requirements accurately, handles statfs errors, and refuses extraction when space is insufficient', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-space-check-')
    )
    const srcRoot = join(rootPath, 'src')
    const archivePath = join(rootPath, 'SpaceGame.7z')
    const MIB = 1024 * 1024

    try {
      await fs.mkdir(join(srcRoot, 'SpaceGame'), { recursive: true })
      await fs.writeFile(
        join(srcRoot, 'SpaceGame', 'a.bin'),
        Buffer.alloc(1000, 1)
      )
      await fs.writeFile(
        join(srcRoot, 'SpaceGame', 'b.bin'),
        Buffer.alloc(2000, 2)
      )
      await execFileAsync(path7z, ['a', archivePath, 'SpaceGame'], {
        cwd: srcRoot,
        windowsHide: true
      })
      await fs.rm(srcRoot, { recursive: true, force: true })

      // 1) Plenty of free space -> all entries vs subset
      const statfsSpy = jest.spyOn(fs, 'statfs').mockResolvedValue({
        type: 0,
        bsize: 1,
        blocks: 1024 * MIB,
        bfree: 512 * MIB,
        bavail: 512 * MIB,
        files: 0,
        ffree: 0
      })

      await expect(
        checkLocalLibraryArchiveSpace({ archivePath })
      ).resolves.toEqual({
        requiredBytes: 3000,
        freeBytes: 512 * MIB,
        enough: true
      })
      await expect(
        checkLocalLibraryArchiveSpace({
          archivePath,
          selectedPaths: ['SpaceGame/a.bin']
        })
      ).resolves.toEqual({
        requiredBytes: 1000,
        freeBytes: 512 * MIB,
        enough: true
      })

      // 2) Boundary check: below required*1.05 + 256 MiB -> enough: false
      statfsSpy.mockResolvedValue({
        type: 0,
        bsize: 1,
        blocks: 512 * MIB,
        bfree: 256 * MIB + 3149,
        bavail: 256 * MIB + 3149,
        files: 0,
        ffree: 0
      })
      await expect(
        checkLocalLibraryArchiveSpace({ archivePath })
      ).resolves.toEqual({
        requiredBytes: 3000,
        freeBytes: 256 * MIB + 3149,
        enough: false
      })

      // Exact boundary: 3000 * 1.05 + 256 MiB = 3150 + 256 MiB -> enough: true
      statfsSpy.mockResolvedValue({
        type: 0,
        bsize: 1,
        blocks: 512 * MIB,
        bfree: 256 * MIB + 3150,
        bavail: 256 * MIB + 3150,
        files: 0,
        ffree: 0
      })
      await expect(
        checkLocalLibraryArchiveSpace({ archivePath })
      ).resolves.toEqual({
        requiredBytes: 3000,
        freeBytes: 256 * MIB + 3150,
        enough: true
      })

      // 3) Extraction refused when not enough space
      statfsSpy.mockResolvedValue({
        type: 0,
        bsize: 1,
        blocks: 200 * MIB,
        bfree: 100 * MIB,
        bavail: 100 * MIB,
        files: 0,
        ffree: 0
      })
      await expect(
        extractLocalLibraryArchive({
          archivePath,
          destinationName: 'No Space Game',
          selectedPaths: ['SpaceGame/a.bin']
        })
      ).rejects.toThrow(/^Not enough space: needs .+, .+ free$/)
      await expect(
        fs.access(join(rootPath, 'No Space Game'))
      ).rejects.toMatchObject({ code: 'ENOENT' })

      // 4) statfs throws -> freeBytes: null, enough: true
      statfsSpy.mockRejectedValue(
        Object.assign(new Error('ENOSYS'), { code: 'ENOSYS' })
      )
      await expect(
        checkLocalLibraryArchiveSpace({ archivePath })
      ).resolves.toEqual({
        requiredBytes: 3000,
        freeBytes: null,
        enough: true
      })
    } finally {
      jest.restoreAllMocks()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  describe('saved archive passwords', () => {
    beforeEach(() => {
      clearRememberedArchivePasswords()
      mockArchivePasswords = ['ryuugames.com']
      spawnedArgsHistory.length = 0
    })

    afterEach(() => {
      clearRememberedArchivePasswords()
      mockArchivePasswords = ['ryuugames.com']
    })

    it('lists, checks space, and extracts a header-encrypted 7z using saved default password without re-probing', async () => {
      const rootPath = await fs.mkdtemp(
        join(process.cwd(), 'local-archive-saved-7z-')
      )

      try {
        const sourceDir = join(rootPath, 'source')
        await fs.mkdir(join(sourceDir, 'HeaderEnc'), { recursive: true })
        await fs.writeFile(
          join(sourceDir, 'HeaderEnc', 'game.exe'),
          'HEADER-ENC-EXE'
        )

        const archivePath = join(rootPath, 'HeaderEnc.7z')
        await execFileAsync(path7z, [
          'a',
          '-t7z',
          '-mhe=on',
          '-pryuugames.com',
          archivePath,
          join(sourceDir, 'HeaderEnc')
        ])

        spawnedArgsHistory.length = 0

        // Listing works with no password given
        const entries = await listLocalLibraryArchive(archivePath)
        expect(entries.some((e) => e.path === 'HeaderEnc/game.exe')).toBe(true)
        await expect(
          getLocalLibraryArchivePasswordSource(archivePath)
        ).resolves.toBe('saved')

        // Space check and extraction reuse the remembered password with no extra probes
        spawnedArgsHistory.length = 0
        const space = await checkLocalLibraryArchiveSpace({ archivePath })
        expect(space.requiredBytes).toBe('HEADER-ENC-EXE'.length)

        const extracted = await extractLocalLibraryArchive({
          archivePath,
          destinationName: 'HeaderEncOut',
          selectedPaths: ['HeaderEnc/game.exe']
        })
        expect(extracted.folderPath).toBe(join(rootPath, 'HeaderEncOut'))
        expect(
          await fs.readFile(join(extracted.folderPath, 'game.exe'), 'utf8')
        ).toBe('HEADER-ENC-EXE')

        // Every 7z call after the initial listing already had -pryuugames.com (no empty -p probe)
        expect(spawnedArgsHistory.length).toBeGreaterThanOrEqual(2)
        for (const args of spawnedArgsHistory) {
          expect(args).toContain('-pryuugames.com')
          expect(args).not.toContain('-p')
          expect(args[0]).not.toBe('t')
        }
      } finally {
        await fs.rm(rootPath, { recursive: true, force: true })
      }
    })

    it('probes only the smallest encrypted file on data-encrypted zip and reuses remembered password', async () => {
      const rootPath = await fs.mkdtemp(
        join(process.cwd(), 'local-archive-saved-zip-')
      )

      try {
        const sourceDir = join(rootPath, 'source')
        await fs.mkdir(join(sourceDir, 'DataEnc'), { recursive: true })
        await fs.writeFile(
          join(sourceDir, 'DataEnc', 'big.bin'),
          Buffer.alloc(4096, 0x41)
        )
        await fs.writeFile(join(sourceDir, 'DataEnc', 'tiny.txt'), 'small')

        const archivePath = join(rootPath, 'DataEnc.zip')
        await execFileAsync(path7z, [
          'a',
          '-tzip',
          '-pryuugames.com',
          archivePath,
          join(sourceDir, 'DataEnc')
        ])

        // Listing succeeds without a password (zip central directory is unencrypted)
        const entries = await listLocalLibraryArchive(archivePath)
        expect(entries.some((e) => e.path === 'DataEnc/tiny.txt')).toBe(true)
        expect(
          entries.find((e) => e.path === 'DataEnc/tiny.txt')?.isEncrypted
        ).toBe(true)

        spawnedArgsHistory.length = 0

        // First extraction probes the smallest encrypted file and succeeds with no password passed
        const firstExtract = await extractLocalLibraryArchive({
          archivePath,
          destinationName: 'DataEncOut1',
          selectedPaths: ['DataEnc']
        })
        expect(
          await fs.readFile(join(firstExtract.folderPath, 'tiny.txt'), 'utf8')
        ).toBe('small')
        await expect(
          getLocalLibraryArchivePasswordSource(archivePath)
        ).resolves.toBe('saved')

        const probeCalls = spawnedArgsHistory.filter(
          (args) => args[0] === 'x' && args.includes('-so')
        )
        expect(probeCalls).toHaveLength(1)
        expect(probeCalls[0]).toContain('-spd')
        expect(probeCalls[0]).toContain('-pryuugames.com')
        expect(probeCalls[0][probeCalls[0].length - 1]).toBe('DataEnc/tiny.txt')
        expect(spawnedArgsHistory.some((args) => args[0] === 't')).toBe(false)

        // Second extraction reuses the remembered password with NO second probe
        spawnedArgsHistory.length = 0
        const secondExtract = await extractLocalLibraryArchive({
          archivePath,
          destinationName: 'DataEncOut2',
          selectedPaths: ['DataEnc']
        })
        expect(
          await fs.readFile(join(secondExtract.folderPath, 'tiny.txt'), 'utf8')
        ).toBe('small')

        const secondProbeCalls = spawnedArgsHistory.filter(
          (args) => args[0] === 'x' && args.includes('-so')
        )
        expect(secondProbeCalls).toHaveLength(0)
      } finally {
        await fs.rm(rootPath, { recursive: true, force: true })
      }
    })

    it('handles wrong saved list, empty list [], undefined default, and entered password source', async () => {
      const rootPath = await fs.mkdtemp(
        join(process.cwd(), 'local-archive-pw-cases-')
      )

      try {
        const sourceDir = join(rootPath, 'source')
        await fs.mkdir(join(sourceDir, 'Game'), { recursive: true })
        await fs.writeFile(join(sourceDir, 'Game', 'game.exe'), 'EXE')

        const defaultArchive = join(rootPath, 'DefaultPw.7z')
        await execFileAsync(path7z, [
          'a',
          '-t7z',
          '-mhe=on',
          '-pryuugames.com',
          defaultArchive,
          join(sourceDir, 'Game')
        ])

        // 1) Wrong saved list -> password error
        mockArchivePasswords = ['wrong-1', 'wrong-2']
        await expect(listLocalLibraryArchive(defaultArchive)).rejects.toThrow(
          'Archive password is required or incorrect'
        )
        await expect(
          getLocalLibraryArchivePasswordSource(defaultArchive)
        ).resolves.toBeNull()

        // 2) Empty archivePasswords [] -> no candidate tries
        mockArchivePasswords = []
        spawnedArgsHistory.length = 0
        await expect(listLocalLibraryArchive(defaultArchive)).rejects.toThrow(
          'Archive password is required or incorrect'
        )
        expect(spawnedArgsHistory).toHaveLength(1)
        expect(spawnedArgsHistory[0]).toContain('-p')

        // 3) undefined (older config) -> falls back to default ryuugames.com
        mockArchivePasswords = undefined
        const entries = await listLocalLibraryArchive(defaultArchive)
        expect(entries.some((e) => e.path === 'Game/game.exe')).toBe(true)
        await expect(
          getLocalLibraryArchivePasswordSource(defaultArchive)
        ).resolves.toBe('saved')

        // 4) Explicitly entered password -> source 'entered' and remembered
        const customArchive = join(rootPath, 'CustomPw.7z')
        await execFileAsync(path7z, [
          'a',
          '-t7z',
          '-mhe=on',
          '-pmanual-secret',
          customArchive,
          join(sourceDir, 'Game')
        ])
        mockArchivePasswords = ['ryuugames.com']
        const customEntries = await listLocalLibraryArchive(
          customArchive,
          'manual-secret'
        )
        expect(customEntries.some((e) => e.path === 'Game/game.exe')).toBe(true)
        await expect(
          getLocalLibraryArchivePasswordSource(customArchive)
        ).resolves.toBe('entered')

        // Subsequent extraction without password reuses the entered password
        spawnedArgsHistory.length = 0
        const extracted = await extractLocalLibraryArchive({
          archivePath: customArchive,
          destinationName: 'CustomOut',
          selectedPaths: ['Game']
        })
        expect(
          await fs.readFile(join(extracted.folderPath, 'game.exe'), 'utf8')
        ).toBe('EXE')
        for (const args of spawnedArgsHistory) {
          expect(args).toContain('-pmanual-secret')
          expect(args).not.toContain('-pryuugames.com')
        }
      } finally {
        await fs.rm(rootPath, { recursive: true, force: true })
      }
    })
  })
})

it('refuses to clean up a replacement or a changed multipart set', async () => {
  const dir = await fs.mkdtemp(join(process.cwd(), '.tmp-heroic-archive-'))
  const first = join(dir, 'Game.7z.001')
  const second = join(dir, 'Game.7z.002')
  try {
    await fs.writeFile(first, 'same size')
    const signature = await archiveSourceSignature([first])
    await fs.writeFile(second, 'late')
    await expect(deleteLocalLibraryArchive(first, signature)).rejects.toThrow(
      /changed/
    )
    expect(await fs.readFile(second, 'utf8')).toBe('late')
    const both = await archiveSourceSignature([first, second])
    await fs.writeFile(second + '.tmp', 'data')
    await fs.rename(second + '.tmp', second)
    await expect(deleteLocalLibraryArchive(first, both)).rejects.toThrow(
      /changed/
    )
    expect(await fs.readFile(second, 'utf8')).toBe('data')
    expect(await fs.readFile(first, 'utf8')).toBe('same size')
  } finally {
    await fs.rm(dir, { recursive: true, force: true })
  }
})
