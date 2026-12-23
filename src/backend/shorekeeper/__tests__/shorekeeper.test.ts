import { spawn, type ChildProcess } from 'node:child_process'
import http from 'node:http'
import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type { GameInfo } from 'common/types'

let mockAppFolder = ''
let mockInstallPath = ''
let mockSmbPath = ''
let mockWatchPath = ''
let mockServerUrl = ''
const mockToken = 'test-shorekeeper-secret-token'
let mockGames: GameInfo[] = []
let mockCategories: Record<string, string[]> = {}
let mockReadingSessions: unknown[] = []
const mockTsMap = new Map<string, unknown>()
const mockVndbMatches: Record<string, unknown> = {}
const mockOverrides: Record<string, unknown> = {}
const mockGameSettings: Record<string, Record<string, unknown>> = {}

jest.mock('backend/constants/paths', () => ({
  get userDataPath() {
    return mockAppFolder
  },
  get appFolder() {
    return mockAppFolder
  },
  get heroicInstallPath() {
    return mockInstallPath
  }
}))

jest.mock('backend/config', () => ({
  GlobalConfig: {
    get: () => ({
      getSettings: () => ({
        enableLocalLibraryWatcher: Boolean(mockWatchPath),
        detectLocalLibraryArchives: true,
        localLibrarySyncPath: mockWatchPath,
        shorekeeperEnabled: true,
        shorekeeperUrl: mockServerUrl,
        shorekeeperToken: mockToken,
        shorekeeperSmbMountPath: mockSmbPath,
        shorekeeperLocalCacheDir: mockInstallPath,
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
    get: (key: string, fallback: unknown) => {
      if (key === 'games.customCategories') return mockCategories
      if (key === 'shorekeeperToken') return mockToken
      return fallback
    },
    set: (key: string, val: Record<string, string[]>) => {
      if (key === 'games.customCategories') mockCategories = val
    }
  },
  tsStore: {
    raw_store: {},
    get: (key: string) => mockTsMap.get(key),
    set: (key: string, val: unknown) => mockTsMap.set(key, val)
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
    get: (appName: string) => ({
      getSettings: () => Promise.resolve(mockGameSettings[appName] ?? {})
    })
  }
}))

jest.mock('backend/game_overrides', () => ({
  getAllGameOverrides: () => mockOverrides,
  setGameOverrides: (appName: string, val: unknown) => {
    mockOverrides[appName] = val
  }
}))

jest.mock('backend/reading_log', () => ({
  getReadingSessions: () => mockReadingSessions,
  importMergedReadingSessions: (sessions: unknown[]) => {
    mockReadingSessions = sessions
    return sessions.length
  }
}))

jest.mock('backend/vndb/matches', () => ({
  getAllStoredMatches: () => mockVndbMatches
}))

jest.mock('backend/vndb/electronStore', () => ({
  vndbMatchesStore: {
    set: (key: string, val: unknown) => {
      mockVndbMatches[key] = val
    }
  }
}))

jest.mock('backend/screenshots', () => ({
  listScreenshots: () => Promise.resolve([]),
  saveScreenshotBuffer: jest.fn()
}))

jest.mock('backend/ipc', () => ({
  addHandler: jest.fn(),
  sendFrontendMessage: jest.fn()
}))

jest.mock('../backups', () => ({}))
jest.mock('backend/utils', () => ({ openUrlOrFile: jest.fn() }))
jest.mock('backend/vndb', () => ({ getVndbGameMatch: () => null }))
jest.mock('backend/vndb/userLists', () => ({
  getVndbUserLists: async () => ({ entries: [] })
}))
jest.mock('backend/logger', () => ({
  logError: jest.fn(),
  logInfo: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))

jest.mock('backend/local_library_archive', () => ({
  listLocalLibraryArchive: jest.fn(() => Promise.resolve([])),
  extractLocalLibraryArchive: jest.fn()
}))

jest.mock('backend/storeManagers/sideload/safeFolders', () => ({
  getUnsafeGameFolderReason: jest.fn(() => undefined)
}))

import {
  extractLocalLibraryArchive,
  listLocalLibraryArchive
} from 'backend/local_library_archive'
import * as saves from '../saves'
import * as client from '../client'
import * as transfers from '../transfers'
import {
  finishFolderReview,
  extractShorekeeperArchiveOnServer,
  pushLocalGameToShorekeeper,
  uploadArchiveToShorekeeper
} from '../archives'
import { guardedPushLocalGame } from '../ipc_handler'
import { testShorekeeperConnection } from '../client'
import { cancelTransfer } from '../transfers'
import {
  installShorekeeperGameLocally,
  switchShorekeeperGameToNasDirect
} from '../install'
import {
  detectVnSaveFolder,
  discoverModifiedSaveFolder,
  syncShorekeeperSaves
} from '../saves'
import { sendFrontendMessage } from 'backend/ipc'
import { watchShorekeeperCatalog } from '../catalogEvents'
import {
  refreshLiveCatalog,
  runFullShorekeeperSync,
  syncShorekeeperCatalog
} from '../sync'

async function spawnShorekeeperDaemon(
  libraryDir: string,
  dataDir: string
): Promise<{ proc: ChildProcess; url: string }> {
  const scriptPath = resolve(process.cwd(), 'server/shorekeeper/index.mjs')
  const proc = spawn(process.execPath, [scriptPath], {
    env: {
      ...process.env,
      SHOREKEEPER_LIBRARY_DIR: libraryDir,
      SHOREKEEPER_DATA_DIR: dataDir,
      SHOREKEEPER_PORT: '0',
      SHOREKEEPER_BIND: '127.0.0.1',
      SHOREKEEPER_TOKEN: mockToken,
      SHOREKEEPER_HOSTNAME: 'shorekeeper-nas'
    },
    stdio: ['ignore', 'pipe', 'pipe']
  })

  const url = await new Promise<string>((resolveUrl, rejectUrl) => {
    let stderr = ''
    const timer = setTimeout(() => {
      rejectUrl(new Error(`Shorekeeper daemon timed out. stderr=${stderr}`))
    }, 8000)

    proc.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8')
      const match = /Listening on (http:\/\/[^\s]+)/.exec(text)
      if (match) {
        clearTimeout(timer)
        resolveUrl(match[1])
      }
    })
    proc.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    proc.once('exit', (code) => {
      clearTimeout(timer)
      rejectUrl(new Error(`Daemon exited early (${code}): ${stderr}`))
    })
  })

  return { proc, url }
}

describe('Shorekeeper hybrid client + daemon integration', () => {
  let tmpRoot = ''
  let serverLibraryDir = ''
  let serverDataDir = ''
  let daemonProc: ChildProcess | null = null

  beforeEach(async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), 'heroic-sk-e2e-'))
    mockAppFolder = join(tmpRoot, 'heroic-config')
    mockInstallPath = join(tmpRoot, 'local-cache')
    mockWatchPath = ''
    mockSmbPath = ''
    serverLibraryDir = join(tmpRoot, 'server-vns')
    serverDataDir = join(tmpRoot, 'server-data')
    mockGames = []
    mockCategories = {}
    mockReadingSessions = []
    mockTsMap.clear()

    await mkdir(join(serverLibraryDir, 'White Album 2', 'savedata'), {
      recursive: true
    })
    await writeFile(
      join(serverLibraryDir, 'White Album 2', 'WA2.exe'),
      Buffer.from('WHITE-ALBUM-2-BINARY')
    )
    await writeFile(
      join(serverLibraryDir, 'White Album 2', 'savedata', 'slot1.dat'),
      Buffer.from('INITIAL-SAVE')
    )

    const spawned = await spawnShorekeeperDaemon(
      serverLibraryDir,
      serverDataDir
    )
    daemonProc = spawned.proc
    mockServerUrl = spawned.url
  })

  afterEach(async () => {
    if (daemonProc && !daemonProc.killed) {
      daemonProc.kill('SIGTERM')
      await new Promise((resolveExit) => {
        daemonProc?.once('exit', resolveExit)
        setTimeout(resolveExit, 1000)
      })
    }
    daemonProc = null
    await rm(tmpRoot, { recursive: true, force: true })
  })

  it('extracts a watched NAS archive in place and preserves its original for explicit cleanup', async () => {
    mockSmbPath = serverLibraryDir
    const archivePath = join(serverLibraryDir, 'Novel.zip')
    const AdmZip = (await import('adm-zip')).default
    const zip = new AdmZip()
    zip.addFile('Novel/Game.exe', Buffer.from('game'))
    zip.writeZip(archivePath)
    const original = await stat(archivePath)
    const result = await uploadArchiveToShorekeeper({
      archivePath,
      extractOnServer: true,
      deleteArchive: true
    })
    expect(result.status).toBe('done')
    expect(result.extracted?.executableRelPath).toBe('Game.exe')
    expect(result.deletedArchive).toBe(false)
    expect((await stat(archivePath)).ino).toBe(original.ino)
  })

  it('publishes watched archives once, then applies the batch in a single live read', async () => {
    mockWatchPath = mockSmbPath = serverLibraryDir
    const AdmZip = (await import('adm-zip')).default
    for (const title of ['One', 'Two']) {
      const archivePath = join(serverLibraryDir, title + '.zip')
      const zip = new AdmZip()
      zip.addFile('wrapper/Game/play.exe', Buffer.from('game'))
      zip.writeZip(archivePath)
      const result = await uploadArchiveToShorekeeper({
        archivePath,
        extractOnServer: true,
        deleteArchive: true,
        reviewFolders: true
      })
      expect(result.review).toBeDefined()
      const choice = {
        id: result.review!.id,
        selection: { relativePath: 'wrapper/Game', destinationName: title }
      }
      await finishFolderReview(choice)
      await finishFolderReview(choice)
      expect(existsSync(join(serverLibraryDir, title, 'play.exe'))).toBe(true)
      expect(existsSync(archivePath)).toBe(true)
      expect(mockGames).toHaveLength(0)
    }
    await refreshLiveCatalog(AbortSignal.timeout(5000))
    expect(mockGames.map((g) => g.title).sort()).toEqual([
      'One',
      'Two',
      'White Album 2'
    ])
    mockWatchPath = join(serverLibraryDir, 'Other')
    await refreshLiveCatalog(AbortSignal.timeout(5000))
    expect(mockGames.filter((g) => g.shorekeeper?.isArchive)).toHaveLength(2)
    mockWatchPath = serverLibraryDir
    await refreshLiveCatalog(AbortSignal.timeout(5000))
    expect(mockGames).toHaveLength(3)
  })

  it.each(['original first', 'catalog first'])(
    'repairs an old duplicate NAS card on refresh (%s)',
    async (order) => {
      mockSmbPath = serverLibraryDir
      await syncShorekeeperCatalog()
      const generated = mockGames[0]
      const original = { ...generated, app_name: 'original', title: 'My VN' }
      mockGames =
        order === 'original first'
          ? [original, generated]
          : [generated, original]
      mockCategories.Playing = [generated.app_name + '_sideload']
      mockCategories.Finished = ['other_sideload', 'original_sideload']
      await refreshLiveCatalog(AbortSignal.timeout(5000))
      await syncShorekeeperCatalog()
      expect(mockGames).toEqual([
        expect.objectContaining({
          app_name: 'original',
          title: 'My VN',
          install: generated.install
        })
      ])
      expect(mockCategories).toEqual({
        Playing: ['original_sideload'],
        Finished: ['other_sideload', 'original_sideload']
      })
      expect(await readFile(generated.install.executable!, 'utf8')).toBe(
        'WHITE-ALBUM-2-BINARY'
      )
    }
  )

  it('leaves ambiguous aliases and distinct local installs alone', async () => {
    mockSmbPath = serverLibraryDir
    await syncShorekeeperCatalog()
    const generated = mockGames[0]
    const original = { ...generated, app_name: 'original' }
    mockGames.push(original, { ...original, app_name: 'second' })
    await syncShorekeeperCatalog()
    expect(mockGames).toHaveLength(3)
    const local = join(tmpRoot, 'separate')
    await mkdir(local)
    await writeFile(join(local, 'game.exe'), 'local')
    mockGames = [
      original,
      {
        ...generated,
        shorekeeper: { ...generated.shorekeeper!, mode: 'cached' },
        install: {
          ...generated.install,
          install_path: local,
          executable: join(local, 'game.exe')
        }
      }
    ]
    await syncShorekeeperCatalog()
    expect(mockGames).toHaveLength(2)
    expect(mockGames[1].install.install_path).toBe(local)
  })

  it('does not probe every previously confirmed NAS executable on a live addition', async () => {
    mockSmbPath = serverLibraryDir
    await syncShorekeeperCatalog()
    const fs =
      jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises')
    const calls = jest.spyOn(fs, 'access')
    try {
      const folder = join(serverLibraryDir, 'New')
      await mkdir(folder)
      await writeFile(join(folder, 'New.exe'), 'game')
      await refreshLiveCatalog(AbortSignal.timeout(5000))
      expect(mockGames).toHaveLength(2)
      const visited = calls.mock.calls.map(([file]) => String(file))
      expect(visited).toContain(join(folder, 'New.exe'))
      expect(visited).not.toContain(
        join(serverLibraryDir, 'White Album 2', 'WA2.exe')
      )
    } finally {
      calls.mockRestore()
    }
  })

  it('rejects a destination collision before sending an archive', async () => {
    const archivePath = join(tmpRoot, 'White Album 2.zip')
    await writeFile(archivePath, 'data')
    const result = await uploadArchiveToShorekeeper({
      archivePath,
      extractOnServer: true
    })
    expect(result.status).toBe('error')
    expect(result.error).toContain('already exists')
    expect(existsSync(join(serverLibraryDir, 'White Album 2.zip'))).toBe(false)
  })

  it('groups numbered 7z and RAR uploads from either volume and rejects sparse sets', async () => {
    for (const [first, second] of [
      ['Novel.7z.001', 'Novel.7z.002'],
      ['Other.part1.rar', 'Other.part2.rar']
    ]) {
      await writeFile(join(tmpRoot, first), 'abcd')
      await writeFile(join(tmpRoot, second), 'ef')
      const result = await uploadArchiveToShorekeeper({
        archivePath: join(tmpRoot, second),
        extractOnServer: false
      })
      expect(result.status).toBe('done')
      expect(result.uploaded).toMatchObject({
        relativePath: first,
        fileCount: 2,
        sizeBytes: 6
      })
      const manifest = await client.fetchShorekeeperManifest(
        result.uploaded!.id
      )
      expect(manifest.files.map((file) => file.relativePath)).toEqual([
        first,
        second
      ])
    }
    const archivePath = join(tmpRoot, 'Missing.7z.999999999')
    await writeFile(archivePath, 'orphan')
    const result = await uploadArchiveToShorekeeper({ archivePath })
    expect(result.status).toBe('error')
    expect(result.error).toContain('missing part 1')
  })

  it('pushes server changes into an open library until shutdown', async () => {
    const controller = new AbortController()
    const waitForCount = async (count: number) => {
      const deadline = Date.now() + 4000
      while (mockGames.length !== count && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25))
      }
      expect(mockGames).toHaveLength(count)
    }
    mockSmbPath = serverLibraryDir
    try {
      watchShorekeeperCatalog(controller.signal)
      await waitForCount(1)
      const folder = join(serverLibraryDir, 'Pushed')
      await mkdir(folder)
      await writeFile(join(folder, 'game.exe'), 'game')
      await waitForCount(2)
      await writeFile(
        join(serverDataDir, 'catalog-launchers.json'),
        JSON.stringify({ Pushed: [] })
      )
      await waitForCount(1)
      expect(mockGames[0].title).toBe('White Album 2')

      const announced = async (message: string) => {
        const deadline = Date.now() + 4000
        const sent = () =>
          jest
            .mocked(sendFrontendMessage)
            .mock.calls.some(([name]) => name === message)
        while (!sent() && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
        return sent()
      }
      expect(await announced('shorekeeperCatalogChanged')).toBe(true)
      expect(await announced('shorekeeperBackupsChanged')).toBe(true)
      jest.mocked(sendFrontendMessage).mockClear()
      await fetch(`${mockServerUrl}/api/backups/other-device.zip`, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${mockToken}` },
        body: 'PK'
      })
      expect(await announced('shorekeeperBackupsChanged')).toBe(true)
    } finally {
      controller.abort()
    }
  }, 15000)

  it('notifies an open library only on catalog changes and keeps local games', async () => {
    const refresh = () => refreshLiveCatalog(AbortSignal.timeout(5000))
    mockSmbPath = serverLibraryDir
    await refresh()
    const original = mockGames[0]
    const local = { ...original, app_name: 'local', shorekeeper: undefined }
    mockGames.push(local)
    jest.mocked(sendFrontendMessage).mockClear()
    await refresh()
    expect(sendFrontendMessage).not.toHaveBeenCalled()
    expect(mockGames[0]).toBe(original)

    const folder = join(serverLibraryDir, 'Second')
    await mkdir(folder)
    await writeFile(join(folder, 'Game.exe'), 'game')
    await refresh()
    expect(mockGames).toHaveLength(3)
    expect(sendFrontendMessage).toHaveBeenCalledWith(
      'refreshLibrary',
      'sideload'
    )
    await rm(folder, { recursive: true })
    await refresh()
    expect(mockGames.map((g) => g.app_name)).toEqual([
      original.app_name,
      'local'
    ])
    expect(sendFrontendMessage).toHaveBeenCalledTimes(2)
    expect(existsSync(join(serverDataDir, 'metadata.json'))).toBe(false)
  })

  it('prefers the local cache over NAS and drops removed direct entries', async () => {
    mockSmbPath = serverLibraryDir
    await syncShorekeeperCatalog()
    expect(mockGames[0].shorekeeper?.mode).toBe('nas-direct')
    const cached = join(mockInstallPath, 'White Album 2')
    await mkdir(cached, { recursive: true })
    await writeFile(join(cached, 'WA2.exe'), 'cached')
    await syncShorekeeperCatalog()
    expect(mockGames[0].shorekeeper?.mode).toBe('cached')
    expect(mockGames[0].install.executable).toBe(join(cached, 'WA2.exe'))
    await rm(cached, { recursive: true })
    await syncShorekeeperCatalog()
    expect(mockGames[0].shorekeeper?.mode).toBe('nas-direct')
    await rm(join(serverLibraryDir, 'White Album 2'), { recursive: true })
    await syncShorekeeperCatalog()
    expect(mockGames).toHaveLength(0)
  })

  it('connects, syncs remote catalog, caches locally, switches to NAS direct, and syncs saves with conflict + backup', async () => {
    const health = await testShorekeeperConnection()
    expect(health.ok).toBe(true)
    expect(health.hostName).toBe('shorekeeper-nas')
    expect(health.libraryCount).toBe(1)

    // Sync catalog -> adds remote VN to sideload library
    const syncRes = await runFullShorekeeperSync()
    expect(syncRes.error).toBeUndefined()
    expect(syncRes.catalogAdded).toBe(1)
    expect(mockGames).toHaveLength(1)
    expect(mockGames[0].title).toBe('White Album 2')
    expect(mockGames[0].is_installed).toBe(false)
    expect(mockGames[0].shorekeeper?.mode).toBe('remote')

    const appName = mockGames[0].app_name

    // Download & cache locally from Shorekeeper
    const installRes = await installShorekeeperGameLocally(appName)
    expect(installRes.status).toBe('done')
    expect(mockGames[0].is_installed).toBe(true)
    expect(mockGames[0].shorekeeper?.mode).toBe('cached')
    expect(existsSync(join(mockInstallPath, 'White Album 2', 'WA2.exe'))).toBe(
      true
    )

    // Auto-detect save folder inside cached VN
    const detectedSaveDir = await detectVnSaveFolder(appName)
    expect(detectedSaveDir).toBe(
      join(mockInstallPath, 'White Album 2', 'savedata')
    )

    // First save sync uploads local saves to Shorekeeper
    const up1 = await syncShorekeeperSaves(appName)
    expect(up1.status).toBe('uploaded')

    // Second save sync with no changes is up-to-date
    const up2 = await syncShorekeeperSaves(appName)
    expect(up2.status).toBe('up-to-date')

    // Simulate another machine (Kagari) pushing a newer save to Shorekeeper
    await fetch(
      `${mockServerUrl}/api/saves/${encodeURIComponent(appName)}?force=1`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${mockToken}`,
          'X-Heroic-Device': 'kagari',
          'Content-Type': 'application/zip'
        },
        body: await (
          await fetch(
            `${mockServerUrl}/api/saves/${encodeURIComponent(appName)}`,
            {
              headers: { Authorization: `Bearer ${mockToken}` }
            }
          )
        ).arrayBuffer()
      }
    )

    // Modify local save AND upload a genuinely different save from Kagari -> dual-sided conflict!
    const kagariSaveDir = join(tmpRoot, 'kagari-saves')
    await mkdir(kagariSaveDir, { recursive: true })
    await writeFile(join(kagariSaveDir, 'slot1.dat'), 'KAGARI-CHAPTER-3')
    // Upload Kagari's save via forced upload
    const AdmZip = (await import('adm-zip')).default
    const kagariZip = new AdmZip()
    kagariZip.addFile('slot1.dat', Buffer.from('KAGARI-CHAPTER-3'))
    await fetch(
      `${mockServerUrl}/api/saves/${encodeURIComponent(appName)}?force=1`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${mockToken}`,
          'X-Heroic-Device': 'kagari',
          'Content-Type': 'application/zip'
        },
        body: new Uint8Array(kagariZip.toBuffer())
      }
    )

    await writeFile(join(detectedSaveDir!, 'slot1.dat'), 'DEMIURGE-CHAPTER-2')

    const conflictRes = await syncShorekeeperSaves(appName)
    expect(conflictRes.status).toBe('conflict')

    // Resolve by downloading Kagari's copy -> creates local safety backup before overwriting!
    const downloadRes = await syncShorekeeperSaves(appName, {
      resolution: 'download'
    })
    expect(downloadRes.status).toBe('downloaded')
    if (downloadRes.status === 'downloaded') {
      expect(downloadRes.backupPath).toBeTruthy()
      expect(existsSync(downloadRes.backupPath!)).toBe(true)
    }
    expect(await readFile(join(detectedSaveDir!, 'slot1.dat'), 'utf8')).toBe(
      'KAGARI-CHAPTER-3'
    )

    // Switch to NAS direct mode when SMB mount path is configured
    mockSmbPath = serverLibraryDir
    const nasRes = switchShorekeeperGameToNasDirect(appName)
    expect(nasRes.status).toBe('done')
    expect(mockGames[0].shorekeeper?.mode).toBe('nas-direct')
    expect(mockGames[0].install.install_path).toBe(
      join(serverLibraryDir, 'White Album 2')
    )

    // Upload a VN archive to Shorekeeper, then extract on server so any client can play from NAS
    const vnZipPath = join(tmpRoot, 'Higurashi.zip')
    const vnZip = new AdmZip()
    vnZip.addFile('Higurashi/Higurashi.exe', Buffer.from('HIGURASHI-EXE'))
    vnZip.addFile('Higurashi/data.bin', Buffer.from('CHAPTER-1'))
    vnZip.writeZip(vnZipPath)

    const uploadedOnly = await uploadArchiveToShorekeeper({
      archivePath: vnZipPath,
      extractOnServer: false
    })
    expect(uploadedOnly.status).toBe('done')
    expect(uploadedOnly.uploaded?.isArchive).toBe(true)
    const archivedGame = mockGames.find((g) => g.title === 'Higurashi')
    expect(archivedGame?.shorekeeper?.isArchive).toBe(true)

    const extracted = await extractShorekeeperArchiveOnServer({
      appName: archivedGame!.app_name,
      deleteArchive: true
    })
    expect(extracted.status).toBe('done')
    expect(extracted.game?.isArchive).toBe(false)
    expect(extracted.game?.executableRelPath).toBe('Higurashi.exe')
    expect(extracted.deletedArchive).toBe(true)

    // Catalog sync pruned the old archive entry and exposed the extracted folder in NAS-direct mode!
    const extractedEntry = mockGames.find(
      (g) => g.title === 'Higurashi' && !g.shorekeeper?.isArchive
    )
    expect(extractedEntry).toBeDefined()
    expect(extractedEntry?.shorekeeper?.mode).toBe('nas-direct')
    expect(extractedEntry?.install.executable).toBe(
      join(serverLibraryDir, 'Higurashi', 'Higurashi.exe')
    )

    // 2-way sync: push a locally extracted VN from Demiurge -> Shorekeeper (keep local, then incremental re-sync + remove local)
    const localVnDir = join(tmpRoot, 'local-only-vns', 'Umineko')
    await mkdir(join(localVnDir, 'data'), { recursive: true })
    await writeFile(join(localVnDir, 'Umineko.exe'), 'UMINEKO-EXE')
    await writeFile(join(localVnDir, 'data', 'ep1.bin'), 'EPISODE-1')

    mockGames.push({
      runner: 'sideload',
      app_name: 'local-umineko',
      title: 'Umineko',
      art_cover: '',
      art_square: '',
      is_installed: true,
      canRunOffline: true,
      isVisualNovel: true,
      folder_name: localVnDir,
      install: {
        platform: 'Windows',
        executable: join(localVnDir, 'Umineko.exe'),
        install_path: localVnDir,
        is_dlc: false
      }
    })

    // First push: keep local copy -> links to Shorekeeper as 'cached'
    const pushKeep = await pushLocalGameToShorekeeper({
      appName: 'local-umineko',
      removeLocalAfterUpload: false
    })
    expect(pushKeep.status).toBe('done')
    expect(pushKeep.uploadedFiles).toBe(2)
    expect(pushKeep.skippedFiles).toBe(0)
    expect(pushKeep.removedLocal).toBe(false)
    expect(pushKeep.mode).toBe('cached')
    expect(existsSync(join(localVnDir, 'Umineko.exe'))).toBe(true)
    expect(existsSync(join(serverLibraryDir, 'Umineko', 'Umineko.exe'))).toBe(
      true
    )

    // Guarded push verifies and protects saves before deleting and switching to NAS direct.
    const pushRemove = await guardedPushLocalGame({
      appName: 'local-umineko',
      removeLocalAfterUpload: true
    })
    expect(pushRemove.status).toBe('done')
    expect(pushRemove.uploadedFiles).toBe(0)
    expect(pushRemove.skippedFiles).toBe(2)
    expect(pushRemove.removedLocal).toBe(true)
    expect(pushRemove.mode).toBe('nas-direct')
    expect(existsSync(localVnDir)).toBe(false)
    const updatedUmineko = mockGames.find((g) => g.app_name === 'local-umineko')
    expect(updatedUmineko?.shorekeeper?.mode).toBe('nas-direct')
    expect(updatedUmineko?.install.executable).toBe(
      join(serverLibraryDir, 'Umineko', 'Umineko.exe')
    )

    // Concurrent multi-file push (12 files across subfolders) + cancellation verification
    const multiFileDir = join(tmpRoot, 'local-only-vns', 'ManyFilesVN')
    await mkdir(join(multiFileDir, 'voice'), { recursive: true })
    await writeFile(join(multiFileDir, 'ManyFiles.exe'), 'EXE-DATA')
    for (let i = 0; i < 11; i += 1) {
      await writeFile(
        join(multiFileDir, 'voice', `line-${i}.ogg`),
        Buffer.alloc(2048, i)
      )
    }
    mockGames.push({
      runner: 'sideload',
      app_name: 'local-many',
      title: 'ManyFilesVN',
      art_cover: '',
      art_square: '',
      is_installed: true,
      canRunOffline: true,
      isVisualNovel: true,
      folder_name: multiFileDir,
      install: {
        platform: 'Windows',
        executable: join(multiFileDir, 'ManyFiles.exe'),
        install_path: multiFileDir,
        is_dlc: false
      }
    })
    const manyPush = await pushLocalGameToShorekeeper({
      appName: 'local-many',
      removeLocalAfterUpload: false
    })
    expect(manyPush.status).toBe('done')
    expect(manyPush.uploadedFiles).toBe(12)

    // Cancellation: cancel an active transfer cleanly returns 'cancelled'
    const cancelSpy = jest
      .spyOn(transfers, 'uploadFile')
      .mockImplementationOnce(
        ({ signal }) =>
          new Promise((_, reject) => {
            const abortWith = () =>
              reject(
                signal.reason instanceof Error
                  ? signal.reason
                  : new Error(String(signal.reason))
              )
            cancelTransfer('local-many')
            if (signal.aborted) {
              abortWith()
            } else {
              signal.addEventListener('abort', abortWith)
            }
          })
      )
    await writeFile(join(multiFileDir, 'voice', 'new-file.ogg'), 'NEW')
    const cancelledPush = await pushLocalGameToShorekeeper({
      appName: 'local-many',
      removeLocalAfterUpload: false
    })
    expect(cancelledPush.status).toBe('cancelled')
    cancelSpy.mockRestore()
  })

  it('preserves manifest mtimeMs on downloaded files', async () => {
    const oldTime = new Date('2020-05-01T12:00:00.000Z')
    await utimes(
      join(serverLibraryDir, 'White Album 2', 'WA2.exe'),
      oldTime,
      oldTime
    )
    await syncShorekeeperCatalog()
    const wa2 = mockGames.find((g) => g.title === 'White Album 2')!
    const dlRes = await installShorekeeperGameLocally(wa2.app_name)
    expect(dlRes.status).toBe('done')
    const dlStat = await stat(join(mockInstallPath, 'White Album 2', 'WA2.exe'))
    expect(Math.abs(dlStat.mtimeMs - oldTime.getTime())).toBeLessThanOrEqual(
      2000
    )
  })

  it('never deletes local copy inside pushLocalGameToShorekeeper even when removeLocalAfterUpload is true', async () => {
    const localDir = join(tmpRoot, 'local-no-delete', 'KeepMeVN')
    await mkdir(localDir, { recursive: true })
    await writeFile(join(localDir, 'game.exe'), 'GAME-EXE')
    mockGames.push({
      runner: 'sideload',
      app_name: 'local-keepme',
      title: 'KeepMeVN',
      art_cover: '',
      art_square: '',
      is_installed: true,
      canRunOffline: true,
      isVisualNovel: true,
      folder_name: localDir,
      install: {
        platform: 'Windows',
        executable: join(localDir, 'game.exe'),
        install_path: localDir,
        is_dlc: false
      }
    })
    const res = await pushLocalGameToShorekeeper({
      appName: 'local-keepme',
      removeLocalAfterUpload: true
    })
    expect(res.status).toBe('done')
    expect(res.removedLocal).toBe(false)
    expect(existsSync(join(localDir, 'game.exe'))).toBe(true)
  })

  it('re-uploads same-size files when local mtimeMs is newer than remote by more than 2 s', async () => {
    const localDir = join(tmpRoot, 'local-same-size', 'SaveTestVN')
    await mkdir(localDir, { recursive: true })
    await writeFile(join(localDir, 'game.exe'), 'GAME-EXE')
    await writeFile(join(localDir, 'user.dat'), 'SAVE-AAAA')
    mockGames.push({
      runner: 'sideload',
      app_name: 'local-savetest',
      title: 'SaveTestVN',
      art_cover: '',
      art_square: '',
      is_installed: true,
      canRunOffline: true,
      isVisualNovel: true,
      folder_name: localDir,
      install: {
        platform: 'Windows',
        executable: join(localDir, 'game.exe'),
        install_path: localDir,
        is_dlc: false
      }
    })
    const firstPush = await pushLocalGameToShorekeeper({
      appName: 'local-savetest',
      removeLocalAfterUpload: false
    })
    expect(firstPush.status).toBe('done')

    await writeFile(join(localDir, 'user.dat'), 'SAVE-BBBB')
    const futureTime = new Date(Date.now() + 5000)
    await utimes(join(localDir, 'user.dat'), futureTime, futureTime)
    const secondPush = await pushLocalGameToShorekeeper({
      appName: 'local-savetest',
      removeLocalAfterUpload: false
    })
    expect(secondPush.status).toBe('done')
    expect(secondPush.uploadedFiles).toBe(1)
    expect(
      await readFile(join(serverLibraryDir, 'SaveTestVN', 'user.dat'), 'utf8')
    ).toBe('SAVE-BBBB')
  })

  it('returns an error naming the folder when push walk depth exceeds 8', async () => {
    const deepRoot = join(tmpRoot, 'local-deep', 'DeepVN')
    const deepLeaf = join(
      deepRoot,
      'd1',
      'd2',
      'd3',
      'd4',
      'd5',
      'd6',
      'd7',
      'd8',
      'd9'
    )
    await mkdir(deepLeaf, { recursive: true })
    await writeFile(join(deepRoot, 'game.exe'), 'EXE')
    await writeFile(join(deepLeaf, 'too-deep.bin'), 'DEEP')
    mockGames.push({
      runner: 'sideload',
      app_name: 'local-deep',
      title: 'DeepVN',
      art_cover: '',
      art_square: '',
      is_installed: true,
      canRunOffline: true,
      isVisualNovel: true,
      folder_name: deepRoot,
      install: {
        platform: 'Windows',
        executable: join(deepRoot, 'game.exe'),
        install_path: deepRoot,
        is_dlc: false
      }
    })
    const deepPush = await pushLocalGameToShorekeeper({
      appName: 'local-deep',
      removeLocalAfterUpload: false
    })
    expect(deepPush.status).toBe('error')
    expect(deepPush.error).toContain('d9')
  })

  async function makeManualInstall() {
    mockSmbPath = serverLibraryDir
    const localDir = join(tmpRoot, 'manual', 'Weekend')
    const exe = join(localDir, 'game.exe')
    await mkdir(localDir, { recursive: true })
    await writeFile(exe, 'local game')
    mockGames.push({
      runner: 'sideload',
      app_name: 'manual-weekend',
      title: 'Weekend',
      art_cover: '',
      art_square: '',
      is_installed: true,
      canRunOffline: true,
      folder_name: localDir,
      install: {
        platform: 'Windows',
        executable: exe,
        install_path: localDir,
        is_dlc: false
      }
    })
    return localDir
  }

  it('does not create a duplicate NAS card when an upload event beats the finalize reply', async () => {
    await makeManualInstall()
    const upload = transfers.uploadFile
    const spy = jest
      .spyOn(transfers, 'uploadFile')
      .mockImplementationOnce(async (options) => {
        const result = await upload(options)
        await refreshLiveCatalog(AbortSignal.timeout(5000))
        return result
      })
    try {
      const result = await guardedPushLocalGame({
        appName: 'manual-weekend',
        removeLocalAfterUpload: false
      })
      expect(result.status).toBe('done')
      expect(spy).toHaveBeenCalled()
      expect(
        mockGames
          .filter((game) => game.shorekeeper?.id === result.game?.id)
          .map((game) => game.app_name)
      ).toEqual(['manual-weekend'])
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps both different copies if size and timestamps match at offload', async () => {
    const local = await makeManualInstall()
    const remote = join(serverLibraryDir, 'Weekend')
    await mkdir(remote)
    await writeFile(join(remote, 'game.exe'), 'other game')
    for (const dir of [remote, local])
      await utimes(join(dir, 'game.exe'), 1700000000, 1700000000)
    const result = await guardedPushLocalGame({
      appName: 'manual-weekend',
      removeLocalAfterUpload: true
    })
    expect(result.status).toBe('error')
    expect(result.error).toMatch(/content/i)
    expect(await readFile(join(local, 'game.exe'), 'utf8')).toBe('local game')
    expect(await readFile(join(remote, 'game.exe'), 'utf8')).toBe('other game')
  })

  it('stops when a local file changes during save sync after offload verification', async () => {
    const local = await makeManualInstall()
    const spy = jest
      .spyOn(saves, 'syncShorekeeperSaves')
      .mockImplementationOnce(async () => {
        await writeFile(join(local, 'game.exe'), 'later game')
        return { status: 'up-to-date' as const }
      })
    try {
      const result = await guardedPushLocalGame({
        appName: 'manual-weekend',
        removeLocalAfterUpload: true
      })
      expect(spy).toHaveBeenCalled()
      expect(result.status).toBe('error')
      expect(result.error).toMatch(/changed/i)
      expect(await readFile(join(local, 'game.exe'), 'utf8')).toBe('later game')
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps a manual install when a second copy exists under the default cache root', async () => {
    const local = await makeManualInstall()
    await guardedPushLocalGame({
      appName: 'manual-weekend',
      removeLocalAfterUpload: false
    })
    const alternative = join(mockInstallPath, 'Weekend')
    await mkdir(alternative, { recursive: true })
    await writeFile(join(alternative, 'game.exe'), 'other copy')
    await syncShorekeeperCatalog()
    expect(
      mockGames.find((game) => game.app_name === 'manual-weekend')?.install
        .install_path
    ).toBe(local)
  })

  it('does not undo a completed switch to NAS while an older catalog probe is pending', async () => {
    mockSmbPath = serverLibraryDir
    const local = join(mockInstallPath, 'White Album 2')
    await mkdir(local, { recursive: true })
    const exe = join(local, 'WA2.exe')
    await writeFile(exe, 'cached')
    await syncShorekeeperCatalog()
    const app = mockGames[0].app_name
    const fs =
      jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises')
    const access = fs.access
    let switched = false
    const probe = jest
      .spyOn(fs, 'access')
      .mockImplementation(async (path, mode) => {
        await access(path, mode)
        if (path === exe && !switched) {
          switched = switchShorekeeperGameToNasDirect(app).status === 'done'
        }
      })
    try {
      await syncShorekeeperCatalog()
      expect(switched).toBe(true)
      expect(mockGames[0].shorekeeper?.mode).toBe('nas-direct')
      expect(mockGames[0].install.install_path).toBe(
        join(serverLibraryDir, 'White Album 2')
      )
    } finally {
      probe.mockRestore()
    }
  })

  it('keeps local links that cannot be verified on the NAS', async () => {
    const local = await makeManualInstall()
    const other = join(tmpRoot, 'outside')
    await writeFile(other, 'data')
    await symlink(other, join(local, 'assets'))
    const result = await guardedPushLocalGame({
      appName: 'manual-weekend',
      removeLocalAfterUpload: true
    })
    expect(result.status).toBe('error')
    expect(result.error).toMatch(/link/i)
    expect(await readFile(join(local, 'assets'), 'utf8')).toBe('data')
  })

  it('refuses cleanup on a legacy manifest without verification digests', async () => {
    const local = await makeManualInstall()
    const original = global.fetch
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation((url, init) => {
        return original(
          typeof url === 'string'
            ? url.replace('/manifest?verify=1', '/manifest')
            : url,
          init
        )
      })
    try {
      const result = await guardedPushLocalGame({
        appName: 'manual-weekend',
        removeLocalAfterUpload: true
      })
      expect(result.status).toBe('error')
      expect(result.error).toMatch(/update the server/i)
      expect(existsSync(local)).toBe(true)
    } finally {
      fetchSpy.mockRestore()
    }
  })

  it('keeps an existing manual install across catalog refreshes until it disappears', async () => {
    const localDir = await makeManualInstall()
    await guardedPushLocalGame({
      appName: 'manual-weekend',
      removeLocalAfterUpload: false
    })
    await syncShorekeeperCatalog()
    const kept = mockGames.find((g) => g.app_name === 'manual-weekend')
    expect(kept?.install.install_path).toBe(localDir)
    expect(kept?.shorekeeper?.mode).toBe('cached')
    await rm(localDir, { recursive: true })
    await syncShorekeeperCatalog()
    expect(
      mockGames.find((g) => g.app_name === 'manual-weekend')?.shorekeeper?.mode
    ).toBe('nas-direct')
  })

  it('keeps the verified source during a live catalog refresh midway through offload', async () => {
    const localDir = await makeManualInstall()
    const manifest = client.fetchShorekeeperManifest
    let duringRefresh: GameInfo | undefined
    const spy = jest
      .spyOn(client, 'fetchShorekeeperManifest')
      .mockImplementationOnce(async (...args) => {
        await refreshLiveCatalog(AbortSignal.timeout(5000))
        duringRefresh = mockGames.find((g) => g.app_name === 'manual-weekend')
        return manifest(...args)
      })
    try {
      const result = await guardedPushLocalGame({
        appName: 'manual-weekend',
        removeLocalAfterUpload: true
      })
      expect(spy).toHaveBeenCalled()
      expect(
        await readFile(join(serverLibraryDir, 'Weekend', 'game.exe'), 'utf8')
      ).toBe('local game')
      expect(result).toMatchObject({
        status: 'done',
        removedLocal: true,
        mode: 'nas-direct'
      })
      expect(duringRefresh?.install.install_path).toBe(localDir)
      expect(duringRefresh?.shorekeeper?.mode).toBe('cached')
      expect(existsSync(localDir)).toBe(false)
    } finally {
      spy.mockRestore()
    }
  })

  it.each(['path', 'identity', 'catalog ID'])(
    'refuses to remove a directory after its %s changes during offload',
    async (change) => {
      const localDir = await makeManualInstall()
      const other = join(tmpRoot, 'other')
      await mkdir(other)
      await writeFile(join(other, 'keep.txt'), 'unrelated')
      const manifest = client.fetchShorekeeperManifest
      const spy = jest
        .spyOn(client, 'fetchShorekeeperManifest')
        .mockImplementationOnce(async (...args) => {
          const game = mockGames.find((g) => g.app_name === 'manual-weekend')
          if (!game?.shorekeeper) throw new Error('Upload did not finish')
          if (change === 'identity') {
            await rename(localDir, join(tmpRoot, 'original'))
            await mkdir(localDir)
            await writeFile(join(localDir, 'game.exe'), 'local game')
          } else if (change === 'path') {
            game.install = { ...game.install, install_path: other }
          } else {
            game.shorekeeper = { ...game.shorekeeper, id: 'another-game' }
          }
          return manifest(...args)
        })
      try {
        const result = await guardedPushLocalGame({
          appName: 'manual-weekend',
          removeLocalAfterUpload: true
        })
        expect(result.status).toBe('error')
        expect(result.error).toMatch(/changed/i)
        expect(existsSync(localDir)).toBe(true)
        expect(await readFile(join(other, 'keep.txt'), 'utf8')).toBe(
          'unrelated'
        )
      } finally {
        spy.mockRestore()
      }
    }
  )

  it('uploads a locally modified same-size save file before deleting when offloading a cached game with unknown save location', async () => {
    const localDir = join(tmpRoot, 'local-unknown-save', 'UnknownSaveVN')
    await mkdir(localDir, { recursive: true })
    await writeFile(join(localDir, 'game.exe'), 'GAME-EXE')
    await writeFile(join(localDir, 'mystery.dat'), 'OLD-SAVE')
    mockGames.push({
      runner: 'sideload',
      app_name: 'local-unknown-save',
      title: 'UnknownSaveVN',
      art_cover: '',
      art_square: '',
      is_installed: true,
      canRunOffline: true,
      isVisualNovel: true,
      folder_name: localDir,
      install: {
        platform: 'Windows',
        executable: join(localDir, 'game.exe'),
        install_path: localDir,
        is_dlc: false
      }
    })

    const initialPush = await pushLocalGameToShorekeeper({
      appName: 'local-unknown-save',
      removeLocalAfterUpload: false
    })
    expect(initialPush.status).toBe('done')

    // Modify mystery.dat in place with the exact same byte length (8 bytes) and newer mtime
    await writeFile(join(localDir, 'mystery.dat'), 'NEW-SAVE')
    const olderTime = new Date(Date.now() - 5000)
    await utimes(
      join(serverLibraryDir, 'UnknownSaveVN', 'mystery.dat'),
      olderTime,
      olderTime
    )

    const { offloadGame } = await import('../offload')
    const offloadRes = await offloadGame('local-unknown-save')
    expect(offloadRes.status).toBe('done')
    expect(existsSync(localDir)).toBe(false)
    expect(
      await readFile(
        join(serverLibraryDir, 'UnknownSaveVN', 'mystery.dat'),
        'utf8'
      )
    ).toBe('NEW-SAVE')
  })
})

describe('Shorekeeper archive executable resolution', () => {
  beforeEach(async () => {
    mockInstallPath = await mkdtemp(join(tmpdir(), 'heroic-sk-executable-'))
    mockServerUrl = 'http://shorekeeper.test:8787'
  })

  afterEach(async () => {
    jest.restoreAllMocks()
    await rm(mockInstallPath, { recursive: true, force: true })
  })

  it('refuses a new push name clash before uploading but permits a remote subset for resumption', async () => {
    const localDir = join(mockInstallPath, 'Game')
    await mkdir(localDir)
    await writeFile(join(localDir, 'game.exe'), 'LOCAL')
    mockGames = [
      {
        app_name: 'clash',
        title: 'One Night After',
        install: { install_path: localDir }
      } as GameInfo
    ]
    const json = jest.spyOn(client, 'shorekeeperJson').mockResolvedValue({
      files: [{ relativePath: 'other.exe', size: 10 }]
    })
    const upload = jest
      .spyOn(transfers, 'uploadFile')
      .mockRejectedValue(new Error('upload reached'))
    const result = await pushLocalGameToShorekeeper({ appName: 'clash' })
    expect(result.status).toBe('error')
    expect(result.error).toContain('Game')
    expect(upload).not.toHaveBeenCalled()
    json.mockResolvedValue({ files: [] })
    await pushLocalGameToShorekeeper({ appName: 'clash' })
    expect(upload).toHaveBeenCalled()
  })

  it('finds sanitized archive installs during catalog resolution', async () => {
    const folder = join(mockInstallPath, 'Existing Archive')
    await mkdir(folder)
    const { resolveShorekeeperGamePaths } = await import('../sync')
    const result = await resolveShorekeeperGamePaths(
      {
        id: 'archive',
        title: 'Existing: Archive',
        isArchive: true,
        relativePath: 'archive.zip'
      } as Parameters<typeof resolveShorekeeperGamePaths>[0],
      { localCacheDir: mockInstallPath, smbMountPath: '' }
    )
    expect(result.folderPath).toBe(folder)
    expect(result.mode).toBe('cached')
  })

  it.each([undefined, 'missing.exe', 'preferred.sh'])(
    'resolves archive executables while preserving an existing path (%s)',
    async (executableRelPath) => {
      const game = {
        app_name: 'moonlit',
        title: 'Moonlit Archive',
        install: {},
        shorekeeper: {
          id: 'moonlit',
          isArchive: true,
          relativePath: 'Moonlit Archive.zip'
        }
      } as GameInfo
      mockGames = [game]
      jest.spyOn(client, 'fetchShorekeeperManifest').mockResolvedValue({
        isArchive: true,
        files: [{ relativePath: 'Moonlit Archive.zip', size: 7 }]
      } as Awaited<ReturnType<typeof client.fetchShorekeeperManifest>>)
      jest
        .spyOn(transfers, 'downloadFile')
        .mockImplementation(async ({ path: destPath }) => {
          await writeFile(destPath, 'archive')
        })
      expect(game.shorekeeper?.isArchive).toBe(true)
      game.shorekeeper!.executableRelPath = executableRelPath
      jest.mocked(listLocalLibraryArchive).mockResolvedValue([])
      const folderPath = join(mockInstallPath, game.title)
      jest
        .mocked(extractLocalLibraryArchive)
        .mockImplementationOnce(async () => {
          await mkdir(join(folderPath, 'bin'), { recursive: true })
          for (const name of [
            'Moonlit.exe',
            'unins000.exe',
            'preferred.sh',
            'assets.pak',
            'bin/Other.exe'
          ]) {
            await writeFile(join(folderPath, name), name)
          }
          return { folderPath, title: game.title }
        })

      const result = await installShorekeeperGameLocally(game.app_name)
      expect(result.status).toBe('done')
      const installed = mockGames.find(
        (entry) => entry.app_name === game.app_name
      )!
      const expected =
        executableRelPath === 'preferred.sh' ? 'preferred.sh' : 'Moonlit.exe'
      expect(installed.install.executable).toBe(join(folderPath, expected))
      expect(installed.shorekeeper?.executableRelPath).toBe(expected)
    }
  )

  it('refuses archive extraction when sanitized destination folder is non-empty and never deletes it', async () => {
    const existingDir = join(mockInstallPath, 'Existing Archive')
    await mkdir(existingDir, { recursive: true })
    await writeFile(join(existingDir, 'precious.sav'), 'DO-NOT-DELETE')

    const game = {
      app_name: 'existing-arch',
      title: 'Existing: Archive',
      install: {},
      shorekeeper: {
        id: 'existing-arch',
        isArchive: true,
        relativePath: 'Existing Archive.zip'
      }
    } as GameInfo
    mockGames = [game]
    jest.spyOn(client, 'fetchShorekeeperManifest').mockResolvedValue({
      isArchive: true,
      files: [{ relativePath: 'Existing Archive.zip', size: 7, mtimeMs: 1000 }]
    } as Awaited<ReturnType<typeof client.fetchShorekeeperManifest>>)
    jest
      .spyOn(transfers, 'downloadFile')
      .mockImplementation(async ({ path: destPath }) => {
        await writeFile(destPath, 'archive')
      })
    jest.mocked(listLocalLibraryArchive).mockResolvedValue([])

    const result = await installShorekeeperGameLocally(game.app_name)
    expect(result.status).toBe('error')
    expect(result.error).toContain(existingDir)
    expect(existsSync(join(existingDir, 'precious.sav'))).toBe(true)
    expect(extractLocalLibraryArchive).not.toHaveBeenCalled()
  })
})

describe('Shorekeeper transfer cancellation', () => {
  let server: http.Server
  let hit: () => void
  let hitPromise: Promise<void>

  beforeEach(async () => {
    mockInstallPath = await mkdtemp(join(tmpdir(), 'heroic-sk-cancel-'))
    hitPromise = new Promise<void>((resolveHit) => {
      hit = resolveHit
    })
    // Sends part of a download or swallows an upload, then stalls forever.
    server = http.createServer((req, res) => {
      if (req.method === 'GET' && req.url?.includes('upload-manifest')) {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ files: [] }))
      } else if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Length': 100 })
        res.write('partial', () => hit())
      } else {
        req.once('data', () => hit())
        req.resume()
      }
    })
    await new Promise<void>((resolveListen) =>
      server.listen(0, '127.0.0.1', resolveListen)
    )
    const address = server.address() as { port: number }
    mockServerUrl = `http://127.0.0.1:${address.port}`
  })

  afterEach(async () => {
    jest.restoreAllMocks()
    server.closeAllConnections()
    await new Promise((resolveClose) => server.close(resolveClose))
    await rm(mockInstallPath, { recursive: true, force: true })
  })

  it('returns false when there is nothing to cancel', () => {
    expect(cancelTransfer('nothing')).toBe(false)
  })

  it('cancels installLocal mid-download without leaving files or touching the library', async () => {
    const game = {
      app_name: 'cancel-game',
      title: 'Cancel Game',
      install: {},
      shorekeeper: {
        id: 'cancel-game',
        isArchive: false,
        relativePath: 'Cancel Game'
      }
    } as GameInfo
    mockGames = [game]
    const before = JSON.stringify(mockGames)
    jest.spyOn(client, 'fetchShorekeeperManifest').mockResolvedValue({
      isArchive: false,
      files: [
        { relativePath: 'a.bin', size: 100 },
        { relativePath: 'sub/b.bin', size: 100 }
      ]
    } as Awaited<ReturnType<typeof client.fetchShorekeeperManifest>>)

    const running = installShorekeeperGameLocally('cancel-game')
    await hitPromise
    await expect(installShorekeeperGameLocally('cancel-game')).resolves.toEqual(
      {
        status: 'error',
        error: 'A transfer is already running for this game'
      }
    )
    expect(cancelTransfer('cancel-game')).toBe(true)
    await expect(running).resolves.toEqual({ status: 'cancelled' })

    expect(await readdir(mockInstallPath)).toEqual([])
    expect(JSON.stringify(mockGames)).toBe(before)
    expect(cancelTransfer('cancel-game')).toBe(false)
  })

  it('cancels pushLocalGame without deleting local files', async () => {
    const localDir = join(mockInstallPath, 'LocalVN')
    await mkdir(localDir, { recursive: true })
    await writeFile(join(localDir, 'game.exe'), 'EXE')
    await writeFile(join(localDir, 'data.bin'), 'DATA')
    mockGames = [
      {
        app_name: 'local-cancel',
        title: 'LocalVN',
        is_installed: true,
        folder_name: localDir,
        install: {
          install_path: localDir,
          executable: join(localDir, 'game.exe')
        }
      } as GameInfo
    ]

    const running = pushLocalGameToShorekeeper({
      appName: 'local-cancel',
      removeLocalAfterUpload: true
    })
    await hitPromise
    expect(cancelTransfer('local-cancel')).toBe(true)
    await expect(running).resolves.toEqual({ status: 'cancelled' })

    expect(existsSync(join(localDir, 'game.exe'))).toBe(true)
    expect(existsSync(join(localDir, 'data.bin'))).toBe(true)
    expect(mockGames[0].install.install_path).toBe(localDir)
  })
})

describe('Shorekeeper post-session save folder discovery', () => {
  it('discovers a newly modified <Developer>/<Game> save folder while ignoring cache/system folders', async () => {
    const tmpRoot = await mkdtemp(join(tmpdir(), 'sk-save-disc-'))
    try {
      const profileRoaming = join(tmpRoot, 'AppData', 'Roaming')
      const noiseDir = join(profileRoaming, 'Microsoft', 'Crypto')
      const vnSaveDir = join(profileRoaming, 'ゆずソフト', 'サノバウィッチ')
      await mkdir(noiseDir, { recursive: true })
      await mkdir(vnSaveDir, { recursive: true })

      const sessionStartedAt = Date.now()
      await writeFile(join(noiseDir, 'noise.bin'), 'IGNORED')
      await writeFile(join(vnSaveDir, 'save01.dat'), 'CHAPTER-2')

      const found = await discoverModifiedSaveFolder(
        'sanoba-app',
        sessionStartedAt,
        [profileRoaming]
      )
      expect(found).toBe(vnSaveDir)
    } finally {
      await rm(tmpRoot, { recursive: true, force: true })
    }
  })
})
