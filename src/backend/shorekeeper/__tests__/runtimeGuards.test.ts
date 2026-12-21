import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GameInfo } from 'common/types'

let mockGames: GameInfo[] = []
let mockInstallPath = ''
let mockSmbPath = ''
let mockUserDataPath = ''

const mockSendFrontendMessage = jest.fn()
const mockPushLocalGameToShorekeeper = jest.fn()

jest.mock('backend/ipc', () => ({
  sendFrontendMessage: (...args: unknown[]) => mockSendFrontendMessage(...args),
  addHandler: jest.fn()
}))

jest.mock('backend/logger', () => ({
  LogPrefix: { Backend: 'Backend' },
  logInfo: jest.fn(),
  logWarning: jest.fn(),
  logError: jest.fn()
}))

jest.mock('backend/constants/paths', () => ({
  get heroicInstallPath() {
    return mockInstallPath
  },
  get userDataPath() {
    return mockUserDataPath
  },
  get appFolder() {
    return mockUserDataPath
  }
}))

jest.mock('backend/constants/environment', () => ({
  isWindows: false
}))

jest.mock('backend/constants/key_value_stores', () => ({
  tsStore: { get: () => '', raw_store: {} },
  configStore: { get: (_k: string, fallback: unknown) => fallback }
}))

jest.mock('backend/storeManagers/sideload/electronStores', () => ({
  libraryStore: {
    get: (_key: string, fallback: GameInfo[]) => mockGames ?? fallback,
    set: (_key: string, next: GameInfo[]) => {
      mockGames = next
    }
  }
}))

jest.mock('backend/reading_log/sessionTracker', () => ({
  getActiveSessionState: () => null
}))

jest.mock('backend/shorekeeper/client', () => ({
  getShorekeeperConfig: () => ({
    enabled: true,
    url: 'http://127.0.0.1:9999',
    smbMountPath: mockSmbPath,
    localCacheDir: mockInstallPath,
    deviceName: 'test',
    autoSyncSaves: true,
    syncScreenshots: false
  }),
  fetchShorekeeperManifest: jest.fn(),
  resolveShorekeeperConnection: jest.fn(),
  hasStoredShorekeeperToken: () => true,
  setStoredShorekeeperToken: jest.fn(),
  testShorekeeperConnection: jest.fn(),
  shorekeeperFetch: jest.fn()
}))

jest.mock('backend/shorekeeper/archives', () => ({
  extractShorekeeperArchiveOnServer: jest.fn(),
  pushLocalGameToShorekeeper: (...args: unknown[]) =>
    mockPushLocalGameToShorekeeper(...args),
  uploadArchiveToShorekeeper: jest.fn()
}))

jest.mock('backend/shorekeeper/backups', () => ({
  deleteShorekeeperBackup: jest.fn(),
  downloadBackupFromShorekeeper: jest.fn(),
  listShorekeeperBackups: jest.fn(),
  uploadBackupToShorekeeper: jest.fn()
}))

jest.mock('backend/shorekeeper/saves', () => ({
  detectVnSaveFolder: jest.fn(() => Promise.resolve(null)),
  forgetSaveSyncState: jest.fn(),
  getSafetyBackupDir: () => join(mockUserDataPath, 'safety'),
  hashSaveFolder: () => Promise.resolve('hash'),
  syncShorekeeperSaves: jest.fn(() => Promise.resolve({ status: 'up-to-date' }))
}))

jest.mock('backend/shorekeeper/sync', () => ({
  getShorekeeperGameStatus: jest.fn(),
  runFullShorekeeperSync: jest.fn(),
  updateTransferredGame: jest.fn()
}))

jest.mock('backend/vndb', () => ({
  getVndbGameMatch: () => null
}))

jest.mock('backend/vndb/userLists', () => ({
  getVndbUserLists: async () => ({ entries: [] })
}))

jest.mock('backend/utils', () => ({
  openUrlOrFile: jest.fn(),
  showItemInFolder: jest.fn()
}))

import {
  recordGameStatusUpdate,
  resetGameRuntimeForTest,
  withGameOperation
} from 'backend/gameRuntime'
import { LocalGameFilesProvider } from 'backend/gameFiles/localProvider'
import { NasGameFilesProvider } from 'backend/gameFiles/nasProvider'
import {
  installShorekeeperGameLocally,
  removeShorekeeperLocalCache,
  switchShorekeeperGameToNasDirect
} from '../install'
import { guardedPushLocalGame, guardedRemoveLocalCache } from '../ipc_handler'
import { offloadGame } from '../offload'

const mockedSaves = jest.mocked(
  jest.requireMock<typeof import('../saves')>('../saves')
)
const mockedClient = jest.mocked(
  jest.requireMock<typeof import('../client')>('../client')
)

describe('B3 runtime guards across Shorekeeper and gameFiles mutations', () => {
  let workDir = ''
  let gameDir = ''
  let sourceDir = ''

  beforeEach(async () => {
    resetGameRuntimeForTest()
    mockedSaves.detectVnSaveFolder.mockResolvedValue(null)
    jest
      .requireMock('../saves')
      .syncShorekeeperSaves.mockResolvedValue({ status: 'up-to-date' })
    mockSendFrontendMessage.mockClear()
    mockPushLocalGameToShorekeeper.mockReset()

    workDir = await mkdtemp(join(tmpdir(), 'heroic-b3-guards-'))
    mockInstallPath = join(workDir, 'installs')
    mockSmbPath = join(workDir, 'smb')
    mockUserDataPath = join(workDir, 'userdata')
    gameDir = join(mockInstallPath, 'SampleVN')
    sourceDir = join(workDir, 'src')

    await mkdir(gameDir, { recursive: true })
    await mkdir(join(mockSmbPath, 'SampleVN'), { recursive: true })
    await mkdir(mockUserDataPath, { recursive: true })
    await mkdir(sourceDir, { recursive: true })
    await writeFile(join(gameDir, 'game.exe'), 'EXE')
    await writeFile(join(gameDir, 'script.txt'), 'hello')
    await writeFile(join(sourceDir, 'patch.txt'), 'patch')

    mockGames = [
      {
        app_name: 'vn-b3',
        runner: 'sideload',
        title: 'Sample VN',
        is_installed: true,
        isVisualNovel: true,
        folder_name: gameDir,
        install: {
          platform: 'Windows',
          is_dlc: false,
          install_path: gameDir,
          executable: join(gameDir, 'game.exe')
        },
        shorekeeper: {
          id: 'sk-vn-b3',
          relativePath: 'SampleVN',
          isArchive: false,
          sizeBytes: 10,
          mode: 'cached',
          executableRelPath: 'game.exe'
        }
      } as GameInfo
    ]
  })

  afterEach(async () => {
    resetGameRuntimeForTest()
    await rm(workDir, { recursive: true, force: true })
  })

  it('rejects every B3 Shorekeeper action while the game is running', async () => {
    recordGameStatusUpdate({ appName: 'vn-b3', status: 'playing' })

    const removeRes = await removeShorekeeperLocalCache('vn-b3')
    expect(removeRes.status).toBe('error')
    expect(removeRes.error).toMatch(/Sample VN is running/i)
    expect(existsSync(join(gameDir, 'game.exe'))).toBe(true)

    const nasRes = switchShorekeeperGameToNasDirect('vn-b3')
    expect(nasRes.status).toBe('error')
    expect(nasRes.error).toMatch(/Sample VN is running/i)

    const installRes = await installShorekeeperGameLocally('vn-b3')
    expect(installRes.status).toBe('error')
    expect(installRes.error).toMatch(/Sample VN is running/i)

    const pushRes = await guardedPushLocalGame({
      appName: 'vn-b3',
      removeLocalAfterUpload: true
    })
    expect(pushRes.status).toBe('error')
    expect(pushRes.error).toMatch(/Sample VN is running/i)
    expect(mockPushLocalGameToShorekeeper).not.toHaveBeenCalled()

    const offloadRes = await offloadGame('vn-b3')
    expect(offloadRes.status).toBe('error')
    if (offloadRes.status === 'error') {
      expect(offloadRes.step).toBe('preflight')
      expect(offloadRes.error).toMatch(/Sample VN is running/i)
    }
  })

  it('rejects every B3 Shorekeeper action while another operation holds the lock', async () => {
    await withGameOperation('vn-b3', 'Background sync', async () => {
      const removeRes = await removeShorekeeperLocalCache('vn-b3')
      expect(removeRes.status).toBe('error')
      expect(removeRes.error).toMatch(/Background sync is already in progress/i)

      const nasRes = switchShorekeeperGameToNasDirect('vn-b3')
      expect(nasRes.status).toBe('error')
      expect(nasRes.error).toMatch(/Background sync is already in progress/i)

      const installRes = await installShorekeeperGameLocally('vn-b3')
      expect(installRes.status).toBe('error')
      expect(installRes.error).toMatch(
        /Background sync is already in progress/i
      )

      const pushRes = await guardedPushLocalGame({
        appName: 'vn-b3',
        removeLocalAfterUpload: true
      })
      expect(pushRes.status).toBe('error')
      expect(pushRes.error).toMatch(/Background sync is already in progress/i)
      expect(mockPushLocalGameToShorekeeper).not.toHaveBeenCalled()

      const offloadRes = await offloadGame('vn-b3')
      expect(offloadRes.status).toBe('error')
      if (offloadRes.status === 'error') {
        expect(offloadRes.step).toBe('preflight')
        expect(offloadRes.error).toMatch(
          /Background sync is already in progress/i
        )
      }
    })
  })

  it('rejects gameFiles move, rename, copyIn, and undo while running or locked by another op', async () => {
    const localProvider = new LocalGameFilesProvider({
      appName: 'vn-b3',
      runner: 'sideload',
      gameRoot: gameDir,
      gameInfo: mockGames[0],
      backupBaseDir: join(mockUserDataPath, 'gf-backups')
    })

    // Seed one op first so undo has a valid opId
    const seedFolder = await localProvider.createFolder('', 'sub')
    expect(seedFolder.ok).toBe(true)
    const opId = seedFolder.ok ? seedFolder.op.id : ''

    const nasFetch = jest.fn()
    const nasProvider = new NasGameFilesProvider({
      appName: 'vn-b3',
      runner: 'sideload',
      gameId: 'sk-vn-b3',
      relativePath: 'SampleVN',
      gameInfo: mockGames[0],
      fetchFn: nasFetch
    })

    // 1. While game is running
    recordGameStatusUpdate({ appName: 'vn-b3', status: 'launching' })

    for (const res of [
      await localProvider.copyIn([join(sourceDir, 'patch.txt')], ''),
      await localProvider.move('script.txt', 'sub'),
      await localProvider.rename('script.txt', 'renamed.txt'),
      await localProvider.undo(opId),
      await nasProvider.copyIn([join(sourceDir, 'patch.txt')], ''),
      await nasProvider.move('script.txt', 'sub'),
      await nasProvider.rename('script.txt', 'renamed.txt'),
      await nasProvider.undo(opId)
    ]) {
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.error).toMatch(/running/i)
      }
    }
    expect(nasFetch).not.toHaveBeenCalled()

    // Clear running state
    recordGameStatusUpdate({ appName: 'vn-b3', status: 'done' })

    // 2. While another operation holds the lock
    await withGameOperation('vn-b3', 'Offloading to Shorekeeper', async () => {
      for (const res of [
        await localProvider.copyIn([join(sourceDir, 'patch.txt')], ''),
        await localProvider.move('script.txt', 'sub'),
        await localProvider.rename('script.txt', 'renamed.txt'),
        await localProvider.undo(opId),
        await nasProvider.copyIn([join(sourceDir, 'patch.txt')], ''),
        await nasProvider.move('script.txt', 'sub'),
        await nasProvider.rename('script.txt', 'renamed.txt'),
        await nasProvider.undo(opId)
      ]) {
        expect(res.ok).toBe(false)
        if (!res.ok) {
          expect(res.error).toMatch(
            /Offloading to Shorekeeper is already in progress/i
          )
        }
      }
    })
    expect(nasFetch).not.toHaveBeenCalled()
  })

  it('missing cache folder still becomes remote or NAS direct', async () => {
    await rm(gameDir, { recursive: true })
    const result = await removeShorekeeperLocalCache('vn-b3')
    expect(result).toEqual({ status: 'done', mode: 'nas-direct' })
  })

  it('keeps a newer different-size local file during install and forgets both save state ids', async () => {
    const client = mockedClient
    client.fetchShorekeeperManifest.mockResolvedValue({
      id: 'sk-vn-b3',
      title: 'Sample VN',
      isArchive: false,
      files: [
        { relativePath: 'script.txt', size: 999, mtimeMs: Date.now() - 10000 }
      ]
    })
    const transfers = await import('../transfers')
    const download = jest
      .spyOn(transfers, 'downloadFile')
      .mockRejectedValue(new Error('must not download'))
    const result = await installShorekeeperGameLocally('vn-b3')
    expect(result.status).toBe('done')
    expect(await readFile(join(gameDir, 'script.txt'), 'utf8')).toBe('hello')
    expect(download).not.toHaveBeenCalled()
    expect(mockedSaves.forgetSaveSyncState).toHaveBeenCalledWith([
      'vn-b3',
      'sk-vn-b3'
    ])
    download.mockRestore()
  })

  it('forgets both save state ids after local removal', async () => {
    expect((await removeShorekeeperLocalCache('vn-b3')).status).toBe('done')
    expect(existsSync(gameDir)).toBe(false)
    expect(mockedSaves.forgetSaveSyncState).toHaveBeenCalledWith([
      'vn-b3',
      'sk-vn-b3'
    ])
  })

  it('Remove local copy uses offload verification for non-archives and preserves files on failure', async () => {
    mockPushLocalGameToShorekeeper.mockResolvedValue({
      status: 'error',
      error: 'verification unavailable'
    })
    const result = await guardedRemoveLocalCache('vn-b3')
    expect(result).toEqual({
      status: 'error',
      error: 'verification unavailable'
    })
    expect(mockPushLocalGameToShorekeeper).toHaveBeenCalled()
    expect(existsSync(join(gameDir, 'game.exe'))).toBe(true)
  })

  it.each([
    'missing',
    'conflict',
    'error',
    'backup failure',
    'unknown save folder',
    'success'
  ])(
    'Remove local archive requires manifest, safe save sync and verified backup: %s',
    async (failure) => {
      mockGames[0].shorekeeper!.isArchive = true
      const client = mockedClient
      const saves = mockedSaves
      client.fetchShorekeeperManifest.mockResolvedValue({
        id: 'sk-vn-b3',
        title: 'Sample VN',
        isArchive: true,
        files:
          failure === 'missing'
            ? []
            : [{ relativePath: 'archive.zip', size: 123, mtimeMs: Date.now() }]
      })
      saves.detectVnSaveFolder.mockResolvedValue(
        failure === 'unknown save folder' ? null : join(gameDir, 'savedata')
      )
      await mkdir(join(gameDir, 'savedata'))
      await writeFile(join(gameDir, 'savedata', 'slot.dat'), 'SAVE')
      if (failure === 'error')
        saves.syncShorekeeperSaves.mockResolvedValue({
          status: 'error',
          error: 'save sync failed'
        })
      if (failure === 'conflict')
        saves.syncShorekeeperSaves.mockResolvedValue({
          status: 'conflict',
          localHash: 'local',
          remoteMeta: {
            appName: 'sk-vn-b3',
            hash: 'remote',
            sizeBytes: 123,
            updatedAt: new Date().toISOString(),
            deviceName: 'other'
          }
        })
      if (failure === 'backup failure') {
        await mkdir(join(mockUserDataPath, 'safety'), { recursive: true })
        // A regular file blocks backup creation below this path.
        await rm(join(mockUserDataPath, 'safety'), { recursive: true })
        await writeFile(join(mockUserDataPath, 'safety'), 'block')
      }
      const result = await guardedRemoveLocalCache('vn-b3')
      expect(result.status).toBe(failure === 'success' ? 'done' : 'error')
      expect(existsSync(join(gameDir, 'savedata', 'slot.dat'))).toBe(
        failure !== 'success'
      )
      if (failure === 'success') {
        const { readdir } = await import('node:fs/promises')
        const backups = await readdir(join(mockUserDataPath, 'safety'))
        expect(backups).toHaveLength(1)
        expect(
          await readFile(
            join(mockUserDataPath, 'safety', backups[0], 'slot.dat'),
            'utf8'
          )
        ).toBe('SAVE')
      }
      expect(mockPushLocalGameToShorekeeper).not.toHaveBeenCalled()
    }
  )

  it('refuses archive cache removal if save sync repoints the library to another install', async () => {
    mockGames[0].shorekeeper!.isArchive = true
    mockedClient.fetchShorekeeperManifest.mockResolvedValue({
      id: 'sk-vn-b3',
      title: 'Sample VN',
      isArchive: true,
      files: [{ relativePath: 'sample.zip', size: 5, mtimeMs: Date.now() }]
    })
    mockedSaves.detectVnSaveFolder.mockResolvedValue(sourceDir)
    mockedSaves.syncShorekeeperSaves.mockImplementationOnce(() => {
      mockGames[0].install.install_path = sourceDir
      return Promise.resolve({ status: 'up-to-date' as const })
    })
    const result = await guardedRemoveLocalCache('vn-b3')
    expect(result.status).toBe('error')
    expect(result.error).toMatch(/changed/i)
    expect(existsSync(join(sourceDir, 'patch.txt'))).toBe(true)
    expect(existsSync(join(gameDir, 'game.exe'))).toBe(true)
  })

  it('Remove local copy with missing archive folder does not request server verification', async () => {
    mockGames[0].shorekeeper!.isArchive = true
    await rm(gameDir, { recursive: true })
    expect((await guardedRemoveLocalCache('vn-b3')).status).toBe('done')
    expect(mockedClient.fetchShorekeeperManifest).not.toHaveBeenCalled()
  })

  it('B4: offloadGame emits gameRuntime.changed for offload steps and releases the lock on finish', async () => {
    const clientMod = jest.requireMock<{
      fetchShorekeeperManifest: jest.Mock
    }>('backend/shorekeeper/client')
    clientMod.fetchShorekeeperManifest.mockResolvedValue({
      id: 'sk-vn-b3',
      isArchive: false,
      files: [
        { relativePath: 'game.exe', size: 3, mtimeMs: Date.now() },
        { relativePath: 'script.txt', size: 5, mtimeMs: Date.now() }
      ]
    })

    mockPushLocalGameToShorekeeper.mockResolvedValue({ status: 'done' })
    const res = await offloadGame('vn-b3')
    expect(res.status).toBe('done')

    const runtimeEvents = mockSendFrontendMessage.mock.calls
      .filter(([ch]) => ch === 'gameRuntime.changed')
      .map(
        ([, payload]) =>
          payload as { appName: string; operation: string | null }
      )
      .filter((p) => p.appName === 'vn-b3')

    const labels = runtimeEvents.map((e) => e.operation)
    expect(labels).toContain('Verifying Shorekeeper files')
    expect(labels).toContain('Syncing saves with Shorekeeper')
    expect(labels).toContain('Removing local game files')
    expect(labels[labels.length - 1]).toBeNull()
  })
})
