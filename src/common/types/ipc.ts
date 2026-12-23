import type { OpenDialogOptions, TitleBarOverlay } from 'electron'

import type { SystemInformation } from 'backend/utils/systeminfo'

import type {
  AntiCheatInfo,
  AppSettings,
  ButtonOptions,
  CloudSyncResult,
  ConnectivityStatus,
  ControllerBattery,
  DetectSavePathsResult,
  SaveBackupEntry,
  DialogType,
  DiskSpaceData,
  DMQueueElement,
  DownloadManagerState,
  ExecResult,
  ExtraInfo,
  GameAchievement,
  GameInfo,
  GamepadActionArgs,
  GameSettings,
  GameStatus,
  ImportGameArgs,
  InstallInfo,
  InstallParams,
  InstallPlatform,
  KnownFixesInfo,
  LaunchOption,
  LaunchParams,
  LocalLibraryArchiveEntry,
  LocalLibraryArchiveExtractionProgress,
  LocalLibraryArchiveInfo,
  LocalLibraryArchiveSpaceCheck,
  LocalLibraryWatchEntry,
  MoveGameArgs,
  MoveGameOutcome,
  RecentGame,
  Release,
  Runner,
  RunnerCommandStub,
  RuntimeName,
  RunWineCommandArgs,
  SaveSyncArgs,
  StatusPromise,
  ToolArgs,
  Tools,
  UpdateParams,
  UploadedLogData,
  UserInfo,
  WikiInfo,
  WineCommandArgs,
  WineInstallation,
  WineManagerStatus,
  WineVersionInfo
} from '../types'
import type {
  MissingSideloadGame,
  ScannedSideloadGame
} from '../sideload_presets'
import type {
  CatalogLocaleSettings,
  CatalogProduct,
  GogDealsRegion
} from './discounts'
import type { GOGCloudSavesLocation, UserData } from './gog'
import type { NileLoginData, NileRegisterData, NileUserData } from './nile'
import type {
  ItchioLoginData,
  ItchioOAuthCodeData,
  ItchioOAuthLoginData,
  ItchioRegisterData,
  ItchioUserData
} from './itchio'
import type { DiscordRpcPrivacyMode } from './discordRpc'
import type {
  ActiveReadingSessionState,
  ReadingSession,
  ReadingSummary,
  VndbRecommendationsResult,
  VndbUserListsResult
} from './readingLog'
import type {
  CapturedScreenshot,
  SaveEditedScreenshotArgs
} from './screenshots'
import type {
  ShorekeeperBackupDownloadResult,
  ShorekeeperBackupItem,
  ShorekeeperGameStatus,
  ShorekeeperOffloadCandidate,
  ShorekeeperOffloadProgress,
  ShorekeeperOffloadResult,
  ShorekeeperBackupUploadResult,
  ShorekeeperFolderChoice,
  ShorekeeperExtractOnServerOptions,
  ShorekeeperExtractOnServerResult,
  ShorekeeperHealth,
  ShorekeeperPushGameOptions,
  ShorekeeperPushGameResult,
  ShorekeeperSaveSyncResult,
  ShorekeeperSyncResult,
  ShorekeeperTransferProgress,
  ShorekeeperUploadArchiveOptions,
  ShorekeeperUploadArchiveResult
} from './shorekeeper'
import type { GameOverride, SelectiveDownload } from './legendary'
import type {
  VndbGameMatch,
  VndbCharactersResult,
  VndbGameMatchSuggestion,
  VndbGameMatchTarget,
  VndbGameMatchUpdate,
  VndbJobOptions,
  VndbMatchGamesProgress,
  VndbSearchResult,
  VndbUserOptions,
  VndbUserOptionsUpdate,
  VndbUserDataSyncProgress,
  VndbUserDataSyncResult,
  VndbUserDataSyncTarget
} from './vndb'
import type {
  VnCompatibilityCodecInstallResult,
  VnCompatibilityCodecInstallArgs,
  VnCompatibilityCodecProgress,
  VnCompatibilityPrefixCreateResult,
  VnCompatibilityPrefixCreateArgs,
  VnCompatibilityResult
} from './vnCompatibility'
import type {
  WalkthroughFindResult,
  WalkthroughLiveRoute,
  WalkthroughLoadOptions,
  WalkthroughResult,
  WalkthroughSearchResult,
  WalkthroughSelectResult
} from './walkthrough'
import type { WalkthroughProgress } from '../walkthroughProgress'
import type { SaveFolderInfo } from 'backend/shorekeeper/saveLocations'
import type {
  GameFilesHistoryResponse,
  GameFilesListResponse,
  GameFilesOpResponse,
  GameFilesOpenResponse,
  GameFilesProgress,
  GameFilesSource,
  GameFilesSourcesResponse
} from './gameFiles'
import type { GameRuntimeChangedEvent, GameRuntimeState } from './gameRuntime'
import type {
  EnsureLocaleEmulatorResult,
  LocaleEmulatorProgress,
  LocaleEmulatorStatus
} from 'backend/localeEmulator/provision'
import type { GetLogFileArgs } from 'backend/logger/paths'
import type { VndbShorekeeperAvailabilityItem } from 'backend/shorekeeper/vndbAvailability'
import type {
  HeroicApplyOptions,
  HeroicApplyResult,
  HeroicBackupDiscoveryResult,
  HeroicBackupStageId,
  HeroicBackupValidationReport,
  HeroicExportOptions,
  HeroicExportResult,
  HeroicRollbackSnapshot
} from './importExport'
import type {
  SteamAccount,
  SteamCloudFile,
  SteamCloudSyncDirection,
  SteamCloudSyncStatus,
  SteamDataFetchFailure,
  SteamDLCInfo,
  SteamInstallLibrary,
  SteamLaunchTargets,
  SteamLinuxRuntimeChoice,
  SteamLinuxRuntimeGame,
  SteamLinuxRuntimeSettings,
  SteamLoginData,
  SteamWindowsRuntimeStatus
} from './steam'
import { ParsedProtonShorctut } from './proton_shorctuts'
import type { IOptions as SanitizeHtmlOptions } from 'sanitize-html'
import { HumbleBundleUserInfo } from './humble_bundle'

// ts-prune-ignore-next
interface SyncIPCFunctions {
  cancelSavePathsDetection: (appName: string, runner: Runner) => void
  setZoomFactor: (zoomFactor: string) => void
  changeLanguage: (language: string) => void
  notify: (args: { title: string; body: string }) => void
  frontendReady: () => void
  lock: (playing: boolean) => void
  unlock: () => void
  quit: () => void
  openExternalUrl: (url: string) => void
  openFolder: (folder: string) => void
  openSupportPage: () => void
  openReleases: () => void
  openWeblate: () => void
  showAboutWindow: () => void
  focusMainWindow: () => void
  openLoginPage: () => void
  openDiscordLink: () => void
  openPatreonPage: () => void
  openKofiPage: () => void
  openGithubSponsorsPage: () => void
  openWinePrefixFAQ: () => void
  openWebviewPage: (url: string) => void
  openWikiLink: () => void
  openSidInfoPage: () => void
  openCustomThemesWiki: () => void
  showConfigFileInFolder: (appName: string) => void
  removeFolder: ([path, folderName]: [string, string]) => void
  clearCache: (showDialog?: boolean, fromVersionChange?: boolean) => void
  clearAchievementCache: (appName: string) => void
  resetHeroic: () => void
  createNewWindow: (url: string) => void
  logoutGOG: () => void
  logError: (message: unknown) => void
  logInfo: (message: unknown) => void
  showItemInFolder: (item: string) => void
  clipboardWriteText: (text: string) => void
  processShortcut: (combination: string) => void
  addNewApp: (args: GameInfo) => void
  showLogFileInFolder: (args: GetLogFileArgs) => void
  addShortcut: (appName: string, runner: Runner, fromMenu: boolean) => void
  removeShortcut: (appName: string, runner: Runner) => void
  removeFromDMQueue: (appName: string) => void
  reorderDMQueueItem: (
    appName: string,
    targetAppName: string,
    place: 'before' | 'after'
  ) => void
  clearDMFinished: () => void
  abort: (id: string) => void
  'connectivity-changed': (newStatus: ConnectivityStatus) => void
  'set-connectivity-online': () => void
  changeTrayColor: () => void
  setSetting: (args: {
    appName: string
    key: keyof AppSettings
    value: unknown
  }) => void
  resumeCurrentDownload: () => void
  pauseCurrentDownload: () => void
  cancelDownload: (removeDownloaded: boolean) => void
  cancelQueuedDownload: (appName: string, removeDownloaded: boolean) => void
  copySystemInfoToClipboard: () => void
  minimizeWindow: () => void
  showWindow: () => void
  maximizeWindow: () => void
  unmaximizeWindow: () => void
  closeWindow: () => void
  setFullscreen: (enabled: boolean) => void
  setTitleBarOverlay: (options: TitleBarOverlay) => void
  winetricksInstall: (
    runner: Runner,
    appName: string,
    component: string
  ) => void
  changeGameVersionPinnedStatus: (
    appName: string,
    runner: Runner,
    status: boolean
  ) => void
  logoutZoom: () => void
  logoutSteam: () => void
  cancelSteamQrLogin: () => void
  cancelSteamLogin: () => void
  submitSteamGuardCode: (code: string) => void
  logoutSteamAccount: (steamId: string) => void
  setGameMetadataOverride: (args: {
    appName: string
    title?: string
    art_cover?: string
    art_square?: string
    isVisualNovel?: boolean
    discordPrivacy?: DiscordRpcPrivacyMode
  }) => void
}

/*
 * These events should only be used during tests to stub/mock
 *
 * We have to handle them in another interface because these
 * events don't have an IpcMainEvent first argument when handled
 */
interface TestSyncIPCFunctions {
  setLegendaryCommandStub: (stubs: RunnerCommandStub[]) => void
  resetLegendaryCommandStub: () => void
  setGogdlCommandStub: (stubs: RunnerCommandStub[]) => void
  resetGogdlCommandStub: () => void
  setNileCommandStub: (stubs: RunnerCommandStub[]) => void
  resetNileCommandStub: () => void
  setDMQueueStub: (elements: DMQueueElement[]) => void
  resetDMQueueStub: () => void
}

// ts-prune-ignore-next
interface AsyncIPCFunctions {
  inspectLocalLibraryArchive: (
    archivePath: string
  ) => Promise<LocalLibraryArchiveInfo>
  drainLocalLibraryWatcherQueue: (
    replay?: boolean
  ) => Promise<LocalLibraryWatchEntry[]>
  acknowledgeLibraryArchives: (paths: string[]) => Promise<void>
  listLocalLibraryArchive: (args: {
    archivePath: string
    password?: string
  }) => Promise<LocalLibraryArchiveEntry[]>
  findLocalLibraryNestedArchives: (
    folderPath: string
  ) => Promise<LocalLibraryWatchEntry[]>
  extractLocalLibraryArchive: (args: {
    archivePath: string
    cleanupPath?: string
    destinationDirectory?: string
    destinationName: string
    password?: string
    rootPath?: string
    selectedPaths: string[]
  }) => Promise<{ folderPath: string; title: string; cleanupSignature: string }>
  /** How the last successful list/extract of this archive was unlocked. */
  getLocalLibraryArchivePasswordSource: (
    archivePath: string
  ) => Promise<'saved' | 'entered' | null>
  checkLocalLibraryArchiveSpace: (args: {
    archivePath: string
    password?: string
    destinationDirectory?: string
    selectedPaths?: string[]
  }) => Promise<LocalLibraryArchiveSpaceCheck>
  cancelLocalLibraryArchiveExtraction: (archivePath: string) => Promise<boolean>
  deleteLocalLibraryArchive: (
    archivePath: string,
    signature: string | undefined
  ) => Promise<void>
  backupLocalLibraryMetadata: (
    directoryPath: string,
    options?: { includeSecrets?: boolean }
  ) => Promise<string>
  inspectLocalLibraryMetadataBackup: (backupPath: string) => Promise<{
    affectedGames: number
    backupPathStyle: 'windows' | 'posix' | 'unknown'
    currentPathStyle: 'windows' | 'posix' | 'unknown'
    sourcePath?: string
    shouldPromptForPath: boolean
  }>
  restoreLocalLibraryMetadata: (args: {
    backupPath: string
    pathMapping?: {
      destinationPath: string
      sourcePath: string
    }
  }) => Promise<{
    added: number
    categories: number
    customCategories?: {
      customCategories: Record<string, string[]>
      customCategoriesOrder: string[]
    }
    gameSettings: number
    updated: number
    total: number
    overrides: number
    localLibrarySettings?: Pick<
      AppSettings,
      | 'askToDeleteArchiveAfterExtraction'
      | 'autoVndbSyncNewGames'
      | 'defaultInstallPath'
      | 'defaultSteamPath'
      | 'defaultWinePrefixDir'
      | 'detectLocalLibraryArchives'
      | 'disablePlaytimeSync'
      | 'egsLinkedPath'
      | 'enableVndbIntegration'
      | 'enableLocalLibraryWatcher'
      | 'localeEmulatorPath'
      | 'localLibrarySyncExclusions'
      | 'localLibrarySyncPath'
      | 'migrationArchivePath'
      | 'migrationArchivePromptMode'
      | 'showVndbActionsOnGameCards'
      | 'syncVndbUserData'
      | 'useVndbDiscordRichPresence'
      | 'vndbCategoryLabelSyncMode'
      | 'vndbLabelCategorySyncMode'
    >
    playtime: number
    steamGridDbApiKey: boolean
    vndbApiToken: boolean
    vndbMatches: number
  }>
  kill: (appName: string, runner: Runner) => Promise<void>
  clearImagesCache: () => Promise<void>
  removeImageFromCache: (url: string) => Promise<void>
  checkDiskSpace: (folder: string) => Promise<DiskSpaceData>
  callTool: (args: Tools) => Promise<void>
  runWineCommand: (
    args: WineCommandArgs
  ) => Promise<{ stdout: string; stderr: string }>
  winetricksInstalled: (runner: Runner, appName: string) => Promise<string[]>
  winetricksAvailable: (runner: Runner, appName: string) => Promise<string[]>
  checkGameUpdates: () => Promise<string[]>
  getEpicGamesStatus: () => Promise<boolean>
  updateAll: () => Promise<({ status: 'done' | 'error' | 'abort' } | null)[]>
  getMaxCpus: () => number
  getHeroicVersion: () => string
  getControllerBatteries: () => Promise<ControllerBattery[]>
  getLegendaryVersion: () => Promise<string>
  getGogdlVersion: () => Promise<string>
  getCometVersion: () => Promise<string>
  getNileVersion: () => Promise<string>
  getAureliaVersion: () => Promise<string>
  isFullscreen: () => boolean
  isFrameless: () => boolean
  isMaximized: () => boolean
  isMinimized: () => boolean
  showUpdateSetting: () => boolean
  getLatestReleases: () => Promise<Release[]>
  getCurrentChangelog: () => Promise<Release | null>
  getGameInfo: (appName: string, runner: Runner) => Promise<GameInfo | null>
  getAchievements: (
    appName: string,
    runner: Runner,
    lang?: string
  ) => Promise<GameAchievement[]>
  getExtraInfo: (
    appName: string,
    runner: Runner,
    lang?: string
  ) => Promise<ExtraInfo | null>
  getGameSettings: (
    appName: string,
    runner: Runner
  ) => Promise<GameSettings | null>
  getGOGLinuxInstallersLangs: (appName: string) => Promise<string[]>
  getInstallInfo: (
    appName: string,
    runner: Runner,
    installPlatform: InstallPlatform,
    branch?: string,
    build?: string
  ) => Promise<InstallInfo | null>
  getInstallInfoResult: (
    appName: string,
    runner: Runner,
    installPlatform: InstallPlatform,
    build?: string,
    branch?: string
  ) => Promise<{ info: InstallInfo | null; error?: string }>
  getUserInfo: () => Promise<UserInfo | undefined>
  getAmazonUserInfo: () => Promise<NileUserData | undefined>
  getItchioUserInfo: () => Promise<ItchioUserData | undefined>
  getZoomUserInfo: () => Promise<{ username: string } | undefined>
  getSteamUserInfo: () => Promise<{ username: string } | undefined>
  isSteamSupported: () => Promise<boolean>
  getSteamDlcInfo: (
    appName: string,
    noCache?: boolean
  ) => Promise<SteamDLCInfo[]>
  getSteamCloudSyncStatus: (appName: string) => Promise<SteamCloudSyncStatus>
  runSteamCloudSync: (
    appName: string,
    direction: SteamCloudSyncDirection
  ) => Promise<SteamCloudSyncStatus>
  resolveSteamCloudSync: (
    appName: string,
    resolve: 'cloud' | 'local'
  ) => Promise<SteamCloudSyncStatus>
  listSteamCloudFiles: (appName: string) => Promise<SteamCloudFile[]>
  getSteamInstallLibraries: (
    platform?: InstallPlatform
  ) => Promise<SteamInstallLibrary[]>
  getSteamDownloadLimit: () => Promise<number>
  getAureliaIdleTimeout: () => Promise<number | undefined>
  setAureliaIdleTimeout: (minutes: number) => Promise<number>
  getAureliaExitWithHeroic: () => Promise<boolean | undefined>
  setAureliaExitWithHeroic: (enabled: boolean) => Promise<boolean>
  setSteamDownloadLimit: (kbit: number) => Promise<number>
  getSteamPlatformSwitchInstall: () => Promise<'play' | 'switch' | undefined>
  setSteamPlatformSwitchInstall: (
    mode: 'play' | 'switch'
  ) => Promise<'play' | 'switch'>
  focusGameWindow: () => Promise<void>
  setSteamDlcEnabled: (dlcAppId: string, enabled: boolean) => Promise<void>
  getSteamLinuxRuntimeSettings: () => Promise<SteamLinuxRuntimeSettings>
  setSteamLinuxRuntimeSetting: (
    key: 'enabled' | 'autoInstall',
    value: boolean
  ) => Promise<SteamLinuxRuntimeSettings>
  getSteamLinuxRuntime: (appName: string) => Promise<SteamLinuxRuntimeGame>
  setSteamLinuxRuntime: (
    appName: string,
    choice: SteamLinuxRuntimeChoice
  ) => Promise<SteamLinuxRuntimeGame>
  getSteamLaunchTargets: (appName: string) => Promise<SteamLaunchTargets>
  setSteamLaunchTarget: (appName: string, targetId: string) => void
  applySteamLaunchTarget: (appName: string) => void
  getSteamRuntimeStatus: () => Promise<SteamWindowsRuntimeStatus>
  installSteamWineRuntime: () => Promise<{
    status: 'done' | 'error'
    error?: string
  }>
  loginSteamWineRuntime: () => Promise<{
    status: 'done' | 'error'
    error?: string
  }>
  setSteamWineRunner: (bin: string) => Promise<{
    status: 'done' | 'error'
    error?: string
  }>
  stopSteamWineRuntime: () => Promise<{
    status: 'done' | 'error'
    error?: string
  }>
  getHumbleBundleUserInfo: () => Promise<HumbleBundleUserInfo | undefined>
  isLoggedIn: () => boolean
  login: (sid: string) => Promise<{
    status: 'done' | 'failed'
    data: UserInfo | undefined
  }>
  authGOG: (code: string) => Promise<{
    status: 'done' | 'error'
    data?: UserData
  }>
  authHumbleBundle: () => Promise<{
    status: 'done' | 'error'
    data?: HumbleBundleUserInfo
  }>
  authAmazon: (data: NileRegisterData) => Promise<{
    status: 'done' | 'failed'
    user: NileUserData | undefined
  }>
  authItchio: (data: ItchioRegisterData) => Promise<{
    status: 'done' | 'failed'
    user: ItchioUserData | undefined
  }>
  itchioAddGameToCatalog: (appName: string) => Promise<{
    status: 'done' | 'failed'
    error?: string
  }>
  getItchioOAuthUrl: () => Promise<ItchioOAuthLoginData>
  authItchioOAuth: (data: ItchioOAuthCodeData) => Promise<{
    status: 'done' | 'failed'
    user: ItchioUserData | undefined
  }>
  authZoom: (url: string) => Promise<{ status: 'done' | 'error' }>
  loginSteam: (credentials: SteamLoginData) => Promise<{
    status: 'done' | 'error'
    error?: string
  }>
  loginSteamQr: () => Promise<{ status: 'done' | 'error'; error?: string }>
  logoutLegendary: () => Promise<void>
  logoutAmazon: () => Promise<void>
  logoutItchio: () => Promise<void>
  logoutHumble: () => Promise<void>

  getAlternativeWine: () => Promise<WineInstallation[]>
  readConfig: (config_class: 'library' | 'user') => Promise<GameInfo[] | string>
  requestAppSettings: () => AppSettings
  requestGameSettings: (appName: string) => Promise<GameSettings>
  writeConfig: (args: { appName: string; config: Partial<AppSettings> }) => void
  refreshLibrary: (library?: Runner | 'all') => Promise<void>
  launch: (args: LaunchParams) => StatusPromise
  openDialog: (args: OpenDialogOptions) => Promise<string | false>
  install: (args: InstallParams) => Promise<void>
  uninstall: (
    appName: string,
    runner: Runner,
    shouldRemovePrefix: boolean,
    shoudlRemoveSetting: boolean,
    deleteFiles?: boolean
  ) => Promise<void>
  removeGameFromHeroic: (
    appName: string,
    runner: Runner,
    shouldRemovePrefix: boolean,
    shoudlRemoveSetting: boolean
  ) => Promise<void>
  repair: (appName: string, runner: Runner) => Promise<void>
  moveInstall: (args: MoveGameArgs) => Promise<MoveGameOutcome>
  importGame: (args: ImportGameArgs) => StatusPromise
  updateGame: (args: UpdateParams) => Promise<void>
  changeInstallPath: (args: MoveGameArgs) => Promise<void>
  egsSync: (arg: string) => Promise<string>
  syncGOGSaves: (
    gogSaves: GOGCloudSavesLocation[],
    appname: string,
    arg: string
  ) => Promise<CloudSyncResult>
  syncSaves: (args: SaveSyncArgs) => Promise<CloudSyncResult>
  getSaveBackups: (
    appName: string,
    runner: Runner
  ) => Promise<SaveBackupEntry[]>
  getSaveBackupPath: (appName: string) => Promise<string>
  detectSavePaths: (
    appName: string,
    runner: Runner
  ) => Promise<DetectSavePathsResult>
  restoreSaveBackup: (
    appName: string,
    runner: Runner,
    backupId: string
  ) => Promise<{
    status: 'done' | 'error'
    error?: string
    alreadyCurrent?: boolean
  }>
  gamepadAction: (args: GamepadActionArgs) => Promise<void>
  runWineCommandForGame: (args: RunWineCommandArgs) => Promise<ExecResult>
  getShellPath: (path: string) => Promise<string>
  getWebviewPreloadPath: () => string
  clipboardReadText: () => Promise<string>
  getCustomThemes: () => Promise<string[]>
  getThemeCSS: (theme: string) => Promise<string>
  isNative: (args: { appName: string; runner: Runner }) => boolean
  getLogContent: (args: GetLogFileArgs) => Promise<string>
  installWineVersion: (release: WineVersionInfo) => Promise<void>
  refreshWineVersionInfo: (fetch?: boolean) => Promise<void>
  removeWineVersion: (release: WineVersionInfo) => Promise<void>
  'wine.isValidVersion': (release: WineInstallation) => Promise<boolean>
  shortcutsExists: (appName: string, runner: Runner) => boolean
  addToSteam: (appName: string, runner: Runner) => Promise<boolean>
  removeFromSteam: (appName: string, runner: Runner) => Promise<boolean>
  isAddedToSteam: (appName: string, runner: Runner) => Promise<boolean>
  getAnticheatInfo: (appNamespace: string) => Promise<AntiCheatInfo | null>
  getKnownFixes: (appName: string, runner: Runner) => KnownFixesInfo | null
  getGameMetadataOverride: (appName: string) => Promise<{
    title?: string
    art_cover?: string
    art_square?: string
    isVisualNovel?: boolean
    discordPrivacy?: DiscordRpcPrivacyMode
  } | null>
  getAllGameOverrides: () => Promise<
    Record<
      string,
      {
        title?: string
        art_cover?: string
        art_square?: string
        isVisualNovel?: boolean
        discordPrivacy?: DiscordRpcPrivacyMode
      }
    >
  >
  getEosOverlayStatus: () => {
    isInstalled: boolean
    version?: string
    install_path?: string
  }
  getLatestEosOverlayVersion: () => Promise<string>
  updateEosOverlayInfo: () => Promise<void>
  installEosOverlay: () => Promise<string | undefined>
  removeEosOverlay: () => Promise<boolean>
  enableEosOverlay: (
    appName: string
  ) => Promise<{ wasEnabled: boolean; installNow?: boolean }>
  disableEosOverlay: (appName: string) => Promise<void>
  isEosOverlayEnabled: (appName?: string) => Promise<boolean>
  downloadRuntime: (runtime_name: RuntimeName) => Promise<boolean>
  isRuntimeInstalled: (runtime_name: RuntimeName) => Promise<boolean>
  getDMQueueInformation: () => {
    elements: DMQueueElement[]
    finished: DMQueueElement[]
    state: DownloadManagerState
  }
  'get-connectivity-status': () => {
    status: ConnectivityStatus
    retryIn: number
  }
  getSystemInfo: (cache?: boolean) => Promise<SystemInformation>
  removeRecent: (appName: string) => Promise<void>
  getWikiGameInfo: (
    title: string,
    appName: string,
    runner: Runner
  ) => Promise<WikiInfo | null>
  getDefaultSavePath: (
    appName: string,
    runner: Runner,
    alreadyDefinedGogSaves: GOGCloudSavesLocation[]
  ) => Promise<string | GOGCloudSavesLocation[]>
  isGameAvailable: (args: {
    appName: string
    runner: Runner
  }) => Promise<boolean>
  toggleDXVK: (args: ToolArgs) => Promise<boolean>
  toggleVKD3D: (args: ToolArgs) => Promise<boolean>
  toggleDXVKNVAPI: (args: ToolArgs) => Promise<boolean>
  pathExists: (path: string) => Promise<boolean>
  getLaunchOptions: (appName: string, runner: Runner) => Promise<LaunchOption[]>
  getGameOverride: () => Promise<GameOverride>
  getGameSdl: (appName: string) => Promise<SelectiveDownload[]>
  getPlaytimeFromRunner: (
    runner: Runner,
    appName: string
  ) => Promise<number | undefined>
  getAmazonLoginData: () => Promise<NileLoginData>
  getItchioLoginData: () => Promise<ItchioLoginData>
  hasExecutable: (executable: string) => Promise<boolean>
  getPrimaryDisplay: () => Promise<{
    width: number
    height: number
    scaleFactor: number
  }>

  setPrivateBranchPassword: (appName: string, password: string) => void
  getPrivateBranchPassword: (appName: string) => string

  getAvailableCyberpunkMods: () => Promise<string[]>
  setCyberpunkModConfig: (props: {
    enabled: boolean
    modsToLoad: string[]
  }) => Promise<void>

  uploadLogFile: (
    name: string,
    args: GetLogFileArgs
  ) => Promise<false | [string, UploadedLogData]>
  deleteUploadedLogFile: (url: string) => Promise<boolean>
  getUploadedLogFiles: () => Promise<Record<string, UploadedLogData>>
  getCustomCSS: () => Promise<string>
  isIntelMac: () => boolean
  isLinuxArm: () => boolean
  getSteamUsers: () => Promise<SteamAccount[]>
  getGogDealsRegion: () => Promise<GogDealsRegion | null>
  getGogDiscounts: (
    locale: CatalogLocaleSettings,
    hideOwned?: boolean
  ) => Promise<CatalogProduct[]>
  getGogWishlist: () => Promise<string[]>
  getGmgDiscounts: (currencyCode?: string) => Promise<CatalogProduct[]>
  getHumbleDiscounts: (currencyCode?: string) => Promise<CatalogProduct[]>
  sanitizeHtml: (input: string, options?: SanitizeHtmlOptions) => string
  'steamgriddb.hasApiKey': () => Promise<boolean>
  'steamgriddb.setApiKey': (key: string) => Promise<void>
  'steamgriddb.searchGame': (
    query: string
  ) => Promise<Array<{ id: number; name: string }>>
  'steamgriddb.getGrids': (args: {
    gameId: number
    styles?: string[]
    dimensions?: string[]
  }) => Promise<Array<{ id: number; url: string; thumb: string }>>
  'steamgriddb.getHeroes': (args: {
    gameId: number
    styles?: string[]
    dimensions?: string[]
  }) => Promise<Array<{ id: number; url: string; thumb: string }>>
  'vndb.hasApiToken': () => Promise<boolean>
  'vndb.setApiToken': (token: string) => Promise<void>
  'vndb.searchVisualNovels': (args: {
    query: string
    limit?: number
  }) => Promise<VndbSearchResult[]>
  'vndb.matchGames': (
    games: VndbGameMatchTarget[],
    options?: VndbJobOptions
  ) => Promise<VndbGameMatchSuggestion[]>
  'vndb.cancelMatchGames': (jobId?: string) => Promise<boolean>
  'vndb.syncGameMatches': (
    updates: VndbGameMatchUpdate[]
  ) => Promise<Record<string, VndbGameMatch>>
  'vndb.getGameMatch': (args: {
    appName: string
    runner: Runner
  }) => Promise<VndbGameMatch | null>
  'vndb.hydrateMatch': (args: {
    appName: string
    runner: Runner
  }) => Promise<VndbGameMatch | null>
  'vndb.getAllGameMatches': () => Promise<Record<string, VndbGameMatch>>
  'vndb.getUserOptions': (args: { vnId: string }) => Promise<VndbUserOptions>
  'vndb.updateUserOptions': (args: {
    vnId: string
    update: VndbUserOptionsUpdate
  }) => Promise<VndbUserOptions>
  'vndb.updateUserRelease': (args: {
    releaseId: string
    selected: boolean
  }) => Promise<void>
  'vndb.syncUserData': (
    targets: VndbUserDataSyncTarget[],
    options?: VndbJobOptions
  ) => Promise<VndbUserDataSyncResult>
  'vndb.cancelSyncUserData': (jobId?: string) => Promise<boolean>
  'vndb.getRecommendations': (options?: {
    limit?: number
    forceRefresh?: boolean
  }) => Promise<VndbRecommendationsResult>
  'vndb.getUserLists': (options?: {
    forceRefresh?: boolean
  }) => Promise<VndbUserListsResult>
  'vndb.getCharacters': (args: {
    vnId: string
    forceRefresh?: boolean
  }) => Promise<VndbCharactersResult>
  'readingLog.getSummary': () => Promise<ReadingSummary>
  'readingLog.getSessions': (options?: {
    /** Inclusive epoch-ms lower bound on startedAt. */
    since?: number
    /** Most recent N matching sessions, returned oldest first. */
    limit?: number
  }) => Promise<ReadingSession[]>
  'readingLog.addManualSession': (args: {
    appName: string
    runner: Runner
    title: string
    durationMinutes: number
    endedAt?: string
    vndbId?: string
  }) => Promise<ReadingSession | null>
  'readingLog.deleteSession': (sessionId: string) => Promise<boolean>
  'readingLog.getActiveSession': () => Promise<ActiveReadingSessionState | null>
  'readingLog.togglePause': () => Promise<ActiveReadingSessionState | null>
  'readingLog.setPaused': (
    paused: boolean
  ) => Promise<ActiveReadingSessionState | null>
  'screenshots.list': (appName?: string) => Promise<CapturedScreenshot[]>
  'screenshots.readDataUrl': (id: string) => Promise<string | null>
  'screenshots.capture': (args: {
    appName: string
    runner: Runner
    title: string
  }) => Promise<CapturedScreenshot | null>
  'screenshots.saveEdited': (
    args: SaveEditedScreenshotArgs
  ) => Promise<CapturedScreenshot>
  'screenshots.copyToClipboard': (dataUrl: string) => Promise<boolean>
  'screenshots.delete': (id: string) => Promise<boolean>
  'screenshots.openFolder': (appName?: string) => Promise<void>
  'shareImage.coverDataUrl': (
    url: string,
    maxWidth: number
  ) => Promise<string | null>
  'shorekeeper.hasToken': () => Promise<boolean>
  'shorekeeper.setToken': (token: string) => Promise<void>
  'shorekeeper.testConnection': (override?: {
    url?: string
    token?: string
    deviceName?: string
  }) => Promise<ShorekeeperHealth>
  'shorekeeper.syncAll': () => Promise<ShorekeeperSyncResult>
  'shorekeeper.notifyMetadataChanged': () => Promise<void>
  'shorekeeper.cancelTransfer': (key: string) => Promise<boolean>
  'shorekeeper.installLocal': (appName: string) => Promise<{
    status: 'done' | 'error' | 'cancelled'
    installPath?: string
    error?: string
  }>
  'shorekeeper.useNasDirect': (appName: string) => Promise<{
    status: 'done' | 'error'
    installPath?: string
    error?: string
  }>
  'shorekeeper.removeLocalCache': (appName: string) => Promise<{
    status: 'done' | 'error'
    mode?: 'nas-direct' | 'remote'
    error?: string
  }>
  'shorekeeper.detectSaveFolder': (appName: string) => Promise<string | null>
  'shorekeeper.syncSaves': (args: {
    appName: string
    saveFolderOverride?: string
    resolution?: 'auto' | 'upload' | 'download'
  }) => Promise<ShorekeeperSaveSyncResult>
  'shorekeeper.refreshReviewedFolders': () => Promise<void>
  'shorekeeper.finishFolderReview': (
    args: ShorekeeperFolderChoice
  ) => Promise<void>
  'shorekeeper.uploadArchive': (
    args: ShorekeeperUploadArchiveOptions
  ) => Promise<ShorekeeperUploadArchiveResult>
  'shorekeeper.extractOnServer': (
    args: ShorekeeperExtractOnServerOptions
  ) => Promise<ShorekeeperExtractOnServerResult>
  'shorekeeper.pushLocalGame': (
    args: ShorekeeperPushGameOptions
  ) => Promise<ShorekeeperPushGameResult>
  'shorekeeper.openSaveBackupsFolder': (appName?: string) => Promise<string>
  'gameFiles.sources': (
    appName: string,
    runner: Runner
  ) => Promise<GameFilesSourcesResponse>
  /** Copy the files a NAS copy-in op wrote into the local install, as a new local op. */
  'gameFiles.applyToLocal': (
    appName: string,
    runner: Runner,
    nasOpId: string
  ) => Promise<GameFilesOpResponse>
  'gameFiles.list': (
    appName: string,
    runner: Runner,
    relDir: string,
    source?: GameFilesSource
  ) => Promise<GameFilesListResponse>
  'gameFiles.copyIn': (
    appName: string,
    runner: Runner,
    sources: string[],
    destRelDir: string,
    source?: GameFilesSource
  ) => Promise<GameFilesOpResponse>
  'gameFiles.move': (
    appName: string,
    runner: Runner,
    fromRel: string,
    toRelDir: string,
    source?: GameFilesSource
  ) => Promise<GameFilesOpResponse>
  'gameFiles.rename': (
    appName: string,
    runner: Runner,
    rel: string,
    newName: string,
    source?: GameFilesSource
  ) => Promise<GameFilesOpResponse>
  'gameFiles.createFolder': (
    appName: string,
    runner: Runner,
    relDir: string,
    name: string,
    source?: GameFilesSource
  ) => Promise<GameFilesOpResponse>
  'gameFiles.undo': (
    appName: string,
    runner: Runner,
    opId: string,
    source?: GameFilesSource
  ) => Promise<GameFilesOpResponse>
  'gameFiles.history': (
    appName: string,
    runner: Runner,
    source?: GameFilesSource
  ) => Promise<GameFilesHistoryResponse>
  'gameFiles.openInFileManager': (
    appName: string,
    runner: Runner,
    relPath: string,
    source?: GameFilesSource
  ) => Promise<GameFilesOpenResponse>
  'gameRuntime.get': (appName: string) => Promise<GameRuntimeState>
  'localeEmulator.ensure': () => Promise<EnsureLocaleEmulatorResult>
  'localeEmulator.status': () => Promise<LocaleEmulatorStatus>
  'vnEngine.detectForGame': (
    appName: string,
    runner: Runner
  ) => Promise<{ engine: string | null; isVnEngine: boolean }>
  'vnEngine.detectForPath': (
    executablePath: string
  ) => Promise<{ engine: string | null; isVnEngine: boolean }>
  'walkthrough.findForGame': (
    appName: string,
    runner: Runner,
    options?: WalkthroughLoadOptions
  ) => Promise<WalkthroughFindResult>
  'walkthrough.search': (query: string) => Promise<WalkthroughSearchResult>
  'walkthrough.load': (
    url: string,
    options?: WalkthroughLoadOptions
  ) => Promise<WalkthroughResult>
  'walkthrough.select': (
    appName: string,
    runner: Runner,
    url: string | null
  ) => Promise<WalkthroughSelectResult>
  'walkthrough.translate': (url: string) => Promise<WalkthroughResult>
  'walkthrough.getLiveRoute': () => Promise<WalkthroughLiveRoute | null>
  'walkthrough.matchRoute': (
    appName: string,
    runner: Runner,
    routeText: string
  ) => Promise<number | null>
  'walkthrough.getProgress': (
    appName: string,
    runner: Runner,
    url: string
  ) => Promise<WalkthroughProgress>
  /** Reports changes made elsewhere until called again; a null URL stops. */
  'walkthrough.watchProgress': (
    appName: string,
    runner: Runner,
    url: string | null
  ) => void
  'walkthrough.setStepChecked': (
    appName: string,
    runner: Runner,
    url: string,
    stepId: string,
    checked: boolean
  ) => Promise<WalkthroughProgress>
  'walkthrough.setCurrentRoute': (
    appName: string,
    runner: Runner,
    url: string,
    routeIndex: number | null
  ) => Promise<WalkthroughProgress>
  'walkthrough.resetProgress': (
    appName: string,
    runner: Runner,
    url: string
  ) => Promise<WalkthroughProgress>
  'shorekeeper.listBackups': () => Promise<ShorekeeperBackupItem[]>
  'shorekeeper.uploadBackup': (args: {
    stages: HeroicBackupStageId[]
    fileName?: string
  }) => Promise<ShorekeeperBackupUploadResult>
  'shorekeeper.downloadBackup': (
    fileName: string
  ) => Promise<ShorekeeperBackupDownloadResult>
  'shorekeeper.deleteBackup': (fileName: string) => Promise<boolean>
  'shorekeeper.getVndbListAvailability': (
    forceRefresh?: boolean
  ) => Promise<VndbShorekeeperAvailabilityItem[]>
  'shorekeeper.getSaveFolderInfo': (appName: string) => Promise<SaveFolderInfo>
  'shorekeeper.getPhoneLink': () => Promise<{ url: string } | null>
  'shorekeeper.getOffloadCandidates': () => Promise<
    ShorekeeperOffloadCandidate[]
  >
  'shorekeeper.offloadGame': (
    appName: string
  ) => Promise<ShorekeeperOffloadResult>
  'shorekeeper.getGameStatus': (
    appName: string
  ) => Promise<ShorekeeperGameStatus>
  'vnCompatibility.get': (args: {
    titles: string[]
    engine?: string
  }) => Promise<VnCompatibilityResult | null>
  'vnCompatibility.installCodecs': (
    args: VnCompatibilityCodecInstallArgs
  ) => Promise<VnCompatibilityCodecInstallResult>
  'vnCompatibility.getInstalledCodecs': (
    winePrefix: string
  ) => Promise<string[]>
  'vnCompatibility.installJapaneseFonts': (args: {
    appName: string
    runner: Runner
  }) => Promise<VnCompatibilityCodecInstallResult>
  'vnCompatibility.hasJapaneseFonts': (winePrefix: string) => Promise<boolean>
  'vnCompatibility.createDedicatedPrefix': (
    args: VnCompatibilityPrefixCreateArgs
  ) => Promise<VnCompatibilityPrefixCreateResult>
  getProtonShortcuts: (prefix: string) => Promise<Array<ParsedProtonShorctut>>
  getHomeDir: () => Promise<string>
  listHeroicBackups: () => Promise<HeroicBackupDiscoveryResult>
  getWineImportProgress: () => Promise<{
    completed: number
    total: number
    pending: string[]
  }>
  exportHeroicBackup: (
    options: HeroicExportOptions
  ) => Promise<HeroicExportResult>
  validateHeroicBackup: (
    sourcePath: string
  ) => Promise<HeroicBackupValidationReport>
  applyHeroicBackup: (options: HeroicApplyOptions) => Promise<HeroicApplyResult>
  getRollbackSnapshot: () => Promise<HeroicRollbackSnapshot | null>
  rollbackHeroicBackup: () => Promise<HeroicApplyResult>
  restartHeroic: () => Promise<void>
  getSideloadPresetArtwork: (presetId: string) => Promise<{
    square: string
    hero: string
  }>
  downloadSideloadPresetInstaller: (
    presetId: string
  ) => Promise<{ installerPath: string }>
  runSideloadPresetInstaller: (
    presetId: string,
    silent?: boolean
  ) => Promise<{ status: 'done' | 'error'; error?: string }>
  detectSideloadPresetExecutable: (presetId: string) => Promise<string | null>
  getSideloadPresetStatuses: () => Promise<
    Record<
      string,
      { installed: boolean; prefixExists: boolean; prefix?: string }
    >
  >
  scanSideloadPresetGames: (presetId: string) => Promise<{
    games: ScannedSideloadGame[]
    missing: MissingSideloadGame[]
    prefix?: string
    error?: string
  }>
  addScannedSideloadGames: (
    presetId: string,
    gameIds: string[]
  ) => Promise<{ added: string[]; error?: string }>
}

interface FrontendMessages {
  'gameRuntime.changed': (state: GameRuntimeChangedEvent) => void
  'shorekeeper.offloadProgress': (progress: ShorekeeperOffloadProgress) => void
  'gameFiles.progress': (progress: GameFilesProgress) => void
  'walkthrough.liveRouteChanged': (route: WalkthroughLiveRoute | null) => void
  'walkthrough.progressChanged': (change: {
    appName: string
    runner: Runner
    url: string
    progress: WalkthroughProgress
  }) => void
  'localeEmulator.progress': (progress: LocaleEmulatorProgress) => void
  gameStatusUpdate: (status: GameStatus) => void
  'vnCompatibility.codecProgress': (
    progress: VnCompatibilityCodecProgress
  ) => void
  localLibraryFolderAdded: (folder: LocalLibraryWatchEntry) => void
  localLibraryArchiveExtractionProgress: (
    archivePath: string,
    progress: LocalLibraryArchiveExtractionProgress
  ) => void
  wineVersionsUpdated: () => void
  showDialog: (
    title: string,
    message: string,
    type: DialogType,
    buttons?: Array<ButtonOptions>
  ) => void
  changedDMQueueInformation: (
    elements: DMQueueElement[],
    state: DownloadManagerState
  ) => void
  maximized: () => void
  unmaximized: () => void
  fullscreen: (status: boolean) => void
  refreshLibrary: (runner?: Runner) => void
  openScreen: (screen: string) => void
  'connectivity-changed': (status: {
    status: ConnectivityStatus
    retryIn: number
  }) => void
  launchGame: (appName: string, runner: Runner, args: string[]) => void
  installGame: (appName: string, runner: Runner) => void
  recentGamesChanged: (newRecentGames: RecentGame[]) => void
  pushGameToLibrary: (info: GameInfo) => void
  progressOfWinetricks: (payload: {
    messages: string[]
    installingComponent: string
  }) => void
  progressOfWineManager: (version: string, progress: WineManagerStatus) => void
  wineImportProgress: (state: {
    completed: number
    total: number
    pending: string[]
  }) => void
  'installing-winetricks-component': (component: string) => void
  logFileUploaded: (url: string, data: UploadedLogData) => void
  logFileUploadDeleted: (url: string) => void
  progressUpdate: (progress: GameStatus) => void
  steamQrChallenge: (url: string) => void
  steamQrScanned: () => void
  steamGuardRequired: (type: string) => void
  steamLoginStatus: (status: { state: string; message?: string }) => void
  steamCloudSyncStatusChanged: (status: SteamCloudSyncStatus) => void
  steamDataFetchFailed: (failure: SteamDataFetchFailure) => void
  customCategoriesChanged: (payload: {
    customCategories: Record<string, string[]>
    customCategoriesOrder: string[]
  }) => void
  libraryListsChanged: (payload: {
    favourites?: Array<{ appName: string; title: string }>
    hidden?: Array<{ appName: string; title: string }>
  }) => void
  metadataChanged: (
    overrides: Record<
      string,
      {
        title?: string
        art_cover?: string
        art_square?: string
        isVisualNovel?: boolean
        discordPrivacy?: DiscordRpcPrivacyMode
      }
    >
  ) => void
  vndbMatchesChanged: (matches: Record<string, VndbGameMatch>) => void
  vndbMatchGamesProgress: (progress: VndbMatchGamesProgress) => void
  vndbSyncUserDataProgress: (progress: VndbUserDataSyncProgress) => void
  itchioOAuthCallback: (url: string) => void
  presetDownloadProgress: (progress: {
    presetId: string
    progress: number
  }) => void
  screenshotCaptured: (screenshot: CapturedScreenshot) => void
  shorekeeperTransferProgress: (progress: ShorekeeperTransferProgress) => void
  /** Library or metadata changes from the server have been applied. */
  shorekeeperCatalogChanged: () => void
  shorekeeperBackupsChanged: () => void
  shorekeeperSaveStatusChanged: (appName: string) => void
  /** Play sessions arrived from another device. */
  readingSessionsChanged: () => void
  activeReadingSessionChanged: (
    session: ActiveReadingSessionState | null
  ) => void

  // Used inside tests, so we can be a bit lenient with the type checking here
  message: (...params: unknown[]) => void
}

export type {
  SyncIPCFunctions,
  TestSyncIPCFunctions,
  AsyncIPCFunctions,
  FrontendMessages
}
