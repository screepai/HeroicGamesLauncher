import { existsSync } from 'graceful-fs'
import { readdir, rm, stat } from 'node:fs/promises'
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep
} from 'node:path'
import {
  getArchivePart,
  getArchivePasswordCandidates
} from 'common/local_library_archive'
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
import { GlobalConfig } from 'backend/config'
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
import {
  syncShorekeeperCatalog,
  syncShorekeeperMetadata,
  updateTransferredGame
} from './sync'
import { syncShorekeeperSaves } from './saves'
import { startTransfer, uploadFile } from './transfers'

export const SHOREKEEPER_UPLOAD_PROGRESS_KEY = '__shorekeeper_upload__'

const SUPPORTED_ARCHIVE_SUFFIXES = ['.zip', '.7z', '.rar', '.tar.gz', '.tar.xz']
const MAX_SHOREKEEPER_PASSWORDS = 10

function buildShorekeeperPasswordList(explicitPassword?: string): {
  password: string
  passwords: string[]
} {
  const saved = getArchivePasswordCandidates(
    GlobalConfig.get().getSettings().archivePasswords
  )
  const passwords = (
    explicitPassword
      ? [explicitPassword, ...saved.filter((p) => p !== explicitPassword)]
      : saved
  ).slice(0, MAX_SHOREKEEPER_PASSWORDS)

  return {
    password: explicitPassword || passwords[0] || '',
    passwords
  }
}

function isSupportedArchiveName(filename: string): boolean {
  const part = getArchivePart(filename)
  if (part) {
    return (
      SUPPORTED_ARCHIVE_SUFFIXES.includes(part.archiveExtension) &&
      Number.isSafeInteger(part.partNumber) &&
      part.partNumber > 0
    )
  }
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

interface ArchiveVolume {
  filePath: string
  fileName: string
  partNumber: number
  size: number
}

async function resolveArchiveVolumes(
  archivePath: string
): Promise<{ volumes: ArchiveVolume[]; missingParts: number[] }> {
  const filename = basename(archivePath)
  const selectedPart = getArchivePart(filename)
  if (!selectedPart) {
    const info = await stat(archivePath)
    return {
      volumes: [
        {
          filePath: archivePath,
          fileName: filename,
          partNumber: 1,
          size: info.size
        }
      ],
      missingParts: []
    }
  }

  const dir = dirname(archivePath)
  const dirEntries = await readdir(dir, { withFileTypes: true })
  const matched: ArchiveVolume[] = []
  for (const entry of dirEntries) {
    if (!entry.isFile()) continue
    const part = getArchivePart(entry.name)
    if (!part || part.signature !== selectedPart.signature) continue
    const fullPath = join(dir, entry.name)
    const info = await stat(fullPath)
    matched.push({
      filePath: fullPath,
      fileName: entry.name,
      partNumber: part.partNumber,
      size: info.size
    })
  }
  matched.sort((a, b) => a.partNumber - b.partNumber)

  const highest = matched[matched.length - 1]?.partNumber ?? 0
  const present = new Set(matched.map((v) => v.partNumber))
  const missingParts: number[] = []
  for (let i = 1; i <= highest; i += 1) {
    if (!present.has(i)) missingParts.push(i)
  }
  return { volumes: matched, missingParts }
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

  const { volumes, missingParts } = await resolveArchiveVolumes(archivePath)
  if (missingParts.length > 0 || volumes.length === 0) {
    return {
      status: 'error',
      error: `The multipart archive is incomplete (missing part ${missingParts.join(', ')})`
    }
  }

  const totalBytes = volumes.reduce((sum, vol) => sum + vol.size, 0)
  const extractOnServer = options.extractOnServer ?? true
  const deleteArchive = options.deleteArchive ?? extractOnServer
  const primaryVolume = volumes[0]
  const tailVolumes = volumes.slice(1)

  const transfer = startTransfer(SHOREKEEPER_UPLOAD_PROGRESS_KEY)
  if (!transfer) {
    return { status: 'error', error: 'A transfer is already running' }
  }
  const { signal } = transfer

  try {
    const connection = resolveShorekeeperConnection(override)
    let uploadedBytes = 0
    let lastPercent = -1

    const reportProgress = (currentFile: string, bytes: number) => {
      uploadedBytes += bytes
      const percent =
        totalBytes > 0
          ? Math.min(99, Math.round((uploadedBytes / totalBytes) * 100))
          : 99
      if (percent === lastPercent || signal.aborted) return
      lastPercent = percent
      emitProgress({
        appName: SHOREKEEPER_UPLOAD_PROGRESS_KEY,
        gameId: '',
        title: primaryVolume.fileName,
        downloadedBytes: uploadedBytes,
        totalBytes,
        currentFile,
        percent,
        status: 'uploading'
      })
    }

    emitProgress({
      appName: SHOREKEEPER_UPLOAD_PROGRESS_KEY,
      gameId: '',
      title: primaryVolume.fileName,
      downloadedBytes: 0,
      totalBytes,
      currentFile: primaryVolume.fileName,
      percent: 0,
      status: 'uploading'
    })

    // Upload trailing multipart volumes concurrently first so volume 1 triggers extraction only once all parts exist.
    if (tailVolumes.length > 0) {
      await transfer.run(tailVolumes, async (vol) => {
        await uploadFile<ServerUploadResponse>({
          connection,
          endpoint: `/api/archives/${encodeURIComponent(vol.fileName)}?extract=0`,
          signal,
          path: vol.filePath,
          size: vol.size,
          onChunk: (bytes) => reportProgress(vol.fileName, bytes)
        })
      })
    }

    const params = new URLSearchParams()
    params.set('extract', '0')
    if (volumes.length > 1) {
      params.set('parts', String(volumes.length))
    }

    const serverResponse = await uploadFile<ServerUploadResponse>({
      connection,
      endpoint: `/api/archives/${encodeURIComponent(primaryVolume.fileName)}?${params.toString()}`,
      signal,
      path: primaryVolume.filePath,
      size: primaryVolume.size,
      onChunk: (bytes) => reportProgress(primaryVolume.fileName, bytes),
      onSent: () => {
        if (!signal.aborted) {
          transfer.seal()
          if (extractOnServer) {
            emitProgress({
              appName: SHOREKEEPER_UPLOAD_PROGRESS_KEY,
              gameId: '',
              title: primaryVolume.fileName,
              downloadedBytes: totalBytes,
              totalBytes,
              currentFile: primaryVolume.fileName,
              percent: 99,
              status: 'extracting'
            })
          }
        }
      }
    })

    let extracted = serverResponse.extracted
    let deletedArchiveResult = serverResponse.deletedArchive
    if (extractOnServer) {
      const { password, passwords } = buildShorekeeperPasswordList(
        options.password
      )
      const extractRes = await shorekeeperJson<{
        ok: boolean
        game: ShorekeeperCatalogItem
        deletedArchive: boolean
      }>(
        `/api/games/${encodeURIComponent(serverResponse.uploaded.id)}/extract`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            password,
            passwords,
            deleteArchive
          })
        },
        override
      )
      extracted = extractRes.game
      deletedArchiveResult = extractRes.deletedArchive
    }

    await syncShorekeeperCatalog(override)

    emitProgress({
      appName: SHOREKEEPER_UPLOAD_PROGRESS_KEY,
      gameId: extracted?.id ?? serverResponse.uploaded.id,
      title: extracted?.title ?? serverResponse.uploaded.title,
      downloadedBytes: totalBytes,
      totalBytes,
      currentFile: primaryVolume.fileName,
      percent: 100,
      status: 'done'
    })

    logInfo(
      `Uploaded archive ${primaryVolume.fileName} to Shorekeeper${extracted ? ` and extracted as ${extracted.title}` : ''}`,
      LogPrefix.Backend
    )

    return {
      status: 'done',
      uploaded: serverResponse.uploaded,
      extracted,
      deletedArchive: deletedArchiveResult
    }
  } catch (error) {
    if (transfer.cancelled) {
      emitProgress({
        appName: SHOREKEEPER_UPLOAD_PROGRESS_KEY,
        gameId: '',
        title: primaryVolume.fileName,
        downloadedBytes: 0,
        totalBytes,
        currentFile: '',
        percent: 0,
        status: 'cancelled'
      })
      return { status: 'cancelled' }
    }
    const message = error instanceof Error ? error.message : String(error)
    logError(
      ['Failed to upload archive to Shorekeeper:', message],
      LogPrefix.Backend
    )
    emitProgress({
      appName: SHOREKEEPER_UPLOAD_PROGRESS_KEY,
      gameId: '',
      title: primaryVolume.fileName,
      downloadedBytes: 0,
      totalBytes,
      currentFile: primaryVolume.fileName,
      percent: 0,
      status: 'error',
      error: message
    })
    return { status: 'error', error: message }
  } finally {
    transfer.finish()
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
    const { password, passwords } = buildShorekeeperPasswordList(
      options.password
    )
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
          password,
          passwords,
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

export async function pushLocalGameToShorekeeper(
  options: ShorekeeperPushGameOptions,
  override?: ShorekeeperConnectionOverride,
  onProgress?: (progress: ShorekeeperTransferProgress) => void
): Promise<ShorekeeperPushGameResult> {
  const notifyProgress = (progress: ShorekeeperTransferProgress) => {
    emitProgress(progress)
    onProgress?.(progress)
  }
  const games = sideloadLibraryStore.get('games', [])
  const game = games.find((g) => g.app_name === options.appName)
  if (!game) {
    return { status: 'error', error: 'Game not found in local library' }
  }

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

  const transfer = startTransfer(options.appName)
  if (!transfer) {
    return {
      status: 'error',
      error: 'A transfer is already running for this game'
    }
  }
  const { signal } = transfer

  try {
    const connection = resolveShorekeeperConnection(override)
    const localFiles = await walkLocalGameFiles(localDir)
    if (localFiles.length === 0) {
      return { status: 'error', error: 'Local game folder contains no files' }
    }

    const totalBytes = localFiles.reduce((sum, f) => sum + f.size, 0)
    notifyProgress({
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
      { signal },
      override
    )
    const remoteSizeByPath = new Map(
      existingManifest.files.map((f) => [f.relativePath, f.size])
    )

    let uploadedBytes = 0
    let uploadedFiles = 0
    let skippedFiles = 0
    let lastPercent = -1

    const reportUploadProgress = (currentFile: string, bytes: number) => {
      uploadedBytes += bytes
      const percent =
        totalBytes > 0
          ? Math.min(99, Math.round((uploadedBytes / totalBytes) * 100))
          : 99
      if (percent === lastPercent || signal.aborted) return
      lastPercent = percent
      notifyProgress({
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

    // Stream files concurrently (bounded pool with HTTP keep-alive)
    await transfer.run(localFiles, async (file) => {
      if (remoteSizeByPath.get(file.relativePath) === file.size) {
        skippedFiles += 1
        reportUploadProgress(file.relativePath, file.size)
        return
      }
      await uploadFile({
        connection,
        endpoint: `/api/games/upload-file?folder=${encodeURIComponent(folderName)}&path=${encodeURIComponent(file.relativePath)}`,
        signal,
        path: file.fullPath,
        size: file.size,
        onChunk: (bytes) => reportUploadProgress(file.relativePath, bytes)
      })
      uploadedFiles += 1
    })

    transfer.seal()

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

    // Attach shorekeeper metadata before save sync & optional local removal so
    // saves upload under the canonical shorekeeper.id even if localDir is deleted.
    updateTransferredGame(options.appName, (current) => ({
      ...current,
      isVisualNovel: true,
      shorekeeper: {
        id: finalized.game.id,
        relativePath: finalized.game.relativePath,
        isArchive: false,
        sizeBytes: finalized.game.sizeBytes,
        mode: current.shorekeeper?.mode ?? 'cached',
        executableRelPath: finalized.game.executableRelPath,
        ...(finalized.game.engine !== undefined
          ? { engine: finalized.game.engine }
          : {}),
        ...(finalized.game.isVnEngine !== undefined
          ? { isVnEngine: finalized.game.isVnEngine }
          : {}),
        lastSyncedAt: new Date().toISOString()
      }
    }))

    if (cfg.autoSyncSaves) {
      try {
        await syncShorekeeperSaves(
          options.appName,
          { resolution: 'auto' },
          override
        )
      } catch {
        // Save sync failure shouldn't fail a completed game upload
      }
    }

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

    updateTransferredGame(options.appName, (current) => ({
      ...current,
      is_installed: nextInstalled,
      canRunOffline: nextMode === 'cached',
      isVisualNovel: true,
      folder_name: nextFolder,
      install: {
        ...current.install,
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
        ...(finalized.game.engine !== undefined
          ? { engine: finalized.game.engine }
          : {}),
        ...(finalized.game.isVnEngine !== undefined
          ? { isVnEngine: finalized.game.isVnEngine }
          : {}),
        lastSyncedAt: new Date().toISOString()
      }
    }))

    // Push VNDB match / overrides / playtime to Shorekeeper so other clients stay in sync
    try {
      await syncShorekeeperMetadata(override)
    } catch {
      // Metadata sync failure shouldn't fail a completed game upload
    }

    notifyProgress({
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
    if (transfer.cancelled) {
      notifyProgress({
        appName: options.appName,
        gameId: game.shorekeeper?.id ?? '',
        title: game.title,
        downloadedBytes: 0,
        totalBytes: 0,
        currentFile: '',
        percent: 0,
        status: 'cancelled'
      })
      return { status: 'cancelled' }
    }
    const message = error instanceof Error ? error.message : String(error)
    logError(
      ['Failed to push local game to Shorekeeper:', message],
      LogPrefix.Backend
    )
    notifyProgress({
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
  } finally {
    transfer.finish()
  }
}
