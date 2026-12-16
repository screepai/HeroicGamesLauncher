import './index.css'

import React, { useCallback, useEffect, useRef, useState } from 'react'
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

export default function ScreenshotEditorModal({
  screenshot,
  dataUrl,
  onClose,
  onSaved
}: Props) {
  const { t } = useTranslation()
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const imageRef = useRef<HTMLImageElement | null>(null)

  const [tool, setTool] = useState<EditorTool>('blur')
  const [strength, setStrength] = useState(18)
  const [regions, setRegions] = useState<RectRegion[]>([])
  const [cropRect, setCropRect] = useState<CropRect | null>(null)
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
  const [imageReady, setImageReady] = useState(false)

  useEffect(() => {
    const img = new Image()
    img.onload = () => {
      imageRef.current = img
      setImageReady(true)
    }
    img.src = dataUrl
  }, [dataUrl])

  const renderToCanvas = useCallback(
    (
      canvas: HTMLCanvasElement,
      img: HTMLImageElement,
      includeOverlay: boolean
    ) => {
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        return
      }

      const activeCrop =
        !includeOverlay && cropRect && cropRect.w >= 10 && cropRect.h >= 10
          ? cropRect
          : null

      const baseWidth = img.naturalWidth || img.width
      const baseHeight = img.naturalHeight || img.height

      const workCanvas = document.createElement('canvas')
      workCanvas.width = baseWidth
      workCanvas.height = baseHeight
      const workCtx = workCanvas.getContext('2d')
      if (!workCtx) {
        return
      }

      workCtx.drawImage(img, 0, 0, baseWidth, baseHeight)

      const allRegions =
        includeOverlay && dragStart && dragCurrent && tool !== 'crop'
          ? [
              ...regions,
              {
                ...normalizeRect(
                  dragStart.x,
                  dragStart.y,
                  dragCurrent.x,
                  dragCurrent.y
                ),
                mode: tool,
                strength
              }
            ]
          : regions

      for (const region of allRegions) {
        if (region.w < 4 || region.h < 4) {
          continue
        }
        const rx = Math.max(0, Math.floor(region.x))
        const ry = Math.max(0, Math.floor(region.y))
        const rw = Math.min(baseWidth - rx, Math.ceil(region.w))
        const rh = Math.min(baseHeight - ry, Math.ceil(region.h))
        if (rw <= 0 || rh <= 0) {
          continue
        }

        if (region.mode === 'blur') {
          workCtx.save()
          workCtx.beginPath()
          workCtx.rect(rx, ry, rw, rh)
          workCtx.clip()
          workCtx.filter = `blur(${Math.max(4, region.strength)}px)`
          workCtx.drawImage(img, 0, 0, baseWidth, baseHeight)
          workCtx.restore()
        } else {
          const blockSize = Math.max(6, Math.round(region.strength))
          const smallW = Math.max(1, Math.ceil(rw / blockSize))
          const smallH = Math.max(1, Math.ceil(rh / blockSize))
          const tiny = document.createElement('canvas')
          tiny.width = smallW
          tiny.height = smallH
          const tinyCtx = tiny.getContext('2d')
          if (tinyCtx) {
            tinyCtx.drawImage(workCanvas, rx, ry, rw, rh, 0, 0, smallW, smallH)
            workCtx.save()
            workCtx.imageSmoothingEnabled = false
            workCtx.drawImage(tiny, 0, 0, smallW, smallH, rx, ry, rw, rh)
            workCtx.restore()
          }
        }
      }

      const outW = activeCrop ? Math.round(activeCrop.w) : baseWidth
      const outH = activeCrop ? Math.round(activeCrop.h) : baseHeight
      canvas.width = outW
      canvas.height = outH

      ctx.clearRect(0, 0, outW, outH)
      if (activeCrop) {
        ctx.drawImage(
          workCanvas,
          activeCrop.x,
          activeCrop.y,
          activeCrop.w,
          activeCrop.h,
          0,
          0,
          outW,
          outH
        )
      } else {
        ctx.drawImage(workCanvas, 0, 0)
      }

      // Draw meme captions
      const drawCaption = (
        text: string,
        y: number,
        baseline: CanvasTextBaseline
      ) => {
        const trimmed = text.trim()
        if (!trimmed) return
        const fontSize = Math.max(24, Math.round(outH * 0.065))
        ctx.save()
        ctx.font = `900 ${fontSize}px Impact, "Arial Black", sans-serif`
        ctx.textAlign = 'center'
        ctx.textBaseline = baseline
        ctx.lineWidth = Math.max(3, Math.round(fontSize * 0.12))
        ctx.strokeStyle = '#000000'
        ctx.fillStyle = '#ffffff'
        ctx.strokeText(trimmed.toUpperCase(), outW / 2, y, outW - 32)
        ctx.fillText(trimmed.toUpperCase(), outW / 2, y, outW - 32)
        ctx.restore()
      }

      drawCaption(topCaption, Math.round(outH * 0.04), 'top')
      drawCaption(bottomCaption, Math.round(outH * 0.96), 'bottom')

      if (includeOverlay) {
        const previewCrop =
          tool === 'crop' && dragStart && dragCurrent
            ? normalizeRect(
                dragStart.x,
                dragStart.y,
                dragCurrent.x,
                dragCurrent.y
              )
            : cropRect

        if (previewCrop && previewCrop.w >= 4 && previewCrop.h >= 4) {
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
      }
    },
    [
      bottomCaption,
      cropRect,
      dragCurrent,
      dragStart,
      regions,
      strength,
      tool,
      topCaption
    ]
  )

  useEffect(() => {
    if (!imageReady || !canvasRef.current || !imageRef.current) {
      return
    }
    renderToCanvas(canvasRef.current, imageRef.current, true)
  }, [imageReady, renderToCanvas])

  const getCanvasCoords = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current
    if (!canvas) {
      return { x: 0, y: 0 }
    }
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

  const handlePointerUp = () => {
    if (!dragStart || !dragCurrent) {
      setDragStart(null)
      setDragCurrent(null)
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
        setCropRect(rect)
      } else {
        setRegions((prev) => [...prev, { ...rect, mode: tool, strength }])
      }
    }
    setDragStart(null)
    setDragCurrent(null)
  }

  const exportEditedDataUrl = (): string | null => {
    if (!imageRef.current) {
      return null
    }
    const exportCanvas = document.createElement('canvas')
    renderToCanvas(exportCanvas, imageRef.current, false)
    return exportCanvas.toDataURL('image/png')
  }

  const handleCopyToClipboard = async () => {
    const exported = exportEditedDataUrl()
    if (!exported) {
      return
    }
    const ok = await window.api.screenshots.copyToClipboard(exported)
    setStatusMessage(
      ok
        ? t(
            'screenshots.editor.copied',
            'Copied to clipboard — ready to paste into Discord!'
          )
        : t('screenshots.editor.copyFailed', 'Could not copy to clipboard.')
    )
  }

  const handleSaveCopy = async (replaceOriginal: boolean) => {
    const exported = exportEditedDataUrl()
    if (!exported) {
      return
    }
    setSaving(true)
    try {
      const saved = await window.api.screenshots.saveEdited({
        appName: screenshot.appName,
        runner: screenshot.runner,
        title: screenshot.title,
        dataUrl: exported,
        replaceId: replaceOriginal ? screenshot.id : undefined
      })
      onSaved(saved)
      onClose()
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal onClose={onClose} showCloseButton size="lg">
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
                onClick={() => setTool('blur')}
              >
                {t('screenshots.editor.blur', 'Spoiler blur')}
              </Button>
              <Button
                size="sm"
                variant={tool === 'pixelate' ? 'primary' : 'secondary'}
                icon={<Grid2x2 size={15} />}
                onClick={() => setTool('pixelate')}
              >
                {t('screenshots.editor.pixelate', 'Pixelate')}
              </Button>
              <Button
                size="sm"
                variant={tool === 'crop' ? 'primary' : 'secondary'}
                icon={<Crop size={15} />}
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
                disabled={regions.length === 0}
                onClick={() => setRegions((prev) => prev.slice(0, -1))}
              >
                {t('screenshots.editor.undo', 'Undo')}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw size={15} />}
                onClick={() => {
                  setRegions([])
                  setCropRect(null)
                  setTopCaption('')
                  setBottomCaption('')
                }}
              >
                {t('screenshots.editor.reset', 'Reset')}
              </Button>
            </div>
          </div>

          <div className="screenshotEditor__canvasWrap">
            <canvas
              ref={canvasRef}
              className="screenshotEditor__canvas"
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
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

          {statusMessage && (
            <span className="screenshotEditor__status">{statusMessage}</span>
          )}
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
          onClick={() => void handleSaveCopy(true)}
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
