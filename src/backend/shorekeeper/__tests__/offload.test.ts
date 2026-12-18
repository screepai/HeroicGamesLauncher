import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GameInfo } from 'common/types'
import type {
  ShorekeeperGameManifest,
  ShorekeeperPushGameResult,
  ShorekeeperSaveSyncResult,
  ShorekeeperTransferProgress
} from 'common/types/shorekeeper'
import type {
  ActiveReadingSessionState,
  VndbUserListsResult
} from 'common/types/readingLog'
import type { VndbGameMatch } from 'common/types/vndb'

let mockAppFolder = ''
let mockSmbMountPath = ''
let mockGames: GameInfo[] = []
const mockTsMap = new Map<string, unknown>()
let mockTsRawStore: Record<string, { lastPlayed?: string }> = {}
const mockVndbMatches: Record<string, VndbGameMatch | null> = {}
let mockActiveSession: ActiveReadingSessionState | null = null

const mockSendFrontendMessage = jest.fn<boolean, unknown[]>()
const mockGetVndbUserLists = jest.fn<Promise<VndbUserListsResult>, unknown[]>()
const mockPushLocalGame = jest.fn<
  Promise<ShorekeeperPushGameResult>,
  [unknown, unknown?, ((progress: ShorekeeperTransferProgress) => void)?]
>()
const mockFetchManifest = jest.fn<Promise<ShorekeeperGameManifest>, unknown[]>()
const mockRemoveLocalCache = jest.fn<
  Promise<{
    status: 'done' | 'error'
    mode?: 'nas-direct' | 'remote'
    error?: string
  }>,
  [string]
>()
const mockDetectSaveFolder = jest.fn<Promise<string | null>, [string]>()
const mockSyncSaves = jest.fn<Promise<ShorekeeperSaveSyncResult>, unknown[]>()
const mockHashSaveFolder = jest.fn<Promise<string>, [string]>()
const mockCancelTransfer = jest.fn<boolean, [string]>()

jest.mock('backend/constants/paths', () => ({
  get appFolder() {
    return mockAppFolder
  }
}))

jest.mock('backend/constants/environment', () => ({
  isWindows: false
}))

jest.mock('backend/config', () => ({
  GlobalConfig: {
    get: () => ({
      getSettings: () => ({
        shorekeeperEnabled: true,
        shorekeeperUrl: 'http://shorekeeper.test:8787',
        shorekeeperToken: 'test-token',
        shorekeeperSmbMountPath: mockSmbMountPath,
        shorekeeperLocalCacheDir: '',
        shorekeeperSaveBackupDir: '',
        shorekeeperDeviceName: 'demiurge',
        shorekeeperAutoSyncSaves: true,
        shorekeeperSyncScreenshots: false
      }),
      setSetting: jest.fn()
    })
  }
}))

jest.mock('backend/constants/key_value_stores', () => ({
  configStore: {
    get: (_key: string, fallback: unknown) => fallback,
    set: jest.fn()
  },
  tsStore: {
    get raw_store() {
      return mockTsRawStore
    },
    get: (key: string, fallback?: unknown) =>
      mockTsMap.has(key) ? mockTsMap.get(key) : fallback,
    set: (key: string, val: unknown) => mockTsMap.set(key, val)
  }
}))

jest.mock('backend/ipc', () => ({
  sendFrontendMessage: (...args: unknown[]) => mockSendFrontendMessage(...args)
}))

jest.mock('backend/logger', () => ({
  logError: jest.fn(),
  logInfo: jest.fn(),
  logWarning: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))

jest.mock('backend/reading_log/sessionTracker', () => ({
  getActiveSessionState: () => mockActiveSession
}))

jest.mock('backend/storeManagers/sideload/electronStores', () => ({
  libraryStore: {
    get: (_key: string, fallback: GameInfo[]) => mockGames ?? fallback,
    set: (_key: string, val: GameInfo[]) => {
      mockGames = val
    }
  }
}))

jest.mock('backend/vndb', () => ({
  getVndbGameMatch: (appName: string) => mockVndbMatches[appName] ?? null
}))

jest.mock('backend/vndb/userLists', () => ({
  getVndbUserLists: (...args: unknown[]) => mockGetVndbUserLists(...args)
}))

jest.mock('../archives', () => ({
  pushLocalGameToShorekeeper: (
    options: unknown,
    override?: unknown,
    onProgress?: (progress: ShorekeeperTransferProgress) => void
  ) => mockPushLocalGame(options, override, onProgress)
}))

jest.mock('../client', () => ({
  fetchShorekeeperManifest: (...args: unknown[]) => mockFetchManifest(...args),
  getShorekeeperConfig: () => ({
    enabled: true,
    url: 'http://shorekeeper.test:8787',
    smbMountPath: mockSmbMountPath,
    localCacheDir: '',
    saveBackupDir: '',
    autoSyncSaves: true,
    syncScreenshots: false,
    deviceName: 'demiurge'
  })
}))

jest.mock('../install', () => ({
  removeShorekeeperLocalCache: (appName: string) =>
    mockRemoveLocalCache(appName)
}))

jest.mock('../saves', () => {
  const actual = jest.requireActual<typeof import('../saves')>('../saves')
  return {
    ...actual,
    detectVnSaveFolder: (appName: string) => mockDetectSaveFolder(appName),
    syncShorekeeperSaves: (...args: unknown[]) => mockSyncSaves(...args),
    getSafetyBackupDir: (appName?: string) =>
      appName
        ? join(mockAppFolder, 'shorekeeper_save_backups', appName)
        : join(mockAppFolder, 'shorekeeper_save_backups'),
    hashSaveFolder: (folderPath: string) => mockHashSaveFolder(folderPath)
  }
})

jest.mock('../sync', () => ({
  updateTransferredGame: (
    appName: string,
    update: (g: GameInfo) => GameInfo
  ) => {
    const idx = mockGames.findIndex((g) => g.app_name === appName)
    if (idx < 0) throw new Error('Game removed during transfer')
    mockGames[idx] = update(mockGames[idx])
  }
}))

jest.mock('../transfers', () => ({
  cancelTransfer: (key: string) => mockCancelTransfer(key)
}))

import { backendEvents } from 'backend/backend_events'
import {
  cancelOffload,
  clearOffloadSizeCache,
  getOffloadCandidates,
  offloadGame
} from '../offload'
import { networkFilesystemDetector } from '../localCopyGuard'

const actualSaves = jest.requireActual<typeof import('../saves')>('../saves')

function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString()
}

function makeVnGame(
  overrides: Partial<GameInfo> & { app_name: string; title: string }
): GameInfo {
  const { app_name, title, ...rest } = overrides
  return {
    runner: 'sideload',
    app_name,
    title,
    art_cover: '',
    art_square: '',
    is_installed: true,
    canRunOffline: true,
    isVisualNovel: true,
    install: {
      platform: 'Windows',
      is_dlc: false
    },
    ...rest
  }
}

describe('Shorekeeper offload', () => {
  let workDir = ''

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'heroic-sk-offload-'))
    mockAppFolder = join(workDir, 'appdata')
    mockSmbMountPath = join(workDir, 'nas-mount')
    await mkdir(mockAppFolder, { recursive: true })
    await mkdir(mockSmbMountPath, { recursive: true })

    mockGames = []
    mockTsMap.clear()
    mockTsRawStore = {}
    for (const key of Object.keys(mockVndbMatches)) {
      delete mockVndbMatches[key]
    }
    mockActiveSession = null
    clearOffloadSizeCache()

    jest.clearAllMocks()
    mockGetVndbUserLists.mockResolvedValue({
      hasToken: true,
      labels: [{ id: 2, label: 'Finished' }],
      entries: []
    })
    mockDetectSaveFolder.mockResolvedValue(null)
    mockSyncSaves.mockResolvedValue({ status: 'up-to-date' })
    mockPushLocalGame.mockResolvedValue({
      status: 'done',
      mode: 'cached',
      uploadedFiles: 0,
      skippedFiles: 1,
      removedLocal: false
    })
    mockHashSaveFolder.mockImplementation((folderPath: string) =>
      actualSaves.hashSaveFolder(folderPath)
    )
    mockRemoveLocalCache.mockImplementation(async (appName: string) => {
      const game = mockGames.find((g) => g.app_name === appName)
      const dir = game?.install.install_path || game?.folder_name
      if (dir && existsSync(dir)) {
        await rm(dir, { recursive: true, force: true })
      }
      return { status: 'done', mode: 'remote' }
    })
  })

  afterEach(async () => {
    jest.restoreAllMocks()
    await rm(workDir, { recursive: true, force: true })
  })

  describe('getOffloadCandidates', () => {
    it('filters out recent plays, NAS-mount installs, remote/nas-direct, non-VNs, and orders finished first then by size desc', async () => {
      const finishedSmallDir = join(workDir, 'finished-small')
      const finishedLargeDir = join(workDir, 'finished-large')
      const staleSmallDir = join(workDir, 'stale-small')
      const staleLargeDir = join(workDir, 'stale-large')
      const recentFinishedDir = join(workDir, 'recent-finished')
      const nasMountedDir = join(mockSmbMountPath, 'on-nas-mount')
      const nasDirectDir = join(mockSmbMountPath, 'nas-direct')
      const nonVnDir = join(workDir, 'non-vn')
      const recentPlayedDir = join(workDir, 'played-20d')
      const outsideSaveDir = join(workDir, 'external-saves', 'stale-large')

      for (const dir of [
        finishedSmallDir,
        finishedLargeDir,
        staleSmallDir,
        staleLargeDir,
        recentFinishedDir,
        nasMountedDir,
        nasDirectDir,
        nonVnDir,
        recentPlayedDir,
        outsideSaveDir
      ]) {
        await mkdir(dir, { recursive: true })
      }

      await writeFile(join(finishedSmallDir, 'game.exe'), Buffer.alloc(1000))
      await mkdir(join(finishedSmallDir, 'savedata'), { recursive: true })
      await writeFile(
        join(finishedSmallDir, 'savedata', 'slot1.sav'),
        Buffer.alloc(200)
      )

      await writeFile(join(finishedLargeDir, 'data.xp3'), Buffer.alloc(5000))
      await writeFile(join(staleSmallDir, 'data.bin'), Buffer.alloc(2000))
      await writeFile(join(staleLargeDir, 'data.bin'), Buffer.alloc(9000))
      await writeFile(join(recentFinishedDir, 'data.bin'), Buffer.alloc(4000))
      await writeFile(join(nasMountedDir, 'data.bin'), Buffer.alloc(8000))
      await writeFile(join(nonVnDir, 'data.bin'), Buffer.alloc(7000))
      await writeFile(join(recentPlayedDir, 'data.bin'), Buffer.alloc(6000))

      mockGames = [
        makeVnGame({
          app_name: 'vn-finished-small',
          title: 'Finished Small',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: finishedSmallDir
          },
          shorekeeper: {
            id: 'sk-fin-small',
            relativePath: 'Finished Small',
            isArchive: false,
            sizeBytes: 1200,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(15)
          }
        }),
        makeVnGame({
          app_name: 'vn-finished-large',
          title: 'Finished Large',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: finishedLargeDir
          }
        }),
        makeVnGame({
          app_name: 'vn-stale-small',
          title: 'Stale Small',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: staleSmallDir
          }
        }),
        makeVnGame({
          app_name: 'vn-stale-large',
          title: 'Stale Large',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: staleLargeDir
          }
        }),
        // Played 3 days ago: must be excluded even though Finished on VNDB
        makeVnGame({
          app_name: 'vn-recent-finished',
          title: 'Recently Played Finished',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: recentFinishedDir
          }
        }),
        // Inside NAS mount: must be excluded
        makeVnGame({
          app_name: 'vn-nas-mount',
          title: 'Inside NAS Mount',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: nasMountedDir
          }
        }),
        // Mode nas-direct: must be excluded
        makeVnGame({
          app_name: 'vn-nas-direct',
          title: 'NAS Direct',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: nasDirectDir
          },
          shorekeeper: {
            id: 'sk-nas-direct',
            relativePath: 'NAS Direct',
            isArchive: false,
            sizeBytes: 9000,
            mode: 'nas-direct',
            lastSyncedAt: daysAgoIso(100)
          }
        }),
        // Non-VN: must be excluded
        makeVnGame({
          app_name: 'not-a-vn',
          title: 'Action Game',
          isVisualNovel: false,
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: nonVnDir
          }
        }),
        // Played 20 days ago and not finished: must be excluded
        makeVnGame({
          app_name: 'vn-played-20d',
          title: 'Played Recently Enough',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: recentPlayedDir
          }
        })
      ]

      mockTsMap.set('vn-finished-small.lastPlayed', daysAgoIso(12))
      mockTsMap.set('vn-stale-small.lastPlayed', daysAgoIso(90))
      mockTsMap.set('vn-stale-large.lastPlayed', daysAgoIso(75))
      mockTsMap.set('vn-recent-finished.lastPlayed', daysAgoIso(3))
      mockTsMap.set('vn-nas-mount.lastPlayed', daysAgoIso(120))
      mockTsMap.set('not-a-vn.lastPlayed', daysAgoIso(120))
      mockTsMap.set('vn-played-20d.lastPlayed', daysAgoIso(20))

      mockVndbMatches['vn-finished-small'] = {
        appName: 'vn-finished-small',
        runner: 'sideload',
        title: 'Finished Small',
        vndbId: 'v101',
        vndbTitle: 'Finished Small',
        syncedAt: daysAgoIso(10)
      }
      mockVndbMatches['vn-finished-large'] = {
        appName: 'vn-finished-large',
        runner: 'sideload',
        title: 'Finished Large',
        vndbId: 'v102',
        vndbTitle: 'Finished Large',
        syncedAt: daysAgoIso(10)
      }
      mockVndbMatches['vn-recent-finished'] = {
        appName: 'vn-recent-finished',
        runner: 'sideload',
        title: 'Recently Played Finished',
        vndbId: 'v103',
        vndbTitle: 'Recently Played Finished',
        syncedAt: daysAgoIso(10)
      }

      mockGetVndbUserLists.mockResolvedValue({
        hasToken: true,
        labels: [{ id: 2, label: 'Finished' }],
        entries: [
          { id: 'v101', title: 'Finished Small', labelIds: [2] },
          { id: 'v102', title: 'Finished Large', labelIds: [2] },
          { id: 'v103', title: 'Recently Played Finished', labelIds: [2] }
        ]
      })

      mockDetectSaveFolder.mockImplementation((appName: string) => {
        if (appName === 'vn-finished-small') {
          return Promise.resolve(join(finishedSmallDir, 'savedata'))
        }
        if (appName === 'vn-stale-large') {
          return Promise.resolve(outsideSaveDir)
        }
        return Promise.resolve(null)
      })

      const candidates = await getOffloadCandidates()

      // Single VNDB list fetch per candidates call
      expect(mockGetVndbUserLists).toHaveBeenCalledTimes(1)

      expect(candidates.map((c) => c.appName)).toEqual([
        'vn-finished-large',
        'vn-finished-small',
        'vn-stale-large',
        'vn-stale-small'
      ])

      expect(candidates[0]).toMatchObject({
        appName: 'vn-finished-large',
        sizeBytes: 5000,
        reason: 'finished-on-vndb',
        onNas: false,
        saveFolderLocation: 'unknown'
      })
      expect(candidates[1]).toMatchObject({
        appName: 'vn-finished-small',
        sizeBytes: 1200,
        reason: 'finished-on-vndb',
        onNas: true,
        saveFolderLocation: 'inside-install'
      })
      expect(candidates[2]).toMatchObject({
        appName: 'vn-stale-large',
        sizeBytes: 9000,
        reason: 'not-played-recently',
        onNas: false,
        saveFolderLocation: 'outside-install'
      })
      expect(candidates[3]).toMatchObject({
        appName: 'vn-stale-small',
        sizeBytes: 2000,
        reason: 'not-played-recently',
        onNas: false,
        saveFolderLocation: 'unknown'
      })

      // Cache invalidates when directory mtime changes
      await writeFile(join(finishedLargeDir, 'extra.xp3'), Buffer.alloc(1500))
      const future = new Date(Date.now() + 60_000)
      await utimes(finishedLargeDir, future, future)

      const updated = await getOffloadCandidates()
      expect(
        updated.find((c) => c.appName === 'vn-finished-large')?.sizeBytes
      ).toBe(6500)
    })

    it('skips games blocked by network FS, symlink into mount, or shared folder', async () => {
      const okDir = join(workDir, 'cand-ok')
      const netFsDir = join(workDir, 'cand-netfs')
      const nasRealDir = join(mockSmbMountPath, 'cand-nas')
      const symlinkDir = join(workDir, 'cand-link')
      const sharedDir = join(workDir, 'cand-shared')
      for (const dir of [okDir, netFsDir, nasRealDir, sharedDir]) {
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, 'game.exe'), Buffer.alloc(1024))
      }
      await symlink(nasRealDir, symlinkDir)

      mockGames = [
        makeVnGame({
          app_name: 'cand-ok',
          title: 'OK VN',
          install: { platform: 'Windows', is_dlc: false, install_path: okDir }
        }),
        makeVnGame({
          app_name: 'cand-netfs',
          title: 'NetFS VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: netFsDir
          }
        }),
        makeVnGame({
          app_name: 'cand-link',
          title: 'Link VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: symlinkDir
          }
        }),
        makeVnGame({
          app_name: 'cand-shared-1',
          title: 'Shared 1',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: sharedDir
          }
        }),
        makeVnGame({
          app_name: 'cand-shared-2',
          title: 'Shared 2',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: sharedDir
          }
        })
      ]
      for (const g of mockGames) {
        mockTsMap.set(`${g.app_name}.lastPlayed`, daysAgoIso(90))
      }

      jest
        .spyOn(networkFilesystemDetector, 'isNetworkFilesystem')
        .mockImplementation(async (realPath) => realPath.endsWith('cand-netfs'))

      const candidates = await getOffloadCandidates()
      expect(candidates.map((c) => c.appName)).toEqual(['cand-ok'])
    })
  })

  describe('offloadGame', () => {
    it('aborts without deleting when server manifest verification fails', async () => {
      const gameDir = join(workDir, 'verify-fail-vn')
      await mkdir(gameDir, { recursive: true })
      await writeFile(join(gameDir, 'game.exe'), Buffer.alloc(1024))
      await writeFile(join(gameDir, 'script.bin'), Buffer.alloc(2048))

      mockGames = [
        makeVnGame({
          app_name: 'vn-verify-fail',
          title: 'Verify Fail VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: gameDir
          },
          shorekeeper: {
            id: 'sk-verify-fail',
            relativePath: 'Verify Fail VN',
            isArchive: false,
            sizeBytes: 3072,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        })
      ]

      // Remote manifest has wrong size for script.bin
      mockFetchManifest.mockResolvedValue({
        id: 'sk-verify-fail',
        title: 'Verify Fail VN',
        isArchive: false,
        files: [
          { relativePath: 'game.exe', size: 1024, mtimeMs: Date.now() },
          { relativePath: 'script.bin', size: 1000, mtimeMs: Date.now() }
        ]
      })

      const result = await offloadGame('vn-verify-fail')

      expect(result.status).toBe('error')
      if (result.status === 'error') {
        expect(result.step).toBe('verifying')
        expect(result.error).toMatch(/size mismatch/i)
      }
      expect(mockSyncSaves).not.toHaveBeenCalled()
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
      expect(existsSync(join(gameDir, 'game.exe'))).toBe(true)

      // Also aborts when a local file is missing from the server manifest
      mockFetchManifest.mockResolvedValueOnce({
        id: 'sk-verify-fail',
        title: 'Verify Fail VN',
        isArchive: false,
        files: [{ relativePath: 'game.exe', size: 1024, mtimeMs: Date.now() }]
      })
      const missingRes = await offloadGame('vn-verify-fail')
      expect(missingRes.status).toBe('error')
      if (missingRes.status === 'error') {
        expect(missingRes.step).toBe('verifying')
        expect(missingRes.error).toMatch(/missing on shorekeeper/i)
      }
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
    })

    it('aborts without deleting when save sync reports conflict or error', async () => {
      const gameDir = join(workDir, 'save-conflict-vn')
      await mkdir(gameDir, { recursive: true })
      await writeFile(join(gameDir, 'game.exe'), Buffer.alloc(512))

      mockGames = [
        makeVnGame({
          app_name: 'vn-save-conflict',
          title: 'Save Conflict VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: gameDir
          },
          shorekeeper: {
            id: 'sk-save-conflict',
            relativePath: 'Save Conflict VN',
            isArchive: false,
            sizeBytes: 512,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        })
      ]

      mockFetchManifest.mockResolvedValue({
        id: 'sk-save-conflict',
        title: 'Save Conflict VN',
        isArchive: false,
        files: [{ relativePath: 'game.exe', size: 512, mtimeMs: Date.now() }]
      })
      mockSyncSaves.mockResolvedValueOnce({
        status: 'conflict',
        localHash: 'local-h',
        remoteMeta: {
          appName: 'sk-save-conflict',
          hash: 'remote-h',
          sizeBytes: 128,
          updatedAt: daysAgoIso(1),
          deviceName: 'kagari'
        }
      })

      const res = await offloadGame('vn-save-conflict')
      expect(res.status).toBe('error')
      if (res.status === 'error') {
        expect(res.step).toBe('syncing-saves')
        expect(res.error).toMatch(/conflict/i)
      }
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
      expect(existsSync(join(gameDir, 'game.exe'))).toBe(true)
    })

    it('aborts without deleting when save backup verification fails', async () => {
      const gameDir = join(workDir, 'save-backup-fail-vn')
      const saveDir = join(gameDir, 'savedata')
      await mkdir(saveDir, { recursive: true })
      await writeFile(join(gameDir, 'game.exe'), Buffer.alloc(512))
      await writeFile(join(saveDir, 'slot1.dat'), 'important save progress')

      mockGames = [
        makeVnGame({
          app_name: 'vn-save-fail',
          title: 'Save Backup Fail VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: gameDir
          },
          shorekeeper: {
            id: 'sk-save-fail',
            relativePath: 'Save Backup Fail VN',
            isArchive: false,
            sizeBytes: 512,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        })
      ]

      mockDetectSaveFolder.mockResolvedValue(saveDir)
      mockFetchManifest.mockResolvedValue({
        id: 'sk-save-fail',
        title: 'Save Backup Fail VN',
        isArchive: false,
        files: [{ relativePath: 'game.exe', size: 512, mtimeMs: Date.now() }]
      })
      mockSyncSaves.mockResolvedValue({ status: 'uploaded' })
      // Simulate corrupted backup copy (source hash != backup hash)
      mockHashSaveFolder
        .mockResolvedValueOnce('source-hash-aaa')
        .mockResolvedValueOnce('corrupt-hash-bbb')

      const result = await offloadGame('vn-save-fail')

      expect(result.status).toBe('error')
      if (result.status === 'error') {
        expect(result.step).toBe('backing-up-saves')
        expect(result.error).toMatch(/hash mismatch/i)
      }
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
      expect(existsSync(join(saveDir, 'slot1.dat'))).toBe(true)
    })

    it('executes upload -> verify -> saves + verified backup -> delete in strict order and reports freedBytes', async () => {
      const gameDir = join(workDir, 'happy-vn')
      const saveDir = join(gameDir, 'savedata')
      await mkdir(saveDir, { recursive: true })
      await writeFile(join(gameDir, 'game.exe'), Buffer.alloc(1024))
      await writeFile(join(gameDir, 'data.xp3'), Buffer.alloc(4096))
      await writeFile(join(gameDir, 'Thumbs.db'), Buffer.alloc(64))
      await writeFile(join(gameDir, '.DS_Store'), Buffer.alloc(32))
      await writeFile(join(saveDir, 'slot1.dat'), Buffer.alloc(256, 7))

      const expectedTotalBytes = 1024 + 4096 + 64 + 32 + 256
      const callOrder: string[] = []

      mockGames = [
        makeVnGame({
          app_name: 'vn-happy',
          title: 'Happy Path VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: gameDir
          }
        })
      ]

      mockDetectSaveFolder.mockResolvedValue(saveDir)

      mockPushLocalGame.mockImplementation((_opts, _override, onProg) => {
        callOrder.push('upload')
        if (onProg) {
          onProg({
            appName: 'vn-happy',
            gameId: '',
            title: 'Happy Path VN',
            downloadedBytes: 2560,
            totalBytes: 5120,
            currentFile: 'data.xp3',
            percent: 50,
            status: 'uploading'
          })
        }
        return Promise.resolve({
          status: 'done',
          mode: 'cached',
          game: {
            id: 'sk-happy',
            title: 'Happy Path VN',
            relativePath: 'Happy Path VN',
            isArchive: false,
            sizeBytes: 5120,
            fileCount: 2,
            updatedAt: new Date().toISOString()
          }
        })
      })

      mockFetchManifest.mockImplementation(() => {
        callOrder.push('verify')
        // Server manifest omits OS junk and save folder, which must be ignored cleanly
        return Promise.resolve({
          id: 'sk-happy',
          title: 'Happy Path VN',
          isArchive: false,
          files: [
            { relativePath: 'game.exe', size: 1024, mtimeMs: Date.now() },
            { relativePath: 'data.xp3', size: 4096, mtimeMs: Date.now() }
          ]
        })
      })

      mockSyncSaves.mockImplementation(() => {
        callOrder.push('sync-saves')
        return Promise.resolve({ status: 'uploaded' })
      })

      mockHashSaveFolder.mockImplementation(async (folderPath: string) => {
        if (!callOrder.includes('verify-backup')) {
          callOrder.push('verify-backup')
        }
        return actualSaves.hashSaveFolder(folderPath)
      })

      mockRemoveLocalCache.mockImplementation(async (appName: string) => {
        callOrder.push('delete')
        // Must have been marked mode === 'cached' before removal
        const current = mockGames.find((g) => g.app_name === appName)
        expect(current?.shorekeeper?.mode).toBe('cached')
        await rm(gameDir, { recursive: true, force: true })
        return { status: 'done', mode: 'nas-direct' }
      })

      const result = await offloadGame('vn-happy')

      expect(result).toEqual({
        status: 'done',
        freedBytes: expectedTotalBytes,
        mode: 'nas-direct'
      })
      expect(callOrder).toEqual([
        'upload',
        'verify',
        'sync-saves',
        'verify-backup',
        'delete'
      ])
      expect(existsSync(gameDir)).toBe(false)

      // Safety backup folder should exist and match the original save contents
      const backupRoot = join(
        mockAppFolder,
        'shorekeeper_save_backups',
        'vn-happy'
      )
      const backupSubdirs = await readdir(backupRoot)
      expect(backupSubdirs.length).toBe(1)
      expect(backupSubdirs[0]).toMatch(/^offload-/)
      expect(existsSync(join(backupRoot, backupSubdirs[0], 'slot1.dat'))).toBe(
        true
      )

      // Progress events emitted on shorekeeper.offloadProgress
      const progressSteps = mockSendFrontendMessage.mock.calls
        .filter(([channel]) => channel === 'shorekeeper.offloadProgress')
        .map(([, payload]) => (payload as { step: string }).step)
      expect(progressSteps).toEqual(
        expect.arrayContaining([
          'uploading',
          'verifying',
          'syncing-saves',
          'backing-up-saves',
          'removing-local',
          'done'
        ])
      )
    })

    it('refuses concurrent offload calls', async () => {
      const gameDir1 = join(workDir, 'concurrent-1')
      const gameDir2 = join(workDir, 'concurrent-2')
      await mkdir(gameDir1, { recursive: true })
      await mkdir(gameDir2, { recursive: true })
      await writeFile(join(gameDir1, 'game.exe'), Buffer.alloc(100))
      await writeFile(join(gameDir2, 'game.exe'), Buffer.alloc(100))

      mockGames = [
        makeVnGame({
          app_name: 'vn-1',
          title: 'VN 1',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: gameDir1
          },
          shorekeeper: {
            id: 'sk-1',
            relativePath: 'VN 1',
            isArchive: false,
            sizeBytes: 100,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        }),
        makeVnGame({
          app_name: 'vn-2',
          title: 'VN 2',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: gameDir2
          },
          shorekeeper: {
            id: 'sk-2',
            relativePath: 'VN 2',
            isArchive: false,
            sizeBytes: 100,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        })
      ]

      let releaseFirst!: () => void
      const firstGate = new Promise<void>((resolve) => {
        releaseFirst = resolve
      })

      mockFetchManifest.mockImplementationOnce(async () => {
        await firstGate
        return {
          id: 'sk-1',
          title: 'VN 1',
          isArchive: false,
          files: [{ relativePath: 'game.exe', size: 100, mtimeMs: Date.now() }]
        }
      })

      const firstPromise = offloadGame('vn-1')
      const secondResult = await offloadGame('vn-2')

      expect(secondResult.status).toBe('error')
      if (secondResult.status === 'error') {
        expect(secondResult.step).toBe('preflight')
        expect(secondResult.error).toMatch(/already running/i)
      }

      releaseFirst()
      const firstResult = await firstPromise
      expect(firstResult.status).toBe('done')
    })

    it('refuses to offload a game that is currently running', async () => {
      const gameDir = join(workDir, 'running-vn')
      await mkdir(gameDir, { recursive: true })
      await writeFile(join(gameDir, 'game.exe'), Buffer.alloc(256))

      mockGames = [
        makeVnGame({
          app_name: 'vn-running',
          title: 'Running VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: gameDir
          },
          shorekeeper: {
            id: 'sk-running',
            relativePath: 'Running VN',
            isArchive: false,
            sizeBytes: 256,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        })
      ]

      // 1. Active reading session tracker marks it running
      mockActiveSession = {
        appName: 'vn-running',
        runner: 'sideload',
        title: 'Running VN',
        startedAt: Date.now(),
        accumulatedActiveMs: 0,
        lastResumedAt: Date.now(),
        storedTotalMinutes: 0,
        paused: false,
        pauseReason: null,
        pausedAt: null,
        autoPauseOnUnfocus: true
      }

      const res1 = await offloadGame('vn-running')
      expect(res1.status).toBe('error')
      if (res1.status === 'error') {
        expect(res1.step).toBe('preflight')
        expect(res1.error).toMatch(/running/i)
      }
      expect(mockFetchManifest).not.toHaveBeenCalled()
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()

      // 2. Game status event marks it playing
      mockActiveSession = null
      backendEvents.emit('gameStatusUpdate', {
        appName: 'vn-running',
        runner: 'sideload',
        status: 'playing'
      })

      const res2 = await offloadGame('vn-running')
      expect(res2.status).toBe('error')
      if (res2.status === 'error') {
        expect(res2.step).toBe('preflight')
        expect(res2.error).toMatch(/running/i)
      }
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()

      // Clean up playing status so subsequent tests stay isolated
      backendEvents.emit('gameStatusUpdate', {
        appName: 'vn-running',
        runner: 'sideload',
        status: 'done'
      })
    })

    it('supports aborting before delete via cancelOffload without deleting local files', async () => {
      const gameDir = join(workDir, 'abort-vn')
      await mkdir(gameDir, { recursive: true })
      await writeFile(join(gameDir, 'game.exe'), Buffer.alloc(256))

      mockGames = [
        makeVnGame({
          app_name: 'vn-abort',
          title: 'Abort VN',
          install: { platform: 'Windows', is_dlc: false, install_path: gameDir }
        })
      ]

      mockPushLocalGame.mockImplementation(() => {
        expect(cancelOffload('vn-abort')).toBe(true)
        return Promise.resolve({ status: 'cancelled' })
      })

      const res = await offloadGame('vn-abort')
      expect(res.status).toBe('error')
      if (res.status === 'error') {
        expect(res.error).toMatch(/cancelled/i)
      }
      expect(mockCancelTransfer).toHaveBeenCalledWith('vn-abort')
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
      expect(existsSync(join(gameDir, 'game.exe'))).toBe(true)
    })

    it('runs incremental push even when already cached on NAS, refuses archives, and skips local save copy when save folder is outside install dir', async () => {
      const gameDir = join(workDir, 'already-cached-vn')
      const externalSaveDir = join(workDir, 'appdata-saves', 'already-cached')
      await mkdir(gameDir, { recursive: true })
      await mkdir(externalSaveDir, { recursive: true })
      await writeFile(join(gameDir, 'game.exe'), Buffer.alloc(700))
      await writeFile(join(externalSaveDir, 'save.dat'), Buffer.alloc(100))

      mockGames = [
        makeVnGame({
          app_name: 'vn-cached',
          title: 'Cached VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: gameDir
          },
          shorekeeper: {
            id: 'sk-cached',
            relativePath: 'Cached VN',
            isArchive: false,
            sizeBytes: 700,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(15)
          }
        })
      ]

      mockDetectSaveFolder.mockResolvedValue(externalSaveDir)
      mockFetchManifest.mockResolvedValue({
        id: 'sk-cached',
        title: 'Cached VN',
        isArchive: false,
        files: [{ relativePath: 'game.exe', size: 700, mtimeMs: Date.now() }]
      })
      mockSyncSaves.mockResolvedValue({ status: 'up-to-date' })

      const res = await offloadGame('vn-cached')
      expect(res).toEqual({
        status: 'done',
        freedBytes: 700,
        mode: 'remote'
      })
      expect(mockPushLocalGame).toHaveBeenCalledTimes(1)
      expect(mockHashSaveFolder).not.toHaveBeenCalled()
      expect(mockRemoveLocalCache).toHaveBeenCalledWith('vn-cached')
      expect(existsSync(gameDir)).toBe(false)
      expect(existsSync(join(externalSaveDir, 'save.dat'))).toBe(true)

      // Cached archive entry must refuse without pushing or deleting
      const archiveDir = join(workDir, 'cached-archive-vn')
      await mkdir(archiveDir, { recursive: true })
      await writeFile(join(archiveDir, 'game.exe'), Buffer.alloc(100))
      mockPushLocalGame.mockClear()
      mockRemoveLocalCache.mockClear()
      mockGames = [
        makeVnGame({
          app_name: 'vn-cached-archive',
          title: 'Cached Archive VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: archiveDir
          },
          shorekeeper: {
            id: 'sk-cached-archive',
            relativePath: 'Cached Archive.zip',
            isArchive: true,
            sizeBytes: 100,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(15)
          }
        })
      ]
      const archRes = await offloadGame('vn-cached-archive')
      expect(archRes.status).toBe('error')
      if (archRes.status === 'error') {
        expect(archRes.error).toMatch(/archive/i)
      }
      expect(mockPushLocalGame).not.toHaveBeenCalled()
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
      expect(existsSync(join(archiveDir, 'game.exe'))).toBe(true)
    })

    it('refuses offload when folder is on a network FS although smbMountPath differs, and re-checks before deletion', async () => {
      const altMountDir = join(workDir, 'other-mnt', 'NetworkVN')
      await mkdir(altMountDir, { recursive: true })
      await writeFile(join(altMountDir, 'game.exe'), Buffer.alloc(128))

      mockGames = [
        makeVnGame({
          app_name: 'vn-netfs-offload',
          title: 'Network FS VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: altMountDir
          },
          shorekeeper: {
            id: 'sk-netfs-offload',
            relativePath: 'NetworkVN',
            isArchive: false,
            sizeBytes: 128,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        })
      ]

      const spy = jest
        .spyOn(networkFilesystemDetector, 'isNetworkFilesystem')
        .mockResolvedValueOnce(true)
      const preflightRes = await offloadGame('vn-netfs-offload')
      spy.mockRestore()
      expect(preflightRes.status).toBe('error')
      if (preflightRes.status === 'error') {
        expect(preflightRes.step).toBe('preflight')
        expect(preflightRes.error).toMatch(/network filesystem/i)
      }
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
      expect(existsSync(join(altMountDir, 'game.exe'))).toBe(true)

      // Pass preflight, then fail the pre-delete re-check right before removal
      mockFetchManifest.mockResolvedValueOnce({
        id: 'sk-netfs-offload',
        title: 'Network FS VN',
        isArchive: false,
        files: [{ relativePath: 'game.exe', size: 128, mtimeMs: Date.now() }]
      })
      const recheckSpy = jest
        .spyOn(networkFilesystemDetector, 'isNetworkFilesystem')
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true)
      const recheckRes = await offloadGame('vn-netfs-offload')
      recheckSpy.mockRestore()
      expect(recheckRes.status).toBe('error')
      if (recheckRes.status === 'error') {
        expect(recheckRes.step).toBe('removing-local')
        expect(recheckRes.error).toMatch(/network filesystem/i)
      }
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
      expect(existsSync(join(altMountDir, 'game.exe'))).toBe(true)
    })

    it('allows known OS/Heroic junk dot entries during verification', async () => {
      const gameDir = join(workDir, 'allowed-junk-vn')
      await mkdir(join(gameDir, '.Trash-1000'), { recursive: true })
      await mkdir(join(gameDir, '.shorekeeper-dl-tmp'), { recursive: true })
      await writeFile(join(gameDir, 'game.exe'), Buffer.alloc(128))
      await writeFile(join(gameDir, '.DS_Store'), 'mac')
      await writeFile(join(gameDir, '.directory'), 'kde')
      await writeFile(join(gameDir, '._game.exe'), 'ad')
      await writeFile(join(gameDir, '.heroic-meta'), 'h')
      await writeFile(join(gameDir, '.Trash-1000', 'old'), 't')
      await writeFile(join(gameDir, '.shorekeeper-dl-tmp', 'part'), 'p')

      mockGames = [
        makeVnGame({
          app_name: 'vn-allowed-junk',
          title: 'Allowed Junk VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: gameDir
          },
          shorekeeper: {
            id: 'sk-allowed-junk',
            relativePath: 'Allowed Junk VN',
            isArchive: false,
            sizeBytes: 128,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        })
      ]
      mockFetchManifest.mockResolvedValueOnce({
        id: 'sk-allowed-junk',
        title: 'Allowed Junk VN',
        isArchive: false,
        files: [{ relativePath: 'game.exe', size: 128, mtimeMs: Date.now() }]
      })

      const res = await offloadGame('vn-allowed-junk')
      expect(res.status).toBe('done')
    })

    it('refuses offload when local folder is a symlink into smbMountPath', async () => {
      const targetInMount = join(mockSmbMountPath, 'RealNasVN')
      await mkdir(targetInMount, { recursive: true })
      await writeFile(join(targetInMount, 'game.exe'), Buffer.alloc(128))
      const symlinkDir = join(workDir, 'symlink-to-nas')
      await symlink(targetInMount, symlinkDir)

      mockGames = [
        makeVnGame({
          app_name: 'vn-symlink-nas',
          title: 'Symlink NAS VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: symlinkDir
          },
          shorekeeper: {
            id: 'sk-symlink-nas',
            relativePath: 'RealNasVN',
            isArchive: false,
            sizeBytes: 128,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        })
      ]
      mockFetchManifest.mockResolvedValue({
        id: 'sk-symlink-nas',
        title: 'Symlink NAS VN',
        isArchive: false,
        files: [{ relativePath: 'game.exe', size: 128, mtimeMs: Date.now() }]
      })

      const res = await offloadGame('vn-symlink-nas')
      expect(res.status).toBe('error')
      if (res.status === 'error') {
        expect(res.step).toBe('preflight')
      }
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
      expect(existsSync(join(targetInMount, 'game.exe'))).toBe(true)
    })

    it('refuses offload for a folder named ..foo inside smbMountPath', async () => {
      const dotDotDir = join(mockSmbMountPath, '..foo')
      await mkdir(dotDotDir, { recursive: true })
      await writeFile(join(dotDotDir, 'game.exe'), Buffer.alloc(128))

      mockGames = [
        makeVnGame({
          app_name: 'vn-dotdot-nas',
          title: 'DotDot NAS VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: dotDotDir
          },
          shorekeeper: {
            id: 'sk-dotdot-nas',
            relativePath: '..foo',
            isArchive: false,
            sizeBytes: 128,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        })
      ]
      mockFetchManifest.mockResolvedValue({
        id: 'sk-dotdot-nas',
        title: 'DotDot NAS VN',
        isArchive: false,
        files: [{ relativePath: 'game.exe', size: 128, mtimeMs: Date.now() }]
      })

      const res = await offloadGame('vn-dotdot-nas')
      expect(res.status).toBe('error')
      if (res.status === 'error') {
        expect(res.step).toBe('preflight')
      }
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
      expect(existsSync(join(dotDotDir, 'game.exe'))).toBe(true)
    })

    it('refuses offload when another installed game shares the same folder', async () => {
      const sharedDir = join(workDir, 'Virgin Siblings')
      await mkdir(sharedDir, { recursive: true })
      await writeFile(join(sharedDir, 'jp.exe'), Buffer.alloc(128))
      await writeFile(join(sharedDir, 'en.exe'), Buffer.alloc(128))

      mockGames = [
        makeVnGame({
          app_name: 'virgin-siblings-jp',
          title: 'Virgin Siblings JP',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: sharedDir,
            executable: join(sharedDir, 'jp.exe')
          },
          shorekeeper: {
            id: 'sk-vs-jp',
            relativePath: 'Virgin Siblings',
            isArchive: false,
            sizeBytes: 256,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        }),
        makeVnGame({
          app_name: 'virgin-siblings-en',
          title: 'Virgin Siblings EN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: sharedDir,
            executable: join(sharedDir, 'en.exe')
          }
        })
      ]
      mockFetchManifest.mockResolvedValue({
        id: 'sk-vs-jp',
        title: 'Virgin Siblings JP',
        isArchive: false,
        files: [
          { relativePath: 'jp.exe', size: 128, mtimeMs: Date.now() },
          { relativePath: 'en.exe', size: 128, mtimeMs: Date.now() }
        ]
      })

      const res = await offloadGame('virgin-siblings-jp')
      expect(res.status).toBe('error')
      if (res.status === 'error') {
        expect(res.step).toBe('preflight')
      }
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
      expect(existsSync(join(sharedDir, 'en.exe'))).toBe(true)
    })

    it('fails verification when a same-size local file is newer than the server by more than 2 s', async () => {
      const gameDir = join(workDir, 'newer-mtime-vn')
      await mkdir(gameDir, { recursive: true })
      const exePath = join(gameDir, 'game.exe')
      await writeFile(exePath, Buffer.alloc(512))
      const newerDate = new Date(Date.now() + 10_000)
      await utimes(exePath, newerDate, newerDate)

      mockGames = [
        makeVnGame({
          app_name: 'vn-newer-mtime',
          title: 'Newer Mtime VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: gameDir
          },
          shorekeeper: {
            id: 'sk-newer-mtime',
            relativePath: 'Newer Mtime VN',
            isArchive: false,
            sizeBytes: 512,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        })
      ]
      mockPushLocalGame.mockResolvedValue({
        status: 'done',
        mode: 'cached',
        uploadedFiles: 0,
        skippedFiles: 1,
        removedLocal: false
      })
      mockFetchManifest.mockResolvedValue({
        id: 'sk-newer-mtime',
        title: 'Newer Mtime VN',
        isArchive: false,
        files: [
          { relativePath: 'game.exe', size: 512, mtimeMs: Date.now() - 5000 }
        ]
      })

      const res = await offloadGame('vn-newer-mtime')
      expect(res.status).toBe('error')
      if (res.status === 'error') {
        expect(res.step).toBe('verifying')
        expect(res.error).toMatch(/newer/i)
      }
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
      expect(existsSync(exePath)).toBe(true)
    })

    it('refuses offload verification when local folder has non-junk hidden dot files or folders', async () => {
      const gameDir = join(workDir, 'dotfile-vn')
      await mkdir(join(gameDir, '.renpy'), { recursive: true })
      await writeFile(join(gameDir, 'game.exe'), Buffer.alloc(256))
      await writeFile(join(gameDir, '.secret.sav'), Buffer.from('save'))
      await writeFile(join(gameDir, '.renpy', 'persistent'), Buffer.from('p'))

      mockGames = [
        makeVnGame({
          app_name: 'vn-dotfile',
          title: 'Dotfile VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: gameDir
          },
          shorekeeper: {
            id: 'sk-dotfile',
            relativePath: 'Dotfile VN',
            isArchive: false,
            sizeBytes: 256,
            mode: 'cached',
            lastSyncedAt: daysAgoIso(10)
          }
        })
      ]
      mockPushLocalGame.mockResolvedValue({
        status: 'done',
        mode: 'cached',
        uploadedFiles: 0,
        skippedFiles: 1,
        removedLocal: false
      })
      mockFetchManifest.mockResolvedValue({
        id: 'sk-dotfile',
        title: 'Dotfile VN',
        isArchive: false,
        files: [{ relativePath: 'game.exe', size: 256, mtimeMs: Date.now() }]
      })

      const res = await offloadGame('vn-dotfile')
      expect(res.status).toBe('error')
      if (res.status === 'error') {
        expect(res.step).toBe('verifying')
        expect(res.error).toMatch(/hidden/i)
      }
      expect(mockRemoveLocalCache).not.toHaveBeenCalled()
      expect(existsSync(join(gameDir, '.secret.sav'))).toBe(true)
    })
  })
})
