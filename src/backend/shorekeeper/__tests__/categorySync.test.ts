import type { GameInfo } from 'common/types'
import type {
  ShorekeeperMetadataPayload,
  ShorekeeperVndbLabelCategorySyncMode
} from 'common/types/shorekeeper'

let mockDeviceName = 'demiurge'
let mockGames: GameInfo[] = []
let mockVndbLabelCategorySyncMode: ShorekeeperVndbLabelCategorySyncMode = 'ask'
let mockCustomCategories: Record<string, string[]> = {}
let mockCustomCategoriesOrder: string[] = []
const mockSetSetting = jest.fn()
const mockConfigStoreSet = jest.fn()
const mockSendFrontendMessage = jest.fn()

jest.mock('backend/config', () => ({
  GlobalConfig: {
    get: () => ({
      getSettings: () => ({
        shorekeeperEnabled: true,
        shorekeeperUrl: 'http://shorekeeper.test:8787',
        shorekeeperToken: 'test-token',
        shorekeeperSmbMountPath: '',
        shorekeeperLocalCacheDir: '',
        shorekeeperSaveBackupDir: '',
        shorekeeperDeviceName: mockDeviceName,
        shorekeeperAutoSyncSaves: true,
        shorekeeperSyncScreenshots: false,
        vndbLabelCategorySyncMode: mockVndbLabelCategorySyncMode
      }),
      setSetting: (key: string, value: unknown) => {
        mockSetSetting(key, value)
        if (key === 'vndbLabelCategorySyncMode') {
          mockVndbLabelCategorySyncMode =
            value as ShorekeeperVndbLabelCategorySyncMode
        }
      }
    })
  }
}))

jest.mock('backend/constants/key_value_stores', () => ({
  configStore: {
    get: (key: string, fallback: unknown) => {
      if (key === 'games.customCategories') return mockCustomCategories
      if (key === 'games.customCategoriesOrder')
        return mockCustomCategoriesOrder
      return fallback
    },
    set: (key: string, value: unknown) => {
      mockConfigStoreSet(key, value)
      if (key === 'games.customCategories') {
        mockCustomCategories = value as Record<string, string[]>
      } else if (key === 'games.customCategoriesOrder') {
        mockCustomCategoriesOrder = value as string[]
      }
    }
  },
  tsStore: {
    raw_store: {},
    get: (_key: string, fallback?: unknown) => fallback,
    set: jest.fn()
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

jest.mock('backend/screenshots', () => ({
  listScreenshots: () => Promise.resolve([]),
  saveScreenshotBuffer: jest.fn()
}))

jest.mock('backend/ipc', () => ({
  sendFrontendMessage: (...args: unknown[]) => {
    mockSendFrontendMessage(...args)
  }
}))

jest.mock('backend/logger', () => ({
  logError: jest.fn(),
  logInfo: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))

import {
  clearCategorySyncSnapshot,
  diffCategoriesAgainstSnapshot,
  saveCategorySyncSnapshot
} from '../categorySync'
import {
  clearShorekeeperMetadataCache,
  refreshLiveCatalog,
  syncShorekeeperMetadata
} from '../sync'

function makeAliasedGame(localAppName: string, skId: string): GameInfo {
  return {
    runner: 'sideload',
    app_name: localAppName,
    title: localAppName,
    art_cover: '',
    art_square: '',
    is_installed: true,
    canRunOffline: true,
    install: { platform: 'Windows', is_dlc: false },
    shorekeeper: {
      id: skId,
      relativePath: localAppName,
      isArchive: false,
      sizeBytes: 100,
      mode: 'cached',
      lastSyncedAt: '2026-06-01T00:00:00.000Z'
    }
  }
}

function parsePostedBody(
  init?: RequestInit
): Partial<ShorekeeperMetadataPayload> {
  if (typeof init?.body !== 'string') {
    throw new Error('Expected JSON string request body')
  }
  return JSON.parse(init.body) as Partial<ShorekeeperMetadataPayload>
}

function makeServerPayload(
  overrides: Partial<ShorekeeperMetadataPayload> = {}
): ShorekeeperMetadataPayload {
  return {
    version: 1,
    updatedAt: '2026-06-01T12:00:00.000Z',
    vndbMatches: {},
    gameOverrides: {},
    playtime: {},
    readingSessions: [],
    customCategories: {},
    customCategoriesOrder: [],
    ...overrides
  }
}

describe('Shorekeeper category & setting sync', () => {
  const originalFetch = global.fetch

  beforeEach(() => {
    mockDeviceName = 'demiurge'
    mockGames = []
    mockVndbLabelCategorySyncMode = 'ask'
    mockCustomCategories = {}
    mockCustomCategoriesOrder = []
    mockSetSetting.mockClear()
    mockConfigStoreSet.mockClear()
    mockSendFrontendMessage.mockClear()
    clearShorekeeperMetadataCache()
    clearCategorySyncSnapshot()
  })

  afterEach(() => {
    global.fetch = originalFetch
    clearShorekeeperMetadataCache()
    clearCategorySyncSnapshot()
  })

  it('maps pushed categories to local IDs and protects pending edits', async () => {
    mockGames = [makeAliasedGame('local', 'sk-1')]
    saveCategorySyncSnapshot({ categories: {}, order: [] })
    const incoming = {
      items: [],
      customCategories: { Playing: ['sk-1_sideload'] },
      customCategoriesOrder: ['Playing']
    }
    global.fetch = jest.fn(async () => Response.json(incoming))
    await refreshLiveCatalog(AbortSignal.timeout(3000))
    expect(mockCustomCategories).toEqual({ Playing: ['local_sideload'] })
    expect(mockSendFrontendMessage).toHaveBeenCalledWith(
      'customCategoriesChanged',
      {
        customCategories: mockCustomCategories,
        customCategoriesOrder: ['Playing']
      }
    )
    mockCustomCategories.Playing = []
    await refreshLiveCatalog(AbortSignal.timeout(3000))
    expect(mockCustomCategories.Playing).toEqual([])
  })

  it('first sync stamps existing memberships as oldest so recorded changes win', () => {
    const diff = diffCategoriesAgainstSnapshot({
      localCategories: { Playing: ['vn-a_sideload'] },
      localOrder: ['Playing'],
      snapshot: null,
      now: '2026-12-17T10:00:00.000Z',
      device: 'demiurge'
    })
    expect(diff.categoryMembership.Playing['vn-a_sideload']).toEqual({
      member: true,
      updatedAt: '1970-01-01T00:00:00.000Z',
      device: 'demiurge'
    })
    expect(diff.categoriesOrderUpdatedAt).toBe('1970-01-01T00:00:00.000Z')
  })

  it('diff produces add, remove, tombstone, and order only for actual changes', () => {
    const snapshot = {
      categories: {
        Playing: ['sk-keep_sideload', 'sk-moved_sideload'],
        Finished: ['sk-done_sideload'],
        Dropped: ['sk-drop_sideload']
      },
      order: ['Playing', 'Finished', 'Dropped']
    }

    const diff = diffCategoriesAgainstSnapshot({
      localCategories: {
        Playing: ['sk-keep_sideload'],
        Finished: ['sk-done_sideload', 'sk-moved_sideload'],
        Wishlist: []
      },
      localOrder: ['Finished', 'Playing', 'Wishlist'],
      snapshot,
      now: '2026-06-02T10:00:00.000Z',
      device: 'demiurge'
    })

    // Unchanged games (sk-keep in Playing, sk-done in Finished) must NOT be stamped
    expect(diff.categoryMembership).toEqual({
      Playing: {
        'sk-moved_sideload': {
          member: false,
          updatedAt: '2026-06-02T10:00:00.000Z',
          device: 'demiurge'
        }
      },
      Finished: {
        'sk-moved_sideload': {
          member: true,
          updatedAt: '2026-06-02T10:00:00.000Z',
          device: 'demiurge'
        }
      },
      Wishlist: {}
    })
    expect(diff.categoryTombstones).toEqual({
      Dropped: '2026-06-02T10:00:00.000Z'
    })
    expect(diff.orderChanged).toBe(true)
    expect(diff.categoriesOrderUpdatedAt).toBe('2026-06-02T10:00:00.000Z')

    // When nothing changed, diff emits empty maps and no order timestamp
    const noopDiff = diffCategoriesAgainstSnapshot({
      localCategories: snapshot.categories,
      localOrder: snapshot.order,
      snapshot,
      now: '2026-06-02T11:00:00.000Z',
      device: 'demiurge'
    })
    expect(noopDiff.categoryMembership).toEqual({})
    expect(noopDiff.categoryTombstones).toEqual({})
    expect(noopDiff.orderChanged).toBe(false)
    expect(noopDiff.categoriesOrderUpdatedAt).toBeUndefined()
  })

  it('aliases local app_name <-> skId on sync, keeps unknown remote keys, and notifies frontend', async () => {
    mockGames = [makeAliasedGame('local-clannad', 'sk-clannad-1')]
    mockCustomCategories = {
      Playing: ['local-clannad_sideload', '999_steam']
    }
    mockCustomCategoriesOrder = ['Playing']

    const postedBodies: Array<Partial<ShorekeeperMetadataPayload>> = []
    global.fetch = jest.fn().mockImplementation((_url, init?: RequestInit) => {
      postedBodies.push(parsePostedBody(init))
      return Promise.resolve({
        ok: true,
        status: 200,
        text: () =>
          Promise.resolve(
            JSON.stringify(
              makeServerPayload({
                customCategories: {
                  Playing: ['999_steam'],
                  Finished: [
                    'sk-clannad-1_sideload',
                    'sk-uninstalled-2_sideload'
                  ]
                },
                customCategoriesOrder: ['Finished', 'Playing']
              })
            )
          )
      })
    }) as unknown as typeof fetch

    await syncShorekeeperMetadata()

    // Outgoing payload uses canonical skId form for aliased sideload game
    expect(postedBodies).toHaveLength(1)
    expect(postedBodies[0].customCategories).toEqual({
      Playing: ['sk-clannad-1_sideload', '999_steam']
    })
    expect(postedBodies[0].categoryMembership?.Playing).toMatchObject({
      'sk-clannad-1_sideload': { member: true, device: 'demiurge' },
      '999_steam': { member: true, device: 'demiurge' }
    })

    // Incoming payload maps skId back to local app_name, keeps unknown skId and non-sideload as-is
    expect(mockCustomCategories).toEqual({
      Playing: ['999_steam'],
      Finished: ['local-clannad_sideload', 'sk-uninstalled-2_sideload']
    })
    expect(mockCustomCategoriesOrder).toEqual(['Finished', 'Playing'])

    // Frontend notified with local-keyed categories and order
    expect(mockSendFrontendMessage).toHaveBeenCalledWith(
      'customCategoriesChanged',
      {
        customCategories: {
          Playing: ['999_steam'],
          Finished: ['local-clannad_sideload', 'sk-uninstalled-2_sideload']
        },
        customCategoriesOrder: ['Finished', 'Playing']
      }
    )
  })

  it('syncs vndbLabelCategorySyncMode using newer-wins and tracks local changes in snapshot', async () => {
    // 1) Remote setting is newer than local snapshot -> applies via GlobalConfig.setSetting
    mockVndbLabelCategorySyncMode = 'ask'
    saveCategorySyncSnapshot({
      categories: {},
      order: [],
      vndbLabelCategorySyncMode: 'ask',
      vndbLabelCategorySyncModeUpdatedAt: '2026-06-01T10:00:00.000Z'
    })

    const postedBodies: Array<Partial<ShorekeeperMetadataPayload>> = []
    global.fetch = jest
      .fn()
      .mockImplementationOnce((_url, init?: RequestInit) => {
        postedBodies.push(parsePostedBody(init))
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () =>
            Promise.resolve(
              JSON.stringify(
                makeServerPayload({
                  vndbLabelCategorySyncMode: 'automatic',
                  vndbLabelCategorySyncModeUpdatedAt: '2026-06-01T12:00:00.000Z'
                })
              )
            )
        })
      })
      .mockImplementationOnce((_url, init?: RequestInit) => {
        postedBodies.push(parsePostedBody(init))
        // Server returns an OLDER setting value than local change -> must NOT overwrite local
        return Promise.resolve({
          ok: true,
          status: 200,
          text: () =>
            Promise.resolve(
              JSON.stringify(
                makeServerPayload({
                  vndbLabelCategorySyncMode: 'automatic',
                  vndbLabelCategorySyncModeUpdatedAt: '2026-06-01T12:00:00.000Z'
                })
              )
            )
        })
      }) as unknown as typeof fetch

    await syncShorekeeperMetadata()

    expect(postedBodies[0].vndbLabelCategorySyncMode).toBe('ask')
    expect(postedBodies[0].vndbLabelCategorySyncModeUpdatedAt).toBe(
      '2026-06-01T10:00:00.000Z'
    )
    expect(mockSetSetting).toHaveBeenCalledWith(
      'vndbLabelCategorySyncMode',
      'automatic'
    )
    expect(mockVndbLabelCategorySyncMode).toBe('automatic')

    // 2) Local user changes setting to 'disabled' -> next sync stamps now (> remote 2026-06-01) and keeps local
    mockSetSetting.mockClear()
    mockVndbLabelCategorySyncMode = 'disabled'

    await syncShorekeeperMetadata()

    expect(postedBodies[1].vndbLabelCategorySyncMode).toBe('disabled')
    expect(
      Date.parse(postedBodies[1].vndbLabelCategorySyncModeUpdatedAt ?? '')
    ).toBeGreaterThan(Date.parse('2026-06-01T12:00:00.000Z'))
    expect(mockSetSetting).not.toHaveBeenCalled()
    expect(mockVndbLabelCategorySyncMode).toBe('disabled')
  })

  it('second sync with no local changes is idempotent and sends no diffs', async () => {
    mockGames = [makeAliasedGame('local-saya', 'sk-saya-1')]
    mockCustomCategories = {
      Playing: ['local-saya_sideload']
    }
    mockCustomCategoriesOrder = ['Playing']
    mockVndbLabelCategorySyncMode = 'automatic'

    const postedBodies: Array<Partial<ShorekeeperMetadataPayload>> = []
    global.fetch = jest.fn().mockImplementation((_url, init?: RequestInit) => {
      const body = parsePostedBody(init)
      postedBodies.push(body)
      return Promise.resolve({
        ok: true,
        status: 200,
        text: () =>
          Promise.resolve(
            JSON.stringify(
              makeServerPayload({
                customCategories: { Playing: ['sk-saya-1_sideload'] },
                customCategoriesOrder: ['Playing'],
                vndbLabelCategorySyncMode: 'automatic',
                vndbLabelCategorySyncModeUpdatedAt:
                  body.vndbLabelCategorySyncModeUpdatedAt
              })
            )
          )
      })
    }) as unknown as typeof fetch

    await syncShorekeeperMetadata()
    const firstSettingStamp = postedBodies[0].vndbLabelCategorySyncModeUpdatedAt
    expect(postedBodies[0].categoryMembership?.Playing).toBeDefined()
    expect(postedBodies[0].categoriesOrderUpdatedAt).toBeDefined()

    // Second sync without any local edits
    await syncShorekeeperMetadata()

    expect(postedBodies[1].categoryMembership).toEqual({})
    expect(postedBodies[1].categoryTombstones).toEqual({})
    expect(postedBodies[1].categoriesOrderUpdatedAt).toBeUndefined()
    // Setting timestamp is preserved from snapshot (not re-stamped)
    expect(postedBodies[1].vndbLabelCategorySyncModeUpdatedAt).toBe(
      firstSettingStamp
    )
  })
})
