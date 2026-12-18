import { createHash } from 'node:crypto'
import AdmZip from 'adm-zip'

const mockExistsSync = jest.fn<boolean, [string]>()
const mockMkdir = jest.fn<Promise<string | undefined>, [string, unknown?]>()
const mockRename = jest.fn<Promise<void>, [string, string]>()
const mockRm = jest.fn<Promise<void>, [string, unknown?]>()
const mockStat = jest.fn<Promise<unknown>, [string]>()
const mockWriteFile = jest.fn<Promise<void>, [string, Buffer]>()

const mockGetSettings = jest.fn()
const mockSetSetting = jest.fn()
const mockSendFrontendMessage = jest.fn()
const mockGetShorekeeperConfig = jest.fn()
const mockHasStoredShorekeeperToken = jest.fn()
const mockShorekeeperFetch = jest.fn()
const mockNetFetch = jest.fn()
const mockStoreMap = new Map<string, unknown>()

jest.mock('node:fs', () => ({
  existsSync: (p: string) => mockExistsSync(p)
}))

jest.mock('node:fs/promises', () => ({
  mkdir: (p: string, opts?: unknown) => mockMkdir(p, opts),
  rename: (src: string, dest: string) => mockRename(src, dest),
  rm: (p: string, opts?: unknown) => mockRm(p, opts),
  stat: (p: string) => mockStat(p),
  writeFile: (p: string, data: Buffer) => mockWriteFile(p, data)
}))

jest.mock('electron', () => ({
  net: {
    fetch: (...args: unknown[]) => mockNetFetch(...args)
  }
}))

jest.mock('backend/cache', () => ({
  __esModule: true,
  default: class MockCacheStore<T> {
    get(key: string): T | undefined {
      return mockStoreMap.get(key) as T | undefined
    }
    set(key: string, value: T): void {
      mockStoreMap.set(key, value)
    }
    delete(key: string): void {
      mockStoreMap.delete(key)
    }
  }
}))

jest.mock('backend/config', () => ({
  GlobalConfig: {
    get: () => ({
      getSettings: mockGetSettings,
      setSetting: mockSetSetting
    })
  }
}))

jest.mock('backend/ipc', () => ({
  sendFrontendMessage: (...args: unknown[]) => mockSendFrontendMessage(...args)
}))

jest.mock('backend/logger', () => ({
  logInfo: jest.fn(),
  logWarning: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))

jest.mock('backend/shorekeeper/client', () => ({
  getShorekeeperConfig: () => mockGetShorekeeperConfig(),
  hasStoredShorekeeperToken: () => mockHasStoredShorekeeperToken(),
  shorekeeperFetch: (...args: unknown[]) => mockShorekeeperFetch(...args)
}))

import {
  DEFAULT_LOCALE_EMULATOR_DIR,
  DEFENDER_CHECK_DELAY_MS,
  OFFICIAL_LOCALE_EMULATOR_URL,
  ensureLocaleEmulator,
  getLocaleEmulatorStatus,
  parseLeVersionXml
} from '../provision'

const originalPlatform = process.platform
const originalLocalAppData = process.env.LOCALAPPDATA

function setPlatform(value: NodeJS.Platform) {
  Object.defineProperty(process, 'platform', {
    value,
    configurable: true
  })
}

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

function makeResponse(
  status: number,
  body: string | Buffer | Record<string, unknown>
): Response {
  const buf = Buffer.isBuffer(body)
    ? body
    : typeof body === 'string'
      ? Buffer.from(body, 'utf8')
      : Buffer.from(JSON.stringify(body), 'utf8')
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => JSON.parse(buf.toString('utf8')),
    arrayBuffer: async () =>
      buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
  } as unknown as Response
}

function buildZipBuffer(entries: Record<string, string | Buffer>): Buffer {
  const zip = new AdmZip()
  for (const [name, content] of Object.entries(entries)) {
    zip.addFile(
      name,
      Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    )
  }
  return zip.toBuffer()
}

describe('ensureLocaleEmulator', () => {
  beforeEach(() => {
    jest.clearAllMocks()
    mockStoreMap.clear()
    setPlatform('win32')
    process.env.LOCALAPPDATA = 'C:\\Users\\Alice\\AppData\\Local'

    mockGetSettings.mockReturnValue({ localeEmulatorPath: '' })
    mockGetShorekeeperConfig.mockReturnValue({
      enabled: true,
      url: 'https://shorekeeper.test'
    })
    mockHasStoredShorekeeperToken.mockReturnValue(true)
    mockExistsSync.mockReturnValue(false)
    mockMkdir.mockResolvedValue(undefined)
    mockRename.mockResolvedValue(undefined)
    mockRm.mockResolvedValue(undefined)
    mockStat.mockResolvedValue({ isFile: () => true })
    mockWriteFile.mockResolvedValue(undefined)
  })

  afterAll(() => {
    setPlatform(originalPlatform)
    if (originalLocalAppData === undefined) {
      delete process.env.LOCALAPPDATA
    } else {
      process.env.LOCALAPPDATA = originalLocalAppData
    }
  })

  it('is a no-op on Linux', async () => {
    setPlatform('linux')

    const result = await ensureLocaleEmulator({ interactive: true })

    expect(result).toEqual({ status: 'unavailable', reason: 'not-windows' })
    expect(mockShorekeeperFetch).not.toHaveBeenCalled()
    expect(mockSetSetting).not.toHaveBeenCalled()
  })

  it('short-circuits when the configured localeEmulatorPath already exists', async () => {
    mockGetSettings.mockReturnValue({
      localeEmulatorPath: 'D:\\Tools\\LE\\LEProc.exe'
    })
    mockExistsSync.mockImplementation((p) => p === 'D:\\Tools\\LE\\LEProc.exe')

    const result = await ensureLocaleEmulator({ interactive: true })

    expect(result).toEqual({
      status: 'ready',
      path: 'D:\\Tools\\LE\\LEProc.exe',
      source: 'existing'
    })
    expect(mockShorekeeperFetch).not.toHaveBeenCalled()
    expect(mockSetSetting).not.toHaveBeenCalled()
  })

  it('reuses existing C:\\LocaleEmulator\\LEProc.exe without overwriting or downloading', async () => {
    mockExistsSync.mockImplementation(
      (p) => p === `${DEFAULT_LOCALE_EMULATOR_DIR}\\LEProc.exe`
    )

    const result = await ensureLocaleEmulator({ interactive: true })

    expect(result).toEqual({
      status: 'ready',
      path: 'C:\\LocaleEmulator\\LEProc.exe',
      source: 'existing'
    })
    expect(mockSetSetting).toHaveBeenCalledWith(
      'localeEmulatorPath',
      'C:\\LocaleEmulator\\LEProc.exe'
    )
    expect(mockShorekeeperFetch).not.toHaveBeenCalled()
  })

  it('downloads files, verifies sha256, moves into C:\\LocaleEmulator, emits progress, and updates GlobalConfig', async () => {
    const exeBuf = Buffer.from('FAKE-LEPROC-EXE')
    const dllBuf = Buffer.from('FAKE-LOADER-DLL')

    mockShorekeeperFetch.mockImplementation(async (endpoint: string) => {
      if (endpoint === '/api/tools/locale-emulator/manifest') {
        return makeResponse(200, {
          version: '2.5.0.1',
          files: [
            {
              relPath: 'LEProc.exe',
              size: exeBuf.length,
              sha256: sha256(exeBuf)
            },
            {
              relPath: 'Lang/ja.txt',
              size: dllBuf.length,
              sha256: sha256(dllBuf)
            }
          ]
        })
      }
      if (endpoint === '/api/tools/locale-emulator/file?path=LEProc.exe') {
        return makeResponse(200, exeBuf)
      }
      if (endpoint === '/api/tools/locale-emulator/file?path=Lang%2Fja.txt') {
        return makeResponse(200, dllBuf)
      }
      return makeResponse(404, { error: 'Not found' })
    })

    const result = await ensureLocaleEmulator({
      interactive: true,
      defenderCheckDelayMs: 0
    })

    expect(result).toEqual({
      status: 'ready',
      path: 'C:\\LocaleEmulator\\LEProc.exe',
      source: 'shorekeeper'
    })
    expect(mockNetFetch).not.toHaveBeenCalled()
    expect(
      mockShorekeeperFetch.mock.calls.filter(
        ([ep, init]) =>
          typeof ep === 'string' &&
          (init as RequestInit | undefined)?.method === 'PUT'
      )
    ).toHaveLength(0)
    expect(mockWriteFile).toHaveBeenCalledTimes(2)
    expect(mockRename).toHaveBeenCalledWith(
      expect.stringMatching(/^C:\\\.locale-emulator-tmp-/),
      'C:\\LocaleEmulator'
    )
    expect(mockSetSetting).toHaveBeenCalledWith(
      'localeEmulatorPath',
      'C:\\LocaleEmulator\\LEProc.exe'
    )
    expect(mockSendFrontendMessage).toHaveBeenCalledWith(
      'localeEmulator.progress',
      { done: 0, total: 2, current: 'LEProc.exe' }
    )
    expect(mockSendFrontendMessage).toHaveBeenCalledWith(
      'localeEmulator.progress',
      { done: 1, total: 2, current: 'Lang/ja.txt' }
    )
    expect(mockSendFrontendMessage).toHaveBeenCalledWith(
      'localeEmulator.progress',
      { done: 2, total: 2, current: '' }
    )
  })

  it('aborts on sha256 mismatch, cleans up temp dir, and leaves nothing in C:\\LocaleEmulator', async () => {
    const exeBuf = Buffer.from('CORRUPTED-BYTES')

    mockShorekeeperFetch.mockImplementation(async (endpoint: string) => {
      if (endpoint === '/api/tools/locale-emulator/manifest') {
        return makeResponse(200, {
          version: null,
          files: [
            {
              relPath: 'LEProc.exe',
              size: exeBuf.length,
              sha256: sha256('EXPECTED-BYTES')
            }
          ]
        })
      }
      return makeResponse(200, exeBuf)
    })

    const result = await ensureLocaleEmulator({ interactive: true })

    expect(result.status).toBe('error')
    if (result.status === 'error') {
      expect(result.error).toMatch(/SHA-256 mismatch/i)
    }
    expect(mockRename).not.toHaveBeenCalled()
    expect(mockSetSetting).not.toHaveBeenCalled()
    expect(mockRm).toHaveBeenCalledWith(
      expect.stringMatching(/^C:\\\.locale-emulator-tmp-/),
      { recursive: true, force: true }
    )
  })

  it('falls back to %LOCALAPPDATA%\\LocaleEmulator when C:\\ is not writable', async () => {
    const exeBuf = Buffer.from('FAKE-LEPROC-EXE')

    mockMkdir.mockImplementation(async (dirPath: string) => {
      if (dirPath.startsWith('C:\\.locale-emulator-tmp-')) {
        const err = new Error(
          'EACCES: permission denied'
        ) as NodeJS.ErrnoException
        err.code = 'EACCES'
        throw err
      }
      return undefined
    })

    mockShorekeeperFetch.mockImplementation(async (endpoint: string) => {
      if (endpoint === '/api/tools/locale-emulator/manifest') {
        return makeResponse(200, {
          version: null,
          files: [
            {
              relPath: 'LEProc.exe',
              size: exeBuf.length,
              sha256: sha256(exeBuf)
            }
          ]
        })
      }
      return makeResponse(200, exeBuf)
    })

    const result = await ensureLocaleEmulator({
      interactive: true,
      defenderCheckDelayMs: 0
    })

    expect(result).toEqual({
      status: 'ready',
      path: 'C:\\Users\\Alice\\AppData\\Local\\LocaleEmulator\\LEProc.exe',
      source: 'shorekeeper',
      usedFallbackDir: true,
      fallbackReason:
        'C:\\ is not writable; fell back to %LOCALAPPDATA%\\LocaleEmulator'
    })
    expect(mockRename).toHaveBeenCalledWith(
      expect.stringMatching(
        /^C:\\Users\\Alice\\AppData\\Local\\\.locale-emulator-tmp-/
      ),
      'C:\\Users\\Alice\\AppData\\Local\\LocaleEmulator'
    )
    expect(mockSetSetting).toHaveBeenCalledWith(
      'localeEmulatorPath',
      'C:\\Users\\Alice\\AppData\\Local\\LocaleEmulator\\LEProc.exe'
    )
  })

  it('single-flights concurrent ensureLocaleEmulator calls', async () => {
    const exeBuf = Buffer.from('FAKE-LEPROC-EXE')
    let manifestCalls = 0

    mockShorekeeperFetch.mockImplementation(async (endpoint: string) => {
      if (endpoint === '/api/tools/locale-emulator/manifest') {
        manifestCalls += 1
        await new Promise((resolve) => setTimeout(resolve, 20))
        return makeResponse(200, {
          version: null,
          files: [
            {
              relPath: 'LEProc.exe',
              size: exeBuf.length,
              sha256: sha256(exeBuf)
            }
          ]
        })
      }
      return makeResponse(200, exeBuf)
    })

    const [r1, r2] = await Promise.all([
      ensureLocaleEmulator({ interactive: true, defenderCheckDelayMs: 0 }),
      ensureLocaleEmulator({ interactive: false, defenderCheckDelayMs: 0 })
    ])

    expect(manifestCalls).toBe(1)
    expect(r1).toEqual(r2)
    expect(r1.status).toBe('ready')
  })

  it('reports status including shorekeeperHasCopy and metadata fields', async () => {
    mockGetSettings.mockReturnValue({ localeEmulatorPath: '' })
    mockShorekeeperFetch.mockResolvedValueOnce(makeResponse(404, {}))

    const status = await getLocaleEmulatorStatus()
    expect(status).toEqual({
      path: null,
      exists: false,
      shorekeeperHasCopy: false,
      version: null,
      source: null,
      installedAt: null
    })
  })

  it('falls back to official release when Shorekeeper returns 404, extracts zip, sets setting, records metadata, and seeds NAS', async () => {
    const zipBuf = buildZipBuffer({
      'LEProc.exe': 'MZ-OFFICIAL-LEPROC',
      'LoaderDll.dll': 'MZ-LOADER-DLL',
      'LEVersion.xml':
        '<?xml version="1.0" encoding="utf-8"?><LEVersion Version="2.5.0.1" />',
      'Lang/ja.xaml': '<ResourceDictionary />'
    })
    const zipHash = sha256(zipBuf)

    mockNetFetch.mockResolvedValueOnce(makeResponse(200, zipBuf))
    mockShorekeeperFetch.mockImplementation(
      async (endpoint: string, init?: RequestInit) => {
        if (endpoint === '/api/tools/locale-emulator/manifest') {
          return makeResponse(404, { error: 'Not found' })
        }
        if (
          endpoint.startsWith('/api/tools/locale-emulator/file?path=') &&
          init?.method === 'PUT'
        ) {
          return makeResponse(200, { ok: true })
        }
        if (
          endpoint === '/api/tools/locale-emulator/commit' &&
          init?.method === 'POST'
        ) {
          return makeResponse(200, { ok: true })
        }
        return makeResponse(404, { error: 'Unexpected' })
      }
    )

    const result = await ensureLocaleEmulator({
      interactive: true,
      defenderCheckDelayMs: 0,
      officialRelease: {
        url: OFFICIAL_LOCALE_EMULATOR_URL,
        sha256: zipHash
      }
    })

    expect(result).toEqual({
      status: 'ready',
      path: 'C:\\LocaleEmulator\\LEProc.exe',
      source: 'official'
    })
    expect(mockNetFetch).toHaveBeenCalledWith(
      OFFICIAL_LOCALE_EMULATOR_URL,
      expect.objectContaining({
        headers: expect.objectContaining({
          'User-Agent': expect.any(String)
        })
      })
    )
    expect(mockWriteFile).toHaveBeenCalledTimes(4)
    expect(mockRename).toHaveBeenCalledWith(
      expect.stringMatching(/^C:\\\.locale-emulator-tmp-/),
      'C:\\LocaleEmulator'
    )
    expect(mockSetSetting).toHaveBeenCalledWith(
      'localeEmulatorPath',
      'C:\\LocaleEmulator\\LEProc.exe'
    )

    // Verify NAS seeding happened for all 4 files + commit.
    const putCalls = mockShorekeeperFetch.mock.calls.filter(
      ([ep, init]) =>
        typeof ep === 'string' &&
        ep.startsWith('/api/tools/locale-emulator/file?path=') &&
        (init as RequestInit | undefined)?.method === 'PUT'
    )
    expect(putCalls).toHaveLength(4)

    const commitCall = mockShorekeeperFetch.mock.calls.find(
      ([ep, init]) =>
        ep === '/api/tools/locale-emulator/commit' &&
        (init as RequestInit | undefined)?.method === 'POST'
    )
    expect(commitCall).toBeDefined()
    const commitBody = JSON.parse(
      String((commitCall?.[1] as RequestInit).body)
    ) as { files: Array<{ relPath: string; sha256: string }> }
    expect(commitBody.files).toHaveLength(4)
    expect(
      commitBody.files.find((f) => f.relPath === 'LEProc.exe')?.sha256
    ).toBe(sha256('MZ-OFFICIAL-LEPROC'))

    // Verify status reflects recorded metadata.
    mockGetSettings.mockReturnValue({
      localeEmulatorPath: 'C:\\LocaleEmulator\\LEProc.exe'
    })
    mockExistsSync.mockImplementation(
      (p) => p === 'C:\\LocaleEmulator\\LEProc.exe'
    )
    mockShorekeeperFetch.mockResolvedValueOnce(makeResponse(200, { files: [] }))

    const status = await getLocaleEmulatorStatus()
    expect(status.exists).toBe(true)
    expect(status.version).toBe('2.5.0.1')
    expect(status.source).toBe('official')
    expect(typeof status.installedAt).toBe('string')
    expect(status.shorekeeperHasCopy).toBe(true)
  })

  it('uses official release without seeding NAS when Shorekeeper is not configured', async () => {
    mockGetShorekeeperConfig.mockReturnValue({ enabled: false, url: '' })
    mockHasStoredShorekeeperToken.mockReturnValue(false)

    const zipBuf = buildZipBuffer({
      'LEProc.exe': 'MZ-OFFICIAL-LEPROC',
      'LEVersion.xml': '<LEVersion Version="2.5.0.1" />'
    })
    mockNetFetch.mockResolvedValueOnce(makeResponse(200, zipBuf))

    const result = await ensureLocaleEmulator({
      interactive: true,
      defenderCheckDelayMs: 0,
      officialRelease: {
        url: OFFICIAL_LOCALE_EMULATOR_URL,
        sha256: sha256(zipBuf)
      }
    })

    expect(result).toEqual({
      status: 'ready',
      path: 'C:\\LocaleEmulator\\LEProc.exe',
      source: 'official'
    })
    expect(mockShorekeeperFetch).not.toHaveBeenCalled()
  })

  it('rejects official release on SHA-256 mismatch and writes nothing', async () => {
    mockGetShorekeeperConfig.mockReturnValue({ enabled: false, url: '' })
    mockHasStoredShorekeeperToken.mockReturnValue(false)
    mockNetFetch.mockResolvedValueOnce(
      makeResponse(200, Buffer.from('TAMPERED-ZIP-BYTES'))
    )

    const result = await ensureLocaleEmulator({
      interactive: true,
      defenderCheckDelayMs: 0
    })

    expect(result.status).toBe('error')
    if (result.status === 'error') {
      expect(result.error).toMatch(/SHA-256 mismatch/i)
    }
    expect(mockWriteFile).not.toHaveBeenCalled()
    expect(mockRename).not.toHaveBeenCalled()
    expect(mockSetSetting).not.toHaveBeenCalled()
    expect(mockRm).toHaveBeenCalledWith(
      expect.stringMatching(/^C:\\\.locale-emulator-tmp-/),
      { recursive: true, force: true }
    )
  })

  it('rejects official zip containing path traversal or absolute entries without writing any files', async () => {
    mockGetShorekeeperConfig.mockReturnValue({ enabled: false, url: '' })
    mockHasStoredShorekeeperToken.mockReturnValue(false)

    for (const [placeholder, maliciousName] of [
      ['xx/evil.exe', '../evil.exe'],
      ['a/abs/evil.exe', '/xabs/evil.exe']
    ]) {
      jest.clearAllMocks()
      mockGetShorekeeperConfig.mockReturnValue({ enabled: false, url: '' })
      mockHasStoredShorekeeperToken.mockReturnValue(false)
      mockGetSettings.mockReturnValue({ localeEmulatorPath: '' })
      mockExistsSync.mockReturnValue(false)
      mockMkdir.mockResolvedValue(undefined)
      mockRm.mockResolvedValue(undefined)

      const baseZip = buildZipBuffer({
        'LEProc.exe': 'MZ-OFFICIAL',
        [placeholder]: 'EVIL'
      })
      const maliciousZip = Buffer.from(
        baseZip.toString('latin1').replaceAll(placeholder, maliciousName),
        'latin1'
      )
      mockNetFetch.mockResolvedValueOnce(makeResponse(200, maliciousZip))

      const result = await ensureLocaleEmulator({
        interactive: true,
        defenderCheckDelayMs: 0,
        officialRelease: {
          url: OFFICIAL_LOCALE_EMULATOR_URL,
          sha256: sha256(maliciousZip)
        }
      })

      expect(result.status).toBe('error')
      if (result.status === 'error') {
        expect(result.error).toMatch(/Unsafe zip entry path/i)
      }
      expect(mockWriteFile).not.toHaveBeenCalled()
      expect(mockRename).not.toHaveBeenCalled()
      expect(mockSetSetting).not.toHaveBeenCalled()
    }
  })

  it('handles 409 from Shorekeeper during NAS seeding without failing the official install', async () => {
    const zipBuf = buildZipBuffer({
      'LEProc.exe': 'MZ-OFFICIAL-LEPROC',
      'LEVersion.xml': '<LEVersion Version="2.5.0.1" />'
    })
    mockNetFetch.mockResolvedValueOnce(makeResponse(200, zipBuf))
    mockShorekeeperFetch.mockImplementation(
      async (endpoint: string, init?: RequestInit) => {
        if (endpoint === '/api/tools/locale-emulator/manifest') {
          return makeResponse(404, {})
        }
        if (init?.method === 'PUT') {
          return makeResponse(409, { error: 'Already exists' })
        }
        return makeResponse(500, { error: 'Should not reach commit' })
      }
    )

    const result = await ensureLocaleEmulator({
      interactive: true,
      defenderCheckDelayMs: 0,
      officialRelease: {
        url: OFFICIAL_LOCALE_EMULATOR_URL,
        sha256: sha256(zipBuf)
      }
    })

    expect(result).toEqual({
      status: 'ready',
      path: 'C:\\LocaleEmulator\\LEProc.exe',
      source: 'official'
    })
    const commitCalls = mockShorekeeperFetch.mock.calls.filter(
      ([ep]) => ep === '/api/tools/locale-emulator/commit'
    )
    expect(commitCalls).toHaveLength(0)
  })

  it('detects Windows Defender file removal after 2s, clears setting, and skips NAS seeding', async () => {
    jest.useFakeTimers()
    try {
      const zipBuf = buildZipBuffer({
        'LEProc.exe': 'MZ-OFFICIAL-LEPROC',
        'LoaderDll.dll': 'MZ-LOADER-DLL'
      })
      mockNetFetch.mockResolvedValueOnce(makeResponse(200, zipBuf))
      mockShorekeeperFetch.mockImplementation(async (endpoint: string) => {
        if (endpoint === '/api/tools/locale-emulator/manifest') {
          return makeResponse(404, {})
        }
        return makeResponse(200, { ok: true })
      })

      mockStat.mockImplementation(async (filePath: string) => {
        if (filePath.endsWith('LoaderDll.dll')) {
          const err = new Error('ENOENT') as NodeJS.ErrnoException
          err.code = 'ENOENT'
          throw err
        }
        return { isFile: () => true }
      })

      const ensurePromise = ensureLocaleEmulator({
        interactive: true,
        officialRelease: {
          url: OFFICIAL_LOCALE_EMULATOR_URL,
          sha256: sha256(zipBuf)
        }
      })

      await jest.advanceTimersByTimeAsync(DEFENDER_CHECK_DELAY_MS)
      const result = await ensurePromise

      expect(result).toEqual({
        status: 'error',
        error:
          'Windows Security removed LoaderDll.dll from C:\\LocaleEmulator. Allow it in Windows Security → Protection history, then try again.'
      })
      expect(mockSetSetting).toHaveBeenLastCalledWith('localeEmulatorPath', '')
      const putCalls = mockShorekeeperFetch.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === 'PUT'
      )
      expect(putCalls).toHaveLength(0)
    } finally {
      jest.useRealTimers()
    }
  })

  it('parses LEVersion.xml Version attribute while ignoring the XML prolog version', () => {
    expect(
      parseLeVersionXml(
        '<?xml version="1.0" encoding="utf-8"?><LEVersion Version="2.5.0.1" />'
      )
    ).toBe('2.5.0.1')
  })
})
