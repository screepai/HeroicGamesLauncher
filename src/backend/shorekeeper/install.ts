import { createWriteStream, existsSync } from 'graceful-fs'
import { mkdir, readdir, rm, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ShorekeeperTransferProgress } from 'common/types/shorekeeper'
import { heroicInstallPath } from 'backend/constants/paths'
import { sendFrontendMessage } from 'backend/ipc'
import {
  extractLocalLibraryArchive,
  listLocalLibraryArchive
} from 'backend/local_library_archive'
import { logError, logInfo, LogPrefix } from 'backend/logger'
import { libraryStore as sideloadLibraryStore } from 'backend/storeManagers/sideload/electronStores'
import {
  fetchShorekeeperManifest,
  getShorekeeperConfig,
  shorekeeperFetch,
  type ShorekeeperConnectionOverride
} from './client'

function emitProgress(progress: ShorekeeperTransferProgress) {
  sendFrontendMessage('shorekeeperTransferProgress', progress)
}

async function findInstalledExecutable(
  folder: string
): Promise<string | undefined> {
  const extensions = ['.exe', '.appimage', '.sh']
  const ignoredPatterns = [
    /unins/i,
    /setup/i,
    /install/i,
    /redist/i,
    /vcredist/i,
    /directx/i,
    /dxsetup/i,
    /crashreport/i,
    /config/i
  ]
  let visited = 0
  let best: { relativePath: string; score: number } | undefined

  async function walk(relativeDir: string, depth: number) {
    let entries
    try {
      entries = await readdir(join(folder, relativeDir), {
        withFileTypes: true
      })
    } catch {
      return
    }
    for (const entry of entries) {
      // Bound traversal, including directories, and never follow symlinks.
      if (++visited > 10000) return
      if (entry.name.startsWith('.')) continue
      const relativePath = relativeDir
        ? `${relativeDir}/${entry.name}`
        : entry.name
      if (entry.isDirectory() && depth < 4) {
        await walk(relativePath, depth + 1)
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase()
        if (!extensions.some((ext) => lower.endsWith(ext))) continue
        const ignored = ignoredPatterns.some((pattern) =>
          pattern.test(entry.name)
        )
        const score =
          (ignored ? -100 : 0) -
          (depth + 1) * 10 +
          (lower.endsWith('.exe') ? 5 : 0)
        if (!best || score > best.score) best = { relativePath, score }
      }
    }
  }

  await walk('', 0)
  return best?.relativePath
}

export async function installShorekeeperGameLocally(
  appName: string,
  options?: { destinationRoot?: string },
  override?: ShorekeeperConnectionOverride
): Promise<{ status: 'done' | 'error'; installPath?: string; error?: string }> {
  const games = [...sideloadLibraryStore.get('games', [])]
  const index = games.findIndex((g) => g.app_name === appName)
  if (index === -1 || !games[index].shorekeeper) {
    return { status: 'error', error: 'Shorekeeper game not found in library' }
  }

  const game = games[index]
  const sk = game.shorekeeper!
  const cfg = getShorekeeperConfig()
  const cacheRoot =
    options?.destinationRoot ||
    cfg.localCacheDir ||
    join(heroicInstallPath, 'Shorekeeper')

  try {
    const manifest = await fetchShorekeeperManifest(sk.id, override)
    const totalBytes = manifest.files.reduce((sum, f) => sum + f.size, 0)
    await mkdir(cacheRoot, { recursive: true })
    const targetDir = sk.isArchive
      ? join(cacheRoot, `.shorekeeper-dl-${sk.id}`)
      : join(cacheRoot, ...sk.relativePath.split('/').filter(Boolean))
    await mkdir(targetDir, { recursive: true })

    let downloadedBytes = 0

    for (const file of manifest.files) {
      const localFile = join(
        targetDir,
        ...file.relativePath.split('/').filter(Boolean)
      )
      await mkdir(dirname(localFile), { recursive: true })

      // Skip already-identical local files for fast resume/repair
      if (existsSync(localFile)) {
        const existingStat = await stat(localFile)
        if (existingStat.size === file.size) {
          downloadedBytes += file.size
          emitProgress({
            appName,
            gameId: sk.id,
            title: game.title,
            downloadedBytes,
            totalBytes,
            currentFile: file.relativePath,
            percent:
              totalBytes > 0
                ? Math.round((downloadedBytes / totalBytes) * 100)
                : 100,
            status: 'downloading'
          })
          continue
        }
      }

      const res = await shorekeeperFetch(
        `/api/games/${encodeURIComponent(sk.id)}/file?path=${encodeURIComponent(file.relativePath)}`,
        {},
        override
      )
      if (!res.ok || !res.body) {
        throw new Error(
          `Failed to download ${file.relativePath} (HTTP ${res.status})`
        )
      }

      const readable = Readable.fromWeb(res.body as never)
      readable.on('data', (chunk: Buffer) => {
        downloadedBytes += chunk.length
        emitProgress({
          appName,
          gameId: sk.id,
          title: game.title,
          downloadedBytes,
          totalBytes,
          currentFile: file.relativePath,
          percent:
            totalBytes > 0
              ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100))
              : 50,
          status: 'downloading'
        })
      })
      await pipeline(readable, createWriteStream(localFile))
    }

    let finalFolder = targetDir
    if (manifest.isArchive && manifest.files[0]) {
      emitProgress({
        appName,
        gameId: sk.id,
        title: game.title,
        downloadedBytes: totalBytes,
        totalBytes,
        currentFile: manifest.files[0].relativePath,
        percent: 99,
        status: 'extracting'
      })
      const archivePath = join(
        targetDir,
        ...manifest.files[0].relativePath.split('/').filter(Boolean)
      )
      const entries = await listLocalLibraryArchive(archivePath)
      const destPath = join(cacheRoot, game.title)
      if (existsSync(destPath)) {
        await rm(destPath, { recursive: true, force: true })
      }
      const extracted = await extractLocalLibraryArchive({
        archivePath,
        cleanupPath: targetDir,
        destinationDirectory: cacheRoot,
        destinationName: game.title,
        selectedPaths: entries.map((entry) => entry.path)
      })
      finalFolder = extracted.folderPath
    }

    let executableRelPath = sk.executableRelPath
    let executablePath = executableRelPath
      ? join(finalFolder, ...executableRelPath.split('/').filter(Boolean))
      : undefined
    if (!executablePath || !existsSync(executablePath)) {
      const found = await findInstalledExecutable(finalFolder)
      if (found) {
        executableRelPath = found
        executablePath = join(finalFolder, ...found.split('/'))
      }
    }

    games[index] = {
      ...game,
      is_installed: true,
      canRunOffline: true,
      folder_name: finalFolder,
      install: {
        ...game.install,
        install_path: finalFolder,
        executable:
          executablePath && existsSync(executablePath)
            ? executablePath
            : game.install.executable
      },
      shorekeeper: {
        ...sk,
        executableRelPath,
        mode: 'cached',
        lastSyncedAt: new Date().toISOString()
      }
    }
    sideloadLibraryStore.set('games', games)
    sendFrontendMessage('refreshLibrary', 'sideload')

    emitProgress({
      appName,
      gameId: sk.id,
      title: game.title,
      downloadedBytes: totalBytes,
      totalBytes,
      currentFile: '',
      percent: 100,
      status: 'done'
    })
    logInfo(`Cached Shorekeeper game locally: ${game.title}`, LogPrefix.Backend)
    return { status: 'done', installPath: finalFolder }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logError(
      ['Failed to install Shorekeeper game locally:', message],
      LogPrefix.Backend
    )
    emitProgress({
      appName,
      gameId: sk.id,
      title: game.title,
      downloadedBytes: 0,
      totalBytes: 0,
      currentFile: '',
      percent: 0,
      status: 'error',
      error: message
    })
    return { status: 'error', error: message }
  }
}

export function switchShorekeeperGameToNasDirect(appName: string): {
  status: 'done' | 'error'
  installPath?: string
  error?: string
} {
  const games = [...sideloadLibraryStore.get('games', [])]
  const index = games.findIndex((g) => g.app_name === appName)
  if (index === -1 || !games[index].shorekeeper) {
    return { status: 'error', error: 'Shorekeeper game not found' }
  }
  const game = games[index]
  const sk = game.shorekeeper!
  const cfg = getShorekeeperConfig()
  if (!cfg.smbMountPath) {
    return {
      status: 'error',
      error: 'Configure your Shorekeeper SMB/NFS mount path in Settings first'
    }
  }
  if (sk.isArchive) {
    return {
      status: 'error',
      error: 'Archived games must be downloaded/extracted locally first'
    }
  }

  const mountedDir = join(
    cfg.smbMountPath,
    ...sk.relativePath.split('/').filter(Boolean)
  )
  if (!existsSync(mountedDir)) {
    return {
      status: 'error',
      error: `NAS path not reachable: ${mountedDir}`
    }
  }

  const executablePath = sk.executableRelPath
    ? join(mountedDir, ...sk.executableRelPath.split('/').filter(Boolean))
    : undefined

  games[index] = {
    ...game,
    is_installed: true,
    canRunOffline: false,
    folder_name: mountedDir,
    install: {
      ...game.install,
      install_path: mountedDir,
      executable:
        executablePath && existsSync(executablePath)
          ? executablePath
          : game.install.executable
    },
    shorekeeper: {
      ...sk,
      mode: 'nas-direct',
      lastSyncedAt: new Date().toISOString()
    }
  }
  sideloadLibraryStore.set('games', games)
  sendFrontendMessage('refreshLibrary', 'sideload')
  return { status: 'done', installPath: mountedDir }
}
