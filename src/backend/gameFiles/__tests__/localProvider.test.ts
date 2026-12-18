import { existsSync } from 'node:fs'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GameInfo, Runner } from 'common/types'
import type { GameFilesProgress } from 'common/types/gameFiles'
import type { ActiveReadingSessionState } from 'common/types/readingLog'

let mockUserDataPath = ''
let mockSmbMountPath = ''
let mockActiveSession: ActiveReadingSessionState | null = null
const mockGamesByRunner = new Map<string, GameInfo>()
const mockShowItemInFolder = jest.fn<void, [string]>()
const mockSendFrontendMessage = jest.fn<boolean, unknown[]>()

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
    enabled: Boolean(mockSmbMountPath),
    url: '',
    smbMountPath: mockSmbMountPath,
    localCacheDir: '',
    saveBackupDir: '',
    autoSyncSaves: false,
    syncScreenshots: false,
    deviceName: 'test-host'
  })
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
  LocalGameFilesProvider,
  type LocalGameFilesProviderOptions,
  listGameFiles,
  openGameFileInFileManager,
  resolveGameRootFromInfo
} from '../index'
import { MAX_LIST_ENTRIES } from '../localProvider'
import { resetRunningGamesForTest } from '../runningGuard'

function makeGameInfo(
  appName: string,
  runner: Runner,
  install: Partial<GameInfo['install']>
): GameInfo {
  return {
    app_name: appName,
    runner,
    title: `Game ${appName}`,
    art_cover: '',
    art_square: '',
    is_installed: true,
    canRunOffline: true,
    install
  }
}

describe('LocalGameFilesProvider', () => {
  let tmpBase: string
  let gameRoot: string
  let outsideDir: string
  let sourceDir: string
  let backupBaseDir: string

  beforeEach(async () => {
    tmpBase = await mkdtemp(join(tmpdir(), 'heroic-game-files-'))
    gameRoot = join(tmpBase, 'game')
    outsideDir = join(tmpBase, 'outside')
    sourceDir = join(tmpBase, 'sources')
    backupBaseDir = join(tmpBase, 'userData', 'game-files-backups')
    mockUserDataPath = join(tmpBase, 'userData')
    mockSmbMountPath = ''
    mockActiveSession = null
    mockGamesByRunner.clear()
    resetRunningGamesForTest()

    await mkdir(gameRoot, { recursive: true })
    await mkdir(outsideDir, { recursive: true })
    await mkdir(sourceDir, { recursive: true })
    await mkdir(backupBaseDir, { recursive: true })
  })

  afterEach(async () => {
    resetRunningGamesForTest()
    await rm(tmpBase, { recursive: true, force: true })
  })

  function createProvider(
    overrides?: Partial<LocalGameFilesProviderOptions>
  ): LocalGameFilesProvider {
    return new LocalGameFilesProvider({
      appName: 'vn-test',
      runner: 'sideload',
      gameRoot,
      backupBaseDir,
      ...overrides
    })
  }

  describe('path safety', () => {
    it('rejects parent traversal (..), absolute paths, drive letters, and NUL bytes', async () => {
      const provider = createProvider()
      await writeFile(join(gameRoot, 'ok.txt'), 'hello')

      const badPaths = [
        '..',
        '../outside',
        'sub/../../outside',
        '/etc/passwd',
        '\\Windows\\System32',
        'C:\\Windows\\win.ini',
        'C:relative.txt',
        'foo\0bar.txt'
      ]

      for (const bad of badPaths) {
        const listRes = await provider.list(bad)
        expect(listRes.ok).toBe(false)

        const moveRes = await provider.move(bad, '')
        expect(moveRes.ok).toBe(false)

        const renameRes = await provider.rename(bad, 'safe.txt')
        expect(renameRes.ok).toBe(false)
      }

      expect((await provider.createFolder('', '..')).ok).toBe(false)
      expect((await provider.createFolder('', 'a/b')).ok).toBe(false)
      expect((await provider.createFolder('', 'a\\b')).ok).toBe(false)
      expect((await provider.createFolder('', 'C:evil')).ok).toBe(false)
      expect((await provider.createFolder('', 'a\0b')).ok).toBe(false)
      expect((await provider.rename('ok.txt', '../escape.txt')).ok).toBe(false)
    })

    it('rejects symlinks escaping the game root and broken symlinks', async () => {
      const provider = createProvider()
      await writeFile(join(outsideDir, 'secret.txt'), 'top secret')
      await symlink(outsideDir, join(gameRoot, 'escape-dir'))
      await symlink(
        join(outsideDir, 'secret.txt'),
        join(gameRoot, 'escape-file.txt')
      )
      await symlink(
        join(outsideDir, 'does-not-exist'),
        join(gameRoot, 'broken-link')
      )

      const srcFile = join(sourceDir, 'patch.txt')
      await writeFile(srcFile, 'patched')

      const listEscape = await provider.list('escape-dir')
      expect(listEscape.ok).toBe(false)
      if (!listEscape.ok) {
        expect(listEscape.error).toMatch(/symlink|escape/i)
      }

      const copyIntoEscape = await provider.copyIn([srcFile], 'escape-dir')
      expect(copyIntoEscape.ok).toBe(false)
      expect(existsSync(join(outsideDir, 'patch.txt'))).toBe(false)

      const renameEscape = await provider.rename('escape-file.txt', 'renamed')
      expect(renameEscape.ok).toBe(false)

      const moveEscape = await provider.move('escape-file.txt', '')
      expect(moveEscape.ok).toBe(false)

      const brokenList = await provider.list('broken-link')
      expect(brokenList.ok).toBe(false)
    })
  })

  describe('list', () => {
    it('lists direct children only, folders first with natural sort, file sizes, and never follows symlinks', async () => {
      const provider = createProvider()
      await mkdir(join(gameRoot, 'folder10'))
      await mkdir(join(gameRoot, 'folder2'))
      await writeFile(join(gameRoot, 'folder2', 'nested.txt'), 'hidden')
      await writeFile(join(gameRoot, 'file10.xp3'), '0123456789')
      await writeFile(join(gameRoot, 'file2.xp3'), '1234')
      await symlink(outsideDir, join(gameRoot, 'link-dir'))

      const res = await provider.list('')
      expect(res.ok).toBe(true)
      if (!res.ok) return

      expect(res.truncated).toBe(false)
      expect(res.relDir).toBe('')
      expect(res.entries.map((e) => e.name)).toEqual([
        'folder2',
        'folder10',
        'file2.xp3',
        'file10.xp3',
        'link-dir'
      ])
      expect(res.entries.find((e) => e.name === 'folder2')?.isDir).toBe(true)
      expect(res.entries.find((e) => e.name === 'file2.xp3')?.size).toBe(4)
      expect(res.entries.find((e) => e.name === 'file10.xp3')?.size).toBe(10)
      // Symlink to directory must never be followed or reported as a directory
      expect(res.entries.find((e) => e.name === 'link-dir')?.isDir).toBe(false)
      // Nested child must not appear in root listing
      expect(res.entries.some((e) => e.name === 'nested.txt')).toBe(false)
    })

    it('caps entries at 5000 with truncated=true', async () => {
      const provider = createProvider()
      const bigDir = join(gameRoot, 'many')
      await mkdir(bigDir)

      const totalFiles = MAX_LIST_ENTRIES + 5
      const batchSize = 250
      for (let start = 0; start < totalFiles; start += batchSize) {
        const end = Math.min(start + batchSize, totalFiles)
        const writes: Array<Promise<void>> = []
        for (let i = start; i < end; i += 1) {
          writes.push(writeFile(join(bigDir, `f_${i}.txt`), ''))
        }
        await Promise.all(writes)
      }

      const res = await provider.list('many')
      expect(res.ok).toBe(true)
      if (!res.ok) return
      expect(res.entries.length).toBe(MAX_LIST_ENTRIES)
      expect(res.truncated).toBe(true)
    })
  })

  describe('copyIn, backup, progress, undo, and rollback', () => {
    it('backs up overwritten files, reports progress, and undo restores byte-identical original', async () => {
      const progressEvents: GameFilesProgress[] = []
      const provider = createProvider({
        emitProgress: (p) => progressEvents.push(p)
      })

      const originalBytes = Buffer.from([
        0x00, 0x01, 0x02, 0xff, 0xfe, 0x41, 0x42, 0x43
      ])
      const patchedBytes = Buffer.from([
        0x99, 0x88, 0x77, 0x66, 0x55, 0x44, 0x33, 0x22, 0x11
      ])

      const targetPath = join(gameRoot, 'patch.xp3')
      await writeFile(targetPath, originalBytes)

      const srcPatch = join(sourceDir, 'patch.xp3')
      await writeFile(srcPatch, patchedBytes)

      const copyRes = await provider.copyIn([srcPatch], '')
      expect(copyRes.ok).toBe(true)
      if (!copyRes.ok) return

      expect(await readFile(targetPath)).toEqual(patchedBytes)
      expect(progressEvents.length).toBeGreaterThanOrEqual(2)
      expect(progressEvents[progressEvents.length - 1]).toMatchObject({
        appName: 'vn-test',
        opId: copyRes.op.id,
        done: 1,
        total: 1
      })

      // Backup exists under userData/game-files-backups/<runner>_<appName>/<opId>
      const opBackupDir = join(backupBaseDir, 'sideload_vn-test', copyRes.op.id)
      expect(existsSync(opBackupDir)).toBe(true)

      const undoRes = await provider.undo(copyRes.op.id)
      expect(undoRes.ok).toBe(true)
      if (!undoRes.ok) return
      expect(undoRes.op.undone).toBe(true)
      expect(undoRes.op.undoable).toBe(false)

      const restoredBytes = await readFile(targetPath)
      expect(restoredBytes.equals(originalBytes)).toBe(true)
    })

    it('copies a folder recursively and undo removes created files/empty dirs while restoring overwritten files', async () => {
      const provider = createProvider()
      await mkdir(join(gameRoot, 'data'), { recursive: true })
      await writeFile(join(gameRoot, 'data', 'keep.txt'), 'keep me')
      await writeFile(join(gameRoot, 'data', 'override.txt'), 'original data')

      const patchFolder = join(sourceDir, 'data')
      await mkdir(join(patchFolder, 'nested', 'emptyDir'), { recursive: true })
      await writeFile(join(patchFolder, 'override.txt'), 'new patched data')
      await writeFile(join(patchFolder, 'nested', 'new.txt'), 'brand new')

      const copyRes = await provider.copyIn([patchFolder], '')
      expect(copyRes.ok).toBe(true)
      if (!copyRes.ok) return

      expect(
        await readFile(join(gameRoot, 'data', 'override.txt'), 'utf8')
      ).toBe('new patched data')
      expect(
        await readFile(join(gameRoot, 'data', 'nested', 'new.txt'), 'utf8')
      ).toBe('brand new')
      expect(existsSync(join(gameRoot, 'data', 'nested', 'emptyDir'))).toBe(
        true
      )

      const undoRes = await provider.undo(copyRes.op.id)
      expect(undoRes.ok).toBe(true)

      expect(
        await readFile(join(gameRoot, 'data', 'override.txt'), 'utf8')
      ).toBe('original data')
      expect(await readFile(join(gameRoot, 'data', 'keep.txt'), 'utf8')).toBe(
        'keep me'
      )
      expect(existsSync(join(gameRoot, 'data', 'nested', 'new.txt'))).toBe(
        false
      )
      expect(existsSync(join(gameRoot, 'data', 'nested'))).toBe(false)
      // Pre-existing data directory must still exist
      expect(existsSync(join(gameRoot, 'data'))).toBe(true)
    })

    it('rolls back partial changes on mid-copy failure', async () => {
      let copyCalls = 0
      const provider = createProvider({
        copyFileFn: async (src, dest) => {
          copyCalls += 1
          if (copyCalls === 3) {
            // Simulate partial write before failure
            await writeFile(dest, 'CORRUPTED PARTIAL')
            throw new Error('Simulated ENOSPC disk full')
          }
          await copyFile(src, dest)
        }
      })

      await writeFile(join(gameRoot, 'a_existing.txt'), 'ORIGINAL_A')
      await writeFile(join(gameRoot, 'c_existing.txt'), 'ORIGINAL_C')

      const src1 = join(sourceDir, 'a_existing.txt')
      const src2 = join(sourceDir, 'b_new.txt')
      const src3 = join(sourceDir, 'c_existing.txt')
      await writeFile(src1, 'NEW_A')
      await writeFile(src2, 'NEW_B')
      await writeFile(src3, 'NEW_C')

      const res = await provider.copyIn([src1, src2, src3], '')
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.error).toContain('ENOSPC')
      }

      // First overwritten file restored, second newly created file removed, third restored
      expect(await readFile(join(gameRoot, 'a_existing.txt'), 'utf8')).toBe(
        'ORIGINAL_A'
      )
      expect(existsSync(join(gameRoot, 'b_new.txt'))).toBe(false)
      expect(await readFile(join(gameRoot, 'c_existing.txt'), 'utf8')).toBe(
        'ORIGINAL_C'
      )

      // Failed op must not appear in history
      const hist = await provider.history()
      expect(hist.ok).toBe(true)
      if (hist.ok) {
        expect(hist.ops).toHaveLength(0)
      }
    })
  })

  describe('move, rename, createFolder, and case-insensitive collisions', () => {
    it('moves and renames within root, refuses existing targets, and supports undo', async () => {
      const provider = createProvider()
      await mkdir(join(gameRoot, 'dest'))
      await writeFile(join(gameRoot, 'a.txt'), 'alpha')
      await writeFile(join(gameRoot, 'b.txt'), 'beta')
      await writeFile(join(gameRoot, 'dest', 'b.txt'), 'dest-beta')

      // Refuse overwriting existing target on move and rename
      const badMove = await provider.move('b.txt', 'dest')
      expect(badMove.ok).toBe(false)
      expect(await readFile(join(gameRoot, 'dest', 'b.txt'), 'utf8')).toBe(
        'dest-beta'
      )

      const badRename = await provider.rename('a.txt', 'b.txt')
      expect(badRename.ok).toBe(false)
      expect(await readFile(join(gameRoot, 'b.txt'), 'utf8')).toBe('beta')

      // Valid move + undo
      const moveRes = await provider.move('a.txt', 'dest')
      expect(moveRes.ok).toBe(true)
      if (!moveRes.ok) return
      expect(existsSync(join(gameRoot, 'a.txt'))).toBe(false)
      expect(await readFile(join(gameRoot, 'dest', 'a.txt'), 'utf8')).toBe(
        'alpha'
      )

      // Valid rename + undo
      const renameRes = await provider.rename('dest/a.txt', 'a_renamed.txt')
      expect(renameRes.ok).toBe(true)
      if (!renameRes.ok) return
      expect(
        await readFile(join(gameRoot, 'dest', 'a_renamed.txt'), 'utf8')
      ).toBe('alpha')

      expect((await provider.undo(renameRes.op.id)).ok).toBe(true)
      expect(existsSync(join(gameRoot, 'dest', 'a.txt'))).toBe(true)

      expect((await provider.undo(moveRes.op.id)).ok).toBe(true)
      expect(await readFile(join(gameRoot, 'a.txt'), 'utf8')).toBe('alpha')

      // createFolder + undo
      const folderRes = await provider.createFolder('', 'patches')
      expect(folderRes.ok).toBe(true)
      if (!folderRes.ok) return
      expect(existsSync(join(gameRoot, 'patches'))).toBe(true)

      expect((await provider.undo(folderRes.op.id)).ok).toBe(true)
      expect(existsSync(join(gameRoot, 'patches'))).toBe(false)
    })

    it('handles case-insensitive collisions on Windows mode', async () => {
      const provider = createProvider({ caseInsensitive: true })
      await mkdir(join(gameRoot, 'Data'))
      await writeFile(join(gameRoot, 'Patch.xp3'), 'OLD_CASE')
      await writeFile(join(gameRoot, 'other.xp3'), 'OTHER')

      // createFolder refuses case-only collision
      expect((await provider.createFolder('', 'data')).ok).toBe(false)

      // rename refuses case-only collision with a different file
      expect((await provider.rename('other.xp3', 'patch.xp3')).ok).toBe(false)

      // move refuses case-only collision in target dir
      await writeFile(join(gameRoot, 'Data', 'Other.xp3'), 'EXISTING')
      expect((await provider.move('other.xp3', 'Data')).ok).toBe(false)

      // copyIn backs up and overwrites case-colliding file, and undo restores original
      const incoming = join(sourceDir, 'patch.xp3')
      await writeFile(incoming, 'NEW_CASE_PATCH')
      const copyRes = await provider.copyIn([incoming], '')
      expect(copyRes.ok).toBe(true)
      if (!copyRes.ok) return

      expect(await readFile(join(gameRoot, 'Patch.xp3'), 'utf8')).toBe(
        'NEW_CASE_PATCH'
      )

      const undoRes = await provider.undo(copyRes.op.id)
      expect(undoRes.ok).toBe(true)
      expect(await readFile(join(gameRoot, 'Patch.xp3'), 'utf8')).toBe(
        'OLD_CASE'
      )
    })
  })

  describe('undo tamper detection and ordering rules', () => {
    it('refuses undo after external modification and lists changed paths', async () => {
      const provider = createProvider()
      const src = join(sourceDir, 'script.ks')
      await writeFile(src, 'initial script')

      const copyRes = await provider.copyIn([src], '')
      expect(copyRes.ok).toBe(true)
      if (!copyRes.ok) return

      // Modify file externally (change content + bump mtime)
      const destFile = join(gameRoot, 'script.ks')
      await writeFile(destFile, 'user edited script externally!')
      const st = await stat(destFile)
      const laterSec = st.mtimeMs / 1000 + 10
      await utimes(destFile, laterSec, laterSec)

      const undoRes = await provider.undo(copyRes.op.id)
      expect(undoRes.ok).toBe(false)
      if (!undoRes.ok) {
        expect(undoRes.error).toContain('script.ks')
      }
      // File must remain untouched on refused undo
      expect(await readFile(destFile, 'utf8')).toBe(
        'user edited script externally!'
      )
    })

    it('enforces ordering between conflicting ops while allowing out-of-order undo of disjoint ops', async () => {
      const provider = createProvider()
      const srcA = join(sourceDir, 'a.txt')
      const srcB = join(sourceDir, 'b.txt')
      await writeFile(srcA, 'A1')
      await writeFile(srcB, 'B1')

      const op1 = await provider.copyIn([srcA], '')
      expect(op1.ok).toBe(true)
      if (!op1.ok) return

      const op2 = await provider.copyIn([srcB], '')
      expect(op2.ok).toBe(true)
      if (!op2.ok) return

      const op3 = await provider.rename('a.txt', 'a2.txt')
      expect(op3.ok).toBe(true)
      if (!op3.ok) return

      // op1 conflicts with later op3 (both touch a.txt) -> must refuse and name op3
      const blockedUndo = await provider.undo(op1.op.id)
      expect(blockedUndo.ok).toBe(false)
      if (!blockedUndo.ok) {
        expect(blockedUndo.error).toContain(op3.op.id)
      }

      // op2 is disjoint from op3 -> can be undone out of order!
      const disjointUndo = await provider.undo(op2.op.id)
      expect(disjointUndo.ok).toBe(true)
      expect(existsSync(join(gameRoot, 'b.txt'))).toBe(false)

      // Once op3 is undone, op1 can now be undone
      expect((await provider.undo(op3.op.id)).ok).toBe(true)
      expect((await provider.undo(op1.op.id)).ok).toBe(true)
      expect(existsSync(join(gameRoot, 'a.txt'))).toBe(false)
      expect(existsSync(join(gameRoot, 'a2.txt'))).toBe(false)
    })
  })

  describe('history cap and backup cleanup', () => {
    it('returns newest first, persists across instances, and deletes evicted backup dirs', async () => {
      const provider = createProvider({ maxHistoryOps: 3 })
      const target = join(gameRoot, 'data.bin')
      await writeFile(target, 'v0')

      const opIds: string[] = []
      for (let i = 1; i <= 4; i += 1) {
        const src = join(sourceDir, 'data.bin')
        await writeFile(src, `v${i}`)
        const res = await provider.copyIn([src], '')
        expect(res.ok).toBe(true)
        if (!res.ok) return
        opIds.push(res.op.id)
      }

      // New provider instance reads persisted history
      const freshProvider = createProvider({ maxHistoryOps: 3 })
      const hist = await freshProvider.history()
      expect(hist.ok).toBe(true)
      if (!hist.ok) return

      expect(hist.ops.map((o) => o.id)).toEqual([opIds[3], opIds[2], opIds[1]])

      // Oldest op's backup dir was deleted when evicted
      const evictedBackupDir = join(backupBaseDir, 'sideload_vn-test', opIds[0])
      expect(existsSync(evictedBackupDir)).toBe(false)
      // Retained op's backup dir still exists
      const keptBackupDir = join(backupBaseDir, 'sideload_vn-test', opIds[1])
      expect(existsSync(keptBackupDir)).toBe(true)
    })
  })

  describe('running game, NAS mount, library resolution, and openInFileManager', () => {
    it('refuses mutations while game is running via backendEvents or reading-log active session', async () => {
      const provider = createProvider()
      await writeFile(join(gameRoot, 'file.txt'), 'content')
      const src = join(sourceDir, 'new.txt')
      await writeFile(src, 'new')

      // Running via backendEvents gameStatusUpdate
      backendEvents.emit('gameStatusUpdate', {
        appName: 'vn-test',
        runner: 'sideload',
        status: 'playing'
      })

      const copyWhileRunning = await provider.copyIn([src], '')
      expect(copyWhileRunning.ok).toBe(false)
      if (!copyWhileRunning.ok) {
        expect(copyWhileRunning.error).toMatch(/running/i)
      }
      expect((await provider.rename('file.txt', 'other.txt')).ok).toBe(false)
      expect((await provider.createFolder('', 'sub')).ok).toBe(false)

      // Clear backendEvents status
      backendEvents.emit('gameStatusUpdate', {
        appName: 'vn-test',
        runner: 'sideload',
        status: 'done'
      })

      // Running via reading_log sessionTracker active session
      mockActiveSession = {
        appName: 'vn-test',
        runner: 'sideload',
        title: 'VN Test',
        startedAt: Date.now(),
        accumulatedActiveMs: 0,
        lastResumedAt: Date.now(),
        storedTotalMinutes: 0,
        paused: false,
        pauseReason: null,
        pausedAt: null,
        autoPauseOnUnfocus: true
      }

      const folderWhileSessionActive = await provider.createFolder('', 'sub')
      expect(folderWhileSessionActive.ok).toBe(false)
      if (!folderWhileSessionActive.ok) {
        expect(folderWhileSessionActive.error).toMatch(/running/i)
      }

      // Clear session -> succeeds
      mockActiveSession = null
      expect((await provider.createFolder('', 'sub')).ok).toBe(true)
    })

    it('refuses roots inside the Shorekeeper NAS mount', async () => {
      const nasMount = join(tmpBase, 'nas-mount')
      const nasGameDir = join(nasMount, 'VNs', 'MyVN')
      await mkdir(nasGameDir, { recursive: true })
      mockSmbMountPath = nasMount

      const provider = createProvider({ gameRoot: nasGameDir })
      const listRes = await provider.list('')
      expect(listRes.ok).toBe(false)
      if (!listRes.ok) {
        expect(listRes.error).toMatch(/NAS/i)
      }
    })

    it('resolves game root from libraryManagerMap and opens items via showItemInFolder', async () => {
      // Sideload with install_path vs executable fallback
      const exePath = join(gameRoot, 'game.exe')
      await writeFile(exePath, 'MZ')

      expect(
        resolveGameRootFromInfo(
          makeGameInfo('s1', 'sideload', {
            install_path: gameRoot,
            executable: join(outsideDir, 'ignored.exe')
          }),
          'sideload'
        )
      ).toBe(gameRoot)

      expect(
        resolveGameRootFromInfo(
          makeGameInfo('s2', 'sideload', { executable: exePath }),
          'sideload'
        )
      ).toBe(gameRoot)

      // Other runners use install.install_path only
      expect(
        resolveGameRootFromInfo(
          makeGameInfo('g1', 'gog', { executable: exePath }),
          'gog'
        )
      ).toBeNull()

      expect(
        resolveGameRootFromInfo(
          makeGameInfo('g2', 'gog', { install_path: gameRoot }),
          'gog'
        )
      ).toBe(gameRoot)

      mockGamesByRunner.set(
        'sideload:s2',
        makeGameInfo('s2', 'sideload', { executable: exePath })
      )

      const listRes = await listGameFiles('s2', 'sideload', '')
      expect(listRes.ok).toBe(true)

      const openOk = await openGameFileInFileManager(
        's2',
        'sideload',
        'game.exe'
      )
      expect(openOk.ok).toBe(true)
      expect(mockShowItemInFolder).toHaveBeenCalledTimes(1)
      expect(mockShowItemInFolder.mock.calls[0][0]).toContain('game.exe')

      // Escape rejected by openInFileManager too
      const openBad = await openGameFileInFileManager(
        's2',
        'sideload',
        '../outside'
      )
      expect(openBad.ok).toBe(false)
    })
  })
})
