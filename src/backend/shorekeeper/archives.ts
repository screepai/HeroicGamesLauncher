import { open, readdir, realpath, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, sep } from 'node:path'
import {
  getArchivePart,
  isShorekeeperArchiveName,
  getArchivePasswordCandidates
} from 'common/local_library_archive'
import type {
  ShorekeeperCatalogItem,
  ShorekeeperFolderChoice,
  ShorekeeperFolderReview,
  ShorekeeperExtractOnServerOptions,
  ShorekeeperExtractOnServerResult,
  ShorekeeperGameMode,
  ShorekeeperPushGameOptions,
  ShorekeeperPushGameResult,
  ShorekeeperTransferProgress,
  ShorekeeperUploadArchiveOptions,
  ShorekeeperUploadArchiveResult
} from 'common/types/shorekeeper'
import { archiveSourceSignature } from '../archive/source'
import { suppressLocalLibraryPath } from '../local_library_watcher'
import { GlobalConfig } from 'backend/config'
import { sendFrontendMessage } from 'backend/ipc'
import { logError, logInfo, LogPrefix } from 'backend/logger'
import { libraryStore as sideloadLibraryStore } from 'backend/storeManagers/sideload/electronStores'
import {
  fetchShorekeeperCatalog,
  getShorekeeperConfig,
  resolveShorekeeperConnection,
  shorekeeperJson,
  ShorekeeperHttpError,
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

const MAX_SHOREKEEPER_PASSWORDS = 10
const MAX_LOCAL_WALK_DEPTH = 8
const MTIME_TOLERANCE_MS = 2000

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
  archivePath: string,
  size: number
): Promise<ArchiveVolume[]> {
  const filename = basename(archivePath)
  const selectedPart = getArchivePart(filename)
  if (!selectedPart) {
    return [
      {
        filePath: archivePath,
        fileName: filename,
        partNumber: 1,
        size
      }
    ]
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

  return matched
}

async function isShareRoot(mount: string, directory: string) {
  if (!mount) return false
  if (relative(mount, directory) === '') return true
  try {
    return relative(await realpath(mount), await realpath(directory)) === ''
  } catch {
    // Ordinary local uploads also work when the optional SMB share is offline.
    return false
  }
}

async function rarVersion(filePath: string) {
  if (!/\.rar(?:\.\d{3,})?$/i.test(filePath)) return undefined
  const handle = await open(filePath, 'r')
  try {
    const bytes = Buffer.alloc(8)
    const { bytesRead } = await handle.read(bytes, 0, 8, 0)
    if (bytesRead < 7 || bytes.toString('hex', 0, 6) !== '526172211a07')
      return undefined
    return bytes[6] === 1 ? 5 : 4
  } finally {
    await handle.close()
  }
}

export async function uploadArchiveToShorekeeper(
  options: ShorekeeperUploadArchiveOptions,
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperUploadArchiveResult> {
  const archivePath = options.archivePath?.trim()
  const fileStat = archivePath
    ? await stat(archivePath).catch(() => undefined)
    : undefined
  if (!archivePath || !fileStat) {
    return { status: 'error', error: 'Selected archive file does not exist' }
  }

  const filename = basename(archivePath)
  if (!isShorekeeperArchiveName(filename)) {
    return {
      status: 'error',
      error:
        'Unsupported archive format. Supported formats: .zip, .7z, .rar, .tar.gz, .tar.xz'
    }
  }

  if (!fileStat.isFile()) {
    return { status: 'error', error: 'Selected path is not a file' }
  }

  const volumes = await resolveArchiveVolumes(archivePath, fileStat.size)
  // Work in proportion to the files present, even for a huge numeric suffix.
  const gap = volumes.findIndex(
    (volume, index) => volume.partNumber !== index + 1
  )
  if (!volumes.length || gap >= 0) {
    const expected = gap < 0 ? 1 : gap + 1
    const issue =
      volumes[gap]?.partNumber < expected
        ? 'duplicate or invalid volume'
        : `missing part ${expected}`
    return { status: 'error', error: `Invalid multipart archive (${issue})` }
  }

  const totalBytes = volumes.reduce((sum, vol) => sum + vol.size, 0)
  const extractOnServer = options.extractOnServer ?? true
  // The watched directory may be the NAS library itself. In that case the
  // server copy IS the original, which only the explicit cleanup may delete.
  const { smbMountPath } = getShorekeeperConfig()
  const onShare = await isShareRoot(smbMountPath, dirname(archivePath))
  const deleteArchive = !onShare && (options.deleteArchive ?? extractOnServer)
  const primaryVolume = volumes[0]
  const tailVolumes = volumes.slice(1)

  const transfer = startTransfer(SHOREKEEPER_UPLOAD_PROGRESS_KEY)
  if (!transfer) {
    return { status: 'error', error: 'A transfer is already running' }
  }
  const { signal } = transfer

  try {
    const volumePaths = volumes.map((volume) => volume.filePath)
    const cleanupSignature = await archiveSourceSignature(volumePaths)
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

    const finishUpload = () => {
      if (signal.aborted) return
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

    if (extractOnServer) {
      try {
        await shorekeeperJson(
          '/api/archives/preflight',
          {
            method: 'POST',
            signal,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              filename: primaryVolume.fileName,
              reviewFolders: options.reviewFolders,
              uploadBytes: onShare ? 0 : totalBytes,
              rarVersion: await rarVersion(primaryVolume.filePath)
            })
          },
          override
        )
      } catch (error) {
        // Older daemons do not expose preflight.
        if (!(error instanceof ShorekeeperHttpError && error.status === 404))
          throw error
      }
    }
    let serverResponse: ServerUploadResponse
    if (onShare) {
      const catalog = await fetchShorekeeperCatalog(override)
      signal.throwIfAborted()
      const uploaded = catalog.items.find(
        (item) =>
          item.isArchive &&
          item.relativePath === primaryVolume.fileName &&
          item.fileCount === volumes.length &&
          item.sizeBytes === totalBytes
      )
      if (!uploaded) {
        throw new Error(
          'The archive on the NAS does not match the Shorekeeper catalog. Refresh the catalog and retry.'
        )
      }
      serverResponse = { ok: true, uploaded }
      finishUpload()
    } else {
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

      serverResponse = await uploadFile<ServerUploadResponse>({
        connection,
        endpoint: `/api/archives/${encodeURIComponent(primaryVolume.fileName)}?${params.toString()}`,
        signal,
        path: primaryVolume.filePath,
        size: primaryVolume.size,
        onChunk: (bytes) => reportProgress(primaryVolume.fileName, bytes),
        onSent: finishUpload
      })
    }

    let review: ShorekeeperFolderReview | undefined
    let extracted = serverResponse.extracted
    let deletedArchiveResult = serverResponse.deletedArchive
    if (extractOnServer) {
      if (cleanupSignature !== (await archiveSourceSignature(volumePaths))) {
        throw new Error(
          'Archive changed during upload. Wait for the download to finish and retry.'
        )
      }
      const { password, passwords } = buildShorekeeperPasswordList(
        options.password
      )
      const extractRes = await shorekeeperJson<{
        ok: boolean
        game: ShorekeeperCatalogItem
        review?: ShorekeeperFolderReview
        deletedArchive: boolean
      }>(
        `/api/games/${encodeURIComponent(serverResponse.uploaded.id)}/${options.reviewFolders ? 'prepare-extraction' : 'extract'}`,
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
      review = extractRes.review
      if (options.reviewFolders && !review?.folders.length) {
        throw new Error('Shorekeeper did not return any folders to review.')
      }
      extracted = extractRes.game
      // A watched NAS also sees the directory created by this request.
      if (smbMountPath && extracted)
        suppressLocalLibraryPath(join(smbMountPath, extracted.relativePath))
      deletedArchiveResult = extractRes.deletedArchive
    }

    if (!review) await syncShorekeeperCatalog(override)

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
      `${onShare ? 'Reused' : 'Uploaded'} Shorekeeper archive ${primaryVolume.fileName}${extracted ? ` and extracted as ${extracted.title}` : ''}`,
      LogPrefix.Backend
    )

    return {
      status: 'done',
      cleanupSignature,
      review,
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

export async function finishFolderReview({
  id,
  selection
}: ShorekeeperFolderChoice): Promise<void> {
  if (!/^[a-f0-9-]+$/.test(id)) throw new Error('Invalid folder review')
  const endpoint = `/api/archives/reviews/${id}`
  if (!selection) {
    await shorekeeperJson(endpoint, { method: 'DELETE' })
    return
  }
  const { game } = await shorekeeperJson<{ game: ShorekeeperCatalogItem }>(
    endpoint,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(selection)
    }
  )
  const { smbMountPath } = getShorekeeperConfig()
  if (smbMountPath)
    suppressLocalLibraryPath(join(smbMountPath, game.relativePath))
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

    const { smbMountPath } = getShorekeeperConfig()
    if (smbMountPath)
      suppressLocalLibraryPath(join(smbMountPath, res.game.relativePath))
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
): Promise<
  Array<{
    fullPath: string
    relativePath: string
    size: number
    mtimeMs: number
  }>
> {
  if (depth > MAX_LOCAL_WALK_DEPTH) {
    const relDir =
      relative(rootDir, currentDir).split(sep).join('/') || currentDir
    throw new Error(
      `Local game folder exceeds maximum supported nesting depth (${MAX_LOCAL_WALK_DEPTH}): ${relDir}`
    )
  }
  const entries = await readdir(currentDir, { withFileTypes: true })
  const results: Array<{
    fullPath: string
    relativePath: string
    size: number
    mtimeMs: number
  }> = []
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue
    const fullPath = join(currentDir, entry.name)
    if (entry.isDirectory()) {
      results.push(...(await walkLocalGameFiles(rootDir, fullPath, depth + 1)))
    } else if (entry.isFile()) {
      const info = await stat(fullPath)
      const rel = relative(rootDir, fullPath).split(sep).join('/')
      results.push({
        fullPath,
        relativePath: rel,
        size: info.size,
        mtimeMs: info.mtimeMs
      })
    }
  }
  return results
}

export async function pushLocalGameToShorekeeper(
  options: ShorekeeperPushGameOptions,
  override?: ShorekeeperConnectionOverride,
  onProgress?: (progress: ShorekeeperTransferProgress) => void,
  internalOptions?: {
    deferDoneProgress?: boolean
    skipAutoSaveSync?: boolean
  }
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
  if (
    !localDir ||
    !(await stat(localDir).catch(() => undefined))?.isDirectory()
  ) {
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

    // Fetch existing manifest on Shorekeeper so unchanged files are skipped cleanly
    const existingManifest = await shorekeeperJson<{
      folderName: string
      files: Array<{ relativePath: string; size: number; mtimeMs?: number }>
    }>(
      `/api/games/upload-manifest?folder=${encodeURIComponent(folderName)}`,
      { signal },
      override
    )
    transfer.setUploadFolder(existingManifest.folderName || folderName)
    if (!game.shorekeeper?.relativePath) {
      const localPaths = new Set(localFiles.map((file) => file.relativePath))
      if (
        existingManifest.files.some(
          (file) => !localPaths.has(file.relativePath)
        )
      ) {
        throw new Error(
          `Shorekeeper folder "${folderName}" contains files absent locally; choose another folder name`
        )
      }
    }
    const remoteFileByPath = new Map(
      existingManifest.files.map((f) => [f.relativePath, f])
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
      const remote = remoteFileByPath.get(file.relativePath)
      if (
        remote &&
        remote.size === file.size &&
        typeof remote.mtimeMs === 'number' &&
        file.mtimeMs <= remote.mtimeMs + MTIME_TOLERANCE_MS
      ) {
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
        body: JSON.stringify({
          folderName,
          gameId:
            game.shorekeeper?.relativePath === folderName &&
            !game.shorekeeper.isArchive
              ? game.shorekeeper.id
              : undefined
        })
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

    if (cfg.autoSyncSaves && !internalOptions?.skipAutoSaveSync) {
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

    const removedLocal = false
    const nextMode: ShorekeeperGameMode = 'cached'
    const nextInstalled = true
    const nextFolder: string | undefined = localDir
    const nextExecutable = game.install.executable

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

    if (!internalOptions?.deferDoneProgress) {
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
    }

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
