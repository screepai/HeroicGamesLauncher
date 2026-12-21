import type { GameMetadataOverride } from 'backend/game_overrides/electronStores'
import type { ReadingSession } from './readingLog'
import type { VndbGameMatch } from './vndb'

export type ShorekeeperGameMode = 'remote' | 'nas-direct' | 'cached'

export interface ShorekeeperSourceInfo {
  id: string
  relativePath: string
  isArchive: boolean
  sizeBytes: number
  mode: ShorekeeperGameMode
  executableRelPath?: string
  engine?: string | null
  isVnEngine?: boolean
  lastSyncedAt: string
}

export interface ShorekeeperHealth {
  ok: boolean
  service: string
  version: string
  hostName: string
  smbShareHint: string
  libraryCount: number
  metadataUpdatedAt: string | null
}

export interface ShorekeeperCatalogItem {
  id: string
  title: string
  relativePath: string
  isArchive: boolean
  sizeBytes: number
  fileCount: number
  executableRelPath?: string
  engine?: string | null
  isVnEngine?: boolean
  updatedAt: string
}

export interface ShorekeeperCatalogResponse {
  hostName: string
  smbShareHint: string
  items: ShorekeeperCatalogItem[]
  metadataUpdatedAt: string | null
}

export interface ShorekeeperManifestFile {
  sha256?: string
  relativePath: string
  size: number
  mtimeMs: number
}

export interface ShorekeeperGameManifest {
  id: string
  title: string
  isArchive: boolean
  files: ShorekeeperManifestFile[]
}

export interface ShorekeeperCategoryMembershipEntry {
  member: boolean
  updatedAt: string
  device?: string
}

export type ShorekeeperCategoryMembershipMap = Record<
  string,
  Record<string, ShorekeeperCategoryMembershipEntry>
>

export interface ShorekeeperNamedListMembershipEntry {
  member: boolean
  title?: string
  updatedAt: string
  device?: string
}

export type ShorekeeperNamedListMembershipMap = Record<
  string,
  ShorekeeperNamedListMembershipEntry
>

export type ShorekeeperVndbLabelCategorySyncMode =
  | 'ask'
  | 'automatic'
  | 'disabled'

export interface ShorekeeperCustomCategoriesChangedPayload {
  customCategories: Record<string, string[]>
  customCategoriesOrder: string[]
}

export interface ShorekeeperLibraryListsChangedPayload {
  favourites?: Array<{ appName: string; title: string }>
  hidden?: Array<{ appName: string; title: string }>
}

export interface ShorekeeperMetadataPayload {
  version: number
  updatedAt: string | null
  lastDevice?: string
  vndbMatches: Record<string, VndbGameMatch>
  gameOverrides: Record<string, GameMetadataOverride>
  playtime: Record<
    string,
    {
      firstPlayed?: string
      lastPlayed?: string
      totalPlayed?: number
      lastPlayedDevice?: string
    }
  >
  readingSessions: ReadingSession[]
  customCategories: Record<string, string[]>
  customCategoriesOrder: string[]
  categoryMembership?: ShorekeeperCategoryMembershipMap
  categoryTombstones?: Record<string, string>
  categoriesOrderUpdatedAt?: string
  vndbLabelCategorySyncMode?: ShorekeeperVndbLabelCategorySyncMode
  vndbLabelCategorySyncModeUpdatedAt?: string
  favourites?: Array<{ appName: string; title: string }>
  favouritesMembership?: ShorekeeperNamedListMembershipMap
  hidden?: Array<{ appName: string; title: string }>
  hiddenMembership?: ShorekeeperNamedListMembershipMap
}

export interface ShorekeeperTransferProgress {
  appName: string
  gameId: string
  title: string
  downloadedBytes: number
  totalBytes: number
  currentFile: string
  percent: number
  status:
    | 'downloading'
    | 'uploading'
    | 'extracting'
    | 'done'
    | 'error'
    | 'cancelled'
  error?: string
}

export interface ShorekeeperFolderReview {
  id: string
  destinationName: string
  folders: { relativePath: string; files: number; executable: string | null }[]
}

export interface ShorekeeperFolderChoice {
  id: string
  selection?: { relativePath: string; destinationName: string }
}

export interface ShorekeeperUploadArchiveOptions {
  reviewFolders?: boolean
  archivePath: string
  extractOnServer?: boolean
  deleteArchive?: boolean
  password?: string
}

export interface ShorekeeperUploadArchiveResult {
  review?: ShorekeeperFolderReview
  status: 'done' | 'error' | 'cancelled'
  cleanupSignature?: string
  uploaded?: ShorekeeperCatalogItem
  extracted?: ShorekeeperCatalogItem
  deletedArchive?: boolean
  error?: string
}

export interface ShorekeeperExtractOnServerOptions {
  appName: string
  password?: string
  deleteArchive?: boolean
  destinationName?: string
}

export interface ShorekeeperExtractOnServerResult {
  status: 'done' | 'error'
  game?: ShorekeeperCatalogItem
  deletedArchive?: boolean
  error?: string
}

export interface ShorekeeperPushGameOptions {
  appName: string
  removeLocalAfterUpload?: boolean
  folderNameOverride?: string
}

export interface ShorekeeperPushGameResult {
  status: 'done' | 'error' | 'cancelled'
  game?: ShorekeeperCatalogItem
  uploadedFiles?: number
  skippedFiles?: number
  removedLocal?: boolean
  mode?: ShorekeeperGameMode
  error?: string
}

export interface ShorekeeperSyncResult {
  catalogAdded: number
  catalogUpdated: number
  metadataSynced: boolean
  screenshotsUploaded: number
  screenshotsDownloaded: number
  error?: string
}

export interface ShorekeeperRemoteSaveMeta {
  appName: string
  hash: string
  sizeBytes: number
  updatedAt: string
  deviceName: string
}

export type ShorekeeperSaveSyncResult =
  | {
      status: 'up-to-date' | 'uploaded' | 'downloaded' | 'no-save-folder'
      message?: string
      backupPath?: string
      discoveredSavePath?: string
      remoteMeta?: ShorekeeperRemoteSaveMeta
    }
  | {
      status: 'conflict'
      localHash: string
      remoteMeta: ShorekeeperRemoteSaveMeta
    }
  | {
      status: 'error'
      error: string
    }

export interface ShorekeeperBackupItem {
  fileName: string
  sizeBytes: number
  createdAt: string
  deviceName?: string
  platform?: string
  heroicVersion?: string
  stages?: string[]
}

export interface ShorekeeperBackupUploadResult {
  ok: boolean
  backup?: ShorekeeperBackupItem
  error?: string
}

export interface ShorekeeperBackupDownloadResult {
  ok: boolean
  localPath?: string
  error?: string
}

export interface ShorekeeperGameStatus {
  lastPlayedAt?: string
  lastPlayedDevice?: string
  isThisDevice: boolean
  savesSyncedAt?: string
  savesInSync: boolean | null
}

export type ShorekeeperOffloadReason =
  | 'finished-on-vndb'
  | 'not-played-recently'

export type ShorekeeperSaveFolderLocation =
  | 'inside-install'
  | 'outside-install'
  | 'unknown'

export interface ShorekeeperOffloadCandidate {
  appName: string
  title: string
  sizeBytes: number
  reason: ShorekeeperOffloadReason
  onNas: boolean
  saveFolderLocation: ShorekeeperSaveFolderLocation
  lastPlayedAt?: string
}

export type ShorekeeperOffloadStep =
  | 'preflight'
  | 'uploading'
  | 'verifying'
  | 'syncing-saves'
  | 'backing-up-saves'
  | 'removing-local'
  | 'done'
  | 'error'

export interface ShorekeeperOffloadProgress {
  appName: string
  step: ShorekeeperOffloadStep
  percent?: number
  message: string
}

export type ShorekeeperOffloadResult =
  | {
      status: 'done'
      freedBytes: number
      mode: 'nas-direct' | 'remote'
    }
  | {
      status: 'error'
      step: ShorekeeperOffloadStep
      error: string
    }
