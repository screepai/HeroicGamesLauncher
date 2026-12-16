import './index.css'

import React, {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  Copy,
  Crop,
  EyeOff,
  Grid2x2,
  RotateCcw,
  Save,
  Undo2
} from 'lucide-react'
import type { CapturedScreenshot } from 'common/types/screenshots'
import { Button, TextInputField } from 'frontend/components/UI'
import ContextProvider from 'frontend/state/ContextProvider'
import {
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader
} from 'frontend/components/UI/Modal'

type EditorTool = 'blur' | 'pixelate' | 'crop'

interface RectRegion {
  x: number
  y: number
  w: number
  h: number
  mode: 'blur' | 'pixelate'
  strength: number
}

interface CropRect {
  x: number
  y: number
  w: number
  h: number
}

type HistoryEntry =
  | { kind: 'region' }
  | { kind: 'crop'; previous: CropRect | null }

interface Props {
  screenshot: CapturedScreenshot
  dataUrl: string
  onClose: () => void
  onSaved: (saved: CapturedScreenshot) => void
}

function normalizeRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number
): CropRect {
  return {
    x: Math.min(x1, x2),
    y: Math.min(y1, y2),
    w: Math.abs(x2 - x1),
    h: Math.abs(y2 - y1)
  }
}

function applyRegion(
  target: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  region: RectRegion
) {
  if (region.w < 4 || region.h < 4) {
    return
  }
  const baseWidth = target.width
  const baseHeight = target.height
  const rx = Math.max(0, Math.floor(region.x))
  const ry = Math.max(0, Math.floor(region.y))
  const rw = Math.min(baseWidth - rx, Math.ceil(region.w))
  const rh = Math.min(baseHeight - ry, Math.ceil(region.h))
  if (rw <= 0 || rh <= 0) {
    return
  }

  if (region.mode === 'blur') {
    ctx.save()
    ctx.beginPath()
    ctx.rect(rx, ry, rw, rh)
    ctx.clip()
    ctx.filter = `blur(${Math.max(4, region.strength)}px)`
    ctx.drawImage(img, 0, 0, baseWidth, baseHeight)
    ctx.restore()
  } else {
    const blockSize = Math.max(6, Math.round(region.strength))
    const smallW = Math.max(1, Math.ceil(rw / blockSize))
    const smallH = Math.max(1, Math.ceil(rh / blockSize))
    const tiny = document.createElement('canvas')
    tiny.width = smallW
    tiny.height = smallH
    const tinyCtx = tiny.getContext('2d')
    if (tinyCtx) {
      tinyCtx.drawImage(target, rx, ry, rw, rh, 0, 0, smallW, smallH)
      ctx.save()
      ctx.imageSmoothingEnabled = false
      ctx.drawImage(tiny, 0, 0, smallW, smallH, rx, ry, rw, rh)
      ctx.restore()
    }
  }
}

// Draws the meme captions inside `area` (the full image, or the crop rect).
// The export and the preview both go through here so they always match.
function drawCaptions(
  ctx: CanvasRenderingContext2D,
  area: CropRect,
  topCaption: string,
  bottomCaption: string
) {
  const outW = Math.round(area.w)
  const outH = Math.round(area.h)
  const fontSize = Math.max(24, Math.round(outH * 0.065))
  const draw = (text: string, y: number, baseline: CanvasTextBaseline) => {
    const trimmed = text.trim()
    if (!trimmed) return
    ctx.save()
    ctx.font = `900 ${fontSize}px Impact, "Arial Black", sans-serif`
    ctx.textAlign = 'center'
    ctx.textBaseline = baseline
    ctx.lineWidth = Math.max(3, Math.round(fontSize * 0.12))
    ctx.strokeStyle = '#000000'
    ctx.fillStyle = '#ffffff'
    ctx.strokeText(trimmed.toUpperCase(), area.x + outW / 2, y, outW - 32)
    ctx.fillText(trimmed.toUpperCase(), area.x + outW / 2, y, outW - 32)
    ctx.restore()
  }
  draw(topCaption, area.y + Math.round(outH * 0.04), 'top')
  draw(bottomCaption, area.y + Math.round(outH * 0.96), 'bottom')
}

export default function ScreenshotEditorModal({
  screenshot,
  dataUrl,
  onClose,
  onSaved
}: Props) {
  const { t } = useTranslation()
  const { showDialogModal } = useContext(ContextProvider)
  const [canvasEl, setCanvasEl] = useState<HTMLCanvasElement | null>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)

  const [tool, setTool] = useState<EditorTool>('blur')
  const [strength, setStrength] = useState(18)
  const [regions, setRegions] = useState<RectRegion[]>([])
  const [cropRect, setCropRect] = useState<CropRect | null>(null)
  const [history, setHistory] = useState<HistoryEntry[]>([])
  const [dragStart, setDragStart] = useState<{ x: number; y: number } | null>(
    null
  )
  const [dragCurrent, setDragCurrent] = useState<{
    x: number
    y: number
  } | null>(null)
  const [topCaption, setTopCaption] = useState('')
  const [bottomCaption, setBottomCaption] = useState('')
  const [saving, setSaving] = useState(false)
  const [statusMessage, setStatusMessage] = useState('')
  const [statusIsError, setStatusIsError] = useState(false)
  const [imageReady, setImageReady] = useState(false)

  const dirty =
    regions.length > 0 ||
    cropRect !== null ||
    topCaption.trim() !== '' ||
    bottomCaption.trim() !== ''

  useEffect(() => {
    const img = new Image()
    img.onload = () => {
      imageRef.current = img
      setImageReady(true)
    }
    img.src = dataUrl
  }, [dataUrl])

  // The image with all committed regions applied. Rebuilt only when the
  // regions change, so pointer moves and caption typing stay cheap.
  const processedCanvas = useMemo(() => {
    const img = imageRef.current
    if (!imageReady || !img) {
      return null
    }
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalWidth || img.width
    canvas.height = img.naturalHeight || img.height
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      return null
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
    for (const region of regions) {
      applyRegion(canvas, ctx, img, region)
    }
    return canvas
  }, [imageReady, regions])

  const renderToCanvas = useCallback(
    (canvas: HTMLCanvasElement, includeOverlay: boolean) => {
      const img = imageRef.current
      const ctx = canvas.getContext('2d')
      if (!ctx || !img || !processedCanvas) {
        return
      }

      const baseWidth = processedCanvas.width
      const baseHeight = processedCanvas.height
      const committedCrop =
        cropRect && cropRect.w >= 10 && cropRect.h >= 10 ? cropRect : null

      if (!includeOverlay) {
        // Export: crop first, captions relative to the crop.
        const outW = committedCrop ? Math.round(committedCrop.w) : baseWidth
        const outH = committedCrop ? Math.round(committedCrop.h) : baseHeight
        canvas.width = outW
        canvas.height = outH
        ctx.clearRect(0, 0, outW, outH)
        if (committedCrop) {
          ctx.drawImage(
            processedCanvas,
            committedCrop.x,
            committedCrop.y,
            committedCrop.w,
            committedCrop.h,
            0,
            0,
            outW,
            outH
          )
        } else {
          ctx.drawImage(processedCanvas, 0, 0)
        }
        drawCaptions(
          ctx,
          { x: 0, y: 0, w: outW, h: outH },
          topCaption,
          bottomCaption
        )
        return
      }

      // Preview: cached image plus only the in-progress region's effect.
      if (canvas.width !== baseWidth || canvas.height !== baseHeight) {
        canvas.width = baseWidth
        canvas.height = baseHeight
      }
      ctx.clearRect(0, 0, baseWidth, baseHeight)
      ctx.drawImage(processedCanvas, 0, 0)

      if (dragStart && dragCurrent && tool !== 'crop') {
        applyRegion(canvas, ctx, img, {
          ...normalizeRect(
            dragStart.x,
            dragStart.y,
            dragCurrent.x,
            dragCurrent.y
          ),
          mode: tool,
          strength
        })
      }

      const previewCrop =
        tool === 'crop' && dragStart && dragCurrent
          ? normalizeRect(
              dragStart.x,
              dragStart.y,
              dragCurrent.x,
              dragCurrent.y
            )
          : cropRect
      const hasPreviewCrop =
        previewCrop !== null && previewCrop.w >= 4 && previewCrop.h >= 4

      if (hasPreviewCrop) {
        // Dim everything outside the area that will be kept.
        ctx.save()
        ctx.fillStyle = 'rgba(0, 0, 0, 0.55)'
        ctx.beginPath()
        ctx.rect(0, 0, baseWidth, baseHeight)
        ctx.rect(previewCrop.x, previewCrop.y, previewCrop.w, previewCrop.h)
        ctx.fill('evenodd')
        ctx.restore()
      }

      // Same placement as the export: relative to the committed crop.
      drawCaptions(
        ctx,
        committedCrop ?? { x: 0, y: 0, w: baseWidth, h: baseHeight },
        topCaption,
        bottomCaption
      )

      if (hasPreviewCrop) {
        ctx.save()
        ctx.strokeStyle = '#38bdf8'
        ctx.lineWidth = 3
        ctx.setLineDash([8, 6])
        ctx.strokeRect(
          previewCrop.x,
          previewCrop.y,
          previewCrop.w,
          previewCrop.h
        )
        ctx.restore()
      }
    },
    [
      bottomCaption,
      cropRect,
      dragCurrent,
      dragStart,
      processedCanvas,
      strength,
      tool,
      topCaption
    ]
  )

  useEffect(() => {
    if (!canvasEl) {
      return
    }
    renderToCanvas(canvasEl, true)
  }, [canvasEl, renderToCanvas])

  const getCanvasCoords = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget
    const rect = canvas.getBoundingClientRect()
    const scaleX = canvas.width / rect.width
    const scaleY = canvas.height / rect.height
    return {
      x: (event.clientX - rect.left) * scaleX,
      y: (event.clientY - rect.top) * scaleY
    }
  }

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const pos = getCanvasCoords(event)
    setDragStart(pos)
    setDragCurrent(pos)
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStart) {
      return
    }
    setDragCurrent(getCanvasCoords(event))
  }

  const cancelDrag = () => {
    setDragStart(null)
    setDragCurrent(null)
  }

  const handlePointerUp = () => {
    if (!dragStart || !dragCurrent) {
      cancelDrag()
      return
    }
    const rect = normalizeRect(
      dragStart.x,
      dragStart.y,
      dragCurrent.x,
      dragCurrent.y
    )
    if (rect.w >= 8 && rect.h >= 8) {
      if (tool === 'crop') {
        setHistory((prev) => [...prev, { kind: 'crop', previous: cropRect }])
        setCropRect(rect)
      } else {
        setHistory((prev) => [...prev, { kind: 'region' }])
        setRegions((prev) => [...prev, { ...rect, mode: tool, strength }])
      }
    }
    cancelDrag()
  }

  const handleUndo = () => {
    const last = history[history.length - 1]
    if (!last) {
      return
    }
    setHistory((prev) => prev.slice(0, -1))
    if (last.kind === 'region') {
      setRegions((prev) => prev.slice(0, -1))
    } else {
      setCropRect(last.previous)
    }
  }

  const handleReset = () => {
    setRegions([])
    setCropRect(null)
    setHistory([])
    setTopCaption('')
    setBottomCaption('')
  }

  const showStatus = (message: string, isError = false) => {
    setStatusMessage(message)
    setStatusIsError(isError)
  }

  const exportEditedDataUrl = (): string | null => {
    if (!imageRef.current) {
      return null
    }
    const exportCanvas = document.createElement('canvas')
    renderToCanvas(exportCanvas, false)
    return exportCanvas.toDataURL('image/png')
  }

  const handleCopyToClipboard = async () => {
    try {
      const exported = exportEditedDataUrl()
      if (!exported) {
        return
      }
      const ok = await window.api.screenshots.copyToClipboard(exported)
      if (ok) {
        showStatus(
          t(
            'screenshots.editor.copied',
            'Copied to clipboard — ready to paste into Discord!'
          )
        )
      } else {
        showStatus(
          t('screenshots.editor.copyFailed', 'Could not copy to clipboard.'),
          true
        )
      }
    } catch {
      showStatus(
        t('screenshots.editor.copyFailed', 'Could not copy to clipboard.'),
        true
      )
    }
  }

  const handleSaveCopy = async (replaceOriginal: boolean) => {
    setSaving(true)
    try {
      const exported = exportEditedDataUrl()
      if (!exported) {
        return
      }
      const saved = await window.api.screenshots.saveEdited({
        appName: screenshot.appName,
        runner: screenshot.runner,
        title: screenshot.title,
        dataUrl: exported,
        replaceId: replaceOriginal ? screenshot.id : undefined
      })
      onSaved(saved)
      onClose()
    } catch {
      showStatus(
        t(
          'screenshots.editor.saveFailed',
          'Could not save the screenshot. Please try again.'
        ),
        true
      )
    } finally {
      setSaving(false)
    }
  }

  const handleOverwrite = () => {
    showDialogModal({
      title: t('screenshots.editor.overwriteTitle', 'Overwrite screenshot'),
      message: t(
        'screenshots.editor.overwriteConfirm',
        "Replace the original screenshot? This can't be undone."
      ),
      type: 'MESSAGE',
      buttons: [
        {
          text: t('screenshots.editor.overwriteAction', 'Replace'),
          variant: 'dangerSubtle',
          onClick: () => void handleSaveCopy(true)
        },
        { text: t('box.cancel', 'Cancel'), variant: 'secondary' }
      ]
    })
  }

  // Keeps the editor open and asks first when there are unsaved edits.
  const handleCloseRequest = () => {
    if (!dirty) return true
    showDialogModal({
      title: t('screenshots.editor.discardTitle', 'Discard changes?'),
      message: t(
        'screenshots.editor.discardConfirm',
        'You have unsaved edits. Discard changes?'
      ),
      type: 'MESSAGE',
      buttons: [
        {
          text: t('screenshots.editor.discardAction', 'Discard'),
          variant: 'dangerSubtle',
          onClick: onClose
        },
        {
          text: t('screenshots.editor.keepEditing', 'Keep editing'),
          variant: 'secondary'
        }
      ]
    })
    return false
  }

  const canvasLabel = {
    blur: t(
      'screenshots.editor.canvasLabelBlur',
      'Screenshot preview. Spoiler blur tool selected: drag on the image to blur a region.'
    ),
    pixelate: t(
      'screenshots.editor.canvasLabelPixelate',
      'Screenshot preview. Pixelate tool selected: drag on the image to pixelate a region.'
    ),
    crop: t(
      'screenshots.editor.canvasLabelCrop',
      'Screenshot preview. Crop tool selected: drag on the image to mark the area to keep.'
    )
  }[tool]

  return (
    <Modal
      onClose={onClose}
      onCloseRequest={handleCloseRequest}
      showCloseButton
      size="lg"
      disableBackdropClose={dirty}
    >
      <ModalHeader>
        {t('screenshots.editor.title', 'Spoiler & Screenshot Editor')} —{' '}
        {screenshot.title}
      </ModalHeader>
      <ModalContent>
        <div className="screenshotEditor__body">
          <div className="screenshotEditor__toolbar">
            <div className="screenshotEditor__tools">
              <Button
                size="sm"
                variant={tool === 'blur' ? 'primary' : 'secondary'}
                icon={<EyeOff size={15} />}
                aria-pressed={tool === 'blur'}
                onClick={() => setTool('blur')}
              >
                {t('screenshots.editor.blur', 'Spoiler blur')}
              </Button>
              <Button
                size="sm"
                variant={tool === 'pixelate' ? 'primary' : 'secondary'}
                icon={<Grid2x2 size={15} />}
                aria-pressed={tool === 'pixelate'}
                onClick={() => setTool('pixelate')}
              >
                {t('screenshots.editor.pixelate', 'Pixelate')}
              </Button>
              <Button
                size="sm"
                variant={tool === 'crop' ? 'primary' : 'secondary'}
                icon={<Crop size={15} />}
                aria-pressed={tool === 'crop'}
                onClick={() => setTool('crop')}
              >
                {t('screenshots.editor.crop', 'Crop')}
              </Button>
              <label className="screenshotEditor__slider">
                <span>{t('screenshots.editor.strength', 'Strength')}</span>
                <input
                  type="range"
                  min={6}
                  max={40}
                  value={strength}
                  onChange={(e) => setStrength(Number(e.target.value))}
                />
              </label>
            </div>
            <div className="screenshotEditor__tools">
              <Button
                size="sm"
                variant="ghost"
                icon={<Undo2 size={15} />}
                disabled={history.length === 0}
                onClick={handleUndo}
              >
                {t('screenshots.editor.undo', 'Undo')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw size={15} />}
                onClick={handleReset}
              >
                {t('screenshots.editor.reset', 'Reset')}
              </Button>
            </div>
          </div>

          <div className="screenshotEditor__canvasWrap">
            <canvas
              ref={setCanvasEl}
              className="screenshotEditor__canvas"
              role="img"
              aria-label={canvasLabel}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={cancelDrag}
            />
          </div>

          <div className="screenshotEditor__captions">
            <TextInputField
              htmlId="screenshot-caption-top"
              label={t(
                'screenshots.editor.topCaption',
                'Top caption (optional)'
              )}
              value={topCaption}
              onChange={setTopCaption}
              placeholder={t(
                'screenshots.editor.captionPlaceholder',
                'Meme / note caption…'
              )}
            />
            <TextInputField
              htmlId="screenshot-caption-bottom"
              label={t(
                'screenshots.editor.bottomCaption',
                'Bottom caption (optional)'
              )}
              value={bottomCaption}
              onChange={setBottomCaption}
              placeholder={t(
                'screenshots.editor.captionPlaceholder',
                'Meme / note caption…'
              )}
            />
          </div>

          <span
            className={
              statusIsError
                ? 'screenshotEditor__status screenshotEditor__status--error'
                : 'screenshotEditor__status'
            }
            role="status"
          >
            {statusMessage}
          </span>
        </div>
      </ModalContent>
      <ModalFooter>
        <Button
          variant="secondary"
          icon={<Copy size={16} />}
          onClick={() => void handleCopyToClipboard()}
        >
          {t('screenshots.editor.copyDiscord', 'Copy to clipboard')}
        </Button>
        <Button
          variant="secondary"
          disabled={saving}
          icon={<Save size={16} />}
          onClick={handleOverwrite}
        >
          {t('screenshots.editor.overwrite', 'Overwrite')}
        </Button>
        <Button
          variant="primary"
          disabled={saving}
          icon={<Save size={16} />}
          onClick={() => void handleSaveCopy(false)}
        >
          {t('screenshots.editor.saveCopy', 'Save copy')}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
