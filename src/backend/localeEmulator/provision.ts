import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type AdmZip from 'adm-zip'
import { net } from 'electron'
import CacheStore from 'backend/cache'
import { GlobalConfig } from 'backend/config'
import { sendFrontendMessage } from 'backend/ipc'
import { logInfo, logWarning, LogPrefix } from 'backend/logger'
import {
  getShorekeeperConfig,
  hasStoredShorekeeperToken,
  shorekeeperFetch
} from 'backend/shorekeeper/client'

export const DEFAULT_LOCALE_EMULATOR_DIR = 'C:\\LocaleEmulator'
export const LOCALE_EMULATOR_EXE = 'LEProc.exe'
export const OFFICIAL_LOCALE_EMULATOR_URL =
  'https://github.com/xupefei/Locale-Emulator/releases/download/v2.5.0.1/Locale.Emulator.2.5.0.1.zip'
export const OFFICIAL_LOCALE_EMULATOR_SHA256 =
  '808ff584426d52cc775ad6406da00622f454be95bd4c8fbca42eef4b7235ad5c'
export const OFFICIAL_LOCALE_EMULATOR_SIZE = 154135
export const OFFICIAL_DOWNLOAD_TIMEOUT_MS = 30_000
export const DEFENDER_CHECK_DELAY_MS = 2_000
const OFFICIAL_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'

export type LocaleEmulatorSource = 'existing' | 'shorekeeper' | 'official'

export interface LocaleEmulatorInstallMeta {
  version: string | null
  source: LocaleEmulatorSource
  installedAt: string
}

export interface EnsureLocaleEmulatorOptions {
  interactive: boolean
  /** @internal Test override for the post-move Defender check delay. */
  defenderCheckDelayMs?: number
  /** @internal Test override for the pinned official release URL and SHA-256. */
  officialRelease?: {
    url: string
    sha256: string
  }
}

export interface LocaleEmulatorManifestFile {
  relPath: string
  size: number
  sha256: string
}

export interface LocaleEmulatorManifest {
  version: string | null
  files: LocaleEmulatorManifestFile[]
}

export interface LocaleEmulatorProgress {
  done: number
  total: number
  current: string
}

export type EnsureLocaleEmulatorResult =
  | {
      status: 'ready'
      path: string
      source: LocaleEmulatorSource
      usedFallbackDir?: boolean
      fallbackReason?: string
    }
  | {
      status: 'unavailable'
      reason:
        | 'not-windows'
        | 'shorekeeper-not-configured'
        | 'shorekeeper-no-copy'
    }
  | {
      status: 'error'
      error: string
    }

export interface LocaleEmulatorStatus {
  path: string | null
  exists: boolean
  shorekeeperHasCopy: boolean | null
  version: string | null
  source: LocaleEmulatorSource | null
  installedAt: string | null
}

interface StagedLocaleEmulatorFile {
  relPath: string
  size: number
  sha256: string
  data: Buffer
}

const INSTALL_META_KEY = 'installMeta'
let installMetaStore: CacheStore<LocaleEmulatorInstallMeta> | null = null
let inFlightEnsure: Promise<EnsureLocaleEmulatorResult> | null = null

function getInstallMetaStore(): CacheStore<LocaleEmulatorInstallMeta> {
  if (!installMetaStore) {
    installMetaStore = new CacheStore<LocaleEmulatorInstallMeta>(
      'locale_emulator',
      null
    )
  }
  return installMetaStore
}

function readInstallMeta(): LocaleEmulatorInstallMeta | null {
  try {
    return getInstallMetaStore().get(INSTALL_META_KEY) ?? null
  } catch {
    return null
  }
}

function writeInstallMeta(meta: LocaleEmulatorInstallMeta): void {
  try {
    getInstallMetaStore().set(INSTALL_META_KEY, meta)
  } catch (error) {
    logWarning(
      `Failed to persist Locale Emulator metadata: ${error instanceof Error ? error.message : String(error)}`,
      LogPrefix.Backend
    )
  }
}

function clearInstallMeta(): void {
  try {
    getInstallMetaStore().delete(INSTALL_META_KEY)
  } catch {
    // Ignore store cleanup errors.
  }
}

export function parseLeVersionXml(xml: string): string | null {
  const withoutProlog = xml.replace(/<\?xml[\s\S]*?\?>/gi, '')
  const attrMatch = withoutProlog.match(/\bVersion\s*=\s*["']([^"']+)["']/i)
  if (attrMatch?.[1]?.trim()) {
    return attrMatch[1].trim()
  }
  const tagMatch = withoutProlog.match(
    /<Version>\s*([^<\s][^<]*)\s*<\/Version>/i
  )
  if (tagMatch?.[1]?.trim()) {
    return tagMatch[1].trim()
  }
  return null
}

function normalizeZipEntryRelPath(
  rawEntryName: string,
  isDirectory: boolean
): string | null {
  if (
    !rawEntryName ||
    rawEntryName.includes('\0') ||
    rawEntryName.startsWith('/') ||
    rawEntryName.startsWith('\\') ||
    /^[a-zA-Z]:/.test(rawEntryName)
  ) {
    return null
  }
  const normalized = rawEntryName.replace(/\\/g, '/')
  const trimmed = isDirectory ? normalized.replace(/\/+$/, '') : normalized
  if (isDirectory && trimmed === '') {
    return ''
  }
  if (!isSafeRelPath(trimmed)) {
    return null
  }
  return trimmed
}

function extractVersionFromFiles(
  files: StagedLocaleEmulatorFile[],
  fallbackVersion: string | null = null
): string | null {
  const versionFile = files.find(
    (file) => file.relPath.toLowerCase() === 'leversion.xml'
  )
  if (versionFile) {
    const parsed = parseLeVersionXml(versionFile.data.toString('utf8'))
    if (parsed) {
      return parsed
    }
  }
  return fallbackVersion
}

async function seedShorekeeperLocaleEmulator(
  files: StagedLocaleEmulatorFile[]
): Promise<void> {
  try {
    for (const file of files) {
      const putRes = await shorekeeperFetch(
        `/api/tools/locale-emulator/file?path=${encodeURIComponent(file.relPath)}`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: new Uint8Array(file.data)
        }
      )
      if (putRes.status === 409) {
        logInfo(
          'Shorekeeper already has a Locale Emulator copy; skipping upload',
          LogPrefix.Backend
        )
        return
      }
      if (!putRes.ok) {
        logWarning(
          `Failed to upload ${file.relPath} to Shorekeeper (HTTP ${putRes.status})`,
          LogPrefix.Backend
        )
        return
      }
    }

    const commitRes = await shorekeeperFetch(
      '/api/tools/locale-emulator/commit',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: files.map((file) => ({
            relPath: file.relPath,
            sha256: file.sha256
          }))
        })
      }
    )

    if (commitRes.status === 409) {
      logInfo(
        'Shorekeeper already has a Locale Emulator copy; commit skipped',
        LogPrefix.Backend
      )
      return
    }
    if (!commitRes.ok) {
      logWarning(
        `Failed to commit Locale Emulator to Shorekeeper (HTTP ${commitRes.status})`,
        LogPrefix.Backend
      )
      return
    }

    logInfo(
      `Seeded Locale Emulator (${files.length} files) to Shorekeeper`,
      LogPrefix.Backend
    )
  } catch (error) {
    logWarning(
      `Failed to seed Locale Emulator to Shorekeeper: ${error instanceof Error ? error.message : String(error)}`,
      LogPrefix.Backend
    )
  }
}

async function fetchOfficialZip(url: string): Promise<Buffer> {
  const controller = new AbortController()
  const timeout = setTimeout(
    () => controller.abort(),
    OFFICIAL_DOWNLOAD_TIMEOUT_MS
  )
  try {
    const res = await net.fetch(url, {
      headers: {
        'User-Agent': OFFICIAL_USER_AGENT
      },
      signal: controller.signal
    })
    if (!res.ok) {
      throw new Error(
        `Official Locale Emulator download failed (HTTP ${res.status})`
      )
    }
    return Buffer.from(await res.arrayBuffer())
  } finally {
    clearTimeout(timeout)
  }
}

function emitProgress(progress: LocaleEmulatorProgress): void {
  // FrontendMessages typing for 'localeEmulator.progress' is wired in src/common/types/ipc.ts.
  ;(sendFrontendMessage as (channel: string, ...args: unknown[]) => boolean)(
    'localeEmulator.progress',
    progress
  )
}

function isSafeRelPath(relPath: string): boolean {
  if (
    !relPath ||
    relPath.startsWith('/') ||
    relPath.includes('\\') ||
    relPath.includes('\0')
  ) {
    return false
  }
  return relPath
    .split('/')
    .every(
      (segment) => segment.length > 0 && segment !== '.' && segment !== '..'
    )
}

function isShorekeeperConfigured(): boolean {
  const cfg = getShorekeeperConfig()
  return Boolean(cfg.enabled && cfg.url && hasStoredShorekeeperToken())
}

function isPermissionError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  return code === 'EACCES' || code === 'EPERM' || code === 'EROFS'
}

async function moveTempDirToTarget(
  tempDir: string,
  targetDir: string,
  files: LocaleEmulatorManifestFile[]
): Promise<void> {
  if (!existsSync(targetDir)) {
    await rename(tempDir, targetDir)
    return
  }

  for (const file of files) {
    const segments = file.relPath.split('/')
    const srcPath = path.win32.join(tempDir, ...segments)
    const destPath = path.win32.join(targetDir, ...segments)
    await mkdir(path.win32.dirname(destPath), { recursive: true })
    await rename(srcPath, destPath)
  }
  await rm(tempDir, { recursive: true, force: true })
}

async function runEnsureLocaleEmulator(
  options: EnsureLocaleEmulatorOptions
): Promise<EnsureLocaleEmulatorResult> {
  if (process.platform !== 'win32') {
    return { status: 'unavailable', reason: 'not-windows' }
  }

  const configuredPath = GlobalConfig.get()
    .getSettings()
    .localeEmulatorPath?.trim()
  if (configuredPath && existsSync(configuredPath)) {
    return { status: 'ready', path: configuredPath, source: 'existing' }
  }

  const defaultExePath = path.win32.join(
    DEFAULT_LOCALE_EMULATOR_DIR,
    LOCALE_EMULATOR_EXE
  )
  if (existsSync(defaultExePath)) {
    GlobalConfig.get().setSetting('localeEmulatorPath', defaultExePath)
    logInfo(
      `Reusing existing Locale Emulator at ${defaultExePath}`,
      LogPrefix.Backend
    )
    return { status: 'ready', path: defaultExePath, source: 'existing' }
  }

  const shorekeeperConfigured = isShorekeeperConfigured()
  let shorekeeperManifest: LocaleEmulatorManifest | null = null

  if (shorekeeperConfigured) {
    try {
      const manifestRes = await shorekeeperFetch(
        '/api/tools/locale-emulator/manifest'
      )
      if (manifestRes.status === 404) {
        shorekeeperManifest = null
      } else if (!manifestRes.ok) {
        return {
          status: 'error',
          error: `Shorekeeper manifest request failed (HTTP ${manifestRes.status})`
        }
      } else {
        const candidate = (await manifestRes.json()) as LocaleEmulatorManifest
        const hasValidLeProc =
          Array.isArray(candidate?.files) &&
          candidate.files.length > 0 &&
          candidate.files.some(
            (file) =>
              file.relPath.toLowerCase() === LOCALE_EMULATOR_EXE.toLowerCase()
          )
        shorekeeperManifest = hasValidLeProc ? candidate : null
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        status: 'error',
        error: `Failed to fetch Locale Emulator manifest: ${message}`
      }
    }
  }

  const tempSuffix = `.locale-emulator-tmp-${randomBytes(6).toString('hex')}`
  let targetDir = DEFAULT_LOCALE_EMULATOR_DIR
  let tempDir = path.win32.join('C:\\', tempSuffix)
  let usedFallbackDir = false
  let fallbackReason: string | undefined

  try {
    await mkdir(tempDir, { recursive: true })
  } catch (error) {
    if (!isPermissionError(error)) {
      const message = error instanceof Error ? error.message : String(error)
      return {
        status: 'error',
        error: `Failed to create staging directory: ${message}`
      }
    }

    const localAppData = process.env.LOCALAPPDATA?.trim()
    if (!localAppData) {
      return {
        status: 'error',
        error: 'C:\\ is not writable and LOCALAPPDATA is not set'
      }
    }

    usedFallbackDir = true
    fallbackReason =
      'C:\\ is not writable; fell back to %LOCALAPPDATA%\\LocaleEmulator'
    targetDir = path.win32.join(localAppData, 'LocaleEmulator')
    const fallbackExePath = path.win32.join(targetDir, LOCALE_EMULATOR_EXE)
    if (existsSync(fallbackExePath)) {
      GlobalConfig.get().setSetting('localeEmulatorPath', fallbackExePath)
      logInfo(
        `Reusing existing Locale Emulator at ${fallbackExePath}`,
        LogPrefix.Backend
      )
      return {
        status: 'ready',
        path: fallbackExePath,
        source: 'existing',
        usedFallbackDir,
        fallbackReason
      }
    }

    tempDir = path.win32.join(localAppData, tempSuffix)
    try {
      await mkdir(tempDir, { recursive: true })
    } catch (fallbackError) {
      const message =
        fallbackError instanceof Error
          ? fallbackError.message
          : String(fallbackError)
      return {
        status: 'error',
        error: `Failed to create fallback staging directory: ${message}`
      }
    }
  }

  let tempMoved = false
  try {
    const stagedFiles: StagedLocaleEmulatorFile[] = []
    let source: 'shorekeeper' | 'official'
    let leProcRelPath: string
    let manifestVersion: string | null = null

    if (shorekeeperManifest) {
      source = 'shorekeeper'
      manifestVersion = shorekeeperManifest.version ?? null
      const leProcEntry = shorekeeperManifest.files.find(
        (file) =>
          file.relPath.toLowerCase() === LOCALE_EMULATOR_EXE.toLowerCase()
      )!
      leProcRelPath = leProcEntry.relPath

      const total = shorekeeperManifest.files.length
      let done = 0

      for (const file of shorekeeperManifest.files) {
        if (!isSafeRelPath(file.relPath)) {
          return {
            status: 'error',
            error: `Unsafe file path in manifest: ${file.relPath}`
          }
        }

        emitProgress({ done, total, current: file.relPath })

        const res = await shorekeeperFetch(
          `/api/tools/locale-emulator/file?path=${encodeURIComponent(file.relPath)}`
        )
        if (!res.ok) {
          return {
            status: 'error',
            error: `Failed to download ${file.relPath} (HTTP ${res.status})`
          }
        }

        const buf = Buffer.from(await res.arrayBuffer())
        const actualHash = createHash('sha256').update(buf).digest('hex')
        if (actualHash.toLowerCase() !== String(file.sha256).toLowerCase()) {
          logWarning(
            `Locale Emulator hash mismatch for ${file.relPath}: expected ${file.sha256}, got ${actualHash}`,
            LogPrefix.Backend
          )
          return {
            status: 'error',
            error: `SHA-256 mismatch for ${file.relPath}`
          }
        }

        const destPath = path.win32.join(tempDir, ...file.relPath.split('/'))
        await mkdir(path.win32.dirname(destPath), { recursive: true })
        await writeFile(destPath, buf)

        stagedFiles.push({
          relPath: file.relPath,
          size: buf.length,
          sha256: actualHash,
          data: buf
        })

        done += 1
      }

      emitProgress({ done: total, total, current: '' })
    } else {
      source = 'official'
      const officialUrl =
        options.officialRelease?.url ?? OFFICIAL_LOCALE_EMULATOR_URL
      const expectedSha256 =
        options.officialRelease?.sha256 ?? OFFICIAL_LOCALE_EMULATOR_SHA256

      emitProgress({
        done: 0,
        total: 1,
        current: 'Locale.Emulator.2.5.0.1.zip'
      })

      const zipBuf = await fetchOfficialZip(officialUrl)
      const actualZipHash = createHash('sha256').update(zipBuf).digest('hex')
      if (actualZipHash.toLowerCase() !== expectedSha256.toLowerCase()) {
        logWarning(
          `Official Locale Emulator archive hash mismatch: expected ${expectedSha256}, got ${actualZipHash}`,
          LogPrefix.Backend
        )
        return {
          status: 'error',
          error: 'SHA-256 mismatch for official Locale Emulator archive'
        }
      }

      const { default: AdmZip } = await import('adm-zip')
      const zip = new AdmZip(zipBuf)
      const entries = zip.getEntries()
      const validatedFileEntries: Array<{
        relPath: string
        entry: AdmZip.IZipEntry
      }> = []

      for (const entry of entries) {
        const relPath = normalizeZipEntryRelPath(
          entry.entryName,
          entry.isDirectory
        )
        if (relPath === null) {
          return {
            status: 'error',
            error: `Unsafe zip entry path: ${entry.entryName}`
          }
        }
        if (!entry.isDirectory && relPath) {
          validatedFileEntries.push({ relPath, entry })
        }
      }

      const leProcEntry = validatedFileEntries.find(
        (item) =>
          item.relPath.toLowerCase() === LOCALE_EMULATOR_EXE.toLowerCase()
      )
      if (!leProcEntry) {
        return {
          status: 'error',
          error: 'Official Locale Emulator archive is missing LEProc.exe'
        }
      }
      leProcRelPath = leProcEntry.relPath

      const total = validatedFileEntries.length
      let done = 0
      for (const { relPath, entry } of validatedFileEntries) {
        emitProgress({ done, total, current: relPath })
        const data = entry.getData()
        const destPath = path.win32.join(tempDir, ...relPath.split('/'))
        await mkdir(path.win32.dirname(destPath), { recursive: true })
        await writeFile(destPath, data)

        stagedFiles.push({
          relPath,
          size: data.length,
          sha256: createHash('sha256').update(data).digest('hex'),
          data
        })
        done += 1
      }

      emitProgress({ done: total, total, current: '' })
    }

    const finalExePath = path.win32.join(targetDir, leProcRelPath)
    if (existsSync(finalExePath)) {
      GlobalConfig.get().setSetting('localeEmulatorPath', finalExePath)
      return {
        status: 'ready',
        path: finalExePath,
        source: 'existing',
        ...(usedFallbackDir ? { usedFallbackDir, fallbackReason } : {})
      }
    }

    await moveTempDirToTarget(tempDir, targetDir, stagedFiles)
    tempMoved = true

    GlobalConfig.get().setSetting('localeEmulatorPath', finalExePath)

    const defenderDelayMs =
      options.defenderCheckDelayMs ?? DEFENDER_CHECK_DELAY_MS
    if (defenderDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, defenderDelayMs))
    }

    for (const file of stagedFiles) {
      const destPath = path.win32.join(targetDir, ...file.relPath.split('/'))
      try {
        await stat(destPath)
      } catch {
        GlobalConfig.get().setSetting('localeEmulatorPath', '')
        clearInstallMeta()
        logWarning(
          `Windows Security removed ${file.relPath} from ${targetDir}`,
          LogPrefix.Backend
        )
        return {
          status: 'error',
          error: `Windows Security removed ${file.relPath} from ${targetDir}. Allow it in Windows Security → Protection history, then try again.`
        }
      }
    }

    const version = extractVersionFromFiles(stagedFiles, manifestVersion)
    writeInstallMeta({
      version,
      source,
      installedAt: new Date().toISOString()
    })

    if (source === 'official' && shorekeeperConfigured) {
      await seedShorekeeperLocaleEmulator(stagedFiles)
    }

    logInfo(
      `Provisioned Locale Emulator (${options.interactive ? 'interactive' : 'background'}, ${source}) to ${finalExePath}`,
      LogPrefix.Backend
    )

    return {
      status: 'ready',
      path: finalExePath,
      source,
      ...(usedFallbackDir ? { usedFallbackDir, fallbackReason } : {})
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return {
      status: 'error',
      error: `Failed to provision Locale Emulator: ${message}`
    }
  } finally {
    if (!tempMoved) {
      await rm(tempDir, { recursive: true, force: true }).catch(() => {})
    }
  }
}

export async function ensureLocaleEmulator(
  options: EnsureLocaleEmulatorOptions
): Promise<EnsureLocaleEmulatorResult> {
  if (inFlightEnsure) {
    return inFlightEnsure
  }
  inFlightEnsure = runEnsureLocaleEmulator(options).finally(() => {
    inFlightEnsure = null
  })
  return inFlightEnsure
}

export async function getLocaleEmulatorStatus(): Promise<LocaleEmulatorStatus> {
  const configuredPath =
    GlobalConfig.get().getSettings().localeEmulatorPath?.trim() || null
  const exists = Boolean(configuredPath && existsSync(configuredPath))
  const meta = exists ? readInstallMeta() : null
  const metaFields = {
    version: meta?.version ?? null,
    source: meta?.source ?? null,
    installedAt: meta?.installedAt ?? null
  }

  if (!isShorekeeperConfigured()) {
    return {
      path: configuredPath,
      exists,
      shorekeeperHasCopy: null,
      ...metaFields
    }
  }

  try {
    const res = await shorekeeperFetch('/api/tools/locale-emulator/manifest')
    if (res.ok) {
      return {
        path: configuredPath,
        exists,
        shorekeeperHasCopy: true,
        ...metaFields
      }
    }
    if (res.status === 404) {
      return {
        path: configuredPath,
        exists,
        shorekeeperHasCopy: false,
        ...metaFields
      }
    }
    return {
      path: configuredPath,
      exists,
      shorekeeperHasCopy: null,
      ...metaFields
    }
  } catch {
    return {
      path: configuredPath,
      exists,
      shorekeeperHasCopy: null,
      ...metaFields
    }
  }
}
