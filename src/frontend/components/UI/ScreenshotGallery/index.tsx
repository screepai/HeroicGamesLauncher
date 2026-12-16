import './index.css'

import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Camera, Copy, FolderOpen, Pencil, Trash2 } from 'lucide-react'
import type { Runner } from 'common/types'
import type { CapturedScreenshot } from 'common/types/screenshots'
import { Button } from 'frontend/components/UI'
import { createViewportObserver } from 'frontend/helpers/viewportObserver'
import ContextProvider from 'frontend/state/ContextProvider'
import ScreenshotEditorModal from '../ScreenshotEditorModal'

interface Props {
  appName?: string
  runner?: Runner
  title?: string
}

interface ThumbProps {
  item: CapturedScreenshot
  revision: number
  label: string
  observe: ReturnType<typeof createViewportObserver>
  onOpen: (item: CapturedScreenshot) => void
}

// Keep full-size data URLs local to nearby thumbnails. Scrolling away unmounts
// the preview and releases its image even if the file read finishes later.
function ScreenshotPreview({ id }: { id: string }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    void window.api.screenshots.readDataUrl(id).then(
      (image) => {
        if (current) setUrl(image)
      },
      () => {
        // Leave the placeholder. Opening the editor retries the read.
      }
    )
    return () => {
      current = false
    }
  }, [id])

  return url ? (
    <img src={url} alt="" className="screenshotGallery__thumb" />
  ) : (
    <ThumbPlaceholder />
  )
}

function ThumbPlaceholder() {
  return (
    <span
      className="screenshotGallery__thumb screenshotGallery__thumb--placeholder"
      aria-hidden="true"
    />
  )
}

function ScreenshotThumb({
  item,
  label,
  revision,
  observe,
  onOpen
}: ThumbProps) {
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [visible, setVisible] = useState(false)

  useEffect(() => {
    if (buttonRef.current) return observe(buttonRef.current, setVisible)
    return
  }, [observe])

  return (
    <button
      ref={buttonRef}
      type="button"
      className="screenshotGallery__thumbButton"
      aria-label={label}
      onClick={() => onOpen(item)}
    >
      {visible ? (
        <ScreenshotPreview key={revision} id={item.id} />
      ) : (
        <ThumbPlaceholder />
      )}
    </button>
  )
}

export default function ScreenshotGallery(props: Props) {
  return <Gallery key={props.appName} {...props} />
}

function Gallery({ appName, runner, title }: Props) {
  const { t } = useTranslation()
  const { showDialogModal } = useContext(ContextProvider)
  const [items, setItems] = useState<CapturedScreenshot[]>([])
  const [loading, setLoading] = useState(true)
  const [observe] = useState(() => createViewportObserver('200px'))
  const [revisions, setRevisions] = useState<Record<string, number>>({})
  const [capturing, setCapturing] = useState(false)
  const [notice, setNotice] = useState('')
  const [errorMessage, setErrorMessage] = useState('')
  const [editing, setEditing] = useState<{
    screenshot: CapturedScreenshot
    dataUrl: string
  } | null>(null)

  const loadRequestId = useRef(0)
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>()

  useEffect(() => () => clearTimeout(noticeTimer.current), [])

  const showNotice = useCallback((text: string) => {
    setNotice(text)
    clearTimeout(noticeTimer.current)
    noticeTimer.current = setTimeout(() => setNotice(''), 3000)
  }, [])

  const loadScreenshots = useCallback(async () => {
    const requestId = ++loadRequestId.current
    try {
      const list = await window.api.screenshots.list(appName)
      if (requestId !== loadRequestId.current) {
        // A newer load started while this one was in flight.
        return
      }
      setItems(list)
      setErrorMessage('')
    } catch {
      if (requestId === loadRequestId.current) {
        setErrorMessage(
          t('screenshots.gallery.loadFailed', 'Could not load screenshots.')
        )
      }
    } finally {
      if (requestId === loadRequestId.current) {
        setLoading(false)
      }
    }
  }, [appName, t])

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
    setErrorMessage('')
    try {
      const shot = await window.api.screenshots.capture({
        appName,
        runner,
        title
      })
      if (!shot) {
        setErrorMessage(
          t(
            'screenshots.gallery.captureFailed',
            'Could not capture a screenshot. Is the game window visible?'
          )
        )
      }
      await loadScreenshots()
    } catch {
      setErrorMessage(
        t(
          'screenshots.gallery.captureError',
          'Capturing the screenshot failed.'
        )
      )
    } finally {
      setCapturing(false)
    }
  }

  const handleOpenEditor = useCallback(
    async (screenshot: CapturedScreenshot) => {
      try {
        const url = await window.api.screenshots.readDataUrl(screenshot.id)
        if (url) {
          setEditing({ screenshot, dataUrl: url })
        } else {
          setErrorMessage(
            t(
              'screenshots.gallery.openFailed',
              'Could not open the screenshot.'
            )
          )
        }
      } catch {
        setErrorMessage(
          t('screenshots.gallery.openFailed', 'Could not open the screenshot.')
        )
      }
    },
    [t]
  )

  const handleCopy = async (screenshot: CapturedScreenshot) => {
    setErrorMessage('')
    try {
      const url = await window.api.screenshots.readDataUrl(screenshot.id)
      if (!url) {
        throw new Error('missing image')
      }
      const ok = await window.api.screenshots.copyToClipboard(url)
      if (ok) {
        showNotice(t('screenshots.gallery.copied', 'Copied to clipboard.'))
      } else {
        setErrorMessage(
          t('screenshots.gallery.copyFailed', 'Could not copy to clipboard.')
        )
      }
    } catch {
      setErrorMessage(
        t('screenshots.gallery.copyFailed', 'Could not copy to clipboard.')
      )
    }
  }

  const deleteScreenshot = async (screenshot: CapturedScreenshot) => {
    setErrorMessage('')
    try {
      await window.api.screenshots.delete(screenshot.id)
      setItems((prev) => prev.filter((item) => item.id !== screenshot.id))
    } catch {
      setErrorMessage(
        t(
          'screenshots.gallery.deleteFailed',
          'Could not delete the screenshot.'
        )
      )
    }
  }

  const handleDelete = (screenshot: CapturedScreenshot) => {
    showDialogModal({
      title: t('screenshots.gallery.deleteTitle', 'Delete screenshot'),
      message: t(
        'screenshots.gallery.deleteConfirm',
        'Delete this screenshot of {{title}}? This can’t be undone.',
        { title: screenshot.title }
      ),
      type: 'MESSAGE',
      buttons: [
        {
          text: t('screenshots.gallery.delete', 'Delete'),
          variant: 'dangerSubtle',
          onClick: () => void deleteScreenshot(screenshot)
        },
        { text: t('box.cancel', 'Cancel'), variant: 'secondary' }
      ]
    })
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

      <p className="screenshotGallery__status" role="status">
        {notice}
      </p>
      {errorMessage && (
        <p className="screenshotGallery__error" role="alert">
          {errorMessage}
        </p>
      )}

      {items.length ? (
        <div className="screenshotGallery__grid">
          {items.map((item) => (
            <article key={item.id} className="screenshotGallery__card">
              <ScreenshotThumb
                revision={revisions[item.id] ?? 0}
                item={item}
                observe={observe}
                label={t(
                  'screenshots.gallery.openEditor',
                  'Open screenshot of {{title}} from {{date}} in the editor',
                  {
                    title: item.title,
                    date: new Date(item.capturedAt).toLocaleString()
                  }
                )}
                onOpen={(shot) => void handleOpenEditor(shot)}
              />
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
                    onClick={() => handleDelete(item)}
                  >
                    {t('screenshots.gallery.delete', 'Delete')}
                  </Button>
                </div>
              </div>
            </article>
          ))}
        </div>
      ) : loading ? (
        <p className="screenshotGallery__empty" role="status">
          {t('screenshots.gallery.loading', 'Loading screenshots…')}
        </p>
      ) : (
        <p className="screenshotGallery__empty">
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
          onSaved={(saved) => {
            // Overwriting keeps the id. Remount just that preview.
            if (saved.id === editing.screenshot.id) {
              setRevisions((prev) => ({
                ...prev,
                [saved.id]: (prev[saved.id] ?? 0) + 1
              }))
            }
            void loadScreenshots()
          }}
        />
      )}
    </div>
  )
}
