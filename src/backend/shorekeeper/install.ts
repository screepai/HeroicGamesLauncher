import { existsSync } from 'graceful-fs'
import {
  lstat,
  mkdir,
  readdir,
  rename,
  rm,
  rmdir,
  stat
} from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { downloadFile, startTransfer } from './transfers'
import { getLocalDeleteBlocker, isPathInsideOrEqual } from './localCopyGuard'
import { sanitizeArchiveDestinationName, updateTransferredGame } from './sync'
import { forgetSaveSyncState } from './saves'
import type { ShorekeeperTransferProgress } from 'common/types/shorekeeper'
import { heroicInstallPath } from 'backend/constants/paths'
import {
  GameBusyError,
  withGameOperation,
  withGameOperationSync
} from 'backend/gameRuntime'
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
  resolveShorekeeperConnection,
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
): Promise<{
  status: 'done' | 'error' | 'cancelled'
  installPath?: string
  error?: string
}> {
  const games = [...sideloadLibraryStore.get('games', [])]
  const index = games.findIndex((g) => g.app_name === appName)
  if (index === -1 || !games[index].shorekeeper) {
    return { status: 'error', error: 'Shorekeeper game not found in library' }
  }

  const game = games[index]
  const sk = game.shorekeeper!
  const transfer = startTransfer(appName)
  if (!transfer)
    return {
      status: 'error',
      error: 'A transfer is already running for this game'
    }
  try {
    return await withGameOperation(
      appName,
      'Installing from Shorekeeper',
      async ({ setLabel }) => {
        const cfg = getShorekeeperConfig()
        const cacheRoot =
          options?.destinationRoot ||
          cfg.localCacheDir ||
          join(heroicInstallPath, 'Shorekeeper')

        const { signal } = transfer
        let downloadedBytes = 0
        let totalBytes = 0
        const progress = { appName, gameId: sk.id, title: game.title }
        let stagingDir: string | undefined
        try {
          emitProgress({
            ...progress,
            downloadedBytes,
            totalBytes,
            currentFile: '',
            percent: 0,
            status: 'downloading'
          })
          const connection = resolveShorekeeperConnection(override)
          const manifest = await fetchShorekeeperManifest(
            sk.id,
            connection,
            signal
          )
          totalBytes = manifest.files.reduce((sum, f) => sum + f.size, 0)
          if (!manifest.files.length)
            throw new Error('Shorekeeper game has no files')
          const destination = join(
            cacheRoot,
            ...sk.relativePath.split('/').filter(Boolean)
          )
          // Keep new installs hidden from catalog sync until every file is complete.
          const targetDir =
            sk.isArchive || !existsSync(destination)
              ? join(cacheRoot, `.shorekeeper-dl-${sk.id}`)
              : destination
          if (targetDir !== destination) stagingDir = targetDir
          await mkdir(targetDir, { recursive: true })
          let lastPercent = -1
          const advance = (currentFile: string, bytes: number) => {
            downloadedBytes += bytes
            const percent = totalBytes
              ? Math.min(99, Math.round((downloadedBytes * 100) / totalBytes))
              : 99
            if (percent === lastPercent || signal.aborted) return
            lastPercent = percent
            emitProgress({
              ...progress,
              downloadedBytes,
              totalBytes,
              currentFile,
              percent,
              status: 'downloading'
            })
          }
          await transfer.run(manifest.files, async (file) => {
            const parts = file.relativePath.split(/[\\/]/)
            if (parts.some((part) => !part || part === '..' || part === '.'))
              throw new Error('Invalid manifest path')
            const localFile = join(targetDir, ...parts)
            await mkdir(dirname(localFile), { recursive: true })
            const existing = await stat(localFile).catch(
              (error: NodeJS.ErrnoException) => {
                if (error.code !== 'ENOENT') throw error
                return undefined
              }
            )
            if (
              existing?.isFile() &&
              (existing.size === file.size ||
                (typeof file.mtimeMs === 'number' &&
                  existing.mtimeMs > file.mtimeMs + 2000))
            ) {
              advance(file.relativePath, file.size)
              return
            }
            await downloadFile({
              connection,
              signal,
              endpoint: `/api/games/${encodeURIComponent(sk.id)}/file?path=${encodeURIComponent(file.relativePath)}`,
              size: file.size,
              mtimeMs: file.mtimeMs,
              path: localFile,
              onChunk: (bytes) => advance(file.relativePath, bytes)
            })
          })
          transfer.seal()
          let finalFolder = destination
          if (!manifest.isArchive && targetDir !== destination) {
            await mkdir(dirname(destination), { recursive: true })
            await rename(targetDir, destination)
          }
          if (manifest.isArchive && manifest.files[0]) {
            setLabel('Extracting Shorekeeper archive')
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
            const destinationName = sanitizeArchiveDestinationName(
              game.title,
              sk.id
            )
            const destPath = join(cacheRoot, destinationName)
            if (
              !isPathInsideOrEqual(cacheRoot, destPath) ||
              resolve(destPath) === resolve(cacheRoot)
            ) {
              throw new Error(`Unsafe archive destination path: ${destPath}`)
            }
            let destStat: Awaited<ReturnType<typeof lstat>> | undefined
            try {
              destStat = await lstat(destPath)
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
                throw error
              }
            }
            if (destStat) {
              if (!destStat.isDirectory()) {
                throw new Error(
                  `Destination path "${destPath}" already exists and is not an empty folder`
                )
              }
              const existingEntries = await readdir(destPath)
              if (existingEntries.length > 0) {
                throw new Error(
                  `Destination folder "${destPath}" already exists and is not empty`
                )
              }
              await rmdir(destPath)
            }
            const extracted = await extractLocalLibraryArchive({
              archivePath,
              cleanupPath: targetDir,
              destinationDirectory: cacheRoot,
              destinationName,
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

          updateTransferredGame(appName, (current) => ({
            ...current,
            is_installed: true,
            canRunOffline: true,
            folder_name: finalFolder,
            install: {
              ...current.install,
              install_path: finalFolder,
              executable:
                executablePath && existsSync(executablePath)
                  ? executablePath
                  : current.install.executable
            },
            shorekeeper: {
              ...sk,
              executableRelPath,
              mode: 'cached',
              lastSyncedAt: new Date().toISOString()
            }
          }))

          await forgetSaveSyncState([appName, sk.id])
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
          logInfo(
            `Cached Shorekeeper game locally: ${game.title}`,
            LogPrefix.Backend
          )
          return { status: 'done', installPath: finalFolder }
        } catch (error) {
          if (transfer.cancelled) {
            // Drop this run's hidden download folder; the library entry is untouched.
            if (stagingDir)
              await rm(stagingDir, { recursive: true, force: true })
            emitProgress({
              ...progress,
              downloadedBytes,
              totalBytes,
              currentFile: '',
              percent: 0,
              status: 'cancelled'
            })
            return { status: 'cancelled' }
          }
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
      },
      { title: game.title, aliasIds: sk.id }
    )
  } catch (error) {
    if (error instanceof GameBusyError) {
      return { status: 'error', error: error.message }
    }
    throw error
  } finally {
    transfer.finish()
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
  try {
    return withGameOperationSync(
      appName,
      'Switching to NAS direct play',
      () => {
        const cfg = getShorekeeperConfig()
        if (!cfg.smbMountPath) {
          return {
            status: 'error',
            error:
              'Configure your Shorekeeper SMB/NFS mount path in Settings first'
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
      },
      { title: game.title, aliasIds: sk.id }
    )
  } catch (error) {
    if (error instanceof GameBusyError) {
      return { status: 'error', error: error.message }
    }
    throw error
  }
}

export async function removeShorekeeperLocalCache(
  appName: string,
  options?: {
    lockToken?: symbol
    onlyIfMissing?: boolean
    verifiedSource?: {
      id: string
      path: string
      dev: number
      ino: number
      unchanged?: () => Promise<boolean>
    }
  }
): Promise<{
  status: 'done' | 'error'
  mode?: 'nas-direct' | 'remote'
  error?: string
}> {
  const games = [...sideloadLibraryStore.get('games', [])]
  const index = games.findIndex((g) => g.app_name === appName)
  if (index === -1 || !games[index].shorekeeper) {
    return { status: 'error', error: 'Shorekeeper game not found in library' }
  }

  const game = games[index]
  const sk = game.shorekeeper!
  try {
    return await withGameOperation(
      appName,
      'Removing local cache',
      async () => {
        if (sk.mode !== 'cached') {
          return {
            status: 'error',
            error: 'This game does not have a local Shorekeeper cache copy'
          }
        }

        const cfg = getShorekeeperConfig()
        const localDir =
          game.install.install_path?.trim() ||
          game.folder_name?.trim() ||
          (game.install.executable ? dirname(game.install.executable) : '')

        if (!localDir) {
          return {
            status: 'error',
            error: 'Local cache folder path is unknown'
          }
        }

        const verified = options?.verifiedSource
        const sourceChanged = {
          status: 'error' as const,
          error:
            'Local install changed during upload. Cleanup stopped to protect your files.'
        }
        if (
          verified &&
          (verified.id !== sk.id ||
            resolve(verified.path) !== resolve(localDir))
        ) {
          return sourceChanged
        }

        try {
          let localExists = true
          try {
            await lstat(localDir)
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
            localExists = false
          }
          if (
            (!localExists && verified) ||
            (localExists && options?.onlyIfMissing)
          )
            return sourceChanged
          if (localExists) {
            const blocker = await getLocalDeleteBlocker(localDir, {
              appName,
              smbMountPath: cfg.smbMountPath
            })
            if (blocker) return { status: 'error', error: blocker }
            // The verified directory can be replaced under the same name
            // while a live refresh or save backup runs.
            if (verified) {
              if (verified.unchanged && !(await verified.unchanged()))
                return sourceChanged
              const current = await lstat(localDir)
              const latest = sideloadLibraryStore
                .get('games', [])
                .find((item) => item.app_name === appName)
              const latestDir =
                latest?.install.install_path?.trim() ||
                latest?.folder_name?.trim() ||
                (latest?.install.executable
                  ? dirname(latest.install.executable)
                  : '')
              if (
                !latestDir ||
                resolve(latestDir) !== resolve(verified.path) ||
                latest?.shorekeeper?.mode !== 'cached' ||
                latest.shorekeeper.id !== verified.id ||
                !current.isDirectory() ||
                current.dev !== verified.dev ||
                current.ino !== verified.ino
              ) {
                return sourceChanged
              }
            }
            await rm(localDir, { recursive: true, force: true })
          }
          await forgetSaveSyncState([appName, sk.id])
        } catch (error) {
          return {
            status: 'error',
            error: error instanceof Error ? error.message : String(error)
          }
        }

        // Re-evaluate whether NAS direct play is available, otherwise mark remote.
        const nasDir =
          cfg.smbMountPath && !sk.isArchive
            ? join(
                cfg.smbMountPath,
                ...sk.relativePath.split('/').filter(Boolean)
              )
            : undefined
        const nasExists = Boolean(nasDir && existsSync(nasDir))
        const nasExe =
          nasExists && nasDir && sk.executableRelPath
            ? join(nasDir, ...sk.executableRelPath.split('/').filter(Boolean))
            : undefined
        const nextMode: 'nas-direct' | 'remote' = nasExists
          ? 'nas-direct'
          : 'remote'

        updateTransferredGame(appName, (current) => ({
          ...current,
          is_installed: nasExists,
          canRunOffline: false,
          folder_name: nasExists ? nasDir : undefined,
          install: {
            ...current.install,
            install_path: nasExists ? nasDir : undefined,
            executable: nasExe && existsSync(nasExe) ? nasExe : undefined
          },
          shorekeeper: {
            ...sk,
            mode: nextMode,
            lastSyncedAt: new Date().toISOString()
          }
        }))

        logInfo(
          `Removed local Shorekeeper cache for ${game.title} (now ${nextMode})`,
          LogPrefix.Backend
        )
        return { status: 'done', mode: nextMode }
      },
      { title: game.title, aliasIds: sk.id, lockToken: options?.lockToken }
    )
  } catch (error) {
    if (error instanceof GameBusyError) {
      return { status: 'error', error: error.message }
    }
    throw error
  }
}
