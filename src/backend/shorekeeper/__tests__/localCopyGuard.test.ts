import { existsSync } from 'node:fs'
const fsPromises =
  jest.requireActual<typeof import('node:fs/promises')>('node:fs/promises')
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, parse, resolve } from 'node:path'
import type { GameInfo } from 'common/types'

let mockGames: GameInfo[] = []
let mockSmbMountPath = ''
let mockShorekeeperEnabled = true
let mockInstallPath = ''
let mockIsWindows = false

const mockSendFrontendMessage = jest.fn()
const mockNotify = jest.fn()

jest.mock('electron', () => ({
  app: {
    getPath: (name: string) => join(homedir(), name)
  }
}))

jest.mock('backend/constants/environment', () => ({
  get isWindows() {
    return mockIsWindows
  },
  isLinux: true,
  isMac: false
}))

jest.mock('backend/constants/paths', () => ({
  get userDataPath() {
    return mockInstallPath
  },
  get appFolder() {
    return mockInstallPath
  },
  get heroicInstallPath() {
    return mockInstallPath
  }
}))

jest.mock('backend/config', () => ({
  GlobalConfig: {
    get: () => ({
      getSettings: () => ({
        localLibrarySyncPath: '',
        defaultInstallPath: '',
        defaultWinePrefixDir: '',
        shorekeeperEnabled: mockShorekeeperEnabled,
        shorekeeperUrl: 'http://shorekeeper.test:8787',
        shorekeeperSmbMountPath: mockSmbMountPath,
        shorekeeperLocalCacheDir: mockInstallPath,
        shorekeeperDeviceName: 'test',
        shorekeeperAutoSyncSaves: false,
        shorekeeperSyncScreenshots: false
      })
    })
  }
}))

jest.mock('backend/storeManagers/sideload/electronStores', () => ({
  libraryStore: {
    get: (_key: string, fallback: GameInfo[]) => mockGames ?? fallback,
    set: (_key: string, val: GameInfo[]) => {
      mockGames = val
    }
  }
}))

jest.mock('backend/ipc', () => ({
  sendFrontendMessage: (...args: unknown[]) => mockSendFrontendMessage(...args)
}))

jest.mock('backend/logger', () => ({
  logInfo: jest.fn(),
  logWarning: jest.fn(),
  logError: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))

jest.mock('backend/dialog/dialog', () => ({
  notify: (...args: unknown[]) => mockNotify(...args)
}))

jest.mock('backend/utils', () => ({
  getMigratedExecutablePath: jest.fn(),
  killPattern: jest.fn(),
  moveOnUnix: jest.fn(),
  moveOnWindows: jest.fn(),
  sendGameStatusUpdate: jest.fn(),
  shutdownWine: jest.fn()
}))

jest.mock('backend/storeManagers/storeManagerCommon/games', () => ({
  launchGame: jest.fn()
}))

jest.mock('backend/shortcuts/shortcuts/shortcuts', () => ({
  addShortcuts: jest.fn(),
  removeShortcuts: jest.fn()
}))

jest.mock('backend/utils/uninstaller', () => ({
  removePrefix: jest.fn()
}))

jest.mock('backend/recent_games/recent_games', () => ({
  removeRecentGame: jest.fn()
}))

jest.mock('backend/shortcuts/nonesteamgame/nonesteamgame', () => ({
  removeNonSteamGame: jest.fn()
}))

jest.mock('backend/reading_log/sessionTracker', () => ({
  getActiveSessionState: () => null
}))

jest.mock('backend/shorekeeper/sync', () => ({
  updateTransferredGame: (id: string, update: (game: GameInfo) => GameInfo) => {
    mockGames = mockGames.map((game) =>
      game.app_name === id ? update(game) : game
    )
  }
}))

jest.mock('backend/shorekeeper/saves', () => ({
  forgetSaveSyncState: jest.fn()
}))

jest.mock('backend/shorekeeper/client', () => ({
  getShorekeeperConfig: () => ({
    enabled: mockShorekeeperEnabled,
    url: 'http://shorekeeper.test:8787',
    smbMountPath: mockSmbMountPath,
    localCacheDir: mockInstallPath,
    saveBackupDir: '',
    autoSyncSaves: false,
    syncScreenshots: false,
    deviceName: 'test'
  }),
  fetchShorekeeperManifest: jest.fn(),
  resolveShorekeeperConnection: jest.fn()
}))

import {
  getLocalDeleteBlocker,
  isNetworkFilesystem,
  isPathInsideOrEqual,
  networkFilesystemDetector
} from '../localCopyGuard'
import { removeShorekeeperLocalCache } from '../install'
import SideloadGame from 'backend/storeManagers/sideload/games'

function makeGame(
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

describe('localCopyGuard', () => {
  let workDir = ''
  let smbMountDir = ''

  beforeEach(async () => {
    workDir = await mkdtemp(join(tmpdir(), 'heroic-local-guard-'))
    smbMountDir = join(workDir, 'smb-mount')
    mockInstallPath = join(workDir, 'cache')
    await mkdir(smbMountDir, { recursive: true })
    await mkdir(mockInstallPath, { recursive: true })
    mockSmbMountPath = smbMountDir
    mockShorekeeperEnabled = true
    mockIsWindows = false
    mockGames = []
    jest.restoreAllMocks()
    jest.clearAllMocks()
  })

  afterEach(async () => {
    jest.restoreAllMocks()
    await rm(workDir, { recursive: true, force: true })
  })

  it('checks sideload executables asynchronously and reports missing files', async () => {
    const executable = join(smbMountDir, 'Game.exe')
    mockGames = [
      makeGame({
        app_name: 'game',
        title: 'Game',
        install: { platform: 'Windows', is_dlc: false, executable }
      })
    ]
    const game = new SideloadGame('game')
    const probe = jest.spyOn(fsPromises, 'access')
    expect(await game.isGameAvailable()).toBe(false)
    await writeFile(executable, 'fixture')
    expect(await game.isGameAvailable()).toBe(true)
    expect(probe).toHaveBeenCalledWith(executable)
    mockGames[0].install.platform = 'Browser'
    expect(await game.isGameAvailable()).toBe(true)
    expect(probe).toHaveBeenCalledTimes(2)
  })

  describe('isPathInsideOrEqual', () => {
    it('treats ..foo child folder as inside its parent, not outside', () => {
      expect(isPathInsideOrEqual('/mnt/nas', '/mnt/nas/..foo')).toBe(true)
      expect(isPathInsideOrEqual('/mnt/nas', '/mnt/nas/..foo/sub')).toBe(true)
      expect(isPathInsideOrEqual('/mnt/nas', '/mnt/nas')).toBe(true)
      expect(isPathInsideOrEqual('/mnt/nas', '/mnt/nas2')).toBe(false)
      expect(isPathInsideOrEqual('/mnt/nas', '/mnt')).toBe(false)
      expect(isPathInsideOrEqual('/mnt/nas', '/mnt/..foo')).toBe(false)
    })

    it('compares case-insensitively on Windows', () => {
      mockIsWindows = true
      const upper = join(workDir, 'SMB-SHARE', 'Game')
      const lower = join(workDir, 'smb-share')
      expect(isPathInsideOrEqual(lower, upper)).toBe(true)
    })
  })

  describe('isNetworkFilesystem', () => {
    it('detects Linux /run/user/*/gvfs paths and network statfs magic types', async () => {
      expect(
        await isNetworkFilesystem(
          '/run/user/1000/gvfs/smb-share:server=shorekeeper,share=vns/Game'
        )
      ).toBe(true)

      const localDir = join(workDir, 'local-fs')
      await mkdir(localDir, { recursive: true })
      expect(await isNetworkFilesystem(localDir)).toBe(false)

      for (const magic of [0xff534d42, 0xfe534d42, 0x517b, 0x6969]) {
        const spy = jest.spyOn(fsPromises, 'statfs').mockResolvedValueOnce({
          type: magic
        } as Awaited<ReturnType<typeof fsPromises.statfs>>)
        expect(await isNetworkFilesystem(localDir)).toBe(true)
        spy.mockRestore()
      }
    })
  })

  describe('getLocalDeleteBlocker', () => {
    it('allows a standalone local game folder', async () => {
      const gameDir = join(workDir, 'StandaloneVN')
      await mkdir(gameDir, { recursive: true })
      const blocker = await getLocalDeleteBlocker(gameDir, {
        appName: 'vn-standalone',
        smbMountPath: smbMountDir
      })
      expect(blocker).toBeUndefined()
    })

    it('blocks unsafe folders including filesystem root and home dir', async () => {
      const root = parse(resolve('.')).root
      expect(
        await getLocalDeleteBlocker(root, {
          appName: 'vn-root',
          smbMountPath: smbMountDir
        })
      ).toMatch(/root/i)
      expect(
        await getLocalDeleteBlocker(homedir(), {
          appName: 'vn-home',
          smbMountPath: smbMountDir
        })
      ).toBeDefined()
    })

    it('blocks paths inside unreachable configured smbMountPath and symlinks pointing into smbMountPath', async () => {
      const unreachableMount = join(workDir, 'unmounted-smb')
      expect(
        await getLocalDeleteBlocker(join(unreachableMount, 'SomeVN'), {
          appName: 'vn-unreachable',
          smbMountPath: unreachableMount
        })
      ).toMatch(/NAS share mount/i)

      const nasGameDir = join(smbMountDir, 'MountedVN')
      await mkdir(nasGameDir, { recursive: true })
      const linkDir = join(workDir, 'link-to-nas')
      await symlink(nasGameDir, linkDir)

      expect(
        await getLocalDeleteBlocker(linkDir, {
          appName: 'vn-link',
          smbMountPath: smbMountDir
        })
      ).toMatch(/NAS share mount/i)
    })

    it('blocks when folder is on a network FS even when smbMountPath differs', async () => {
      const otherMountDir = join(workDir, 'other-mnt-vn', 'Game')
      await mkdir(otherMountDir, { recursive: true })
      jest
        .spyOn(networkFilesystemDetector, 'isNetworkFilesystem')
        .mockResolvedValueOnce(true)

      const blocker = await getLocalDeleteBlocker(otherMountDir, {
        appName: 'vn-other-mount',
        smbMountPath: smbMountDir
      })
      expect(blocker).toMatch(/network filesystem/i)
    })

    it('refuses when safety checks fail (missing path or statfs error)', async () => {
      expect(
        await getLocalDeleteBlocker(join(workDir, 'does-not-exist'), {
          appName: 'vn-missing',
          smbMountPath: smbMountDir
        })
      ).toMatch(/Cannot verify/i)

      const localDir = join(workDir, 'statfs-err')
      await mkdir(localDir, { recursive: true })
      jest
        .spyOn(networkFilesystemDetector, 'isNetworkFilesystem')
        .mockRejectedValueOnce(new Error('EIO'))
      expect(
        await getLocalDeleteBlocker(localDir, {
          appName: 'vn-eio',
          smbMountPath: smbMountDir
        })
      ).toMatch(/network filesystem/i)
    })

    it('blocks when another installed game shares, contains, or is inside this folder', async () => {
      const sharedDir = join(workDir, 'Virgin Siblings')
      const nestedDir = join(sharedDir, 'bonus')
      await mkdir(nestedDir, { recursive: true })

      mockGames = [
        makeGame({
          app_name: 'virgin-siblings-jp',
          title: 'Virgin Siblings JP',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: sharedDir
          }
        }),
        makeGame({
          app_name: 'virgin-siblings-en',
          title: 'Virgin Siblings EN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: sharedDir
          }
        })
      ]

      expect(
        await getLocalDeleteBlocker(sharedDir, {
          appName: 'virgin-siblings-jp',
          smbMountPath: smbMountDir
        })
      ).toContain('Virgin Siblings EN')

      // Nested folder inside another installed game's folder
      expect(
        await getLocalDeleteBlocker(nestedDir, {
          appName: 'virgin-siblings-bonus',
          smbMountPath: smbMountDir
        })
      ).toContain('Virgin Siblings JP')

      // Parent folder containing another installed game's folder
      mockGames = [
        makeGame({
          app_name: 'nested-child',
          title: 'Child VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: nestedDir
          }
        })
      ]
      expect(
        await getLocalDeleteBlocker(sharedDir, {
          appName: 'parent-vn',
          smbMountPath: smbMountDir
        })
      ).toContain('Child VN')
    })
  })

  describe('removeShorekeeperLocalCache guards', () => {
    it('refuses deletion on network FS (different smbMountPath), symlink into mount, shared folder, and unsafe folder while preserving files', async () => {
      const otherMountGame = join(workDir, 'alt-mnt', 'VN1')
      const nasRealGame = join(smbMountDir, 'VN2')
      const linkGame = join(workDir, 'link-vn2')
      const sharedGame = join(workDir, 'SharedVN')
      await mkdir(otherMountGame, { recursive: true })
      await mkdir(nasRealGame, { recursive: true })
      await mkdir(sharedGame, { recursive: true })
      await symlink(nasRealGame, linkGame)
      await writeFile(join(otherMountGame, 'data.xp3'), 'VN1')
      await writeFile(join(nasRealGame, 'data.xp3'), 'VN2')
      await writeFile(join(sharedGame, 'data.xp3'), 'SHARED')

      mockGames = [
        makeGame({
          app_name: 'vn-netfs',
          title: 'NetFS VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: otherMountGame
          },
          shorekeeper: {
            id: 'sk-netfs',
            relativePath: 'VN1',
            isArchive: false,
            sizeBytes: 3,
            mode: 'cached',
            lastSyncedAt: new Date().toISOString()
          }
        }),
        makeGame({
          app_name: 'vn-symlink',
          title: 'Symlink VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: linkGame
          },
          shorekeeper: {
            id: 'sk-symlink',
            relativePath: 'VN2',
            isArchive: false,
            sizeBytes: 3,
            mode: 'cached',
            lastSyncedAt: new Date().toISOString()
          }
        }),
        makeGame({
          app_name: 'vn-shared-1',
          title: 'Shared VN 1',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: sharedGame
          },
          shorekeeper: {
            id: 'sk-shared-1',
            relativePath: 'SharedVN',
            isArchive: false,
            sizeBytes: 6,
            mode: 'cached',
            lastSyncedAt: new Date().toISOString()
          }
        }),
        makeGame({
          app_name: 'vn-shared-2',
          title: 'Shared VN 2',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: sharedGame
          }
        }),
        makeGame({
          app_name: 'vn-unsafe',
          title: 'Unsafe Home VN',
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: homedir()
          },
          shorekeeper: {
            id: 'sk-unsafe',
            relativePath: 'Home',
            isArchive: false,
            sizeBytes: 1,
            mode: 'cached',
            lastSyncedAt: new Date().toISOString()
          }
        })
      ]

      // 1. Network FS with different smbMountPath
      const netSpy = jest
        .spyOn(networkFilesystemDetector, 'isNetworkFilesystem')
        .mockResolvedValueOnce(true)
      const resNet = await removeShorekeeperLocalCache('vn-netfs')
      netSpy.mockRestore()
      expect(resNet.status).toBe('error')
      expect(existsSync(join(otherMountGame, 'data.xp3'))).toBe(true)

      // 2. Symlink into smbMountPath
      const resLink = await removeShorekeeperLocalCache('vn-symlink')
      expect(resLink.status).toBe('error')
      expect(existsSync(join(nasRealGame, 'data.xp3'))).toBe(true)

      // 3. Shared folder
      const resShared = await removeShorekeeperLocalCache('vn-shared-1')
      expect(resShared.status).toBe('error')
      expect(existsSync(join(sharedGame, 'data.xp3'))).toBe(true)

      // 4. Unsafe folder
      const resUnsafe = await removeShorekeeperLocalCache('vn-unsafe')
      expect(resUnsafe.status).toBe('error')
    })
  })

  describe('SideloadGame.uninstall deleteFiles guards', () => {
    it('refuses to delete a folder shared with a remaining installed game after removing itself from libraryStore', async () => {
      const sharedDir = join(workDir, 'Virgin Siblings Uninstall')
      await mkdir(sharedDir, { recursive: true })
      await writeFile(join(sharedDir, 'jp.exe'), 'JP')
      await writeFile(join(sharedDir, 'en.exe'), 'EN')

      mockGames = [
        makeGame({
          app_name: 'vs-jp',
          title: 'Virgin Siblings JP',
          folder_name: sharedDir,
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: sharedDir,
            executable: join(sharedDir, 'jp.exe')
          }
        }),
        makeGame({
          app_name: 'vs-en',
          title: 'Virgin Siblings EN',
          folder_name: sharedDir,
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: sharedDir,
            executable: join(sharedDir, 'en.exe')
          }
        })
      ]

      await new SideloadGame('vs-jp').uninstall({ deleteFiles: true })
      expect(mockGames.map((g) => g.app_name)).toEqual(['vs-en'])
      expect(existsSync(join(sharedDir, 'jp.exe'))).toBe(true)
      expect(existsSync(join(sharedDir, 'en.exe'))).toBe(true)
    })

    it('blocks network FS delete on uninstall when Shorekeeper is enabled, but allows it when Shorekeeper is disabled', async () => {
      const netDirEnabled = join(workDir, 'net-enabled')
      const netDirDisabled = join(workDir, 'net-disabled')
      await mkdir(netDirEnabled, { recursive: true })
      await mkdir(netDirDisabled, { recursive: true })
      await writeFile(join(netDirEnabled, 'game.exe'), 'KEEP')
      await writeFile(join(netDirDisabled, 'game.exe'), 'DEL')

      mockGames = [
        makeGame({
          app_name: 'net-1',
          title: 'Net Enabled',
          folder_name: netDirEnabled,
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: netDirEnabled,
            executable: join(netDirEnabled, 'game.exe')
          }
        }),
        makeGame({
          app_name: 'net-2',
          title: 'Net Disabled',
          folder_name: netDirDisabled,
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: netDirDisabled,
            executable: join(netDirDisabled, 'game.exe')
          }
        })
      ]

      jest
        .spyOn(networkFilesystemDetector, 'isNetworkFilesystem')
        .mockResolvedValue(true)

      mockShorekeeperEnabled = true
      await new SideloadGame('net-1').uninstall({ deleteFiles: true })
      expect(existsSync(join(netDirEnabled, 'game.exe'))).toBe(true)

      mockShorekeeperEnabled = false
      await new SideloadGame('net-2').uninstall({ deleteFiles: true })
      expect(existsSync(netDirDisabled)).toBe(false)
    })

    it('refuses to delete a symlink into smbMountPath on uninstall', async () => {
      const nasTarget = join(smbMountDir, 'UninstallNasVN')
      const linkDir = join(workDir, 'uninstall-link')
      await mkdir(nasTarget, { recursive: true })
      await writeFile(join(nasTarget, 'game.exe'), 'NAS')
      await symlink(nasTarget, linkDir)

      mockGames = [
        makeGame({
          app_name: 'link-uninstall',
          title: 'Linked NAS VN',
          folder_name: linkDir,
          install: {
            platform: 'Windows',
            is_dlc: false,
            install_path: linkDir,
            executable: join(linkDir, 'game.exe')
          }
        })
      ]

      await new SideloadGame('link-uninstall').uninstall({ deleteFiles: true })
      expect(existsSync(join(nasTarget, 'game.exe'))).toBe(true)
    })
  })
})
