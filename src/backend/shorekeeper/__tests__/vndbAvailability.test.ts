import type { GameInfo } from 'common/types'
import type { VndbUserListsResult } from 'common/types/readingLog'
import type {
  ShorekeeperCatalogItem,
  ShorekeeperCatalogResponse,
  ShorekeeperMetadataPayload
} from 'common/types/shorekeeper'
import type { VndbGameMatch } from 'common/types/vndb'

const mockGetVndbUserLists = jest.fn<Promise<VndbUserListsResult>, []>()
const mockFetchShorekeeperCatalog = jest.fn<
  Promise<ShorekeeperCatalogResponse>,
  [unknown?]
>()
const mockFetchShorekeeperMetadata = jest.fn<
  Promise<ShorekeeperMetadataPayload>,
  [unknown?]
>()
const mockGetShorekeeperConfig = jest.fn<
  { enabled: boolean; url: string },
  []
>()
const mockLogWarning = jest.fn<void, unknown[]>()
let mockGames: GameInfo[] = []

jest.mock('backend/vndb/userLists', () => ({
  getVndbUserLists: () => mockGetVndbUserLists()
}))

jest.mock('../client', () => ({
  fetchShorekeeperCatalog: (override?: unknown) =>
    mockFetchShorekeeperCatalog(override),
  fetchShorekeeperMetadata: (override?: unknown) =>
    mockFetchShorekeeperMetadata(override),
  getShorekeeperConfig: () => mockGetShorekeeperConfig(),
  normalizeShorekeeperUrl: (rawUrl: string) => rawUrl.trim().replace(/\/+$/, '')
}))

jest.mock('backend/storeManagers/sideload/electronStores', () => ({
  libraryStore: {
    get: (_key: string, fallback: GameInfo[]) => mockGames ?? fallback
  }
}))

jest.mock('backend/logger', () => ({
  logWarning: (...args: unknown[]) => {
    mockLogWarning(...args)
  },
  LogPrefix: { Backend: 'Backend' }
}))

import {
  clearVndbAvailabilityCache,
  getVndbListOnShorekeeper
} from '../vndbAvailability'

function makeCatalogItem(
  overrides: Partial<ShorekeeperCatalogItem> & { id: string; title: string }
): ShorekeeperCatalogItem {
  return {
    relativePath: overrides.title,
    isArchive: false,
    sizeBytes: 1_000_000,
    fileCount: 10,
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function makeMetadata(
  vndbMatches: Record<string, VndbGameMatch> = {}
): ShorekeeperMetadataPayload {
  return {
    version: 1,
    updatedAt: '2026-01-01T00:00:00.000Z',
    vndbMatches,
    gameOverrides: {},
    playtime: {},
    readingSessions: [],
    customCategories: {},
    customCategoriesOrder: []
  }
}

function makeVndbMatch(
  overrides: Partial<VndbGameMatch> & { appName: string; vndbId: string }
): VndbGameMatch {
  return {
    runner: 'sideload',
    title: overrides.appName,
    vndbTitle: overrides.appName,
    developers: [],
    languages: [],
    relations: [],
    syncedAt: '2026-01-01T00:00:00.000Z',
    ...overrides
  }
}

function makeLocalGame(
  overrides: Partial<GameInfo> & { app_name: string; title: string }
): GameInfo {
  return {
    runner: 'sideload',
    art_cover: '',
    art_square: '',
    canRunOffline: false,
    is_installed: false,
    install: { is_dlc: false },
    ...overrides
  }
}

describe('getVndbListOnShorekeeper', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    clearVndbAvailabilityCache()
    mockGames = []
    mockGetShorekeeperConfig.mockReturnValue({
      enabled: true,
      url: 'http://shorekeeper.test:8787'
    })
  })

  it('joins VNDB list entries to catalog items via server metadata vndbMatches', async () => {
    mockGetVndbUserLists.mockResolvedValue({
      hasToken: true,
      labels: [
        { id: 1, label: 'Playing' },
        { id: 5, label: 'Wishlist' }
      ],
      entries: [
        { id: 'v19073', title: 'Senren * Banka', labelIds: [1] },
        { id: 'v55002', title: 'Release Matched VN', labelIds: [5] }
      ]
    })
    mockFetchShorekeeperCatalog.mockResolvedValue({
      hostName: 'shorekeeper',
      smbShareHint: '',
      metadataUpdatedAt: null,
      items: [
        makeCatalogItem({
          id: 'sk-senren',
          title: 'Yuzusoft - Senren Banka JP',
          sizeBytes: 5_200_000_000,
          isArchive: false,
          engine: 'Kirikiri'
        }),
        makeCatalogItem({
          id: 'sk-release',
          title: 'Some Archive.zip',
          sizeBytes: 2_400_000_000,
          isArchive: true,
          engine: null
        })
      ]
    })
    mockFetchShorekeeperMetadata.mockResolvedValue(
      makeMetadata({
        'sideload:sk-senren': makeVndbMatch({
          appName: 'sk-senren',
          vndbId: 'v19073'
        }),
        'sideload:sk-release': makeVndbMatch({
          appName: 'sk-release',
          vndbId: 'r99999',
          mainVndbId: 'v55002'
        })
      })
    )

    const result = await getVndbListOnShorekeeper()

    expect(result).toEqual([
      {
        vndbId: 'v19073',
        title: 'Senren * Banka',
        labelIds: [1],
        labelNames: ['Playing'],
        catalogItem: {
          id: 'sk-senren',
          title: 'Yuzusoft - Senren Banka JP',
          sizeBytes: 5_200_000_000,
          isArchive: false,
          engine: 'Kirikiri'
        },
        installedLocally: false
      },
      {
        vndbId: 'v55002',
        title: 'Release Matched VN',
        labelIds: [5],
        labelNames: ['Wishlist'],
        catalogItem: {
          id: 'sk-release',
          title: 'Some Archive.zip',
          sizeBytes: 2_400_000_000,
          isArchive: true
        },
        installedLocally: false
      }
    ])

    // Second call reuses the cached metadata without fetching /api/metadata again
    await getVndbListOnShorekeeper()
    expect(mockFetchShorekeeperMetadata).toHaveBeenCalledTimes(1)
  })

  it('falls back to normalized title/alttitle match only when unambiguous', async () => {
    mockGetVndbUserLists.mockResolvedValue({
      hasToken: true,
      labels: [{ id: 5, label: 'Wishlist' }],
      entries: [
        { id: 'v1', title: "Steins;Gate's", labelIds: [5] },
        {
          id: 'v2',
          title: 'Senren * Banka',
          alttitle: '千恋＊万花',
          labelIds: [5]
        } as VndbUserListsResult['entries'][number] & { alttitle: string },
        { id: 'v3', title: 'Ambiguous Title', labelIds: [5] },
        { id: 'v4', title: 'Taken By Another VN', labelIds: [5] }
      ]
    })
    mockFetchShorekeeperCatalog.mockResolvedValue({
      hostName: 'shorekeeper',
      smbShareHint: '',
      metadataUpdatedAt: null,
      items: [
        makeCatalogItem({ id: 'sk-sg', title: 'STEINS GATEs' }),
        makeCatalogItem({ id: 'sk-jp', title: '千恋*万花' }),
        makeCatalogItem({ id: 'sk-amb-1', title: 'Ambiguous Title' }),
        makeCatalogItem({ id: 'sk-amb-2', title: 'ambiguous: title!' }),
        makeCatalogItem({ id: 'sk-taken', title: 'Taken By Another VN' })
      ]
    })
    mockFetchShorekeeperMetadata.mockResolvedValue(
      makeMetadata({
        'sideload:sk-taken': makeVndbMatch({
          appName: 'sk-taken',
          vndbId: 'v999'
        })
      })
    )

    const result = await getVndbListOnShorekeeper()

    expect(
      result.map((r) => ({ vndbId: r.vndbId, id: r.catalogItem.id }))
    ).toEqual([
      { vndbId: 'v2', id: 'sk-jp' },
      { vndbId: 'v1', id: 'sk-sg' }
    ])
  })

  it('filters finished/dropped unless on Wishlist and sorts uninstalled first then Playing > Stalled > Wishlist', async () => {
    mockGetVndbUserLists.mockResolvedValue({
      hasToken: true,
      labels: [
        { id: 1, label: 'Playing' },
        { id: 2, label: 'Finished' },
        { id: 3, label: 'Stalled' },
        { id: 4, label: 'Dropped' },
        { id: 5, label: 'Wishlist' }
      ],
      entries: [
        { id: 'v-finished', title: 'Finished Only', labelIds: [2] },
        { id: 'v-dropped', title: 'Dropped Only', labelIds: [4] },
        { id: 'v-fin-wish', title: 'Finished Wishlist', labelIds: [2, 5] },
        { id: 'v-drop-wish', title: 'Dropped Wishlist', labelIds: [4, 5] },
        { id: 'v-wish', title: 'Wishlist Game', labelIds: [5] },
        { id: 'v-stalled', title: 'Stalled Game', labelIds: [3] },
        { id: 'v-playing', title: 'Playing Uninstalled', labelIds: [1] },
        { id: 'v-playing-inst', title: 'Playing Installed', labelIds: [1] }
      ]
    })

    const ids = [
      'v-finished',
      'v-dropped',
      'v-fin-wish',
      'v-drop-wish',
      'v-wish',
      'v-stalled',
      'v-playing',
      'v-playing-inst'
    ]

    mockFetchShorekeeperCatalog.mockResolvedValue({
      hostName: 'shorekeeper',
      smbShareHint: '',
      metadataUpdatedAt: null,
      items: ids.map((id) => makeCatalogItem({ id: `sk-${id}`, title: id }))
    })
    mockFetchShorekeeperMetadata.mockResolvedValue(
      makeMetadata(
        Object.fromEntries(
          ids.map((id) => [
            `sideload:sk-${id}`,
            makeVndbMatch({ appName: `sk-${id}`, vndbId: id })
          ])
        )
      )
    )
    mockGames = [
      makeLocalGame({
        app_name: 'sk-v-playing-inst',
        title: 'Playing Installed',
        is_installed: true,
        shorekeeper: {
          id: 'sk-v-playing-inst',
          relativePath: 'v-playing-inst',
          isArchive: false,
          sizeBytes: 1_000_000,
          mode: 'cached',
          lastSyncedAt: '2026-01-01T00:00:00.000Z'
        }
      })
    ]

    const result = await getVndbListOnShorekeeper()

    expect(result.map((r) => r.vndbId)).toEqual([
      'v-playing',
      'v-stalled',
      'v-drop-wish',
      'v-fin-wish',
      'v-wish',
      'v-playing-inst'
    ])
  })

  it('sets installedLocally and libraryAppName accurately from sideloadLibraryStore', async () => {
    mockGetVndbUserLists.mockResolvedValue({
      hasToken: true,
      labels: [{ id: 1, label: 'Playing' }],
      entries: [
        { id: 'v-cached', title: 'Cached VN', labelIds: [1] },
        { id: 'v-nas', title: 'NAS Direct VN', labelIds: [1] },
        { id: 'v-remote', title: 'Remote Stub VN', labelIds: [1] },
        { id: 'v-unsynced', title: 'Unsynced VN', labelIds: [1] }
      ]
    })
    mockFetchShorekeeperCatalog.mockResolvedValue({
      hostName: 'shorekeeper',
      smbShareHint: '',
      metadataUpdatedAt: null,
      items: [
        makeCatalogItem({ id: 'sk-cached', title: 'Cached VN' }),
        makeCatalogItem({ id: 'sk-nas', title: 'NAS Direct VN' }),
        makeCatalogItem({ id: 'sk-remote', title: 'Remote Stub VN' }),
        makeCatalogItem({ id: 'sk-unsynced', title: 'Unsynced VN' })
      ]
    })
    mockFetchShorekeeperMetadata.mockResolvedValue(
      makeMetadata({
        'sideload:sk-cached': makeVndbMatch({
          appName: 'sk-cached',
          vndbId: 'v-cached'
        }),
        'sideload:sk-nas': makeVndbMatch({
          appName: 'sk-nas',
          vndbId: 'v-nas'
        }),
        'sideload:sk-remote': makeVndbMatch({
          appName: 'sk-remote',
          vndbId: 'v-remote'
        }),
        'sideload:sk-unsynced': makeVndbMatch({
          appName: 'sk-unsynced',
          vndbId: 'v-unsynced'
        })
      })
    )
    mockGames = [
      makeLocalGame({
        app_name: 'local-cached-app',
        title: 'Cached VN',
        is_installed: true,
        shorekeeper: {
          id: 'sk-cached',
          relativePath: 'Cached VN',
          isArchive: false,
          sizeBytes: 1_000_000,
          mode: 'cached',
          lastSyncedAt: '2026-01-01T00:00:00.000Z'
        }
      }),
      makeLocalGame({
        app_name: 'sk-nas',
        title: 'NAS Direct VN',
        is_installed: true,
        shorekeeper: {
          id: 'sk-nas',
          relativePath: 'NAS Direct VN',
          isArchive: false,
          sizeBytes: 1_000_000,
          mode: 'nas-direct',
          lastSyncedAt: '2026-01-01T00:00:00.000Z'
        }
      }),
      makeLocalGame({
        app_name: 'sk-remote',
        title: 'Remote Stub VN',
        is_installed: false,
        shorekeeper: {
          id: 'sk-remote',
          relativePath: 'Remote Stub VN',
          isArchive: false,
          sizeBytes: 1_000_000,
          mode: 'remote',
          lastSyncedAt: '2026-01-01T00:00:00.000Z'
        }
      })
    ]

    const result = await getVndbListOnShorekeeper()

    expect(
      result.map((r) => ({
        vndbId: r.vndbId,
        installedLocally: r.installedLocally,
        libraryAppName: r.libraryAppName
      }))
    ).toEqual([
      {
        vndbId: 'v-remote',
        installedLocally: false,
        libraryAppName: 'sk-remote'
      },
      {
        vndbId: 'v-unsynced',
        installedLocally: false,
        libraryAppName: undefined
      },
      {
        vndbId: 'v-cached',
        installedLocally: true,
        libraryAppName: 'local-cached-app'
      },
      {
        vndbId: 'v-nas',
        installedLocally: true,
        libraryAppName: 'sk-nas'
      }
    ])
  })

  it('never throws and returns [] with a logged warning on failure', async () => {
    mockGetVndbUserLists.mockResolvedValue({
      hasToken: true,
      labels: [],
      entries: [{ id: 'v1', title: 'Test', labelIds: [1] }]
    })
    mockFetchShorekeeperCatalog.mockRejectedValue(
      new Error('Shorekeeper unreachable')
    )
    mockFetchShorekeeperMetadata.mockResolvedValue(makeMetadata())

    const result = await getVndbListOnShorekeeper()

    expect(result).toEqual([])
    expect(mockLogWarning).toHaveBeenCalledTimes(1)
  })

  it('returns [] without fetching when Shorekeeper is disabled', async () => {
    mockGetShorekeeperConfig.mockReturnValue({
      enabled: false,
      url: ''
    })

    const result = await getVndbListOnShorekeeper()

    expect(result).toEqual([])
    expect(mockGetVndbUserLists).not.toHaveBeenCalled()
    expect(mockFetchShorekeeperCatalog).not.toHaveBeenCalled()
    expect(mockFetchShorekeeperMetadata).not.toHaveBeenCalled()
  })
})
