import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GameInfo, Runner } from 'common/types'
import type { GameFilesProgress } from 'common/types/gameFiles'
import type { ActiveReadingSessionState } from 'common/types/readingLog'
import type { ShorekeeperCatalogItem } from 'common/types/shorekeeper'

let mockUserDataPath = ''
let mockSmbMountPath = ''
let mockSkEnabled = true
let mockSkUrl = 'http://shorekeeper.local:8787'
let mockHasToken = true
let mockActiveSession: ActiveReadingSessionState | null = null
const mockGamesByRunner = new Map<string, GameInfo>()
const mockShowItemInFolder = jest.fn<void, [string]>()
const mockSendFrontendMessage = jest.fn<boolean, unknown[]>()
const mockShorekeeperFetch = jest.fn<
  Promise<Response>,
  [string, RequestInit?]
>()

jest.mock('backend/constants/paths', () => ({
  get userDataPath() {
    return mockUserDataPath
  }
}))

jest.mock('backend/constants/environment', () => ({
  isWindows: false
}))

jest.mock('backend/ipc', () => ({
  sendFrontendMessage: (...args: unknown[]) => mockSendFrontendMessage(...args)
}))

jest.mock('backend/logger', () => ({
  LogPrefix: { Backend: 'Backend' },
  logInfo: jest.fn(),
  logWarning: jest.fn(),
  logError: jest.fn()
}))

jest.mock('backend/reading_log/sessionTracker', () => ({
  getActiveSessionState: () => mockActiveSession
}))

jest.mock('backend/shorekeeper/client', () => ({
  getShorekeeperConfig: () => ({
    enabled: mockSkEnabled,
    url: mockSkUrl,
    smbMountPath: mockSmbMountPath,
    localCacheDir: '',
    saveBackupDir: '',
    autoSyncSaves: false,
    syncScreenshots: false,
    deviceName: 'test-host'
  }),
  hasStoredShorekeeperToken: () => mockHasToken,
  shorekeeperFetch: (endpoint: string, init?: RequestInit) =>
    mockShorekeeperFetch(endpoint, init)
}))

jest.mock('backend/utils', () => ({
  showItemInFolder: (item: string) => mockShowItemInFolder(item)
}))

function makeMockManager(runner: Runner) {
  return {
    getGame: (appName: string) => ({
      getGameInfo: () => mockGamesByRunner.get(`${runner}:${appName}`)
    }),
    getGameInfo: (appName: string) =>
      mockGamesByRunner.get(`${runner}:${appName}`)
  }
}

jest.mock('backend/storeManagers', () => ({
  libraryManagerMap: {
    sideload: makeMockManager('sideload'),
    gog: makeMockManager('gog'),
    legendary: makeMockManager('legendary'),
    nile: makeMockManager('nile'),
    zoom: makeMockManager('zoom'),
    itchio: makeMockManager('itchio'),
    steam: makeMockManager('steam'),
    'humble-bundle': makeMockManager('humble-bundle')
  }
}))

import { backendEvents } from 'backend/backend_events'
import {
  NasGameFilesProvider,
  applyNasGameFilesOpToLocal,
  createGameFilesFolder,
  getGameFilesHistory,
  getGameFilesSources,
  listGameFiles,
  moveGameFile,
  openGameFileInFileManager,
  renameGameFile,
  undoGameFilesOp
} from '../index'
import { resetRunningGamesForTest } from '../runningGuard'

function sha256Hex(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex')
}

function makeJsonResponse(body: unknown, status = 200): Response {
  const text = JSON.stringify(body)
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(text),
    json: () => Promise.resolve(JSON.parse(text) as unknown),
    arrayBuffer: () => Promise.resolve(Buffer.from(text)),
    body: null
  } as unknown as Response
}

function makeBinaryResponse(buf: Buffer, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: () => Promise.resolve(buf.toString('utf8')),
    arrayBuffer: () =>
      Promise.resolve(
        buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
      ),
    body: null
  } as unknown as Response
}

async function readInitBody(
  body: BodyInit | null | undefined
): Promise<Buffer> {
  if (!body) return Buffer.alloc(0)
  if (typeof body === 'string') return Buffer.from(body, 'utf8')
  if (Buffer.isBuffer(body)) return body
  if (body instanceof Uint8Array) return Buffer.from(body)
  // Web ReadableStream from Readable.toWeb
  const reader = (body as ReadableStream<Uint8Array>).getReader()
  const chunks: Buffer[] = []
  let done = false
  while (!done) {
    const res = await reader.read()
    done = res.done
    if (res.value) {
      chunks.push(Buffer.from(res.value))
    }
  }
  return Buffer.concat(chunks)
}

function makeGameInfo(overrides: Partial<GameInfo> = {}): GameInfo {
  return {
    app_name: 'vn-app',
    runner: 'sideload',
    title: 'Sample VN',
    is_installed: true,
    install: {
      install_path: '',
      platform: 'Windows'
    },
    art_cover: '',
    art_square: '',
    ...overrides
  } as GameInfo
}

describe('GameFiles NAS provider, sources, dispatch, and applyToLocal', () => {
  let rootTmp: string
  let localGameDir: string
  let sourceDir: string
  let smbMountDir: string
  let applyTempRoot: string

  beforeEach(async () => {
    rootTmp = await mkdtemp(join(tmpdir(), 'heroic-nas-gf-'))
    mockUserDataPath = join(rootTmp, 'userData')
    localGameDir = join(rootTmp, 'local-game')
    sourceDir = join(rootTmp, 'drop-sources')
    smbMountDir = join(rootTmp, 'smb-mount')
    applyTempRoot = join(rootTmp, 'apply-temp')

    await mkdir(mockUserDataPath, { recursive: true })
    await mkdir(localGameDir, { recursive: true })
    await mkdir(sourceDir, { recursive: true })
    await mkdir(smbMountDir, { recursive: true })
    await mkdir(applyTempRoot, { recursive: true })

    mockSmbMountPath = ''
    mockSkEnabled = true
    mockSkUrl = 'http://shorekeeper.local:8787'
    mockHasToken = true
    mockActiveSession = null
    mockGamesByRunner.clear()
    mockShowItemInFolder.mockReset()
    mockSendFrontendMessage.mockReset()
    mockShorekeeperFetch.mockReset()
    resetRunningGamesForTest()
  })

  afterEach(async () => {
    resetRunningGamesForTest()
    await rm(rootTmp, { recursive: true, force: true })
  })

  describe('getGameFilesSources()', () => {
    function mockCatalog(items: Partial<ShorekeeperCatalogItem>[]) {
      mockShorekeeperFetch.mockImplementation((endpoint) => {
        if (endpoint === '/api/catalog') {
          return Promise.resolve(
            makeJsonResponse({
              hostName: 'nas',
              smbShareHint: '',
              items,
              metadataUpdatedAt: null
            })
          )
        }
        return Promise.resolve(makeJsonResponse({ error: 'Not found' }, 404))
      })
    }

    it('marks local unavailable with NAS reason for nas-direct mode and NAS available when catalog entry is folder', async () => {
      mockGamesByRunner.set(
        'sideload:vn-direct',
        makeGameInfo({
          app_name: 'vn-direct',
          is_installed: true,
          install: {
            install_path: join(smbMountDir, 'MyVN'),
            platform: 'Windows'
          },
          shorekeeper: {
            id: 'sk-myvn-1',
            relativePath: 'MyVN',
            isArchive: false,
            sizeBytes: 100,
            mode: 'nas-direct',
            lastSyncedAt: '2026-01-01T00:00:00.000Z'
          }
        })
      )
      mockCatalog([{ id: 'sk-myvn-1', relativePath: 'MyVN', isArchive: false }])

      const res = await getGameFilesSources('vn-direct', 'sideload')
      expect(res.local).toEqual({
        available: false,
        reason: 'Runs from the NAS — use the NAS copy'
      })
      expect(res.nas).toEqual({
        available: true,
        rootLabel: 'MyVN'
      })
    })

    it('marks local unavailable with NAS reason when install_path is inside smbMountPath', async () => {
      const mountedGameDir = join(smbMountDir, 'MountedVN')
      await mkdir(mountedGameDir, { recursive: true })
      mockSmbMountPath = smbMountDir

      mockGamesByRunner.set(
        'sideload:vn-mounted',
        makeGameInfo({
          app_name: 'vn-mounted',
          is_installed: true,
          install: { install_path: mountedGameDir, platform: 'Windows' }
        })
      )

      const res = await getGameFilesSources('vn-mounted', 'sideload')
      expect(res.local).toEqual({
        available: false,
        reason: 'Runs from the NAS — use the NAS copy'
      })
      expect(res.nas).toEqual({
        available: false,
        reason: 'Not on Shorekeeper'
      })
    })

    it('returns "Stored as an archive on the NAS" when catalog entry is an archive', async () => {
      mockGamesByRunner.set(
        'sideload:vn-arch',
        makeGameInfo({
          app_name: 'vn-arch',
          is_installed: true,
          install: { install_path: localGameDir, platform: 'Windows' },
          shorekeeper: {
            id: 'sk-arch-1',
            relativePath: 'Arch.zip',
            isArchive: true,
            sizeBytes: 500,
            mode: 'cached',
            lastSyncedAt: '2026-01-01T00:00:00.000Z'
          }
        })
      )
      mockCatalog([
        { id: 'sk-arch-1', relativePath: 'Arch.zip', isArchive: true }
      ])

      const res = await getGameFilesSources('vn-arch', 'sideload')
      expect(res.local).toEqual({ available: true, rootLabel: localGameDir })
      expect(res.nas).toEqual({
        available: false,
        reason: 'Stored as an archive on the NAS'
      })
    })

    it('returns "Shorekeeper offline" when Shorekeeper is unconfigured or unreachable', async () => {
      mockGamesByRunner.set(
        'sideload:vn-off',
        makeGameInfo({
          app_name: 'vn-off',
          is_installed: false,
          install: { install_path: '', platform: 'Windows' },
          shorekeeper: {
            id: 'sk-off-1',
            relativePath: 'OffVN',
            isArchive: false,
            sizeBytes: 500,
            mode: 'remote',
            lastSyncedAt: '2026-01-01T00:00:00.000Z'
          }
        })
      )

      // Unreachable network failure
      mockShorekeeperFetch.mockRejectedValueOnce(new Error('ECONNREFUSED'))
      const resOffline = await getGameFilesSources('vn-off', 'sideload')
      expect(resOffline.local.available).toBe(false)
      expect(resOffline.nas).toEqual({
        available: false,
        reason: 'Shorekeeper offline'
      })

      // Unconfigured (disabled / no token)
      mockSkEnabled = false
      const resDisabled = await getGameFilesSources('vn-off', 'sideload')
      expect(resDisabled.nas).toEqual({
        available: false,
        reason: 'Shorekeeper offline'
      })
    })

    it('returns "Not on Shorekeeper" when game has no shorekeeper.id or is absent from catalog', async () => {
      mockGamesByRunner.set(
        'sideload:vn-local-only',
        makeGameInfo({
          app_name: 'vn-local-only',
          is_installed: true,
          install: { install_path: localGameDir, platform: 'Windows' }
        })
      )
      const res1 = await getGameFilesSources('vn-local-only', 'sideload')
      expect(res1.nas).toEqual({
        available: false,
        reason: 'Not on Shorekeeper'
      })

      mockGamesByRunner.set(
        'sideload:vn-missing-cat',
        makeGameInfo({
          app_name: 'vn-missing-cat',
          is_installed: true,
          install: { install_path: localGameDir, platform: 'Windows' },
          shorekeeper: {
            id: 'sk-deleted-99',
            relativePath: 'DeletedVN',
            isArchive: false,
            sizeBytes: 100,
            mode: 'cached',
            lastSyncedAt: '2026-01-01T00:00:00.000Z'
          }
        })
      )
      mockCatalog([])
      const res2 = await getGameFilesSources('vn-missing-cat', 'sideload')
      expect(res2.nas).toEqual({
        available: false,
        reason: 'Not on Shorekeeper'
      })
    })
  })

  describe('source dispatch & openInFileManager', () => {
    beforeEach(async () => {
      await writeFile(join(localGameDir, 'local-only.txt'), 'local')
      mockGamesByRunner.set(
        'sideload:vn-both',
        makeGameInfo({
          app_name: 'vn-both',
          is_installed: true,
          install: { install_path: localGameDir, platform: 'Windows' },
          shorekeeper: {
            id: 'sk-both-1',
            relativePath: 'BothVN',
            isArchive: false,
            sizeBytes: 100,
            mode: 'cached',
            lastSyncedAt: '2026-01-01T00:00:00.000Z'
          }
        })
      )
    })

    it('dispatches list, move, rename, createFolder, undo, history between local (default) and nas', async () => {
      const nasCalls: Array<{ endpoint: string; method: string }> = []
      mockShorekeeperFetch.mockImplementation((endpoint, init) => {
        nasCalls.push({ endpoint, method: init?.method || 'GET' })
        if (endpoint.endsWith('/files')) {
          return Promise.resolve(
            makeJsonResponse({
              relDir: '',
              entries: [
                {
                  name: 'nas-only.txt',
                  relPath: 'nas-only.txt',
                  isDir: false,
                  size: 3,
                  mtimeMs: 1000
                }
              ],
              truncated: false
            })
          )
        }
        if (endpoint.endsWith('/files/history')) {
          return Promise.resolve(makeJsonResponse({ ops: [] }))
        }
        return Promise.resolve(
          makeJsonResponse({
            id: 'op-nas-1',
            kind: 'create-folder',
            at: '2026-01-01T00:00:00.000Z',
            summary: 'ok',
            undoable: true,
            undone: false
          })
        )
      })

      // Default (local) lists localGameDir without hitting shorekeeperFetch
      const localList = await listGameFiles('vn-both', 'sideload', '')
      expect(localList.ok).toBe(true)
      if (localList.ok) {
        expect(localList.entries.map((e) => e.name)).toEqual(['local-only.txt'])
      }
      expect(nasCalls).toHaveLength(0)

      // source: 'nas' dispatches all operations to Shorekeeper endpoints
      const nasList = await listGameFiles('vn-both', 'sideload', '', 'nas')
      expect(nasList.ok).toBe(true)
      if (nasList.ok) {
        expect(nasList.entries.map((e) => e.name)).toEqual(['nas-only.txt'])
      }

      expect(
        (await createGameFilesFolder('vn-both', 'sideload', '', 'sub', 'nas'))
          .ok
      ).toBe(true)
      expect(
        (await renameGameFile('vn-both', 'sideload', 'a.txt', 'b.txt', 'nas'))
          .ok
      ).toBe(true)
      expect(
        (await moveGameFile('vn-both', 'sideload', 'b.txt', 'sub', 'nas')).ok
      ).toBe(true)
      expect(
        (await undoGameFilesOp('vn-both', 'sideload', 'op-nas-1', 'nas')).ok
      ).toBe(true)
      expect((await getGameFilesHistory('vn-both', 'sideload', 'nas')).ok).toBe(
        true
      )

      expect(nasCalls).toEqual([
        { endpoint: '/api/games/sk-both-1/files', method: 'GET' },
        { endpoint: '/api/games/sk-both-1/files/mkdir', method: 'POST' },
        { endpoint: '/api/games/sk-both-1/files/rename', method: 'POST' },
        { endpoint: '/api/games/sk-both-1/files/move', method: 'POST' },
        { endpoint: '/api/games/sk-both-1/files/undo', method: 'POST' },
        { endpoint: '/api/games/sk-both-1/files/history', method: 'GET' }
      ])
    })

    it('openInFileManager for nas opens SMB path when present and returns friendly error when unavailable', async () => {
      // No smbMountPath configured
      const noMount = await openGameFileInFileManager(
        'vn-both',
        'sideload',
        'patch.xp3',
        'nas'
      )
      expect(noMount).toEqual({
        ok: false,
        error: 'Open the NAS share to browse it'
      })
      expect(mockShowItemInFolder).not.toHaveBeenCalled()

      // Configured smbMountPath with existing file
      mockSmbMountPath = smbMountDir
      const smbGameFile = join(smbMountDir, 'BothVN', 'patch.xp3')
      await mkdir(join(smbMountDir, 'BothVN'), { recursive: true })
      await writeFile(smbGameFile, 'data')

      const okRes = await openGameFileInFileManager(
        'vn-both',
        'sideload',
        'patch.xp3',
        'nas'
      )
      expect(okRes).toEqual({ ok: true })
      expect(mockShowItemInFolder).toHaveBeenCalledWith(smbGameFile)
    })

    it('enforces running-game guard on NAS mutations', async () => {
      backendEvents.emit('gameStatusUpdate', {
        appName: 'vn-both',
        runner: 'sideload',
        status: 'playing'
      })

      const res = await createGameFilesFolder(
        'vn-both',
        'sideload',
        '',
        'sub',
        'nas'
      )
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.error).toMatch(/while the game is running/i)
      }
      expect(mockShorekeeperFetch).not.toHaveBeenCalled()
    })
  })

  describe('NasGameFilesProvider.copyIn()', () => {
    it('uploads staged files, commits with exact SHA-256 hashes and dirs, and emits nas progress events', async () => {
      const patchDir = join(sourceDir, 'patch')
      await mkdir(join(patchDir, 'sub'), { recursive: true })
      await mkdir(join(patchDir, 'empty'), { recursive: true })
      const file1Bytes = Buffer.from([0x01, 0x02, 0x03, 0xff, 0xee])
      const file2Bytes = Buffer.from('translated script line 1\n', 'utf8')
      await writeFile(join(patchDir, 'a.bin'), file1Bytes)
      await writeFile(join(patchDir, 'sub', 'b.txt'), file2Bytes)

      const stagedUploads = new Map<string, Buffer>()
      let commitBody: {
        opId: string
        destRelDir: string
        files: Array<{ relPath: string; size: number; sha256: string }>
        dirs: string[]
      } | null = null

      const progressEvents: GameFilesProgress[] = []

      const provider = new NasGameFilesProvider({
        appName: 'vn-both',
        runner: 'sideload',
        gameId: 'sk-both-1',
        relativePath: 'BothVN',
        emitProgress: (p) => progressEvents.push(p),
        fetchFn: async (endpoint, init) => {
          const url = new URL(endpoint, 'http://localhost')
          if (
            url.pathname === '/api/games/sk-both-1/files/staging' &&
            init?.method === 'PUT'
          ) {
            const rel = url.searchParams.get('path')!
            const buf = await readInitBody(init.body)
            stagedUploads.set(rel, buf)
            return makeJsonResponse({
              ok: true,
              opId: url.searchParams.get('op'),
              relPath: rel,
              size: buf.length,
              sha256: sha256Hex(buf)
            })
          }
          if (
            url.pathname === '/api/games/sk-both-1/files/commit' &&
            init?.method === 'POST'
          ) {
            const rawText = typeof init.body === 'string' ? init.body : ''
            commitBody = JSON.parse(rawText) as NonNullable<typeof commitBody>
            return makeJsonResponse({
              id: commitBody.opId,
              kind: 'copy-in',
              at: '2026-01-01T00:00:00.000Z',
              summary: 'Copy "patch" into "mods" (2 new)',
              undoable: true,
              undone: false
            })
          }
          return makeJsonResponse({ error: 'Unexpected request' }, 500)
        }
      })

      const res = await provider.copyIn([patchDir], 'mods')
      expect(res.ok).toBe(true)
      if (!res.ok) return

      expect(stagedUploads.get('patch/a.bin')).toEqual(file1Bytes)
      expect(stagedUploads.get('patch/sub/b.txt')).toEqual(file2Bytes)

      expect(commitBody).not.toBeNull()
      expect(commitBody!.destRelDir).toBe('mods')
      expect(commitBody!.dirs).toEqual(['patch', 'patch/empty', 'patch/sub'])
      expect(commitBody!.files).toEqual([
        {
          relPath: 'patch/a.bin',
          size: file1Bytes.length,
          sha256: sha256Hex(file1Bytes)
        },
        {
          relPath: 'patch/sub/b.txt',
          size: file2Bytes.length,
          sha256: sha256Hex(file2Bytes)
        }
      ])

      // Progress events emitted with source: 'nas', done/total in files
      expect(progressEvents.length).toBeGreaterThanOrEqual(3)
      expect(progressEvents.every((p) => p.source === 'nas')).toBe(true)
      expect(progressEvents[0]).toMatchObject({
        appName: 'vn-both',
        source: 'nas',
        opId: res.op.id,
        done: 0,
        total: 2
      })
      expect(progressEvents[progressEvents.length - 1]).toMatchObject({
        appName: 'vn-both',
        source: 'nas',
        opId: res.op.id,
        done: 2,
        total: 2
      })
    })

    it('rejects symlink sources and copying a mounted SMB folder into itself', async () => {
      const target = join(sourceDir, 'real.txt')
      const link = join(sourceDir, 'link.txt')
      await writeFile(target, 'x')
      await symlink(target, link)

      const smbGameDir = join(smbMountDir, 'BothVN')
      await mkdir(join(smbGameDir, 'sub'), { recursive: true })

      const provider = new NasGameFilesProvider({
        appName: 'vn-both',
        runner: 'sideload',
        gameId: 'sk-both-1',
        relativePath: 'BothVN',
        smbMountPath: smbMountDir,
        fetchFn: mockShorekeeperFetch
      })

      const symRes = await provider.copyIn([link], '')
      expect(symRes.ok).toBe(false)
      if (!symRes.ok) {
        expect(symRes.error).toMatch(/symlink/i)
      }

      const selfRes = await provider.copyIn([smbGameDir], 'sub')
      expect(selfRes.ok).toBe(false)
      if (!selfRes.ok) {
        expect(selfRes.error).toMatch(/into itself/i)
      }

      expect(mockShorekeeperFetch).not.toHaveBeenCalled()
    })
  })

  describe('applyNasGameFilesOpToLocal()', () => {
    beforeEach(async () => {
      await writeFile(join(localGameDir, 'patch.xp3'), 'local-original')
      mockGamesByRunner.set(
        'sideload:vn-apply',
        makeGameInfo({
          app_name: 'vn-apply',
          is_installed: true,
          install: { install_path: localGameDir, platform: 'Windows' },
          shorekeeper: {
            id: 'sk-apply-1',
            relativePath: 'ApplyVN',
            isArchive: false,
            sizeBytes: 100,
            mode: 'cached',
            lastSyncedAt: '2026-01-01T00:00:00.000Z'
          }
        })
      )
    })

    it('downloads files written by NAS copy-in op, runs local copyIn with backup/undo, and deletes temp dir', async () => {
      const nasFiles = new Map<string, Buffer>([
        ['patch.xp3', Buffer.from('nas-updated-patch')],
        ['extras/notes.txt', Buffer.from('nas-notes')]
      ])

      const fetchFn: typeof mockShorekeeperFetch = jest.fn((endpoint) => {
        const url = new URL(endpoint, 'http://localhost')
        if (url.pathname === '/api/games/sk-apply-1/files/history') {
          return Promise.resolve(
            makeJsonResponse({
              ops: [
                {
                  id: 'nas-op-copy-1',
                  kind: 'copy-in',
                  at: '2026-01-01T00:00:00.000Z',
                  summary: 'Copy 2 items into game root',
                  undoable: true,
                  undone: false,
                  destRelDir: '',
                  writtenFiles: ['patch.xp3', 'extras/notes.txt'],
                  createdDirs: ['extras', 'extras/empty-sub']
                }
              ]
            })
          )
        }
        if (url.pathname === '/api/games/sk-apply-1/files/raw') {
          const rel = url.searchParams.get('path') || ''
          const content = nasFiles.get(rel)
          if (!content) {
            return Promise.resolve(
              makeJsonResponse({ error: 'Not found' }, 404)
            )
          }
          return Promise.resolve(makeBinaryResponse(content))
        }
        return Promise.resolve(makeJsonResponse({ error: 'Unexpected' }, 500))
      })

      const applyRes = await applyNasGameFilesOpToLocal(
        'vn-apply',
        'sideload',
        'nas-op-copy-1',
        {
          nasOverrides: { fetchFn },
          tempRootDir: applyTempRoot
        }
      )

      expect(applyRes.ok).toBe(true)
      if (!applyRes.ok) return
      expect(applyRes.op.kind).toBe('copy-in')
      expect(applyRes.op.undoable).toBe(true)

      // Local files updated with NAS versions
      expect(await readFile(join(localGameDir, 'patch.xp3'), 'utf8')).toBe(
        'nas-updated-patch'
      )
      expect(
        await readFile(join(localGameDir, 'extras', 'notes.txt'), 'utf8')
      ).toBe('nas-notes')
      expect(existsSync(join(localGameDir, 'extras', 'empty-sub'))).toBe(true)

      // Temp directory cleaned up completely
      expect(await readdir(applyTempRoot)).toEqual([])

      // Local op can be undone cleanly, restoring original local patch.xp3!
      const undoRes = await undoGameFilesOp(
        'vn-apply',
        'sideload',
        applyRes.op.id,
        'local'
      )
      expect(undoRes.ok).toBe(true)
      expect(await readFile(join(localGameDir, 'patch.xp3'), 'utf8')).toBe(
        'local-original'
      )
      expect(existsSync(join(localGameDir, 'extras'))).toBe(false)
    })

    it('refuses undone ops and non-copy-in ops without downloading or touching local files', async () => {
      const fetchFn: typeof mockShorekeeperFetch = jest.fn((endpoint) => {
        const url = new URL(endpoint, 'http://localhost')
        if (url.pathname === '/api/games/sk-apply-1/files/history') {
          return Promise.resolve(
            makeJsonResponse({
              ops: [
                {
                  id: 'nas-op-undone',
                  kind: 'copy-in',
                  at: '2026-01-01T00:00:00.000Z',
                  summary: 'Copy patch',
                  undoable: false,
                  undone: true,
                  destRelDir: '',
                  writtenFiles: ['patch.xp3'],
                  createdDirs: []
                },
                {
                  id: 'nas-op-rename',
                  kind: 'rename',
                  at: '2026-01-01T00:00:00.000Z',
                  summary: 'Rename a to b',
                  undoable: true,
                  undone: false
                }
              ]
            })
          )
        }
        return Promise.resolve(
          makeJsonResponse({ error: 'Should not fetch raw' }, 500)
        )
      })

      const undoneRes = await applyNasGameFilesOpToLocal(
        'vn-apply',
        'sideload',
        'nas-op-undone',
        { nasOverrides: { fetchFn }, tempRootDir: applyTempRoot }
      )
      expect(undoneRes.ok).toBe(false)
      if (!undoneRes.ok) {
        expect(undoneRes.error).toMatch(/undone/i)
      }

      const renameRes = await applyNasGameFilesOpToLocal(
        'vn-apply',
        'sideload',
        'nas-op-rename',
        { nasOverrides: { fetchFn }, tempRootDir: applyTempRoot }
      )
      expect(renameRes.ok).toBe(false)
      if (!renameRes.ok) {
        expect(renameRes.error).toMatch(/copy-in/i)
      }

      const missingRes = await applyNasGameFilesOpToLocal(
        'vn-apply',
        'sideload',
        'nas-op-does-not-exist',
        { nasOverrides: { fetchFn }, tempRootDir: applyTempRoot }
      )
      expect(missingRes.ok).toBe(false)

      // No raw downloads happened, local file untouched, no temp dirs left
      expect(fetchFn.mock.calls.some(([ep]) => ep.includes('/files/raw'))).toBe(
        false
      )
      expect(await readFile(join(localGameDir, 'patch.xp3'), 'utf8')).toBe(
        'local-original'
      )
      expect(await readdir(applyTempRoot)).toEqual([])
    })
  })
})
