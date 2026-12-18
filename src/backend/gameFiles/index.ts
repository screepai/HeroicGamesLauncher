import { lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { GameInfo, Runner } from 'common/types'
import type {
  GameFilesHistoryResponse,
  GameFilesListResponse,
  GameFilesOpResponse,
  GameFilesOpenResponse,
  GameFilesProvider,
  GameFilesSource,
  GameFilesSourcesResponse
} from 'common/types/gameFiles'
import type { ShorekeeperCatalogResponse } from 'common/types/shorekeeper'
import {
  getShorekeeperConfig,
  hasStoredShorekeeperToken,
  shorekeeperFetch
} from 'backend/shorekeeper/client'
import { libraryManagerMap } from 'backend/storeManagers'
import { showItemInFolder } from 'backend/utils'
import {
  LocalGameFilesProvider,
  type LocalGameFilesProviderOptions
} from './localProvider'
import {
  NasGameFilesProvider,
  type NasGameFilesProviderOptions
} from './nasProvider'
import { isInsideShorekeeperNasMount, naturalCompareNames } from './pathSafety'
import { isGameRunning, withGameFileOperation } from './runningGuard'

const DEFAULT_SOURCES_TIMEOUT_MS = 5000

export function resolveGameRootFromInfo(
  gameInfo: GameInfo | undefined,
  runner: Runner
): string | null {
  if (!gameInfo) return null

  const installPath = gameInfo.install?.install_path?.trim()
  if (installPath) {
    return installPath
  }

  if (runner === 'sideload') {
    const executable = gameInfo.install?.executable?.trim()
    if (executable) {
      return dirname(executable)
    }
  }

  return null
}

function lookupGameInfo(appName: string, runner: Runner): GameInfo | undefined {
  const manager = libraryManagerMap[runner]
  if (!manager) return undefined

  try {
    const fromGame = manager.getGame(appName)?.getGameInfo()
    if (fromGame && (fromGame.app_name || fromGame.install)) {
      return fromGame
    }
  } catch {
    // Fall back to library manager getGameInfo.
  }

  try {
    const fromManager = manager.getGameInfo(appName)
    if (fromManager && (fromManager.app_name || fromManager.install)) {
      return fromManager
    }
  } catch {
    // Not found.
  }

  return undefined
}

export function createLocalGameFilesProviderForGame(
  appName: string,
  runner: Runner,
  overrides?: Partial<
    Omit<LocalGameFilesProviderOptions, 'appName' | 'runner' | 'gameRoot'>
  >
):
  | { ok: true; provider: LocalGameFilesProvider }
  | { ok: false; error: string } {
  const gameInfo = lookupGameInfo(appName, runner)
  if (!gameInfo) {
    return {
      ok: false,
      error: `Game not found in library: ${runner}/${appName}`
    }
  }

  const gameRoot = resolveGameRootFromInfo(gameInfo, runner)
  if (!gameRoot) {
    return {
      ok: false,
      error: `Install folder could not be resolved for ${gameInfo.title || appName}`
    }
  }

  return {
    ok: true,
    provider: new LocalGameFilesProvider({
      appName,
      runner,
      gameRoot,
      gameInfo,
      ...overrides
    })
  }
}

export function createNasGameFilesProviderForGame(
  appName: string,
  runner: Runner,
  overrides?: Partial<
    Omit<NasGameFilesProviderOptions, 'appName' | 'runner' | 'gameId'>
  >
): { ok: true; provider: NasGameFilesProvider } | { ok: false; error: string } {
  const gameInfo = lookupGameInfo(appName, runner)
  if (!gameInfo) {
    return {
      ok: false,
      error: `Game not found in library: ${runner}/${appName}`
    }
  }

  const sk = gameInfo.shorekeeper
  if (!sk?.id) {
    return {
      ok: false,
      error: 'Not on Shorekeeper'
    }
  }

  return {
    ok: true,
    provider: new NasGameFilesProvider({
      appName,
      runner,
      gameId: sk.id,
      relativePath: sk.relativePath,
      gameInfo,
      ...overrides
    })
  }
}

function resolveProviderForSource(
  appName: string,
  runner: Runner,
  source: GameFilesSource = 'local'
): { ok: true; provider: GameFilesProvider } | { ok: false; error: string } {
  if (source === 'nas') {
    return createNasGameFilesProviderForGame(appName, runner)
  }
  return createLocalGameFilesProviderForGame(appName, runner)
}

export interface GetGameFilesSourcesOptions {
  fetchFn?: typeof shorekeeperFetch
  smbMountPath?: string
  catalogTimeoutMs?: number
}

export async function getGameFilesSources(
  appName: string,
  runner: Runner,
  options?: GetGameFilesSourcesOptions
): Promise<GameFilesSourcesResponse> {
  const gameInfo = lookupGameInfo(appName, runner)

  let local: GameFilesSourcesResponse['local']
  if (!gameInfo) {
    local = { available: false, reason: 'Not installed' }
  } else if (gameInfo.shorekeeper?.mode === 'nas-direct') {
    local = {
      available: false,
      reason: 'Runs from the NAS — use the NAS copy'
    }
  } else {
    const gameRoot = resolveGameRootFromInfo(gameInfo, runner)
    if (!gameInfo.is_installed || !gameRoot) {
      local = { available: false, reason: 'Not installed' }
    } else if (
      await isInsideShorekeeperNasMount(gameRoot, options?.smbMountPath)
    ) {
      local = {
        available: false,
        reason: 'Runs from the NAS — use the NAS copy'
      }
    } else {
      local = { available: true, rootLabel: gameRoot }
    }
  }

  let nas: GameFilesSourcesResponse['nas']
  const sk = gameInfo?.shorekeeper
  if (!sk?.id) {
    nas = { available: false, reason: 'Not on Shorekeeper' }
  } else {
    const cfg = getShorekeeperConfig()
    const isConfigured = Boolean(
      cfg.enabled && cfg.url && hasStoredShorekeeperToken()
    )
    if (!isConfigured) {
      nas = { available: false, reason: 'Shorekeeper offline' }
    } else {
      const fetchFn = options?.fetchFn ?? shorekeeperFetch
      const timeoutMs = options?.catalogTimeoutMs ?? DEFAULT_SOURCES_TIMEOUT_MS
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), timeoutMs)
      timer.unref?.()

      try {
        const res = await fetchFn('/api/catalog', {
          signal: controller.signal
        })
        if (!res.ok) {
          nas = { available: false, reason: 'Shorekeeper offline' }
        } else {
          const catalog = (await res.json()) as ShorekeeperCatalogResponse
          const items = Array.isArray(catalog?.items) ? catalog.items : []
          const entry = items.find((item) => item.id === sk.id)
          if (!entry) {
            nas = { available: false, reason: 'Not on Shorekeeper' }
          } else if (entry.isArchive) {
            nas = {
              available: false,
              reason: 'Stored as an archive on the NAS'
            }
          } else {
            nas = {
              available: true,
              rootLabel: entry.relativePath || sk.relativePath
            }
          }
        }
      } catch {
        nas = { available: false, reason: 'Shorekeeper offline' }
      } finally {
        clearTimeout(timer)
      }
    }
  }

  return { local, nas }
}

export interface ApplyToLocalOptions {
  localOverrides?: Partial<
    Omit<LocalGameFilesProviderOptions, 'appName' | 'runner' | 'gameRoot'>
  >
  nasOverrides?: Partial<
    Omit<NasGameFilesProviderOptions, 'appName' | 'runner' | 'gameId'>
  >
  tempRootDir?: string
}

export async function applyNasGameFilesOpToLocal(
  appName: string,
  runner: Runner,
  nasOpId: string,
  options?: ApplyToLocalOptions
): Promise<GameFilesOpResponse> {
  const localResolved = createLocalGameFilesProviderForGame(
    appName,
    runner,
    options?.localOverrides
  )
  if (!localResolved.ok) return localResolved

  const nasResolved = createNasGameFilesProviderForGame(
    appName,
    runner,
    options?.nasOverrides
  )
  if (!nasResolved.ok) return nasResolved

  const gameInfo = lookupGameInfo(appName, runner)
  const runningCheck = options?.localOverrides?.isRunningCheck ?? isGameRunning

  try {
    return await withGameFileOperation(
      appName,
      'Applying NAS changes to local copy',
      async ({ token }) => {
        const detailsRes =
          await nasResolved.provider.getCopyInOpDetails(nasOpId)
        if (!detailsRes.ok) return detailsRes

        const { destRelDir, writtenFiles, createdDirs } = detailsRes.details
        if (writtenFiles.length === 0 && createdDirs.length === 0) {
          return { ok: false, error: 'NAS operation wrote no files' }
        }

        const tempDir = await mkdtemp(
          join(options?.tempRootDir ?? tmpdir(), 'heroic-gamefiles-apply-')
        )

        try {
          let targetDestRelDir = ''
          let stripPrefix = ''

          if (destRelDir) {
            const prefix = `${destRelDir}/`
            const allUnderDest =
              writtenFiles.every((p) => p.startsWith(prefix)) &&
              createdDirs.every((p) => p.startsWith(prefix))
            if (allUnderDest) {
              const localDest =
                await localResolved.provider.resolveTargetPath(destRelDir)
              if (localDest.ok) {
                try {
                  const st = await lstat(localDest.absPath)
                  if (!st.isSymbolicLink() && st.isDirectory()) {
                    targetDestRelDir = destRelDir
                    stripPrefix = prefix
                  }
                } catch {
                  // Fall back to copying relative to game root.
                }
              }
            }
          }

          const toTempRel = (rel: string): string =>
            stripPrefix && rel.startsWith(stripPrefix)
              ? rel.slice(stripPrefix.length)
              : rel

          for (const dirRel of createdDirs) {
            const rel = toTempRel(dirRel)
            if (!rel) continue
            await mkdir(join(tempDir, ...rel.split('/')), { recursive: true })
          }

          for (const fileRel of writtenFiles) {
            const rel = toTempRel(fileRel)
            const localTempFile = join(tempDir, ...rel.split('/'))
            await nasResolved.provider.downloadRawFile(fileRel, localTempFile)
          }

          const topEntries = await readdir(tempDir)
          topEntries.sort(naturalCompareNames)
          if (topEntries.length === 0) {
            return {
              ok: false,
              error: 'No files downloaded from NAS operation'
            }
          }

          const sourcePaths = topEntries.map((name) => join(tempDir, name))
          return await localResolved.provider.copyIn(
            sourcePaths,
            targetDestRelDir,
            { lockToken: token }
          )
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : String(error)
          }
        } finally {
          await rm(tempDir, { recursive: true, force: true }).catch(
            () => undefined
          )
        }
      },
      { game: gameInfo, isRunningCheck: runningCheck }
    )
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function listGameFiles(
  appName: string,
  runner: Runner,
  relDir: string,
  source: GameFilesSource = 'local'
): Promise<GameFilesListResponse> {
  const resolved = resolveProviderForSource(appName, runner, source)
  if (!resolved.ok) return resolved
  return resolved.provider.list(relDir)
}

export async function copyInGameFiles(
  appName: string,
  runner: Runner,
  sources: string[],
  destRelDir: string,
  source: GameFilesSource = 'local'
): Promise<GameFilesOpResponse> {
  const resolved = resolveProviderForSource(appName, runner, source)
  if (!resolved.ok) return resolved
  return resolved.provider.copyIn(sources, destRelDir)
}

export async function moveGameFile(
  appName: string,
  runner: Runner,
  fromRel: string,
  toRelDir: string,
  source: GameFilesSource = 'local'
): Promise<GameFilesOpResponse> {
  const resolved = resolveProviderForSource(appName, runner, source)
  if (!resolved.ok) return resolved
  return resolved.provider.move(fromRel, toRelDir)
}

export async function renameGameFile(
  appName: string,
  runner: Runner,
  rel: string,
  newName: string,
  source: GameFilesSource = 'local'
): Promise<GameFilesOpResponse> {
  const resolved = resolveProviderForSource(appName, runner, source)
  if (!resolved.ok) return resolved
  return resolved.provider.rename(rel, newName)
}

export async function createGameFilesFolder(
  appName: string,
  runner: Runner,
  relDir: string,
  name: string,
  source: GameFilesSource = 'local'
): Promise<GameFilesOpResponse> {
  const resolved = resolveProviderForSource(appName, runner, source)
  if (!resolved.ok) return resolved
  return resolved.provider.createFolder(relDir, name)
}

export async function undoGameFilesOp(
  appName: string,
  runner: Runner,
  opId: string,
  source: GameFilesSource = 'local'
): Promise<GameFilesOpResponse> {
  const resolved = resolveProviderForSource(appName, runner, source)
  if (!resolved.ok) return resolved
  return resolved.provider.undo(opId)
}

export async function getGameFilesHistory(
  appName: string,
  runner: Runner,
  source: GameFilesSource = 'local'
): Promise<GameFilesHistoryResponse> {
  const resolved = resolveProviderForSource(appName, runner, source)
  if (!resolved.ok) return resolved
  return resolved.provider.history()
}

export async function openGameFileInFileManager(
  appName: string,
  runner: Runner,
  relPath: string,
  source: GameFilesSource = 'local'
): Promise<GameFilesOpenResponse> {
  if (source === 'nas') {
    const resolved = createNasGameFilesProviderForGame(appName, runner)
    if (!resolved.ok) return resolved
    const target = await resolved.provider.resolveSmbPath(relPath)
    if (!target.ok) return target
    showItemInFolder(target.absPath)
    return { ok: true }
  }

  const resolved = createLocalGameFilesProviderForGame(appName, runner)
  if (!resolved.ok) return resolved
  const target = await resolved.provider.resolveTargetPath(relPath)
  if (!target.ok) return target
  showItemInFolder(target.absPath)
  return { ok: true }
}

export { LocalGameFilesProvider } from './localProvider'
export type { LocalGameFilesProviderOptions } from './localProvider'
export { NasGameFilesProvider } from './nasProvider'
export type {
  NasCopyInOpDetails,
  NasGameFilesProviderOptions
} from './nasProvider'
