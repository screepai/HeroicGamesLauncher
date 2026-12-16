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
  updatedAt: string
}

export interface ShorekeeperCatalogResponse {
  hostName: string
  smbShareHint: string
  items: ShorekeeperCatalogItem[]
  metadataUpdatedAt: string | null
}

export interface ShorekeeperManifestFile {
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
    }
  >
  readingSessions: ReadingSession[]
  customCategories: Record<string, string[]>
  customCategoriesOrder: string[]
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

export interface ShorekeeperUploadArchiveOptions {
  archivePath: string
  extractOnServer?: boolean
  deleteArchive?: boolean
  password?: string
}

export interface ShorekeeperUploadArchiveResult {
  status: 'done' | 'error' | 'cancelled'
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
