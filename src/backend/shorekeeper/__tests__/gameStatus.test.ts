import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GameInfo } from 'common/types'

let mockAppFolder = ''
let mockEnabled = true
let mockServerUrl = 'http://shorekeeper.test:8787'
let mockDeviceName = 'demiurge'
const mockToken = 'test-token'
let mockGames: GameInfo[] = []
const mockTsMap = new Map<string, unknown>()
let mockTsRawStore: Record<string, { lastPlayed?: string }> = {}

jest.mock('backend/constants/paths', () => ({
  get appFolder() {
    return mockAppFolder
  }
}))

jest.mock('backend/config', () => ({
  GlobalConfig: {
    get: () => ({
      getSettings: () => ({
        shorekeeperEnabled: mockEnabled,
        shorekeeperUrl: mockServerUrl,
        shorekeeperToken: mockToken,
        shorekeeperSmbMountPath: '',
        shorekeeperLocalCacheDir: '',
        shorekeeperSaveBackupDir: '',
        shorekeeperDeviceName: mockDeviceName,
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
      return structuredClone(mockTsRawStore)
    },
    get: (key: string, fallback?: unknown) =>
      mockTsMap.has(key) ? mockTsMap.get(key) : fallback,
    replace: (value: typeof mockTsRawStore) => {
      mockTsRawStore = value
    }
  }
}))

jest.mock('backend/utils/secureSecret', () => ({
  isEncryptedSecretValue: () => true,
  encryptSecret: (v: string) => v,
  decryptSecret: (v: string) => v
}))

jest.mock('backend/storeManagers/sideload/electronStores', () => ({
  libraryStore: {
    get: (_key: string, fallback: GameInfo[]) => mockGames ?? fallback,
    set: (_key: string, val: GameInfo[]) => {
      mockGames = val
    }
  }
}))

jest.mock('backend/game_config', () => ({
  GameConfig: {
    get: () => ({
      getSettings: () => Promise.resolve({})
    })
  }
}))

jest.mock('backend/game_overrides', () => ({
  getAllGameOverrides: () => ({}),
  setGameOverrides: jest.fn()
}))

jest.mock('backend/reading_log', () => ({
  getReadingSessions: () => [],
  importMergedReadingSessions: jest.fn()
}))

jest.mock('backend/vndb/matches', () => ({
  getAllStoredMatches: () => ({})
}))

jest.mock('backend/vndb/electronStore', () => ({
  vndbMatchesStore: {
    set: jest.fn()
  }
}))

jest.mock('backend/vndb', () => ({
  getVndbGameMatch: () => null
}))

jest.mock('backend/screenshots', () => ({
  listScreenshots: () => Promise.resolve([]),
  saveScreenshotBuffer: jest.fn()
}))

jest.mock('backend/ipc', () => ({
  sendFrontendMessage: jest.fn()
}))

jest.mock('backend/logger', () => ({
  logError: jest.fn(),
  logInfo: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))

import {
  clearShorekeeperMetadataCache,
  getShorekeeperGameStatus,
  syncShorekeeperMetadata
} from '../sync'

describe('getShorekeeperGameStatus', () => {
  const originalFetch = global.fetch

  beforeEach(async () => {
    mockAppFolder = await mkdtemp(join(tmpdir(), 'heroic-sk-status-'))
    mockEnabled = true
    mockServerUrl = 'http://shorekeeper.test:8787'
    mockDeviceName = 'demiurge'
    mockGames = []
    mockTsMap.clear()
    mockTsRawStore = {}
    clearShorekeeperMetadataCache()
  })

  afterEach(async () => {
    global.fetch = originalFetch
    clearShorekeeperMetadataCache()
    await rm(mockAppFolder, { recursive: true, force: true })
  })

  function mockMetadataFetch(playtime: Record<string, unknown>) {
    const fetchMock = jest.fn().mockImplementation(() =>
      Promise.resolve({
        ok: true,
        status: 200,
        text: () =>
          Promise.resolve(
            JSON.stringify({
              version: 1,
              updatedAt: '2026-06-01T12:00:00.000Z',
              vndbMatches: {},
              gameOverrides: {},
              playtime,
              readingSessions: [],
              customCategories: {},
              customCategoriesOrder: []
            })
          )
      })
    )
    global.fetch = fetchMock as unknown as typeof fetch
    return fetchMock
  }

  it('returns device match and synced save status and caches metadata across calls', async () => {
    await writeFile(
      join(mockAppFolder, 'shorekeeper_save_state.json'),
      JSON.stringify({
        'sk-clannad-1': {
          remoteHash: 'hash-a',
          localHash: 'hash-a',
          syncedAt: '2026-06-01T12:05:00.000Z',
          inSync: true
        }
      }),
      'utf8'
    )

    const fetchMock = mockMetadataFetch({
      'sk-clannad-1': {
        lastPlayed: '2026-06-01T12:00:00.000Z',
        lastPlayedDevice: 'demiurge',
        totalPlayed: 120
      },
      'sk-saya-2': {
        lastPlayed: '2026-05-30T08:00:00.000Z',
        lastPlayedDevice: 'kagari',
        totalPlayed: 45
      }
    })

    const status1 = await getShorekeeperGameStatus('sk-clannad-1')
    expect(status1).toEqual({
      lastPlayedAt: '2026-06-01T12:00:00.000Z',
      lastPlayedDevice: 'demiurge',
      isThisDevice: true,
      savesSyncedAt: '2026-06-01T12:05:00.000Z',
      savesInSync: true
    })

    // Verify X-Heroic-Device matches configured device name
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('http://shorekeeper.test:8787/api/metadata')
    expect(new Headers(init.headers).get('X-Heroic-Device')).toBe('demiurge')

    // Second call for another game reuses cached metadata without polling
    const status2 = await getShorekeeperGameStatus('sk-saya-2')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(status2).toEqual({
      lastPlayedAt: '2026-05-30T08:00:00.000Z',
      lastPlayedDevice: 'kagari',
      isThisDevice: false,
      savesInSync: null
    })
  })

  it('reports savesInSync false on conflict and true for legacy save-state entries', async () => {
    await writeFile(
      join(mockAppFolder, 'shorekeeper_save_state.json'),
      JSON.stringify({
        'conflict-game': {
          remoteHash: 'r1',
          localHash: 'l1',
          syncedAt: '2026-05-01T00:00:00.000Z',
          inSync: false
        },
        'legacy-save-game': {
          remoteHash: 'r2',
          localHash: 'l2'
        }
      }),
      'utf8'
    )

    mockMetadataFetch({})

    const conflictStatus = await getShorekeeperGameStatus('conflict-game')
    expect(conflictStatus).toEqual({
      isThisDevice: false,
      savesSyncedAt: '2026-05-01T00:00:00.000Z',
      savesInSync: false
    })

    const legacyStatus = await getShorekeeperGameStatus('legacy-save-game')
    expect(legacyStatus).toEqual({
      isThisDevice: false,
      savesInSync: true
    })
  })

  it('reuses metadata populated by syncShorekeeperMetadata and resolves aliased shorekeeper.id', async () => {
    mockGames = [
      {
        runner: 'sideload',
        app_name: 'local-umineko',
        title: 'Umineko',
        art_cover: '',
        art_square: '',
        is_installed: true,
        canRunOffline: true,
        install: { platform: 'Windows', is_dlc: false },
        shorekeeper: {
          id: 'sk-umineko-abc',
          relativePath: 'Umineko',
          isArchive: false,
          sizeBytes: 100,
          mode: 'cached',
          lastSyncedAt: '2026-06-01T00:00:00.000Z'
        }
      }
    ]

    await writeFile(
      join(mockAppFolder, 'shorekeeper_save_state.json'),
      JSON.stringify({
        'sk-umineko-abc': {
          remoteHash: 'h1',
          localHash: 'h1',
          syncedAt: '2026-06-01T15:00:00.000Z',
          inSync: true
        }
      }),
      'utf8'
    )

    const fetchMock = mockMetadataFetch({
      'sk-umineko-abc': {
        lastPlayed: '2026-06-01T14:30:00.000Z',
        lastPlayedDevice: 'kagari',
        totalPlayed: 200
      }
    })

    await syncShorekeeperMetadata()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const status = await getShorekeeperGameStatus('local-umineko')
    // Must not issue an additional GET /api/metadata after sync
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(status).toEqual({
      lastPlayedAt: '2026-06-01T14:30:00.000Z',
      lastPlayedDevice: 'kagari',
      isThisDevice: false,
      savesSyncedAt: '2026-06-01T15:00:00.000Z',
      savesInSync: true
    })
  })

  it('falls back gracefully when fetch fails or Shorekeeper is disabled', async () => {
    mockTsMap.set('offline-vn.lastPlayed', '2026-06-01T09:00:00.000Z')
    global.fetch = jest
      .fn()
      .mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch

    const status = await getShorekeeperGameStatus('offline-vn')
    expect(status).toEqual({
      lastPlayedAt: '2026-06-01T09:00:00.000Z',
      isThisDevice: false,
      savesInSync: null
    })
  })
})
