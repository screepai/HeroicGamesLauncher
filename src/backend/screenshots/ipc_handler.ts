import { addHandler } from 'backend/ipc'
import { openUrlOrFile } from 'backend/utils'
import { mkdir } from 'node:fs/promises'
import {
  captureGameScreenshot,
  copyScreenshotDataUrlToClipboard,
  deleteScreenshot,
  getGameScreenshotsDir,
  getScreenshotsRootDir,
  listScreenshots,
  readScreenshotDataUrl,
  saveEditedScreenshot
} from './index'

addHandler('screenshots.list', async (_event, appName) =>
  listScreenshots(appName)
)

addHandler('screenshots.readDataUrl', async (_event, id) =>
  readScreenshotDataUrl(id)
)

addHandler('screenshots.capture', async (_event, args) => {
  const saved = await captureGameScreenshot(args)
  if (saved) {
    void import('backend/shorekeeper/sync')
      .then(({ scheduleShorekeeperScreenshotsSync }) =>
        scheduleShorekeeperScreenshotsSync()
      )
      .catch(() => undefined)
  }
  return saved
})

addHandler('screenshots.saveEdited', async (_event, args) => {
  const saved = await saveEditedScreenshot(args)
  if (saved) {
    void import('backend/shorekeeper/sync')
      .then(({ scheduleShorekeeperScreenshotsSync }) =>
        scheduleShorekeeperScreenshotsSync()
      )
      .catch(() => undefined)
  }
  return saved
})

addHandler('screenshots.copyToClipboard', async (_event, dataUrl) =>
  copyScreenshotDataUrlToClipboard(dataUrl)
)

addHandler('screenshots.delete', async (_event, id) => deleteScreenshot(id))

addHandler('screenshots.openFolder', async (_event, appName) => {
  const dir = appName ? getGameScreenshotsDir(appName) : getScreenshotsRootDir()
  await mkdir(dir, { recursive: true })
  await openUrlOrFile(dir)
})
