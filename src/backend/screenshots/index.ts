import { randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { existsSync } from 'graceful-fs'
import { basename, join } from 'node:path'
import {
  clipboard,
  ClipboardItem as ElectronClipboardItem,
  desktopCapturer,
  globalShortcut,
  nativeImage,
  screen
} from 'electron'
import type { GameInfo, Runner } from 'common/types'
import type {
  CapturedScreenshot,
  SaveEditedScreenshotArgs
} from 'common/types/screenshots'
import { appFolder } from 'backend/constants/paths'
import { sendFrontendMessage } from 'backend/ipc'
import { logError, logInfo, LogPrefix } from 'backend/logger'
import { notify } from 'backend/dialog/dialog'

const DEFAULT_SCREENSHOT_HOTKEY = 'CommandOrControl+Shift+S'

let activeHotkey: string | null = null

export function getScreenshotsRootDir(): string {
  return join(appFolder, 'screenshots')
}

export function sanitizeScreenshotSegment(value: string): string {
  return (
    value
      .replace(/[^a-zA-Z0-9._-]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 80) || 'game'
  )
}

export function getGameScreenshotsDir(appName: string): string {
  return join(getScreenshotsRootDir(), sanitizeScreenshotSegment(appName))
}

function getIndexFilePath(): string {
  return join(getScreenshotsRootDir(), 'index.json')
}

async function readIndex(): Promise<CapturedScreenshot[]> {
  const indexPath = getIndexFilePath()
  if (!existsSync(indexPath)) {
    return []
  }
  try {
    const raw = await readFile(indexPath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return []
    }
    return parsed.filter(
      (item): item is CapturedScreenshot =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as CapturedScreenshot).id === 'string' &&
        typeof (item as CapturedScreenshot).filePath === 'string'
    )
  } catch {
    return []
  }
}

async function writeIndex(entries: CapturedScreenshot[]): Promise<void> {
  const root = getScreenshotsRootDir()
  await mkdir(root, { recursive: true })
  await writeFile(getIndexFilePath(), JSON.stringify(entries, null, 2), 'utf8')
}

export function selectBestCapturerSource<
  T extends { id: string; name: string }
>(sources: T[], title: string): T | undefined {
  const normalizedTitle = title.trim().toLocaleLowerCase()
  if (normalizedTitle.length >= 2) {
    const exactWindow = sources.find(
      (src) =>
        src.id.startsWith('window:') &&
        src.name.toLocaleLowerCase().includes(normalizedTitle)
    )
    if (exactWindow) {
      return exactWindow
    }
    const words = normalizedTitle
      .split(/\s+/)
      .filter((word) => word.length >= 4)
    if (words.length) {
      const partialWindow = sources.find(
        (src) =>
          src.id.startsWith('window:') &&
          words.some((word) => src.name.toLocaleLowerCase().includes(word))
      )
      if (partialWindow) {
        return partialWindow
      }
    }
  }
  return (
    sources.find((src) => src.id.startsWith('screen:')) ??
    sources[0] ??
    undefined
  )
}

export async function listScreenshots(
  appName?: string
): Promise<CapturedScreenshot[]> {
  const entries = await readIndex()
  const existing = entries.filter((entry) => existsSync(entry.filePath))
  if (existing.length !== entries.length) {
    await writeIndex(existing)
  }
  const filtered = appName
    ? existing.filter((entry) => entry.appName === appName)
    : existing
  return filtered.sort((a, b) => b.capturedAt.localeCompare(a.capturedAt))
}

export async function readScreenshotDataUrl(
  id: string
): Promise<string | null> {
  const entries = await readIndex()
  const entry = entries.find((item) => item.id === id)
  if (!entry || !existsSync(entry.filePath)) {
    return null
  }
  const buffer = await readFile(entry.filePath)
  return `data:image/png;base64,${buffer.toString('base64')}`
}

export async function saveScreenshotBuffer(args: {
  appName: string
  runner: Runner
  title: string
  pngBuffer: Buffer
  width?: number
  height?: number
  replaceId?: string
  capturedAt?: string
}): Promise<CapturedScreenshot> {
  const dir = getGameScreenshotsDir(args.appName)
  await mkdir(dir, { recursive: true })

  const entries = await readIndex()
  const existingIndex = args.replaceId
    ? entries.findIndex((item) => item.id === args.replaceId)
    : -1

  if (existingIndex !== -1) {
    const existing = entries[existingIndex]
    await writeFile(existing.filePath, args.pngBuffer)
    const updated: CapturedScreenshot = {
      ...existing,
      width: args.width ?? existing.width,
      height: args.height ?? existing.height
    }
    entries[existingIndex] = updated
    await writeIndex(entries)
    return updated
  }

  const id = randomUUID()
  const capturedAt = args.capturedAt ?? new Date().toISOString()
  const stamp = capturedAt.replace(/[:.]/g, '-')
  const fileName = `${stamp}-${id.slice(0, 8)}.png`
  const filePath = join(dir, fileName)
  await writeFile(filePath, args.pngBuffer)

  const record: CapturedScreenshot = {
    id,
    appName: args.appName,
    runner: args.runner,
    title: args.title,
    fileName,
    filePath,
    capturedAt,
    width: args.width,
    height: args.height
  }

  await writeIndex([record, ...entries])
  // Here rather than in the capture, so synced screenshots show up too
  sendFrontendMessage('screenshotCaptured', record)
  return record
}

export async function saveEditedScreenshot(
  args: SaveEditedScreenshotArgs
): Promise<CapturedScreenshot> {
  const prefix = 'data:image/png;base64,'
  const base64 = args.dataUrl.startsWith(prefix)
    ? args.dataUrl.slice(prefix.length)
    : args.dataUrl.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '')
  const pngBuffer = Buffer.from(base64, 'base64')
  const img = nativeImage.createFromBuffer(pngBuffer)
  const size = img.getSize()

  return saveScreenshotBuffer({
    appName: args.appName,
    runner: args.runner,
    title: args.title,
    pngBuffer,
    width: size.width || undefined,
    height: size.height || undefined,
    replaceId: args.replaceId
  })
}

export async function captureGameScreenshot(args: {
  appName: string
  runner: Runner
  title: string
}): Promise<CapturedScreenshot | null> {
  try {
    const primaryDisplay = screen.getPrimaryDisplay()
    const scale = primaryDisplay?.scaleFactor || 1
    const targetSize = {
      width: Math.round((primaryDisplay?.size.width || 1920) * scale),
      height: Math.round((primaryDisplay?.size.height || 1080) * scale)
    }

    const sources = await desktopCapturer.getSources({
      types: ['window', 'screen'],
      thumbnailSize: targetSize,
      fetchWindowIcons: false
    })

    const picked = selectBestCapturerSource(sources, args.title)
    if (!picked) {
      return null
    }

    const pngBuffer = picked.thumbnail.toPNG()
    const size = picked.thumbnail.getSize()
    const saved = await saveScreenshotBuffer({
      appName: args.appName,
      runner: args.runner,
      title: args.title,
      pngBuffer,
      width: size.width || undefined,
      height: size.height || undefined
    })

    logInfo(
      `Captured screenshot for ${args.title}: ${basename(saved.filePath)}`,
      LogPrefix.Backend
    )
    notify({
      title: args.title,
      body: 'Screenshot saved to gallery'
    })
    return saved
  } catch (error) {
    logError(
      ['Failed to capture screenshot:', String(error)],
      LogPrefix.Backend
    )
    return null
  }
}

export async function deleteScreenshot(id: string): Promise<boolean> {
  const entries = await readIndex()
  const target = entries.find((item) => item.id === id)
  if (!target) {
    return false
  }
  try {
    if (existsSync(target.filePath)) {
      await unlink(target.filePath)
    }
  } catch (error) {
    logError(['Failed to unlink screenshot:', String(error)], LogPrefix.Backend)
  }
  await writeIndex(entries.filter((item) => item.id !== id))
  return true
}

export async function copyScreenshotDataUrlToClipboard(
  dataUrl: string
): Promise<boolean> {
  try {
    const img = nativeImage.createFromDataURL(dataUrl)
    if (img.isEmpty()) {
      return false
    }
    const png = img.toPNG()
    const item = new ElectronClipboardItem({
      'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' })
    })
    await clipboard.write([item])
    return true
  } catch {
    return false
  }
}

export function registerScreenshotHotkey(gameInfo: GameInfo): void {
  unregisterScreenshotHotkey()
  try {
    const registered = globalShortcut.register(
      DEFAULT_SCREENSHOT_HOTKEY,
      () => {
        void captureGameScreenshot({
          appName: gameInfo.app_name,
          runner: gameInfo.runner,
          title: gameInfo.overrides?.title || gameInfo.title
        })
      }
    )
    if (registered) {
      activeHotkey = DEFAULT_SCREENSHOT_HOTKEY
    }
  } catch {
    // Ignore when shortcut cannot be claimed on the host desktop.
  }
}

export function unregisterScreenshotHotkey(): void {
  if (!activeHotkey) {
    return
  }
  try {
    globalShortcut.unregister(activeHotkey)
  } catch {
    // Ignore unregister errors on shutdown.
  }
  activeHotkey = null
}
