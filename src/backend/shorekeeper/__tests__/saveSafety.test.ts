import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import AdmZip from 'adm-zip'
import type { GameInfo } from 'common/types'
import type { ShorekeeperRemoteSaveMeta } from 'common/types/shorekeeper'

let mockIsWindows = false
jest.mock('node:path', () => {
  const actual = jest.requireActual<typeof import('node:path')>('node:path')
  return { ...actual }
})
let mockAppFolder = ''
let mockGames: GameInfo[] = []
let mockGameSettings: Record<string, Record<string, unknown>> = {}
let mockVndbMatches: Record<string, unknown> = {}

const mockDownloadSaveZip = jest.fn<Promise<Buffer>, [string, unknown?]>()
const mockFetchSaveMeta = jest.fn<
  Promise<ShorekeeperRemoteSaveMeta | null>,
  [string, unknown?]
>()
const mockUploadSaveZip = jest.fn<
  Promise<ShorekeeperRemoteSaveMeta>,
  [string, Buffer, { baseHash?: string; force?: boolean }?, unknown?]
>()

class MockShorekeeperHttpError extends Error {
  status: number
  body: unknown

  constructor(status: number, message: string, body?: unknown) {
    super(message)
    this.name = 'ShorekeeperHttpError'
    this.status = status
    this.body = body
  }
}

jest.mock('backend/constants/environment', () => ({
  get isWindows() {
    return mockIsWindows
  }
}))

jest.mock('backend/constants/paths', () => ({
  get appFolder() {
    return mockAppFolder
  },
  get userDataPath() {
    return mockAppFolder
  },
  get userHome() {
    return mockAppFolder
  }
}))

jest.mock('../client', () => ({
  downloadShorekeeperSaveZip: (...args: [string, unknown?]) =>
    mockDownloadSaveZip(...args),
  fetchShorekeeperSaveMeta: (...args: [string, unknown?]) =>
    mockFetchSaveMeta(...args),
  getShorekeeperConfig: () => ({ saveBackupDir: '' }),
  ShorekeeperHttpError: MockShorekeeperHttpError,
  uploadShorekeeperSaveZip: (
    ...args: [string, Buffer, { baseHash?: string; force?: boolean }?, unknown?]
  ) => mockUploadSaveZip(...args)
}))

jest.mock('backend/storeManagers/sideload/electronStores', () => ({
  libraryStore: {
    get: (_key: string, fallback: GameInfo[]) => mockGames ?? fallback
  }
}))

jest.mock('backend/game_config', () => ({
  GameConfig: {
    get: (appName: string) => ({
      getSettings: () => Promise.resolve(mockGameSettings[appName] ?? {})
    })
  }
}))

jest.mock('backend/vn_engine/detect', () => ({
  getVnEngineForGame: () => Promise.resolve({ engine: null, isVnEngine: false })
}))

jest.mock('backend/vndb', () => ({
  getVndbGameMatch: (appName: string) => mockVndbMatches[appName] ?? null
}))

jest.mock('backend/logger', () => ({
  logError: jest.fn(),
  logInfo: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))

let mockSavesOnNas = true
jest.mock('../smartDrive', () => ({
  getSaveConflict: () => undefined,
  settleSmartDrive: () => Promise.resolve(mockSavesOnNas)
}))

import {
  createSaveLocationsStore,
  getConfirmedSaveLocation,
  setSaveLocationsStore
} from '../saveLocations'
import {
  discoverModifiedSaveFolder,
  forgetSaveSyncState,
  getSaveFolderInfo,
  hashSaveFolder,
  recheckSaveConflict,
  syncShorekeeperSaves
} from '../saves'

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex')
}

function makeZip(
  entries: Record<string, string | Buffer>,
  dirs: string[] = []
): Buffer {
  const zip = new AdmZip()
  for (const dir of dirs) {
    const normalized = dir.endsWith('/') ? dir : `${dir}/`
    zip.addFile(normalized, Buffer.alloc(0))
  }
  for (const [name, content] of Object.entries(entries)) {
    zip.addFile(
      name,
      Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    )
  }
  return zip.toBuffer()
}

function makeRemoteMeta(
  appName: string,
  zipBuf: Buffer,
  updatedAt = '2026-06-01T12:00:00.000Z'
): ShorekeeperRemoteSaveMeta {
  return {
    appName,
    hash: sha256(zipBuf),
    sizeBytes: zipBuf.length,
    updatedAt,
    deviceName: 'kagari'
  }
}

function makeGame(
  appName: string,
  title: string,
  installPath: string,
  shorekeeperId?: string
): GameInfo {
  return {
    runner: 'sideload',
    app_name: appName,
    title,
    art_cover: '',
    art_square: '',
    canRunOffline: true,
    is_installed: true,
    folder_name: installPath,
    install: {
      install_path: installPath,
      executable: join(installPath, 'game.exe'),
      is_dlc: false
    },
    ...(shorekeeperId
      ? {
          shorekeeper: {
            id: shorekeeperId,
            relativePath: title,
            isArchive: false,
            sizeBytes: 100,
            mode: 'cached',
            lastSyncedAt: '2026-06-01T00:00:00.000Z'
          }
        }
      : {})
  }
}

async function readStateFile(): Promise<
  Record<string, Record<string, unknown>>
> {
  const statePath = join(mockAppFolder, 'shorekeeper_save_state.json')
  if (!existsSync(statePath)) return {}
  return JSON.parse(await readFile(statePath, 'utf8')) as Record<
    string,
    Record<string, unknown>
  >
}

describe('Shorekeeper save sync safety', () => {
  let tmpRoot = ''

  beforeEach(async () => {
    mockIsWindows = false
    tmpRoot = await mkdtemp(join(tmpdir(), 'heroic-sk-safety-'))
    mockAppFolder = join(tmpRoot, 'heroic-config')
    await mkdir(mockAppFolder, { recursive: true })
    setSaveLocationsStore(
      createSaveLocationsStore(join(mockAppFolder, 'store'))
    )
    mockGames = []
    mockGameSettings = {}
    mockVndbMatches = {}
    mockDownloadSaveZip.mockReset()
    mockFetchSaveMeta.mockReset()
    mockUploadSaveZip.mockReset()
  })

  afterEach(async () => {
    setSaveLocationsStore(null)
    await rm(tmpRoot, { recursive: true, force: true })
  })

  it('hashes in path order when files are read in several batches', async () => {
    const folder = join(tmpRoot, 'many-saves')
    await mkdir(folder)
    const expected = createHash('sha256')
    const files: string[] = []
    for (let i = 10; i < 30; i++) {
      const name = `slot${i}.dat`
      files.push(join(folder, name))
      await writeFile(join(folder, name), `SAVE ${i}`)
      expected.update(name).update('\0').update(`SAVE ${i}`).update('\0')
    }
    const digest = expected.digest('hex')
    expect(await hashSaveFolder(folder)).toBe(digest)
    expect(await hashSaveFolder(folder, files.reverse())).toBe(digest)
  })

  it('hashes Windows paths in normalized relative order, matching ZIP entry order', async () => {
    // Linux filenames emulate the Windows separator while retaining real file I/O.
    const folder = join(tmpRoot, 'windows-order')
    await mkdir(folder)
    await writeFile(join(folder, 'a\\slot.dat'), 'SAVE')
    await writeFile(join(folder, 'a0.dat'), 'CONFIG')
    const separator = jest.replaceProperty(
      jest.requireMock<typeof import('node:path')>('node:path'),
      'sep',
      '\\'
    )
    const expected = createHash('sha256')
      .update('a/slot.dat')
      .update('\0')
      .update('SAVE')
      .update('\0')
      .update('a0.dat')
      .update('\0')
      .update('CONFIG')
      .update('\0')
      .digest('hex')
    try {
      expect(await hashSaveFolder(folder)).toBe(expected)
    } finally {
      separator.restore()
    }
  })

  it('touches no save while newer ones wait in the smart drive', async () => {
    const gameRoot = join(tmpRoot, 'games', 'Clannad')
    await mkdir(join(gameRoot, 'savedata'), { recursive: true })
    await writeFile(join(gameRoot, 'savedata', 'slot1.dat'), 'OLD')
    mockGames = [makeGame('clannad', 'Clannad', gameRoot, 'sk-clannad')]
    mockSavesOnNas = false
    try {
      for (const resolution of ['auto', 'upload', 'download'] as const) {
        const { status } = await syncShorekeeperSaves('clannad', { resolution })
        expect(status).toBe('error')
      }
    } finally {
      mockSavesOnNas = true
    }
    expect(mockUploadSaveZip).not.toHaveBeenCalled()
    expect(mockDownloadSaveZip).not.toHaveBeenCalled()
  })

  it('item 1: downloads when local folder is empty and remote exists, even with prior state; up-to-date when both empty', async () => {
    const gameRoot = join(tmpRoot, 'games', 'Clannad')
    const saveDir = join(gameRoot, 'savedata')
    await mkdir(saveDir, { recursive: true })
    await writeFile(join(saveDir, 'slot1.dat'), 'GOOD-SAVE', 'utf8')

    const goodZip = makeZip({ 'slot1.dat': 'GOOD-SAVE' })
    const goodMeta = makeRemoteMeta('sk-clannad', goodZip)
    const oldLocalHash = await hashSaveFolder(saveDir)

    mockGames = [makeGame('clannad', 'Clannad', gameRoot, 'sk-clannad')]
    await writeFile(
      join(mockAppFolder, 'shorekeeper_save_state.json'),
      JSON.stringify({
        'sk-clannad': {
          remoteHash: goodMeta.hash,
          localHash: oldLocalHash,
          syncedAt: goodMeta.updatedAt,
          inSync: true
        }
      }),
      'utf8'
    )

    // Local folder is emptied while remote is unchanged
    await rm(join(saveDir, 'slot1.dat'))
    mockFetchSaveMeta.mockResolvedValue(goodMeta)
    mockDownloadSaveZip.mockResolvedValue(goodZip)

    const res = await syncShorekeeperSaves('clannad')
    expect(res.status).toBe('downloaded')
    expect(mockUploadSaveZip).not.toHaveBeenCalled()
    expect(await readFile(join(saveDir, 'slot1.dat'), 'utf8')).toBe('GOOD-SAVE')

    // Empty local + changed remote with prior state also downloads
    const newerZip = makeZip({ 'slot1.dat': 'NEWER-SAVE' })
    const newerMeta = makeRemoteMeta(
      'sk-clannad',
      newerZip,
      '2026-06-02T12:00:00.000Z'
    )
    await rm(join(saveDir, 'slot1.dat'))
    mockFetchSaveMeta.mockResolvedValue(newerMeta)
    mockDownloadSaveZip.mockResolvedValue(newerZip)

    const res2 = await syncShorekeeperSaves('clannad')
    expect(res2.status).toBe('downloaded')
    expect(mockUploadSaveZip).not.toHaveBeenCalled()
    expect(await readFile(join(saveDir, 'slot1.dat'), 'utf8')).toBe(
      'NEWER-SAVE'
    )

    // Empty local + no remote -> up-to-date
    await rm(join(saveDir, 'slot1.dat'))
    mockFetchSaveMeta.mockResolvedValue(null)
    const res3 = await syncShorekeeperSaves('clannad')
    expect(res3.status).toBe('up-to-date')
    expect(mockUploadSaveZip).not.toHaveBeenCalled()
  })

  it('item 2: records savePath and folderId and refuses to upload when folder is recreated or path changes', async () => {
    const gameRoot = join(tmpRoot, 'games', 'Saya')
    const saveDir = join(gameRoot, 'savedata')
    await mkdir(saveDir, { recursive: true })
    await writeFile(join(saveDir, 'slot1.dat'), 'ORIGINAL-SAVE', 'utf8')

    mockGames = [makeGame('saya', 'Saya', gameRoot, 'sk-saya')]
    const initialZip = makeZip({ 'slot1.dat': 'ORIGINAL-SAVE' })
    const initialMeta = makeRemoteMeta('sk-saya', initialZip)

    mockFetchSaveMeta.mockResolvedValue(null)
    mockUploadSaveZip.mockResolvedValue(initialMeta)

    const first = await syncShorekeeperSaves('saya')
    expect(first.status).toBe('uploaded')
    expect(mockUploadSaveZip).toHaveBeenCalledTimes(1)

    const originalIno = String((await stat(saveDir, { bigint: true })).ino)
    const stateAfterFirst = await readStateFile()
    expect(stateAfterFirst['sk-saya']?.savePath).toBe(saveDir)
    expect(stateAfterFirst['sk-saya']?.folderId).toBe(originalIno)

    // Recreate folder at same path with a guaranteed different inode
    const placeholders: string[] = []
    let newIno = originalIno
    for (let i = 0; i < 10 && newIno === originalIno; i++) {
      await rm(saveDir, { recursive: true, force: true })
      const holder = join(gameRoot, `holder-${i}`)
      await mkdir(holder)
      placeholders.push(holder)
      await mkdir(saveDir)
      newIno = String((await stat(saveDir, { bigint: true })).ino)
    }
    expect(newIno).not.toBe(originalIno)

    await writeFile(join(saveDir, 'slot1.dat'), 'FRESH-START-SAVE', 'utf8')
    mockUploadSaveZip.mockReset()
    mockFetchSaveMeta.mockResolvedValue(initialMeta)
    mockDownloadSaveZip.mockResolvedValue(initialZip)

    const recreatedRes = await syncShorekeeperSaves('saya')
    expect(recreatedRes.status).toBe('conflict')
    expect(mockUploadSaveZip).not.toHaveBeenCalled()
    expect(await readFile(join(saveDir, 'slot1.dat'), 'utf8')).toBe(
      'FRESH-START-SAVE'
    )

    // Different savePath also ignores previous hashes and refuses to upload
    const otherDir = join(tmpRoot, 'other-saves')
    await mkdir(otherDir, { recursive: true })
    await writeFile(join(otherDir, 'slot1.dat'), 'OTHER-FOLDER-SAVE', 'utf8')
    await writeFile(
      join(mockAppFolder, 'shorekeeper_save_state.json'),
      JSON.stringify({
        'sk-saya': {
          remoteHash: initialMeta.hash,
          localHash: 'stale-hash',
          syncedAt: initialMeta.updatedAt,
          inSync: true,
          savePath: saveDir,
          folderId: newIno
        }
      }),
      'utf8'
    )

    const movedRes = await syncShorekeeperSaves('saya', {
      saveFolderOverride: otherDir
    })
    expect(movedRes.status).toBe('conflict')
    expect(mockUploadSaveZip).not.toHaveBeenCalled()
    expect(await readFile(join(otherDir, 'slot1.dat'), 'utf8')).toBe(
      'OTHER-FOLDER-SAVE'
    )

    // Windows case-insensitive path comparison treats same path + folderId as same folder
    mockIsWindows = true
    const otherIno = String((await stat(otherDir, { bigint: true })).ino)
    await writeFile(
      join(mockAppFolder, 'shorekeeper_save_state.json'),
      JSON.stringify({
        'sk-saya': {
          remoteHash: initialMeta.hash,
          localHash: 'previous-local-hash',
          syncedAt: initialMeta.updatedAt,
          inSync: true,
          savePath: otherDir.toUpperCase(),
          folderId: otherIno
        }
      }),
      'utf8'
    )
    const winUpdatedZip = makeZip({ 'slot1.dat': 'OTHER-FOLDER-SAVE' })
    const winUpdatedMeta = makeRemoteMeta(
      'sk-saya',
      winUpdatedZip,
      '2026-06-03T00:00:00.000Z'
    )
    mockUploadSaveZip.mockResolvedValue(winUpdatedMeta)
    const winRes = await syncShorekeeperSaves('saya', {
      saveFolderOverride: otherDir
    })
    expect(winRes.status).toBe('uploaded')
    expect(mockUploadSaveZip).toHaveBeenCalledTimes(1)

    // Legacy state without savePath keeps current behavior (uploads when local changed & remote unchanged)
    mockIsWindows = false
    mockUploadSaveZip.mockReset()
    mockUploadSaveZip.mockResolvedValue(winUpdatedMeta)
    await writeFile(
      join(mockAppFolder, 'shorekeeper_save_state.json'),
      JSON.stringify({
        'sk-saya': {
          remoteHash: initialMeta.hash,
          localHash: 'old-local-hash',
          syncedAt: initialMeta.updatedAt,
          inSync: true
        }
      }),
      'utf8'
    )
    const legacyRes = await syncShorekeeperSaves('saya', {
      saveFolderOverride: otherDir
    })
    expect(legacyRes.status).toBe('uploaded')
    expect(mockUploadSaveZip).toHaveBeenCalledTimes(1)
  })

  it('item 3: treats identical local and remote content as up-to-date on both local conflict check and 409 branch', async () => {
    const gameRoot = join(tmpRoot, 'games', 'ShareVN')
    const saveDir = join(gameRoot, 'savedata')
    await mkdir(join(saveDir, 'sub'), { recursive: true })
    await writeFile(join(saveDir, 'sub', 'slot1.dat'), 'SHARED-CONTENT', 'utf8')
    await writeFile(join(saveDir, 'config.ini'), 'VOL=80', 'utf8')

    mockGames = [makeGame('share-vn', 'ShareVN', gameRoot, 'sk-share')]

    // Remote zip contains identical files PLUS an explicit directory entry
    const identicalZip = makeZip(
      {
        'config.ini': 'VOL=80',
        'sub/slot1.dat': 'SHARED-CONTENT'
      },
      ['sub/']
    )
    const remoteMeta = makeRemoteMeta('sk-share', identicalZip)

    // Case A: local check sees localChanged && remoteChanged (e.g. second PC on same SMB share)
    await writeFile(
      join(mockAppFolder, 'shorekeeper_save_state.json'),
      JSON.stringify({
        'sk-share': {
          remoteHash: 'older-remote-hash',
          localHash: 'older-local-hash',
          syncedAt: '2026-05-01T00:00:00.000Z',
          inSync: true
        }
      }),
      'utf8'
    )
    mockFetchSaveMeta.mockResolvedValue(remoteMeta)
    mockDownloadSaveZip.mockResolvedValue(identicalZip)

    const localCheckRes = await syncShorekeeperSaves('share-vn')
    expect(localCheckRes.status).toBe('up-to-date')
    expect(mockUploadSaveZip).not.toHaveBeenCalled()
    const stateAfterLocal = await readStateFile()
    expect(stateAfterLocal['sk-share']).toMatchObject({
      remoteHash: remoteMeta.hash,
      localHash: await hashSaveFolder(saveDir),
      inSync: true,
      savePath: saveDir
    })

    // Case B: 409 branch when upload races with identical remote save
    const staleMeta = makeRemoteMeta(
      'sk-share',
      makeZip({ 'config.ini': 'OLD' }),
      '2026-05-01T00:00:00.000Z'
    )
    await writeFile(
      join(mockAppFolder, 'shorekeeper_save_state.json'),
      JSON.stringify({
        'sk-share': {
          remoteHash: staleMeta.hash,
          localHash: 'older-local-hash',
          syncedAt: staleMeta.updatedAt,
          inSync: true
        }
      }),
      'utf8'
    )
    mockFetchSaveMeta.mockResolvedValue(staleMeta)
    mockUploadSaveZip.mockRejectedValue(
      new MockShorekeeperHttpError(409, 'Save conflict', { remote: remoteMeta })
    )
    mockDownloadSaveZip.mockResolvedValue(identicalZip)

    const raceRes = await syncShorekeeperSaves('share-vn')
    expect(raceRes.status).toBe('up-to-date')
    const stateAfter409 = await readStateFile()
    expect(stateAfter409['sk-share']).toMatchObject({
      remoteHash: remoteMeta.hash,
      localHash: await hashSaveFolder(saveDir),
      inSync: true
    })

    // Case C: genuinely different content still returns conflict
    const diffZip = makeZip({
      'config.ini': 'VOL=80',
      'sub/slot1.dat': 'DIFFERENT-CONTENT'
    })
    const diffMeta = makeRemoteMeta('sk-share', diffZip)
    await writeFile(
      join(mockAppFolder, 'shorekeeper_save_state.json'),
      JSON.stringify({
        'sk-share': {
          remoteHash: 'older-remote-hash',
          localHash: 'older-local-hash',
          syncedAt: '2026-05-01T00:00:00.000Z',
          inSync: true
        }
      }),
      'utf8'
    )
    mockFetchSaveMeta.mockResolvedValue(diffMeta)
    mockDownloadSaveZip.mockResolvedValue(diffZip)

    const diffRes = await syncShorekeeperSaves('share-vn')
    expect(diffRes.status).toBe('conflict')
  })

  it('item 4: verifies download sha256 with one retry and validates zip readability without touching local files on error', async () => {
    const gameRoot = join(tmpRoot, 'games', 'VerifyVN')
    const saveDir = join(gameRoot, 'savedata')
    await mkdir(saveDir, { recursive: true })
    await writeFile(join(saveDir, 'slot1.dat'), 'LOCAL-GOOD', 'utf8')

    mockGames = [makeGame('verify-vn', 'VerifyVN', gameRoot, 'sk-verify')]

    const zipV1 = makeZip({ 'slot1.dat': 'REMOTE-V1' })
    const metaV1 = makeRemoteMeta(
      'sk-verify',
      zipV1,
      '2026-06-01T10:00:00.000Z'
    )
    const zipV2 = makeZip({ 'slot1.dat': 'REMOTE-V2' })
    const metaV2 = makeRemoteMeta(
      'sk-verify',
      zipV2,
      '2026-06-01T10:05:00.000Z'
    )

    // Subcase A: persistent hash mismatch retries once then errors without touching local files
    mockFetchSaveMeta.mockResolvedValue(metaV1)
    mockDownloadSaveZip.mockResolvedValue(Buffer.from('CORRUPT-BYTES'))

    const badHashRes = await syncShorekeeperSaves('verify-vn', {
      resolution: 'download'
    })
    expect(badHashRes.status).toBe('error')
    expect(mockFetchSaveMeta).toHaveBeenCalledTimes(2)
    expect(mockDownloadSaveZip).toHaveBeenCalledTimes(2)
    expect(await readFile(join(saveDir, 'slot1.dat'), 'utf8')).toBe(
      'LOCAL-GOOD'
    )

    // Subcase B: matching hash but unreadable/invalid zip errors without touching local files
    mockFetchSaveMeta.mockReset()
    mockDownloadSaveZip.mockReset()
    const notAZip = Buffer.from('NOT-A-VALID-ZIP-ARCHIVE')
    const notAZipMeta = makeRemoteMeta('sk-verify', notAZip)
    mockFetchSaveMeta.mockResolvedValue(notAZipMeta)
    mockDownloadSaveZip.mockResolvedValue(notAZip)

    const badZipRes = await syncShorekeeperSaves('verify-vn', {
      resolution: 'download'
    })
    expect(badZipRes.status).toBe('error')
    expect(await readFile(join(saveDir, 'slot1.dat'), 'utf8')).toBe(
      'LOCAL-GOOD'
    )

    // Subcase C: matching hash, valid zip header, but corrupted compressed entry -> error without touching local files
    mockFetchSaveMeta.mockReset()
    mockDownloadSaveZip.mockReset()
    const bigZip = makeZip({ 'slot1.dat': Buffer.alloc(2048, 65) })
    const corruptEntryZip = Buffer.from(bigZip)
    corruptEntryZip[45] ^= 0xff
    const corruptEntryMeta = makeRemoteMeta('sk-verify', corruptEntryZip)
    mockFetchSaveMeta.mockResolvedValue(corruptEntryMeta)
    mockDownloadSaveZip.mockResolvedValue(corruptEntryZip)

    const badEntryRes = await syncShorekeeperSaves('verify-vn', {
      resolution: 'download'
    })
    expect(badEntryRes.status).toBe('error')
    expect(await readFile(join(saveDir, 'slot1.dat'), 'utf8')).toBe(
      'LOCAL-GOOD'
    )

    // Subcase D: first download mismatches stale metaV1, retry re-fetches metaV2 + zipV2 and succeeds
    mockFetchSaveMeta.mockReset()
    mockDownloadSaveZip.mockReset()
    mockFetchSaveMeta
      .mockResolvedValueOnce(metaV1)
      .mockResolvedValueOnce(metaV2)
    mockDownloadSaveZip
      .mockResolvedValueOnce(zipV2)
      .mockResolvedValueOnce(zipV2)

    const retryOkRes = await syncShorekeeperSaves('verify-vn', {
      resolution: 'download'
    })
    expect(retryOkRes.status).toBe('downloaded')
    expect(mockFetchSaveMeta).toHaveBeenCalledTimes(2)
    expect(mockDownloadSaveZip).toHaveBeenCalledTimes(2)
    expect(await readFile(join(saveDir, 'slot1.dat'), 'utf8')).toBe('REMOTE-V2')
  })

  it('item 5: rejects partial profile-scan hits without developer match and gates Windows external discovery', async () => {
    const gameRoot = join(tmpRoot, 'games', 'Amakano')
    const fakePrefix = join(tmpRoot, 'prefixes', 'amakano-pfx')
    const roaming = join(
      fakePrefix,
      'drive_c',
      'users',
      'steamuser',
      'AppData',
      'Roaming'
    )
    const partialOnlyDir = join(roaming, 'Amakano2')
    await mkdir(gameRoot, { recursive: true })
    await mkdir(partialOnlyDir, { recursive: true })

    mockGames = [makeGame('amakano', 'Amakano', gameRoot)]
    mockGameSettings['amakano'] = { winePrefix: fakePrefix }
    mockVndbMatches['amakano'] = {
      vndbTitle: 'Amakano',
      developers: ['Azarashi Soft']
    }

    // Partial match without developer match must NOT be returned
    const partialInfo = await getSaveFolderInfo('amakano')
    expect(partialInfo.path).toBeNull()
    expect(partialInfo.source).toBeNull()

    // Partial match inside a folder matching developer IS allowed
    const devPartialDir = join(roaming, 'Azarashi Soft', 'Amakano_SS')
    await mkdir(devPartialDir, { recursive: true })
    const devPartialInfo = await getSaveFolderInfo('amakano')
    expect(devPartialInfo.path).toBe(devPartialDir)
    expect(devPartialInfo.source).toBe('profile-scan')

    // Exact normalized title match without developer folder IS allowed
    await rm(devPartialDir, { recursive: true, force: true })
    const exactDir = join(roaming, 'Amakano')
    await mkdir(exactDir, { recursive: true })
    const exactInfo = await getSaveFolderInfo('amakano')
    expect(exactInfo.path).toBe(exactDir)
    expect(exactInfo.source).toBe('profile-scan')

    // Windows discoverModifiedSaveFolder: ignore unrelated external AppData folder
    mockIsWindows = true
    const winAppData = join(tmpRoot, 'win-appdata', 'Roaming')
    const unrelatedDir = join(winAppData, 'Spotify', 'Users')
    await mkdir(unrelatedDir, { recursive: true })
    const sessionStart = Date.now()
    await writeFile(join(unrelatedDir, 'prefs.dat'), 'NOISE', 'utf8')

    const ignoredWin = await discoverModifiedSaveFolder(
      'amakano',
      sessionStart,
      [winAppData]
    )
    expect(ignoredWin).toBeNull()
    expect(getConfirmedSaveLocation('amakano')).toBeNull()

    // Windows discoverModifiedSaveFolder: partial title match outside game folder IS enough
    const partialWinDir = join(winAppData, 'Amakano_saves')
    await mkdir(partialWinDir, { recursive: true })
    await writeFile(join(partialWinDir, 'save01.dat'), 'DATA', 'utf8')

    const matchedWin = await discoverModifiedSaveFolder(
      'amakano',
      sessionStart,
      [winAppData]
    )
    expect(matchedWin).toBe(partialWinDir)
    expect(getConfirmedSaveLocation('amakano')?.path).toBe(partialWinDir)

    // Windows discoverModifiedSaveFolder: in-game folder keeps current behavior (no title match required)
    const inGameDir = join(gameRoot, 'my_custom_slots')
    await mkdir(inGameDir, { recursive: true })
    await writeFile(join(inGameDir, 'slot1.dat'), 'IN-GAME', 'utf8')
    const inGameFound = await discoverModifiedSaveFolder(
      'amakano',
      sessionStart,
      [gameRoot]
    )
    expect(inGameFound).toBe(inGameDir)

    // Non-Windows (Wine prefix) keeps current behavior (unrelated name still discovered)
    mockIsWindows = false
    const nonWinFound = await discoverModifiedSaveFolder(
      'amakano',
      sessionStart,
      [winAppData]
    )
    expect(nonWinFound).not.toBeNull()
  })

  it('item 6: serializes concurrent shorekeeper_save_state.json writes atomically without losing entries', async () => {
    const ids = ['game-1', 'game-2', 'game-3', 'game-4', 'game-5']
    const games: GameInfo[] = []

    for (const id of ids) {
      const gameRoot = join(tmpRoot, 'games', id)
      const saveDir = join(gameRoot, 'savedata')
      await mkdir(saveDir, { recursive: true })
      await writeFile(join(saveDir, 'slot1.dat'), `DATA-${id}`, 'utf8')
      games.push(makeGame(id, id, gameRoot, `sk-${id}`))
    }
    mockGames = games
    mockFetchSaveMeta.mockResolvedValue(null)
    mockUploadSaveZip.mockImplementation((remoteId, buf) =>
      Promise.resolve(makeRemoteMeta(remoteId, buf))
    )

    const results = await Promise.all(ids.map((id) => syncShorekeeperSaves(id)))
    for (const res of results) {
      expect(res.status).toBe('uploaded')
    }

    const state = await readStateFile()
    for (const id of ids) {
      expect(state[`sk-${id}`]).toBeDefined()
      expect(state[`sk-${id}`]?.inSync).toBe(true)
    }

    const configFiles = await readdir(mockAppFolder)
    expect(configFiles.filter((f) => f.includes('.tmp'))).toEqual([])
  })

  it('clears a recorded conflict once both copies match, without touching them', async () => {
    const gameRoot = join(tmpRoot, 'games', 'Shared')
    const saveDir = join(gameRoot, 'savedata')
    await mkdir(saveDir, { recursive: true })
    await writeFile(join(saveDir, 'slot1.dat'), 'FROM-THE-NAS', 'utf8')
    mockGames = [makeGame('shared', 'Shared', gameRoot, 'sk-shared')]
    const statePath = join(mockAppFolder, 'shorekeeper_save_state.json')
    const conflict = { remoteHash: '', localHash: '', inSync: false }
    await writeFile(statePath, JSON.stringify({ 'sk-shared': conflict }))

    // Still different: stays a conflict, and is not downloaded again
    const older = makeZip({ 'slot1.dat': 'OLDER' })
    mockFetchSaveMeta.mockResolvedValue(makeRemoteMeta('sk-shared', older))
    mockDownloadSaveZip.mockResolvedValue(older)
    expect(
      await Promise.all([
        recheckSaveConflict('shared'),
        recheckSaveConflict('sk-shared')
      ])
    ).toEqual([false, false])
    expect(await recheckSaveConflict('shared')).toBe(false)
    expect(mockDownloadSaveZip).toHaveBeenCalledTimes(1)
    expect((await readStateFile())['sk-shared']).toEqual(conflict)

    // The other PC uploaded this folder
    const same = makeZip({ 'slot1.dat': 'FROM-THE-NAS' })
    const meta = makeRemoteMeta('sk-shared', same)
    mockFetchSaveMeta.mockResolvedValue(meta)
    mockDownloadSaveZip.mockResolvedValue(same)
    // Newer saves may still be on their way from the smart drive
    mockSavesOnNas = false
    expect(await recheckSaveConflict('shared')).toBe(false)
    expect((await readStateFile())['sk-shared']).toEqual(conflict)
    mockSavesOnNas = true
    expect(await recheckSaveConflict('shared')).toBe(true)
    expect((await readStateFile())['sk-shared']).toMatchObject({
      inSync: true,
      remoteHash: meta.hash,
      syncedAt: meta.updatedAt
    })
    expect(await readFile(join(saveDir, 'slot1.dat'), 'utf8')).toBe(
      'FROM-THE-NAS'
    )
    expect(mockUploadSaveZip).not.toHaveBeenCalled()
    expect(await recheckSaveConflict('shared')).toBe(false)
  })

  it('item 8: forgetSaveSyncState removes specified entries through the serialized queue', async () => {
    const gameRoot = join(tmpRoot, 'games', 'KeepGame')
    const saveDir = join(gameRoot, 'savedata')
    await mkdir(saveDir, { recursive: true })
    await writeFile(join(saveDir, 'slot1.dat'), 'KEEP', 'utf8')
    mockGames = [makeGame('keep-game', 'KeepGame', gameRoot, 'sk-keep')]
    mockFetchSaveMeta.mockResolvedValue(null)
    mockUploadSaveZip.mockImplementation((remoteId, buf) =>
      Promise.resolve(makeRemoteMeta(remoteId, buf))
    )

    await writeFile(
      join(mockAppFolder, 'shorekeeper_save_state.json'),
      JSON.stringify({
        'sk-drop-1': { remoteHash: 'a', localHash: 'a', inSync: true },
        'sk-stay': { remoteHash: 'b', localHash: 'b', inSync: true },
        'sk-drop-2': { remoteHash: 'c', localHash: 'c', inSync: true }
      }),
      'utf8'
    )

    await Promise.all([
      forgetSaveSyncState(['sk-drop-1', 'sk-drop-2']),
      syncShorekeeperSaves('keep-game')
    ])

    const state = await readStateFile()
    expect(state['sk-drop-1']).toBeUndefined()
    expect(state['sk-drop-2']).toBeUndefined()
    expect(state['sk-stay']).toBeDefined()
    expect(state['sk-keep']).toBeDefined()
  })
})
