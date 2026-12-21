import { ExecResult, GameInfo } from 'common/types'
import { existsSync, readFileSync, readdirSync } from 'graceful-fs'
import { join } from 'path'
import { libraryStore } from './electronStores'
import { logWarning, LogPrefix } from 'backend/logger'
import { getMigratedExecutablePath } from 'backend/utils'
import { addShortcuts } from 'backend/shortcuts/shortcuts/shortcuts'
import { sendFrontendMessage } from 'backend/ipc'
import { isMac, isWindows } from 'backend/constants/environment'
import { gamesConfigPath } from 'backend/constants/paths'
import { GameConfig } from 'backend/game_config'
import { GlobalConfig } from 'backend/config'
import { LibraryManager, RunnerBackupPaths } from 'common/types/game_manager'
import { BACKUP_PATHS } from 'backend/importExport/constants'
import { sideloadLibraryPath } from './constants'
import SideloadGame from './games'
import { getExecutableDir } from './pathStyle'
import { getVnEngineForGame, isJapaneseEngine } from 'backend/vn_engine/detect'
import { ensureLocaleEmulator } from 'backend/localeEmulator/provision'
import {
  backupMetadata,
  inspectMetadataBackup,
  restoreMetadata
} from './metadataBackup'
import type {
  BackupSideloadLibraryMetadataOptions,
  InspectSideloadLibraryMetadataBackupResult,
  RestoreSideloadLibraryMetadataOptions,
  RestoreSideloadLibraryMetadataResult
} from './metadataBackup'

function hasExplicitJpLocale(appName: string): boolean {
  const configFilePath = join(gamesConfigPath, `${appName}.json`)
  if (!existsSync(configFilePath)) {
    return false
  }
  try {
    const parsed = JSON.parse(readFileSync(configFilePath, 'utf-8')) as Record<
      string,
      unknown
    >
    const gameSettings = parsed?.[appName]
    return (
      Boolean(gameSettings) &&
      typeof gameSettings === 'object' &&
      Object.prototype.hasOwnProperty.call(gameSettings, 'jpLocale') &&
      (gameSettings as Record<string, unknown>).jpLocale !== undefined
    )
  } catch {
    return false
  }
}

export async function applyDefaultJpLocale(appName: string): Promise<void> {
  if (!gamesConfigPath || hasExplicitJpLocale(appName)) {
    return
  }
  // On Windows the JP locale launches through Locale Emulator; without its
  // path configured the launch is refused, so try provisioning it first.
  if (isWindows && !GlobalConfig.get().getSettings().localeEmulatorPath) {
    const result = await ensureLocaleEmulator({ interactive: false })
    if (result.status !== 'ready') {
      return
    }
  }
  const gameConfig = GameConfig.get(appName)
  if (!gameConfig.config) {
    gameConfig.config = await gameConfig.getSettings()
  }
  gameConfig.setSetting('jpLocale', true)
}

export default class SideloadLibraryManager implements LibraryManager {
  init = () => Promise.resolve()

  getGame(id: string): SideloadGame {
    return new SideloadGame(id)
  }

  addNewApp({
    app_name,
    title,
    install: { executable, platform, install_path },
    art_cover,
    art_square,
    browserUrl,
    is_installed = true,
    canRunOffline: providedCanRunOffline,
    description,
    customUserAgent,
    launchFullScreen,
    isVisualNovel,
    presetId,
    sourcePresetId,
    storeGameId,
    launchUrl,
    folder_name: providedFolderName
  }: GameInfo): void {
    const current = libraryStore.get('games', [])
    const gameIndex = current.findIndex((value) => value.app_name === app_name)
    const installedAt =
      gameIndex === -1
        ? new Date().toISOString()
        : current[gameIndex].install.installed_at
    const game: GameInfo = {
      runner: 'sideload',
      app_name,
      title,
      install: {
        executable,
        installed_at: installedAt,
        platform,
        is_dlc: false,
        install_path
      },
      folder_name:
        providedFolderName ??
        (executable !== undefined ? getExecutableDir(executable) : undefined),
      art_cover,
      is_installed: is_installed !== undefined ? is_installed : true,
      art_square,
      canRunOffline: providedCanRunOffline ?? !browserUrl,
      browserUrl,
      description,
      customUserAgent,
      launchFullScreen,
      isVisualNovel,
      ...(presetId ? { presetId } : {}),
      ...(sourcePresetId ? { sourcePresetId } : {}),
      ...(storeGameId ? { storeGameId } : {}),
      ...(launchUrl ? { launchUrl } : {})
    }

    if (isMac && executable?.endsWith('.app')) {
      const macAppExecutable = readdirSync(
        join(executable, 'Contents', 'MacOS')
      )[0]
      game.install.executable = join(
        executable,
        'Contents',
        'MacOS',
        macAppExecutable
      )
    }

    // edit app in case it exists
    const editedShorekeeperGame =
      gameIndex !== -1 && Boolean(current[gameIndex].shorekeeper)
    if (gameIndex !== -1) {
      current[gameIndex] = { ...current[gameIndex], ...game }
    } else {
      current.push(game)
    }

    // Persist before creating shortcuts: addShortcuts reads the game info back
    // from the store, so it has to exist first.
    libraryStore.set('games', current)

    if (editedShorekeeperGame) {
      void import('backend/shorekeeper/sync')
        .then(({ scheduleShorekeeperMetadataSync }) =>
          scheduleShorekeeperMetadataSync()
        )
        .catch(() => undefined)
    }

    if (gameIndex === -1) {
      void addShortcuts(new SideloadGame(app_name)).catch((error) => {
        logWarning(['Failed to add shortcuts:', error], LogPrefix.Sideload)
      })

      void getVnEngineForGame(game)
        .then(async ({ engine, isVnEngine }) => {
          if (!isVnEngine) {
            return
          }
          if (isVisualNovel === undefined) {
            const latest = libraryStore.get('games', [])
            const idx = latest.findIndex((value) => value.app_name === app_name)
            if (idx !== -1 && latest[idx].isVisualNovel === undefined) {
              const updated = [...latest]
              updated[idx] = { ...latest[idx], isVisualNovel: true }
              libraryStore.set('games', updated)
              sendFrontendMessage('refreshLibrary', 'sideload')
            }
          }
          if (isJapaneseEngine(engine)) {
            await applyDefaultJpLocale(app_name)
          }
        })
        .catch((error) => {
          logWarning(
            ['Failed to detect VN engine for sideloaded game:', error],
            LogPrefix.Sideload
          )
        })
    }

    sendFrontendMessage('refreshLibrary', 'sideload')

    return
  }

  installState() {
    logWarning(`installState not implemented on Sideload Library Manager`)
  }

  async refresh() {
    logWarning(`refresh not implemented on Sideload Library Manager`)
    return null
  }

  backupMetadata(
    directoryPath: string,
    options?: BackupSideloadLibraryMetadataOptions
  ): Promise<string> {
    return backupMetadata(directoryPath, options)
  }

  inspectMetadataBackup(
    backupPath: string
  ): Promise<InspectSideloadLibraryMetadataBackupResult> {
    return inspectMetadataBackup(backupPath)
  }

  restoreMetadata(
    backupPath: string,
    options: RestoreSideloadLibraryMetadataOptions = {}
  ): Promise<RestoreSideloadLibraryMetadataResult> {
    return restoreMetadata(backupPath, options)
  }

  getGameInfo(): GameInfo {
    logWarning(`getGameInfo not implemented on Sideload Library Manager`)
    return {
      app_name: '',
      runner: 'sideload',
      art_cover: '',
      art_square: '',
      install: {},
      is_installed: false,
      title: '',
      canRunOffline: false
    }
  }

  async listUpdateableGames(): Promise<string[]> {
    logWarning(
      `listUpdateableGames not implemented on Sideload Library Manager`
    )
    return []
  }

  async runRunnerCommand(): Promise<ExecResult> {
    logWarning(`runRunnerCommand not implemented on Sideload Library Manager`)
    return { stdout: '', stderr: '' }
  }

  async changeGameInstallPath(appName: string, newPath: string): Promise<void> {
    const current = libraryStore.get('games', [])
    const gameIndex = current.findIndex((value) => value.app_name === appName)
    if (gameIndex === -1) {
      logWarning(`sideload game not found in changeGameInstallPath: ${appName}`)
      return
    }

    const oldPath =
      current[gameIndex].install.install_path ||
      current[gameIndex].folder_name ||
      (current[gameIndex].install.executable
        ? getExecutableDir(current[gameIndex].install.executable)
        : undefined)

    current[gameIndex] = {
      ...current[gameIndex],
      folder_name: newPath,
      install: {
        ...current[gameIndex].install,
        executable: getMigratedExecutablePath(
          current[gameIndex].install.executable,
          oldPath,
          newPath
        ),
        install_path: newPath
      }
    }
    libraryStore.set('games', current)
    sendFrontendMessage('refreshLibrary', 'sideload')
  }

  async getInstallInfo(): Promise<undefined> {
    logWarning(`getInstallInfo not implemented on Sideload Library Manager`)
    return undefined
  }

  getLaunchOptions = () => []

  changeVersionPinnedStatus() {
    logWarning(
      'changeVersionPinnedStatus not implemented on Sideload Library Manager'
    )
  }

  getBackupPaths(): RunnerBackupPaths {
    return {
      credentials: [],
      libraryCache: [],
      sideloadLibrary: {
        source: () => sideloadLibraryPath,
        destInZip: BACKUP_PATHS.sideloadLibrary.library,
        countGames: () => {
          try {
            const data = JSON.parse(
              readFileSync(sideloadLibraryPath, 'utf-8')
            ) as { games?: unknown[] }
            return Array.isArray(data.games) ? data.games.length : 0
          } catch {
            return 0
          }
        }
      }
    }
  }
}
