import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let mockAppFolder = ''

jest.mock('backend/constants/paths', () => ({
  get appFolder() {
    return mockAppFolder
  }
}))
jest.mock('backend/ipc', () => ({
  sendFrontendMessage: jest.fn()
}))
jest.mock('backend/logger', () => ({
  logError: jest.fn(),
  logInfo: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))
jest.mock('backend/dialog/dialog', () => ({
  notify: jest.fn()
}))
jest.mock('electron', () => ({
  clipboard: { write: jest.fn() },
  ClipboardItem: jest.fn(),
  desktopCapturer: { getSources: jest.fn() },
  globalShortcut: { register: jest.fn(), unregister: jest.fn() },
  nativeImage: {
    createFromBuffer: jest.fn(() => ({
      getSize: () => ({ width: 1280, height: 720 })
    })),
    createFromDataURL: jest.fn(() => ({ isEmpty: () => false }))
  },
  screen: {
    getPrimaryDisplay: () => ({
      size: { width: 1920, height: 1080 },
      scaleFactor: 1
    })
  }
}))

import { sendFrontendMessage } from 'backend/ipc'
import {
  deleteScreenshot,
  listScreenshots,
  readScreenshotDataUrl,
  sanitizeScreenshotSegment,
  saveScreenshotBuffer,
  selectBestCapturerSource
} from '../index'

describe('backend/screenshots', () => {
  beforeEach(async () => {
    mockAppFolder = await mkdtemp(join(tmpdir(), 'heroic-screenshots-test-'))
  })

  afterEach(async () => {
    await rm(mockAppFolder, { recursive: true, force: true })
  })

  it('sanitizes path traversal segments safely', () => {
    expect(sanitizeScreenshotSegment('../evil/../../game')).toBe(
      '.._evil_.._.._game'
    )
  })

  it('prefers a window source matching the game title over the full screen', () => {
    const sources = [
      { id: 'screen:0:0', name: 'Entire Screen' },
      { id: 'window:1:0', name: 'Discord' },
      { id: 'window:2:0', name: 'White Album 2 - Closing Chapter' }
    ]
    expect(selectBestCapturerSource(sources, 'White Album 2')?.id).toBe(
      'window:2:0'
    )
    expect(selectBestCapturerSource(sources, 'Unknown VN')?.id).toBe(
      'screen:0:0'
    )
  })

  it('saves, lists, reads dataUrl, overwrites, and deletes screenshots', async () => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex')
    const saved = await saveScreenshotBuffer({
      appName: 'vn-1',
      runner: 'sideload',
      title: 'White Album 2',
      pngBuffer: png,
      width: 1280,
      height: 720
    })

    expect(sendFrontendMessage).toHaveBeenCalledWith(
      'screenshotCaptured',
      saved
    )

    const listed = await listScreenshots('vn-1')
    expect(listed).toHaveLength(1)
    expect(listed[0].id).toBe(saved.id)

    const dataUrl = await readScreenshotDataUrl(saved.id)
    expect(dataUrl).toBe(`data:image/png;base64,${png.toString('base64')}`)

    const editedPng = Buffer.from('89504e470d0a1a0a00', 'hex')
    await saveScreenshotBuffer({
      appName: 'vn-1',
      runner: 'sideload',
      title: 'White Album 2',
      pngBuffer: editedPng,
      replaceId: saved.id
    })
    expect(await listScreenshots('vn-1')).toHaveLength(1)

    await expect(deleteScreenshot(saved.id)).resolves.toBe(true)
    expect(await listScreenshots('vn-1')).toHaveLength(0)
  })
})
