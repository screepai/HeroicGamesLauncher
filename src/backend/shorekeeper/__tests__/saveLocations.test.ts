import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { GameInfo } from 'common/types'
import type { VnEngineDetectionResult } from 'backend/vn_engine/detect'

let mockAppFolder = ''
let mockGames: GameInfo[] = []
let mockGameSettings: Record<string, Record<string, unknown>> = {}
const mockSetSetting = jest.fn<void, [string, string, unknown]>()
const mockGetVnEngineForGame = jest.fn<
  Promise<VnEngineDetectionResult>,
  [unknown]
>()
let mockVndbMatches: Record<string, unknown> = {}

jest.mock('backend/constants/environment', () => ({
  isWindows: false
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
  downloadShorekeeperSaveZip: jest.fn(),
  fetchShorekeeperSaveMeta: jest.fn(),
  getShorekeeperConfig: jest.fn(() => ({ saveBackupDir: '' })),
  ShorekeeperHttpError: class extends Error {
    status = 500
    body: unknown
  },
  uploadShorekeeperSaveZip: jest.fn()
}))

jest.mock('backend/storeManagers/sideload/electronStores', () => ({
  libraryStore: {
    get: (_key: string, fallback: GameInfo[]) => mockGames ?? fallback
  }
}))

jest.mock('backend/game_config', () => ({
  GameConfig: {
    get: (appName: string) => ({
      getSettings: () => Promise.resolve(mockGameSettings[appName] ?? {}),
      setSetting: (key: string, value: unknown) => {
        mockSetSetting(appName, key, value)
        mockGameSettings[appName] = {
          ...(mockGameSettings[appName] ?? {}),
          [key]: value
        }
      }
    })
  }
}))

jest.mock('../smartDrive', () => ({
  settleSmartDrive: () => Promise.resolve(true)
}))

jest.mock('backend/vn_engine/detect', () => ({
  getVnEngineForGame: (gameInfo: unknown) => mockGetVnEngineForGame(gameInfo)
}))

jest.mock('backend/vndb', () => ({
  getVndbGameMatch: (appName: string) => mockVndbMatches[appName] ?? null
}))

jest.mock('backend/logger', () => ({
  logError: jest.fn(),
  logInfo: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))

import {
  COMMON_VN_SAVE_SUBDIRS,
  createSaveLocationsStore,
  getConfirmedSaveLocation,
  getEngineSaveCandidates,
  getProfileSearchRoots,
  isPathInsideInstall,
  setConfirmedSaveLocation,
  setSaveLocationsStore
} from '../saveLocations'
import {
  detectVnSaveFolder,
  discoverModifiedSaveFolder,
  getSaveFolderInfo
} from '../saves'

function makeGame(
  appName: string,
  title: string,
  installPath: string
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
    }
  }
}

describe('Engine-aware Shorekeeper save folder detection', () => {
  let tmpRoot = ''

  beforeEach(async () => {
    tmpRoot = await mkdtemp(join(tmpdir(), 'heroic-sk-saveloc-'))
    mockAppFolder = join(tmpRoot, 'heroic-config')
    await mkdir(mockAppFolder, { recursive: true })
    setSaveLocationsStore(
      createSaveLocationsStore(join(mockAppFolder, 'store'))
    )

    mockGames = []
    mockGameSettings = {}
    mockVndbMatches = {}
    mockSetSetting.mockReset()
    mockGetVnEngineForGame.mockReset()
    mockGetVnEngineForGame.mockResolvedValue({
      engine: null,
      isVnEngine: false
    })
  })

  afterEach(async () => {
    setSaveLocationsStore(null)
    await rm(tmpRoot, { recursive: true, force: true })
  })

  it('resolves Unity app.info to the LocalLow directory inside a fake Wine prefix', async () => {
    const gameRoot = join(tmpRoot, 'games', 'UnityVN')
    const dataDir = join(gameRoot, 'UnityVN_Data')
    const straySave = join(gameRoot, 'save')
    const fakePrefix = join(tmpRoot, 'prefixes', 'unity-pfx')
    const localLowSave = join(
      fakePrefix,
      'drive_c',
      'users',
      'customplayer',
      'AppData',
      'LocalLow',
      'KeyStudio',
      'SummerPockets'
    )

    await mkdir(dataDir, { recursive: true })
    await mkdir(straySave, { recursive: true })
    await mkdir(localLowSave, { recursive: true })
    await writeFile(
      join(dataDir, 'app.info'),
      '\uFEFFKeyStudio\r\nSummerPockets\r\n',
      'utf8'
    )

    mockGames = [makeGame('unity-vn', 'Summer Pockets', gameRoot)]
    mockGameSettings['unity-vn'] = { winePrefix: fakePrefix }
    mockGetVnEngineForGame.mockResolvedValue({
      engine: 'Unity',
      isVnEngine: false
    })

    const profileRoots = getProfileSearchRoots(fakePrefix)
    const candidates = await getEngineSaveCandidates(
      gameRoot,
      'Unity',
      profileRoots
    )
    expect(candidates[0]).toMatchObject({
      path: localLowSave,
      confidence: 'exact'
    })
    expect(candidates[1]).toMatchObject({
      path: straySave,
      confidence: 'generic'
    })

    const detected = await detectVnSaveFolder('unity-vn')
    expect(detected).toBe(localLowSave)

    const info = await getSaveFolderInfo('unity-vn')
    expect(info).toEqual({
      path: localLowSave,
      source: 'engine-exact',
      engine: 'Unity',
      insideInstall: false
    })
  })

  it("parses Ren'Py game/options.rpy and resolves AppData/Roaming/RenPy/<dir> inside a fake prefix", async () => {
    const gameRoot = join(tmpRoot, 'games', 'RenPyVN')
    const gameSubdir = join(gameRoot, 'game')
    const straySave = join(gameRoot, 'save')
    const fakePrefix = join(tmpRoot, 'prefixes', 'renpy-pfx')
    const renpyExternalSave = join(
      fakePrefix,
      'pfx',
      'drive_c',
      'users',
      'steamuser',
      'AppData',
      'Roaming',
      'RenPy',
      'KatawaShoujo-123456'
    )

    await mkdir(gameSubdir, { recursive: true })
    await mkdir(straySave, { recursive: true })
    await mkdir(renpyExternalSave, { recursive: true })
    await writeFile(
      join(gameSubdir, 'options.rpy'),
      [
        '# define config.save_directory = "IgnoredComment"',
        'define config.name = _("Katawa Shoujo")',
        'define config.save_directory = "KatawaShoujo-123456" # active'
      ].join('\n'),
      'utf8'
    )

    mockGames = [makeGame('renpy-vn', 'Katawa Shoujo', gameRoot)]
    mockGameSettings['renpy-vn'] = { winePrefix: fakePrefix }
    mockGetVnEngineForGame.mockResolvedValue({
      engine: "Ren'Py",
      isVnEngine: true
    })

    const detected = await detectVnSaveFolder('renpy-vn')
    expect(detected).toBe(renpyExternalSave)

    const info = await getSaveFolderInfo('renpy-vn')
    expect(info).toEqual({
      path: renpyExternalSave,
      source: 'engine-exact',
      engine: "Ren'Py",
      insideInstall: false
    })

    // When game/saves also exists in root, Ren'Py exact rule prefers game/saves inside install
    const inRootSaves = join(gameRoot, 'game', 'saves')
    await mkdir(inRootSaves, { recursive: true })
    const infoWithRootSaves = await getSaveFolderInfo('renpy-vn')
    expect(infoWithRootSaves).toEqual({
      path: inRootSaves,
      source: 'engine-exact',
      engine: "Ren'Py",
      insideInstall: true
    })
  })

  it("skips Ren'Py exact rule when only options.rpyc exists", async () => {
    const gameRoot = join(tmpRoot, 'games', 'RenPyCompiledOnly')
    const gameSubdir = join(gameRoot, 'game')
    const straySave = join(gameRoot, 'save')
    const fakePrefix = join(tmpRoot, 'prefixes', 'renpy-rpyc-pfx')
    const renpyExternal = join(
      fakePrefix,
      'drive_c',
      'users',
      'steamuser',
      'AppData',
      'Roaming',
      'RenPy',
      'CompiledGame-999'
    )

    await mkdir(gameSubdir, { recursive: true })
    await mkdir(straySave, { recursive: true })
    await mkdir(renpyExternal, { recursive: true })
    await writeFile(join(gameSubdir, 'options.rpyc'), Buffer.from('RPYC-BIN'))

    mockGames = [makeGame('renpy-rpyc', 'Compiled Game', gameRoot)]
    mockGameSettings['renpy-rpyc'] = { winePrefix: fakePrefix }
    mockGetVnEngineForGame.mockResolvedValue({
      engine: "Ren'Py",
      isVnEngine: true
    })

    const info = await getSaveFolderInfo('renpy-rpyc')
    expect(info).toEqual({
      path: straySave,
      source: 'generic',
      engine: "Ren'Py",
      insideInstall: true
    })
  })

  it("prefers SAVEDAT over a stray 'save' folder for RealLive", async () => {
    const gameRoot = join(tmpRoot, 'games', 'Clannad')
    const straySave = join(gameRoot, 'save')
    const savedatDir = join(gameRoot, 'SAVEDAT')

    await mkdir(straySave, { recursive: true })
    await mkdir(savedatDir, { recursive: true })

    mockGames = [makeGame('reallive-vn', 'CLANNAD', gameRoot)]
    mockGetVnEngineForGame.mockResolvedValue({
      engine: 'RealLive',
      isVnEngine: true
    })

    expect(COMMON_VN_SAVE_SUBDIRS).toContain('SAVEDAT')

    const detected = await detectVnSaveFolder('reallive-vn')
    expect(detected).toBe(savedatDir)

    const info = await getSaveFolderInfo('reallive-vn')
    expect(info).toEqual({
      path: savedatDir,
      source: 'engine',
      engine: 'RealLive',
      insideInstall: true
    })
  })

  it('prefers savedata for KiriKiri and UserData for BGI, while CatSystem2 falls back to generic', async () => {
    const krkrRoot = join(tmpRoot, 'games', 'KiriKiriVN')
    await mkdir(join(krkrRoot, 'save'), { recursive: true })
    await mkdir(join(krkrRoot, 'savedata'), { recursive: true })

    mockGames = [makeGame('krkr-vn', 'Fate/stay night', krkrRoot)]
    mockGetVnEngineForGame.mockResolvedValue({
      engine: 'KiriKiri',
      isVnEngine: true
    })

    expect(await getSaveFolderInfo('krkr-vn')).toEqual({
      path: join(krkrRoot, 'savedata'),
      source: 'engine',
      engine: 'KiriKiri',
      insideInstall: true
    })

    const bgiRoot = join(tmpRoot, 'games', 'BgiVN')
    await mkdir(join(bgiRoot, 'save'), { recursive: true })
    await mkdir(join(bgiRoot, 'UserData'), { recursive: true })
    mockGames.push(makeGame('bgi-vn', 'Subahibi', bgiRoot))
    mockGetVnEngineForGame.mockResolvedValue({
      engine: 'Buriko General Interpreter',
      isVnEngine: true
    })

    expect(await getSaveFolderInfo('bgi-vn')).toEqual({
      path: join(bgiRoot, 'UserData'),
      source: 'engine',
      engine: 'Buriko General Interpreter',
      insideInstall: true
    })

    const cs2Root = join(tmpRoot, 'games', 'Cs2VN')
    await mkdir(join(cs2Root, 'save'), { recursive: true })
    mockGames.push(makeGame('cs2-vn', 'Grisaia', cs2Root))
    mockGetVnEngineForGame.mockResolvedValue({
      engine: 'CatSystem2',
      isVnEngine: true
    })

    expect(await getSaveFolderInfo('cs2-vn')).toEqual({
      path: join(cs2Root, 'save'),
      source: 'generic',
      engine: 'CatSystem2',
      insideInstall: true
    })
  })

  it('lets a confirmed record beat engine/generic guesses, but never beat the user setting', async () => {
    const gameRoot = join(tmpRoot, 'games', 'PriorityVN')
    const engineGuess = join(gameRoot, 'savedata')
    const confirmedDir = join(tmpRoot, 'profile', 'RealSaves')
    const userDir = join(tmpRoot, 'manual', 'UserChosenSaves')

    await mkdir(engineGuess, { recursive: true })
    await mkdir(confirmedDir, { recursive: true })
    await mkdir(userDir, { recursive: true })

    mockGames = [makeGame('priority-vn', 'Priority VN', gameRoot)]
    mockGetVnEngineForGame.mockResolvedValue({
      engine: 'KiriKiri',
      isVnEngine: true
    })

    // Confirm via discoverModifiedSaveFolder (must NOT touch user shorekeeperSavePath)
    const sessionStartedAt = Date.now()
    await writeFile(join(confirmedDir, 'slot1.sav'), 'DATA', 'utf8')
    const discovered = await discoverModifiedSaveFolder(
      'priority-vn',
      sessionStartedAt,
      [join(tmpRoot, 'profile')]
    )
    expect(discovered).toBe(confirmedDir)
    expect(mockSetSetting).not.toHaveBeenCalled()
    expect(getConfirmedSaveLocation('priority-vn')).toMatchObject({
      path: confirmedDir,
      source: 'discovered'
    })

    // Confirmed beats KiriKiri's savedata guess
    expect(await detectVnSaveFolder('priority-vn')).toBe(confirmedDir)
    expect(await getSaveFolderInfo('priority-vn')).toEqual({
      path: confirmedDir,
      source: 'confirmed',
      engine: 'KiriKiri',
      insideInstall: false
    })

    // User setting beats confirmed record
    mockGameSettings['priority-vn'] = { shorekeeperSavePath: userDir }
    expect(await detectVnSaveFolder('priority-vn')).toBe(userDir)
    expect(await getSaveFolderInfo('priority-vn')).toEqual({
      path: userDir,
      source: 'user',
      engine: 'KiriKiri',
      insideInstall: false
    })

    // Clearing user setting and deleting confirmed folder falls back to engine guess
    mockGameSettings['priority-vn'] = {}
    await rm(confirmedDir, { recursive: true, force: true })
    expect(await getSaveFolderInfo('priority-vn')).toEqual({
      path: engineGuess,
      source: 'engine',
      engine: 'KiriKiri',
      insideInstall: true
    })
  })

  it('falls back to old generic order when engine detection fails', async () => {
    const gameRoot = join(tmpRoot, 'games', 'FallbackVN')
    const genericSave = join(gameRoot, 'save')
    const savedatDir = join(gameRoot, 'SAVEDAT')

    await mkdir(genericSave, { recursive: true })
    await mkdir(savedatDir, { recursive: true })

    mockGames = [makeGame('fallback-vn', 'Fallback VN', gameRoot)]
    mockGetVnEngineForGame.mockRejectedValue(new Error('fs failure'))

    // Without RealLive detection, old COMMON_VN_SAVE_SUBDIRS order picks 'save' before 'SAVEDAT'
    expect(await detectVnSaveFolder('fallback-vn')).toBe(genericSave)
    expect(await getSaveFolderInfo('fallback-vn')).toEqual({
      path: genericSave,
      source: 'generic',
      engine: null,
      insideInstall: true
    })
  })

  it('reports profile-scan and null sources and computes insideInstall accurately', async () => {
    const gameRoot = join(tmpRoot, 'games', 'WhiteAlbum')
    const siblingRoot = join(tmpRoot, 'games', 'WhiteAlbum2', 'savedata')
    const fakePrefix = join(tmpRoot, 'prefixes', 'profile-pfx')
    const profileSave = join(
      fakePrefix,
      'drive_c',
      'users',
      'steamuser',
      'AppData',
      'Roaming',
      'Aquaplus',
      'WhiteAlbum'
    )

    await mkdir(gameRoot, { recursive: true })
    await mkdir(siblingRoot, { recursive: true })
    await mkdir(profileSave, { recursive: true })

    // Verify prefix-collision safety for insideInstall
    expect(isPathInsideInstall(join(gameRoot, 'savedata'), gameRoot)).toBe(true)
    expect(isPathInsideInstall(siblingRoot, gameRoot)).toBe(false)
    expect(isPathInsideInstall(profileSave, gameRoot)).toBe(false)

    mockGames = [makeGame('wa-vn', 'White Album', gameRoot)]
    mockGameSettings['wa-vn'] = { winePrefix: fakePrefix }
    mockVndbMatches['wa-vn'] = {
      vndbTitle: 'White Album',
      developers: ['Aquaplus']
    }

    expect(await getSaveFolderInfo('wa-vn')).toEqual({
      path: profileSave,
      source: 'profile-scan',
      engine: null,
      insideInstall: false
    })

    // No match anywhere -> null source, insideInstall: false
    const emptyRoot = join(tmpRoot, 'games', 'NoSavesVN')
    await mkdir(emptyRoot, { recursive: true })
    mockGames.push(makeGame('empty-vn', 'No Saves VN', emptyRoot))
    expect(await getSaveFolderInfo('empty-vn')).toEqual({
      path: null,
      source: null,
      engine: null,
      insideInstall: false
    })

    // Direct confirmed helper persists and is readable
    const directConfirmed = join(emptyRoot, 'custom_saves')
    await mkdir(directConfirmed, { recursive: true })
    setConfirmedSaveLocation('empty-vn', directConfirmed, 'sync')
    expect(await getSaveFolderInfo('empty-vn')).toEqual({
      path: directConfirmed,
      source: 'confirmed',
      engine: null,
      insideInstall: true
    })
  })
})
