import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  clearVnEngineCache,
  detectVnEngine,
  fileMatches,
  getVnEngineForGame,
  isHelperExe,
  isJapaneseEngine
} from '../detect'

describe('vn_engine/detect', () => {
  const tempDirs: string[] = []

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'heroic-vn-engine-'))
    tempDirs.push(dir)
    return dir
  }

  beforeEach(() => {
    clearVnEngineCache()
  })

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!
      await chmod(dir, 0o755).catch(() => undefined)
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('matches file rules using suffix for extensions and exact match otherwise', () => {
    expect(fileMatches('.pack', 'data0.pack')).toBe(true)
    expect(fileMatches('.pack', 'microsoft.system.package.metadata')).toBe(
      false
    )
    expect(fileMatches('pal.dll', 'pal.dll')).toBe(true)
    expect(fileMatches('pal.dll', 'opal.dll')).toBe(false)
  })

  it('detects KiriKiri from .xp3 archive', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'data.xp3'), '')

    await expect(
      detectVnEngine({ folder: dir, executable: join(dir, 'game.exe') })
    ).resolves.toEqual({
      engine: 'KiriKiri',
      isVnEngine: true
    })
  })

  it("detects Ren'Py from game/*.rpa and game/script.rpyc, ignoring empty game/", async () => {
    const rpaDir = await makeTempDir()
    await mkdir(join(rpaDir, 'game'))
    await writeFile(join(rpaDir, 'game', 'archive.rpa'), '')

    await expect(detectVnEngine({ folder: rpaDir })).resolves.toEqual({
      engine: "Ren'Py",
      isVnEngine: true
    })

    const scriptDir = await makeTempDir()
    await mkdir(join(scriptDir, 'Game'))
    await writeFile(join(scriptDir, 'Game', 'script.rpyc'), '')

    await expect(detectVnEngine({ folder: scriptDir })).resolves.toEqual({
      engine: "Ren'Py",
      isVnEngine: true
    })

    const emptyGameDir = await makeTempDir()
    await mkdir(join(emptyGameDir, 'game'))

    await expect(detectVnEngine({ folder: emptyGameDir })).resolves.toEqual({
      engine: null,
      isVnEngine: false
    })
  })

  it('detects SiglusEngine from scene.pck', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'Scene.pck'), '')

    await expect(detectVnEngine({ folder: dir })).resolves.toEqual({
      engine: 'SiglusEngine',
      isVnEngine: true
    })
  })

  it('detects Artemis from root.pfs', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'root.pfs'), '')

    await expect(detectVnEngine({ folder: dir })).resolves.toEqual({
      engine: 'Artemis',
      isVnEngine: true
    })
  })

  it('detects TyranoScript from data/scenario', async () => {
    const dir = await makeTempDir()
    await mkdir(join(dir, 'data', 'scenario'), { recursive: true })

    await expect(detectVnEngine({ folder: dir })).resolves.toEqual({
      engine: 'TyranoScript',
      isVnEngine: true
    })
  })

  it('detects Unity from X_Data/globalgamemanagers + UnityPlayer.dll with isVnEngine false', async () => {
    const dir = await makeTempDir()
    await mkdir(join(dir, 'X_Data'))
    await writeFile(join(dir, 'X_Data', 'globalgamemanagers'), '')
    await writeFile(join(dir, 'UnityPlayer.dll'), '')

    await expect(
      detectVnEngine({ folder: dir, executable: join(dir, 'X.exe') })
    ).resolves.toEqual({
      engine: 'Unity',
      isVnEngine: false
    })
  })

  it('ignores helper executables without polluting folder cache', async () => {
    expect(isHelperExe('LAUNCHER.exe')).toBe(true)
    expect(isHelperExe('C:\\Games\\VN\\LAUNCHER_x64.exe')).toBe(true)
    expect(isHelperExe('unins000.exe')).toBe(true)
    expect(isHelperExe('config.exe')).toBe(true)
    expect(isHelperExe('launcher_of_dreams.exe')).toBe(false)

    const dir = await makeTempDir()
    await writeFile(join(dir, 'data.xp3'), '')

    await expect(
      detectVnEngine({ folder: dir, executable: join(dir, 'config.exe') })
    ).resolves.toEqual({
      engine: null,
      isVnEngine: false
    })

    await expect(
      detectVnEngine({ folder: dir, executable: join(dir, 'game.exe') })
    ).resolves.toEqual({
      engine: 'KiriKiri',
      isVnEngine: true
    })
  })

  it('returns null without throwing for empty, missing, or unreadable folders', async () => {
    const emptyDir = await makeTempDir()
    await expect(detectVnEngine({ folder: emptyDir })).resolves.toEqual({
      engine: null,
      isVnEngine: false
    })

    const missingDir = join(emptyDir, 'does-not-exist')
    await expect(detectVnEngine({ folder: missingDir })).resolves.toEqual({
      engine: null,
      isVnEngine: false
    })

    const unreadableDir = await makeTempDir()
    await writeFile(join(unreadableDir, 'data.xp3'), '')
    await chmod(unreadableDir, 0o000)

    if (process.getuid && process.getuid() !== 0) {
      await expect(detectVnEngine({ folder: unreadableDir })).resolves.toEqual({
        engine: null,
        isVnEngine: false
      })
    }
  })

  it('caches folder scans per normalized folder in memory', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'data.xp3'), '')

    await expect(detectVnEngine({ folder: dir })).resolves.toEqual({
      engine: 'KiriKiri',
      isVnEngine: true
    })

    await rm(join(dir, 'data.xp3'))

    // Trailing slash normalizes to the same cached folder
    await expect(detectVnEngine({ folder: `${dir}/` })).resolves.toEqual({
      engine: 'KiriKiri',
      isVnEngine: true
    })
  })

  it('prefers higher-scoring exe pattern over folder-only match', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'UnityPlayer.dll'), '')

    await expect(
      detectVnEngine({ folder: dir, executable: join(dir, 'krkr.exe') })
    ).resolves.toEqual({
      engine: 'KiriKiri',
      isVnEngine: true
    })
  })

  it('derives folder from install_path or dirname(executable) in getVnEngineForGame', async () => {
    const dir = await makeTempDir()
    await writeFile(join(dir, 'root.pfs'), '')

    await expect(
      getVnEngineForGame({
        install: { install_path: dir }
      })
    ).resolves.toEqual({
      engine: 'Artemis',
      isVnEngine: true
    })

    await expect(
      getVnEngineForGame({
        install: { executable: join(dir, 'game.exe') }
      })
    ).resolves.toEqual({
      engine: 'Artemis',
      isVnEngine: true
    })

    await expect(getVnEngineForGame({ install: {} })).resolves.toEqual({
      engine: null,
      isVnEngine: false
    })
  })

  it('classifies Japanese VN engines vs non-Japanese engines', () => {
    expect(isJapaneseEngine('KiriKiri')).toBe(true)
    expect(isJapaneseEngine('SiglusEngine')).toBe(true)
    expect(isJapaneseEngine('Artemis')).toBe(true)
    expect(isJapaneseEngine("Ren'Py")).toBe(false)
    expect(isJapaneseEngine('TyranoScript')).toBe(false)
    expect(isJapaneseEngine('Unity')).toBe(false)
    expect(isJapaneseEngine(null)).toBe(false)
    expect(isJapaneseEngine('UnknownEngine')).toBe(false)
  })
})
