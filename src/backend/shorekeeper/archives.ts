import { createReadStream, existsSync } from 'graceful-fs'
import { readdir, rm, stat } from 'node:fs/promises'
import http from 'node:http'
import https from 'node:https'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import type {
  ShorekeeperCatalogItem,
  ShorekeeperExtractOnServerOptions,
  ShorekeeperExtractOnServerResult,
  ShorekeeperGameMode,
  ShorekeeperPushGameOptions,
  ShorekeeperPushGameResult,
  ShorekeeperTransferProgress,
  ShorekeeperUploadArchiveOptions,
  ShorekeeperUploadArchiveResult
} from 'common/types/shorekeeper'
import { sendFrontendMessage } from 'backend/ipc'
import { logError, logInfo, LogPrefix } from 'backend/logger'
import { libraryStore as sideloadLibraryStore } from 'backend/storeManagers/sideload/electronStores'
import { getUnsafeGameFolderReason } from 'backend/storeManagers/sideload/safeFolders'
import {
  getShorekeeperConfig,
  resolveShorekeeperConnection,
  shorekeeperJson,
  type ShorekeeperConnectionOverride
} from './client'
import { syncShorekeeperCatalog, syncShorekeeperMetadata } from './sync'

export const SHOREKEEPER_UPLOAD_PROGRESS_KEY = '__shorekeeper_upload__'

const SUPPORTED_ARCHIVE_SUFFIXES = ['.zip', '.7z', '.rar', '.tar.gz', '.tar.xz']

function isSupportedArchiveName(filename: string): boolean {
  const lower = filename.toLowerCase()
  return SUPPORTED_ARCHIVE_SUFFIXES.some((ext) => lower.endsWith(ext))
}

function emitProgress(progress: ShorekeeperTransferProgress) {
  sendFrontendMessage('shorekeeperTransferProgress', progress)
}

interface ServerUploadResponse {
  ok: boolean
  uploaded: ShorekeeperCatalogItem
  extracted?: ShorekeeperCatalogItem
  deletedArchive?: boolean
  error?: string
}

export async function uploadArchiveToShorekeeper(
  options: ShorekeeperUploadArchiveOptions,
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperUploadArchiveResult> {
  const archivePath = options.archivePath?.trim()
  if (!archivePath || !existsSync(archivePath)) {
    return { status: 'error', error: 'Selected archive file does not exist' }
  }

  const filename = basename(archivePath)
  if (!isSupportedArchiveName(filename)) {
    return {
      status: 'error',
      error:
        'Unsupported archive format. Supported formats: .zip, .7z, .rar, .tar.gz, .tar.xz'
    }
  }

  const fileStat = await stat(archivePath)
  if (!fileStat.isFile()) {
    return { status: 'error', error: 'Selected path is not a file' }
  }

  const totalBytes = fileStat.size
  const extractOnServer = options.extractOnServer ?? true
  const deleteArchive = options.deleteArchive ?? extractOnServer

  try {
    const { url, token, deviceName } = resolveShorekeeperConnection(override)
    const params = new URLSearchParams()
    params.set('extract', extractOnServer ? '1' : '0')
    if (extractOnServer && deleteArchive) {
      params.set('deleteArchive', '1')
    }

    const targetUrl = new URL(
      `${url}/api/archives/${encodeURIComponent(filename)}?${params.toString()}`
    )
    const transport = targetUrl.protocol === 'https:' ? https : http

    emitProgress({
      appName: SHOREKEEPER_UPLOAD_PROGRESS_KEY,
      gameId: '',
      title: filename,
      downloadedBytes: 0,
      totalBytes,
      currentFile: filename,
      percent: 0,
      status: 'uploading'
    })

    const serverResponse = await new Promise<ServerUploadResponse>(
      (resolve, reject) => {
        const headers: Record<string, string | number> = {
          Authorization: `Bearer ${token}`,
          'X-Heroic-Device': deviceName,
          'Content-Type': 'application/octet-stream',
          'Content-Length': totalBytes
        }
        if (options.password) {
          headers['X-Archive-Password'] = options.password
        }

        const req = transport.request(
          targetUrl,
          { method: 'PUT', headers },
          (res) => {
            const chunks: Buffer[] = []
            res.on('data', (chunk: Buffer) => chunks.push(chunk))
            res.on('end', () => {
              const rawText = Buffer.concat(chunks).toString('utf8')
              let parsed: ServerUploadResponse | { error?: string } | undefined
              try {
                parsed = rawText
                  ? (JSON.parse(rawText) as ServerUploadResponse)
                  : undefined
              } catch {
                parsed = undefined
              }
              const status = res.statusCode ?? 500
              if (status >= 400) {
                reject(
                  new Error(
                    (parsed && 'error' in parsed && parsed.error) ||
                      rawText ||
                      `Shorekeeper HTTP ${status}`
                  )
                )
                return
              }
              resolve(parsed as ServerUploadResponse)
            })
            res.on('error', reject)
          }
        )

        req.on('error', reject)

        let uploadedBytes = 0
        let lastEmittedPercent = -1
        const fileStream = createReadStream(archivePath)
        fileStream.on('data', (chunk: Buffer | string) => {
          uploadedBytes +=
            typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length
          const percent =
            totalBytes > 0
              ? Math.min(99, Math.round((uploadedBytes / totalBytes) * 100))
              : 99
          if (percent !== lastEmittedPercent) {
            lastEmittedPercent = percent
            emitProgress({
              appName: SHOREKEEPER_UPLOAD_PROGRESS_KEY,
              gameId: '',
              title: filename,
              downloadedBytes: uploadedBytes,
              totalBytes,
              currentFile: filename,
              percent,
              status: 'uploading'
            })
          }
        })
        fileStream.on('end', () => {
          if (extractOnServer) {
            emitProgress({
              appName: SHOREKEEPER_UPLOAD_PROGRESS_KEY,
              gameId: '',
              title: filename,
              downloadedBytes: totalBytes,
              totalBytes,
              currentFile: filename,
              percent: 99,
              status: 'extracting'
            })
          }
        })
        fileStream.on('error', (err) => {
          req.destroy(err)
          reject(err)
        })
        fileStream.pipe(req)
      }
    )

    await syncShorekeeperCatalog(override)

    emitProgress({
      appName: SHOREKEEPER_UPLOAD_PROGRESS_KEY,
      gameId: serverResponse.extracted?.id ?? serverResponse.uploaded.id,
      title: serverResponse.extracted?.title ?? serverResponse.uploaded.title,
      downloadedBytes: totalBytes,
      totalBytes,
      currentFile: filename,
      percent: 100,
      status: 'done'
    })

    logInfo(
      `Uploaded archive ${filename} to Shorekeeper${serverResponse.extracted ? ` and extracted as ${serverResponse.extracted.title}` : ''}`,
      LogPrefix.Backend
    )

    return {
      status: 'done',
      uploaded: serverResponse.uploaded,
      extracted: serverResponse.extracted,
      deletedArchive: serverResponse.deletedArchive
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logError(
      ['Failed to upload archive to Shorekeeper:', message],
      LogPrefix.Backend
    )
    emitProgress({
      appName: SHOREKEEPER_UPLOAD_PROGRESS_KEY,
      gameId: '',
      title: filename,
      downloadedBytes: 0,
      totalBytes,
      currentFile: filename,
      percent: 0,
      status: 'error',
      error: message
    })
    return { status: 'error', error: message }
  }
}

export async function extractShorekeeperArchiveOnServer(
  options: ShorekeeperExtractOnServerOptions,
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperExtractOnServerResult> {
  const games = sideloadLibraryStore.get('games', [])
  const game = games.find((g) => g.app_name === options.appName)
  const sk = game?.shorekeeper
  if (!game || !sk) {
    return { status: 'error', error: 'Shorekeeper game not found in library' }
  }
  if (!sk.isArchive) {
    return { status: 'error', error: 'This game is already extracted' }
  }

  emitProgress({
    appName: options.appName,
    gameId: sk.id,
    title: game.title,
    downloadedBytes: 0,
    totalBytes: sk.sizeBytes,
    currentFile: sk.relativePath,
    percent: 50,
    status: 'extracting'
  })

  try {
    const res = await shorekeeperJson<{
      ok: boolean
      game: ShorekeeperCatalogItem
      deletedArchive: boolean
    }>(
      `/api/games/${encodeURIComponent(sk.id)}/extract`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          password: options.password || '',
          deleteArchive: Boolean(options.deleteArchive),
          destinationName: options.destinationName
        })
      },
      override
    )

    await syncShorekeeperCatalog(override)

    emitProgress({
      appName: options.appName,
      gameId: res.game.id,
      title: res.game.title,
      downloadedBytes: sk.sizeBytes,
      totalBytes: sk.sizeBytes,
      currentFile: '',
      percent: 100,
      status: 'done'
    })

    logInfo(
      `Extracted ${game.title} on Shorekeeper (${res.game.relativePath})`,
      LogPrefix.Backend
    )

    return {
      status: 'done',
      game: res.game,
      deletedArchive: res.deletedArchive
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logError(
      ['Failed to extract archive on Shorekeeper:', message],
      LogPrefix.Backend
    )
    emitProgress({
      appName: options.appName,
      gameId: sk.id,
      title: game.title,
      downloadedBytes: 0,
      totalBytes: sk.sizeBytes,
      currentFile: '',
      percent: 0,
      status: 'error',
      error: message
    })
    return { status: 'error', error: message }
  }
}

async function walkLocalGameFiles(
  rootDir: string,
  currentDir = rootDir,
  depth = 0
): Promise<Array<{ fullPath: string; relativePath: string; size: number }>> {
  if (depth > 8) return []
  const entries = await readdir(currentDir, { withFileTypes: true })
  const results: Array<{
    fullPath: string
    relativePath: string
    size: number
  }> = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const fullPath = join(currentDir, entry.name)
    if (entry.isDirectory()) {
      results.push(...(await walkLocalGameFiles(rootDir, fullPath, depth + 1)))
    } else if (entry.isFile()) {
      const info = await stat(fullPath)
      const rel = relative(rootDir, fullPath).split(sep).join('/')
      results.push({ fullPath, relativePath: rel, size: info.size })
    }
  }
  return results
}

function isPathInsideOrEqual(parentDir: string, targetDir: string): boolean {
  const rel = relative(resolve(parentDir), resolve(targetDir))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function streamFilePut(
  targetUrl: URL,
  filePath: string,
  fileSize: number,
  headers: Record<string, string | number>,
  onChunk: (bytes: number) => void
): Promise<void> {
  const transport = targetUrl.protocol === 'https:' ? https : http
  return new Promise<void>((resolveReq, rejectReq) => {
    const req = transport.request(
      targetUrl,
      {
        method: 'PUT',
        headers: {
          ...headers,
          'Content-Type': 'application/octet-stream',
          'Content-Length': fileSize
        }
      },
      (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => {
          const status = res.statusCode ?? 500
          if (status >= 400) {
            const raw = Buffer.concat(chunks).toString('utf8')
            let message = raw || `Shorekeeper HTTP ${status}`
            try {
              const parsed = JSON.parse(raw) as { error?: string }
              if (parsed?.error) message = parsed.error
            } catch {
              // keep raw message
            }
            rejectReq(new Error(message))
            return
          }
          resolveReq()
        })
        res.on('error', rejectReq)
      }
    )

    req.on('error', rejectReq)
    const stream = createReadStream(filePath)
    stream.on('data', (chunk: Buffer | string) => {
      onChunk(
        typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length
      )
    })
    stream.on('error', (err) => {
      req.destroy(err)
      rejectReq(err)
    })
    stream.pipe(req)
  })
}

export async function pushLocalGameToShorekeeper(
  options: ShorekeeperPushGameOptions,
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperPushGameResult> {
  const games = [...sideloadLibraryStore.get('games', [])]
  const index = games.findIndex((g) => g.app_name === options.appName)
  if (index === -1) {
    return { status: 'error', error: 'Game not found in local library' }
  }

  const game = games[index]
  const localDir = game.install.install_path || game.folder_name
  if (!localDir || !existsSync(localDir)) {
    return {
      status: 'error',
      error: 'Local game folder does not exist'
    }
  }

  const cfg = getShorekeeperConfig()
  const folderName = (
    options.folderNameOverride ||
    game.shorekeeper?.relativePath ||
    basename(localDir) ||
    game.title
  ).trim()

  try {
    const { url, token, deviceName } = resolveShorekeeperConnection(override)
    const localFiles = await walkLocalGameFiles(localDir)
    if (localFiles.length === 0) {
      return { status: 'error', error: 'Local game folder contains no files' }
    }

    const totalBytes = localFiles.reduce((sum, f) => sum + f.size, 0)
    emitProgress({
      appName: options.appName,
      gameId: game.shorekeeper?.id ?? '',
      title: game.title,
      downloadedBytes: 0,
      totalBytes,
      currentFile: localFiles[0].relativePath,
      percent: 0,
      status: 'uploading'
    })

    // Fetch existing manifest on Shorekeeper so identical files are skipped cleanly
    const existingManifest = await shorekeeperJson<{
      folderName: string
      files: Array<{ relativePath: string; size: number }>
    }>(
      `/api/games/upload-manifest?folder=${encodeURIComponent(folderName)}`,
      {},
      override
    )
    const remoteSizeByPath = new Map(
      existingManifest.files.map((f) => [f.relativePath, f.size])
    )

    let uploadedBytes = 0
    let uploadedFiles = 0
    let skippedFiles = 0
    let lastPercent = -1

    const reportUploadProgress = (currentFile: string) => {
      const percent =
        totalBytes > 0
          ? Math.min(99, Math.round((uploadedBytes / totalBytes) * 100))
          : 99
      if (percent !== lastPercent) {
        lastPercent = percent
        emitProgress({
          appName: options.appName,
          gameId: game.shorekeeper?.id ?? '',
          title: game.title,
          downloadedBytes: uploadedBytes,
          totalBytes,
          currentFile,
          percent,
          status: 'uploading'
        })
      }
    }

    for (const file of localFiles) {
      if (remoteSizeByPath.get(file.relativePath) === file.size) {
        uploadedBytes += file.size
        skippedFiles += 1
        reportUploadProgress(file.relativePath)
        continue
      }

      const fileUrl = new URL(
        `${url}/api/games/upload-file?folder=${encodeURIComponent(folderName)}&path=${encodeURIComponent(file.relativePath)}`
      )
      await streamFilePut(
        fileUrl,
        file.fullPath,
        file.size,
        {
          Authorization: `Bearer ${token}`,
          'X-Heroic-Device': deviceName
        },
        (bytes) => {
          uploadedBytes += bytes
          reportUploadProgress(file.relativePath)
        }
      )
      uploadedFiles += 1
    }

    const finalized = await shorekeeperJson<{
      ok: boolean
      game: ShorekeeperCatalogItem
    }>(
      '/api/games/upload-finalize',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ folderName })
      },
      override
    )

    let removedLocal = false
    let nextMode: ShorekeeperGameMode = 'cached'
    let nextInstalled = true
    let nextFolder: string | undefined = localDir
    let nextExecutable = game.install.executable

    if (options.removeLocalAfterUpload) {
      const unsafeReason = getUnsafeGameFolderReason(localDir)
      const isInsideSmbMount =
        Boolean(cfg.smbMountPath) &&
        isPathInsideOrEqual(cfg.smbMountPath, localDir)
      if (unsafeReason || isInsideSmbMount) {
        logError(
          [
            'Refusing to remove local folder after Shorekeeper upload:',
            unsafeReason || 'folder is inside the configured SMB/NFS mount'
          ],
          LogPrefix.Backend
        )
      } else {
        await rm(localDir, { recursive: true, force: true })
        removedLocal = true

        const mountedDir = cfg.smbMountPath
          ? join(
              cfg.smbMountPath,
              ...finalized.game.relativePath.split('/').filter(Boolean)
            )
          : undefined
        if (mountedDir && existsSync(mountedDir)) {
          const mountedExe = finalized.game.executableRelPath
            ? join(
                mountedDir,
                ...finalized.game.executableRelPath.split('/').filter(Boolean)
              )
            : undefined
          nextMode = 'nas-direct'
          nextInstalled = true
          nextFolder = mountedDir
          nextExecutable =
            mountedExe && existsSync(mountedExe) ? mountedExe : undefined
        } else {
          nextMode = 'remote'
          nextInstalled = false
          nextFolder = undefined
          nextExecutable = undefined
        }
      }
    }

    games[index] = {
      ...game,
      is_installed: nextInstalled,
      canRunOffline: nextMode === 'cached',
      isVisualNovel: true,
      folder_name: nextFolder,
      install: {
        ...game.install,
        install_path: nextFolder,
        executable: nextExecutable
      },
      shorekeeper: {
        id: finalized.game.id,
        relativePath: finalized.game.relativePath,
        isArchive: false,
        sizeBytes: finalized.game.sizeBytes,
        mode: nextMode,
        executableRelPath: finalized.game.executableRelPath,
        lastSyncedAt: new Date().toISOString()
      }
    }
    sideloadLibraryStore.set('games', games)
    sendFrontendMessage('refreshLibrary', 'sideload')

    // Push VNDB match / overrides / playtime to Shorekeeper so other clients stay in sync
    try {
      await syncShorekeeperMetadata(override)
    } catch {
      // Metadata sync failure shouldn't fail a completed game upload
    }

    emitProgress({
      appName: options.appName,
      gameId: finalized.game.id,
      title: game.title,
      downloadedBytes: totalBytes,
      totalBytes,
      currentFile: '',
      percent: 100,
      status: 'done'
    })

    logInfo(
      `Uploaded local VN "${game.title}" to Shorekeeper (${uploadedFiles} uploaded, ${skippedFiles} skipped, removedLocal=${removedLocal})`,
      LogPrefix.Backend
    )

    return {
      status: 'done',
      game: finalized.game,
      uploadedFiles,
      skippedFiles,
      removedLocal,
      mode: nextMode
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logError(
      ['Failed to push local game to Shorekeeper:', message],
      LogPrefix.Backend
    )
    emitProgress({
      appName: options.appName,
      gameId: game.shorekeeper?.id ?? '',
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
