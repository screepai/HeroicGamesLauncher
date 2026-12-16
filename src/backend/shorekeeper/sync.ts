import { existsSync } from 'graceful-fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { GameInfo, Runner } from 'common/types'
import type {
  ShorekeeperCatalogItem,
  ShorekeeperGameMode,
  ShorekeeperSyncResult
} from 'common/types/shorekeeper'
import { configStore, tsStore } from 'backend/constants/key_value_stores'
import { getAllGameOverrides, setGameOverrides } from 'backend/game_overrides'
import { sendFrontendMessage } from 'backend/ipc'
import { logError, logInfo, LogPrefix } from 'backend/logger'
import {
  getReadingSessions,
  importMergedReadingSessions
} from 'backend/reading_log'
import { listScreenshots, saveScreenshotBuffer } from 'backend/screenshots'
import { libraryStore as sideloadLibraryStore } from 'backend/storeManagers/sideload/electronStores'
import { getAllStoredMatches } from 'backend/vndb/matches'
import { vndbMatchesStore } from 'backend/vndb/electronStore'
import {
  fetchShorekeeperCatalog,
  getShorekeeperConfig,
  postShorekeeperMetadata,
  shorekeeperFetch,
  type ShorekeeperConnectionOverride
} from './client'

function toLocalPath(baseDir: string, relativePosixPath: string): string {
  const parts = relativePosixPath.split('/').filter(Boolean)
  return join(baseDir, ...parts)
}

export function resolveShorekeeperGamePaths(
  item: ShorekeeperCatalogItem,
  options: { localCacheDir: string; smbMountPath: string }
): {
  mode: ShorekeeperGameMode
  isInstalled: boolean
  folderPath?: string
  executablePath?: string
} {
  if (options.localCacheDir) {
    const cachedDir = toLocalPath(
      options.localCacheDir,
      item.isArchive ? item.title : item.relativePath
    )
    if (existsSync(cachedDir)) {
      const exePath = item.executableRelPath
        ? toLocalPath(cachedDir, item.executableRelPath)
        : undefined
      return {
        mode: 'cached',
        isInstalled: true,
        folderPath: cachedDir,
        executablePath: exePath && existsSync(exePath) ? exePath : undefined
      }
    }
  }

  if (options.smbMountPath && !item.isArchive) {
    const mountedDir = toLocalPath(options.smbMountPath, item.relativePath)
    if (existsSync(mountedDir)) {
      const exePath = item.executableRelPath
        ? toLocalPath(mountedDir, item.executableRelPath)
        : undefined
      return {
        mode: 'nas-direct',
        isInstalled: true,
        folderPath: mountedDir,
        executablePath: exePath && existsSync(exePath) ? exePath : undefined
      }
    }
  }

  return {
    mode: 'remote',
    isInstalled: false
  }
}

// Other transfers and library edits may complete while files are in flight.
export function updateTransferredGame(
  appName: string,
  update: (game: GameInfo) => GameInfo
) {
  const games = [...sideloadLibraryStore.get('games', [])]
  const index = games.findIndex((game) => game.app_name === appName)
  if (index < 0) throw new Error('Game removed during transfer')
  games[index] = update(games[index])
  sideloadLibraryStore.set('games', games)
  sendFrontendMessage('refreshLibrary', 'sideload')
}

export async function syncShorekeeperCatalog(
  override?: ShorekeeperConnectionOverride
): Promise<{ added: number; updated: number }> {
  const cfg = getShorekeeperConfig()
  const catalog = await fetchShorekeeperCatalog(override)
  const games = [...sideloadLibraryStore.get('games', [])]
  const now = new Date().toISOString()

  let added = 0
  let updated = 0

  const indexById = new Map<string, number>()
  games.forEach((game, index) => {
    if (!indexById.has(game.app_name)) indexById.set(game.app_name, index)
    const id = game.shorekeeper?.id
    if (id && !indexById.has(id)) indexById.set(id, index)
  })
  for (const item of catalog.items) {
    const resolved = resolveShorekeeperGamePaths(item, {
      localCacheDir: cfg.localCacheDir,
      smbMountPath: cfg.smbMountPath
    })

    const existingIndex = indexById.get(item.id)

    const shorekeeperMeta = {
      id: item.id,
      relativePath: item.relativePath,
      isArchive: item.isArchive,
      sizeBytes: item.sizeBytes,
      mode: resolved.mode,
      executableRelPath: item.executableRelPath,
      lastSyncedAt: now
    }

    if (existingIndex === undefined) {
      const nextGame: GameInfo = {
        runner: 'sideload',
        app_name: item.id,
        title: item.title,
        art_cover: '',
        art_square: '',
        is_installed: resolved.isInstalled,
        canRunOffline: resolved.mode === 'cached',
        isVisualNovel: true,
        folder_name: resolved.folderPath,
        install: {
          platform: 'Windows',
          executable: resolved.executablePath,
          install_path: resolved.folderPath,
          is_dlc: false
        },
        shorekeeper: shorekeeperMeta
      }
      indexById.set(item.id, games.length)
      games.push(nextGame)
      added += 1
    } else {
      const existing = games[existingIndex]
      const keepManualLocal =
        existing.is_installed &&
        existing.install.executable &&
        existsSync(existing.install.executable) &&
        resolved.mode === 'remote'

      games[existingIndex] = {
        ...existing,
        is_installed: keepManualLocal ? true : resolved.isInstalled,
        folder_name: keepManualLocal
          ? existing.folder_name
          : (resolved.folderPath ?? existing.folder_name),
        install: {
          ...existing.install,
          install_path: keepManualLocal
            ? existing.install.install_path
            : (resolved.folderPath ?? existing.install.install_path),
          executable: keepManualLocal
            ? existing.install.executable
            : (resolved.executablePath ?? existing.install.executable)
        },
        shorekeeper: {
          ...shorekeeperMeta,
          mode: keepManualLocal ? 'cached' : resolved.mode
        }
      }
      updated += 1
    }
  }

  const remoteIds = new Set(catalog.items.map((item) => item.id))
  const nextGames = games.filter((g) => {
    if (
      !g.is_installed &&
      g.shorekeeper?.mode === 'remote' &&
      !remoteIds.has(g.shorekeeper.id)
    ) {
      return false
    }
    return true
  })

  sideloadLibraryStore.set('games', nextGames)
  sendFrontendMessage('refreshLibrary', 'sideload')
  return { added, updated }
}

export async function syncShorekeeperMetadata(
  override?: ShorekeeperConnectionOverride
): Promise<boolean> {
  const localPlaytime: Record<
    string,
    { firstPlayed?: string; lastPlayed?: string; totalPlayed?: number }
  > = {}
  for (const [appName, val] of Object.entries(tsStore.raw_store ?? {})) {
    if (val && typeof val === 'object') {
      localPlaytime[appName] = val as {
        firstPlayed?: string
        lastPlayed?: string
        totalPlayed?: number
      }
    }
  }

  const merged = await postShorekeeperMetadata(
    {
      vndbMatches: getAllStoredMatches(),
      gameOverrides: getAllGameOverrides(),
      playtime: localPlaytime,
      readingSessions: getReadingSessions(),
      customCategories: configStore.get('games.customCategories', {}),
      customCategoriesOrder: configStore.get('games.customCategoriesOrder', [])
    },
    override
  )

  if (merged.vndbMatches) {
    vndbMatchesStore.set('matches', merged.vndbMatches)
    sendFrontendMessage('vndbMatchesChanged', merged.vndbMatches)
  }

  if (merged.gameOverrides) {
    for (const [appName, gameOverride] of Object.entries(
      merged.gameOverrides
    )) {
      setGameOverrides(appName, gameOverride)
    }
    sendFrontendMessage('metadataChanged', getAllGameOverrides())
  }

  if (merged.playtime) {
    for (const [appName, pt] of Object.entries(merged.playtime)) {
      if (pt.firstPlayed) {
        tsStore.set(`${appName}.firstPlayed`, pt.firstPlayed)
      }
      if (pt.lastPlayed) {
        tsStore.set(`${appName}.lastPlayed`, pt.lastPlayed)
      }
      if (typeof pt.totalPlayed === 'number') {
        tsStore.set(`${appName}.totalPlayed`, pt.totalPlayed)
      }
    }
  }

  if (Array.isArray(merged.readingSessions)) {
    importMergedReadingSessions(merged.readingSessions)
  }

  if (merged.customCategories) {
    configStore.set('games.customCategories', merged.customCategories)
  }
  if (Array.isArray(merged.customCategoriesOrder)) {
    configStore.set('games.customCategoriesOrder', merged.customCategoriesOrder)
  }

  return true
}

export async function syncShorekeeperScreenshots(
  override?: ShorekeeperConnectionOverride
): Promise<{ uploaded: number; downloaded: number }> {
  const local = await listScreenshots()
  const localIds = new Set(local.map((s) => s.id))

  const res = await shorekeeperFetch('/api/screenshots', {}, override)
  if (!res.ok) {
    return { uploaded: 0, downloaded: 0 }
  }
  const remoteData = (await res.json()) as {
    items?: Array<{
      id: string
      appName: string
      runner: Runner
      title: string
      fileName: string
      capturedAt: string
      width?: number
      height?: number
    }>
  }
  const remoteItems = remoteData.items ?? []
  const remoteIds = new Set(remoteItems.map((s) => s.id))

  let uploaded = 0
  let downloaded = 0

  for (const shot of local) {
    if (remoteIds.has(shot.id) || !existsSync(shot.filePath)) {
      continue
    }
    const pngBase64 = (await readFile(shot.filePath)).toString('base64')
    const pushRes = await shorekeeperFetch(
      '/api/screenshots',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: shot.id,
          appName: shot.appName,
          runner: shot.runner,
          title: shot.title,
          fileName: shot.fileName,
          capturedAt: shot.capturedAt,
          width: shot.width,
          height: shot.height,
          pngBase64
        })
      },
      override
    )
    if (pushRes.ok) {
      uploaded += 1
    }
  }

  for (const remoteShot of remoteItems) {
    if (localIds.has(remoteShot.id)) {
      continue
    }
    const fileRes = await shorekeeperFetch(
      `/api/screenshots/${encodeURIComponent(remoteShot.id)}/file`,
      {},
      override
    )
    if (!fileRes.ok) {
      continue
    }
    const pngBuffer = Buffer.from(await fileRes.arrayBuffer())
    await saveScreenshotBuffer({
      appName: remoteShot.appName,
      runner: remoteShot.runner || 'sideload',
      title: remoteShot.title,
      pngBuffer,
      width: remoteShot.width,
      height: remoteShot.height,
      capturedAt: remoteShot.capturedAt
    })
    downloaded += 1
  }

  return { uploaded, downloaded }
}

export async function runFullShorekeeperSync(
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperSyncResult> {
  try {
    const cfg = getShorekeeperConfig()
    const { added, updated } = await syncShorekeeperCatalog(override)
    const metadataSynced = await syncShorekeeperMetadata(override)
    let screenshotsUploaded = 0
    let screenshotsDownloaded = 0

    if (cfg.syncScreenshots) {
      const shots = await syncShorekeeperScreenshots(override)
      screenshotsUploaded = shots.uploaded
      screenshotsDownloaded = shots.downloaded
    }

    logInfo(
      `Shorekeeper sync complete (+${added} added, ${updated} updated)`,
      LogPrefix.Backend
    )
    return {
      catalogAdded: added,
      catalogUpdated: updated,
      metadataSynced,
      screenshotsUploaded,
      screenshotsDownloaded
    }
  } catch (error) {
    logError(['Shorekeeper sync failed:', String(error)], LogPrefix.Backend)
    return {
      catalogAdded: 0,
      catalogUpdated: 0,
      metadataSynced: false,
      screenshotsUploaded: 0,
      screenshotsDownloaded: 0,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
