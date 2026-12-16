import './index.css'

import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Camera, Copy, FolderOpen, Pencil, Trash2 } from 'lucide-react'
import type { Runner } from 'common/types'
import type { CapturedScreenshot } from 'common/types/screenshots'
import { Button } from 'frontend/components/UI'
import ScreenshotEditorModal from '../ScreenshotEditorModal'

interface Props {
  appName?: string
  runner?: Runner
  title?: string
}

export default function ScreenshotGallery({ appName, runner, title }: Props) {
  const { t } = useTranslation()
  const [items, setItems] = useState<CapturedScreenshot[]>([])
  const [dataUrls, setDataUrls] = useState<Record<string, string>>({})
  const [capturing, setCapturing] = useState(false)
  const [editing, setEditing] = useState<{
    screenshot: CapturedScreenshot
    dataUrl: string
  } | null>(null)

  const loadScreenshots = useCallback(async () => {
    const list = await window.api.screenshots.list(appName)
    setItems(list)
    const pairs = await Promise.all(
      list.slice(0, 40).map(async (item) => {
        const url = await window.api.screenshots.readDataUrl(item.id)
        return [item.id, url] as const
      })
    )
    const nextUrls: Record<string, string> = {}
    for (const [id, url] of pairs) {
      if (url) {
        nextUrls[id] = url
      }
    }
    setDataUrls(nextUrls)
  }, [appName])

  useEffect(() => {
    void loadScreenshots()
    return window.api.screenshots.onCaptured((_e, shot) => {
      if (!appName || shot.appName === appName) {
        void loadScreenshots()
      }
    })
  }, [appName, loadScreenshots])

  const handleCapture = async () => {
    if (!appName || !runner || !title) {
      return
    }
    setCapturing(true)
    try {
      await window.api.screenshots.capture({ appName, runner, title })
      await loadScreenshots()
    } finally {
      setCapturing(false)
    }
  }

  const handleOpenEditor = async (screenshot: CapturedScreenshot) => {
    const url =
      dataUrls[screenshot.id] ??
      (await window.api.screenshots.readDataUrl(screenshot.id))
    if (url) {
      setEditing({ screenshot, dataUrl: url })
    }
  }

  const handleCopy = async (screenshot: CapturedScreenshot) => {
    const url =
      dataUrls[screenshot.id] ??
      (await window.api.screenshots.readDataUrl(screenshot.id))
    if (url) {
      await window.api.screenshots.copyToClipboard(url)
    }
  }

  const handleDelete = async (screenshot: CapturedScreenshot) => {
    await window.api.screenshots.delete(screenshot.id)
    setItems((prev) => prev.filter((item) => item.id !== screenshot.id))
  }

  return (
    <div className="screenshotGallery">
      <div className="screenshotGallery__toolbar">
        <span className="screenshotGallery__hint">
          {t(
            'screenshots.gallery.hotkeyHint',
            'Press Ctrl+Shift+S while reading a visual novel to capture a screenshot.'
          )}
        </span>
        <div className="screenshotGallery__actions">
          {appName && runner && title && (
            <Button
              size="sm"
              variant="primary"
              icon={<Camera size={16} />}
              disabled={capturing}
              onClick={() => void handleCapture()}
            >
              {capturing
                ? t('screenshots.gallery.capturing', 'Capturing…')
                : t('screenshots.gallery.captureNow', 'Capture now')}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            icon={<FolderOpen size={16} />}
            onClick={() => void window.api.screenshots.openFolder(appName)}
          >
            {t('screenshots.gallery.openFolder', 'Open folder')}
          </Button>
        </div>
      </div>

      {items.length ? (
        <div className="screenshotGallery__grid">
          {items.map((item) => (
            <article key={item.id} className="screenshotGallery__card">
              {dataUrls[item.id] && (
                <img
                  src={dataUrls[item.id]}
                  alt={item.title}
                  className="screenshotGallery__thumb"
                  onClick={() => void handleOpenEditor(item)}
                />
              )}
              <div className="screenshotGallery__cardBody">
                {!appName && (
                  <span className="screenshotGallery__cardTitle">
                    {item.title}
                  </span>
                )}
                <span className="screenshotGallery__cardDate">
                  {new Date(item.capturedAt).toLocaleString()}
                </span>
                <div className="screenshotGallery__cardButtons">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Pencil size={14} />}
                    onClick={() => void handleOpenEditor(item)}
                  >
                    {t('screenshots.gallery.edit', 'Edit / Blur')}
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Copy size={14} />}
                    onClick={() => void handleCopy(item)}
                  >
                    {t('screenshots.gallery.copy', 'Copy')}
                  </Button>
                  <Button
                    size="sm"
                    variant="dangerSubtle"
                    icon={<Trash2 size={14} />}
                    onClick={() => void handleDelete(item)}
                  >
                    {t('screenshots.gallery.delete', 'Delete')}
                  </Button>
                </div>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <p className="vnHub__empty">
          {t(
            'screenshots.gallery.empty',
            'No screenshots captured yet. Press Ctrl+Shift+S while playing or click Capture now.'
          )}
        </p>
      )}

      {editing && (
        <ScreenshotEditorModal
          screenshot={editing.screenshot}
          dataUrl={editing.dataUrl}
          onClose={() => setEditing(null)}
          onSaved={() => void loadScreenshots()}
        />
      )}
    </div>
  )
}
