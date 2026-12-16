import type { Runner } from '../types'

export interface CapturedScreenshot {
  id: string
  appName: string
  runner: Runner
  title: string
  fileName: string
  filePath: string
  capturedAt: string
  width?: number
  height?: number
}

export interface SaveEditedScreenshotArgs {
  appName: string
  runner: Runner
  title: string
  dataUrl: string
  replaceId?: string
}
