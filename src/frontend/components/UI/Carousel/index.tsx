import { ReactNode, useEffect, useRef, useState } from 'react'
import classNames from 'classnames'
import { useTranslation } from 'react-i18next'
import { Maximize2, Pause, Play } from 'lucide-react'
import Button from '../Button'
import CachedImage from '../CachedImage'
import Icon from '../Icon'
import FullscreenViewer from './FullscreenViewer'
import { resolveThumbnailSource } from './thumbnail'
import './index.css'

export interface CarouselImage {
  src: string
  alt: string
  thumbnail?: string
  fit?: 'cover' | 'contain'
}

interface CarouselProps {
  images: CarouselImage[]
  label: string
  autoplayInterval?: number
  badge?: ReactNode
  placeholder?: ReactNode
  className?: string
}

const DEFAULT_AUTOPLAY_INTERVAL = 6000

const Carousel = ({
  images,
  label,
  autoplayInterval = DEFAULT_AUTOPLAY_INTERVAL,
  badge,
  placeholder,
  className
}: CarouselProps) => {
  const { t } = useTranslation()
  const total = images.length
  const hasMany = total > 1
  const canAutoplay = hasMany && autoplayInterval > 0

  const [current, setCurrent] = useState(0)
  const [isPausedByUser, setIsPausedByUser] = useState(false)
  const [hasKeyboardFocus, setHasKeyboardFocus] = useState(false)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [failedSources, setFailedSources] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const [loadedSources, setLoadedSources] = useState<ReadonlySet<string>>(
    () => new Set()
  )
  const loadedSourcesRef = useRef<ReadonlySet<string>>(loadedSources)
  loadedSourcesRef.current = loadedSources
  const failedSourcesRef = useRef<ReadonlySet<string>>(failedSources)
  failedSourcesRef.current = failedSources
  const thumbnailsRef = useRef<HTMLDivElement>(null)
  const zoomButtonRef = useRef<HTMLButtonElement>(null)
  const lastInputRef = useRef<'keyboard' | 'pointer'>('pointer')

  const activeIndex = current < total ? current : 0
  const activeSrc = images[activeIndex]?.src
  // Slow connections should get the full viewing interval too. A final
  // failure counts as settled so a broken URL cannot stall the slideshow.
  const settled = loadedSources.has(activeSrc) || failedSources.has(activeSrc)
  const isPlaying = canAutoplay && !isPausedByUser
  const isRotating = isPlaying && !hasKeyboardFocus && !isFullscreen

  useEffect(() => {
    const onKeyDown = () => {
      lastInputRef.current = 'keyboard'
    }
    const onPointerDown = () => {
      lastInputRef.current = 'pointer'
    }
    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('pointerdown', onPointerDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('pointerdown', onPointerDown, true)
    }
  }, [])

  useEffect(() => {
    if (!isRotating || !settled) return
    const timer = window.setTimeout(
      () => setCurrent((index) => (index + 1) % total),
      autoplayInterval
    )
    return () => window.clearTimeout(timer)
  }, [isRotating, settled, activeSrc, activeIndex, total, autoplayInterval])

  useEffect(() => {
    const list = thumbnailsRef.current
    const thumbnail = list?.children[activeIndex] as HTMLElement | undefined
    if (!list || !thumbnail) return
    const start = thumbnail.offsetLeft - list.offsetLeft
    const end = start + thumbnail.offsetWidth
    if (start < list.scrollLeft) {
      list.scrollTo({ left: start })
    } else if (end > list.scrollLeft + list.clientWidth) {
      list.scrollTo({ left: end - list.clientWidth })
    }
  }, [activeIndex])

  // A vertical wheel over the thumbnail strip scrolls it sideways.
  useEffect(() => {
    const list = thumbnailsRef.current
    if (!list) return
    const onWheel = (event: WheelEvent) => {
      if (list.scrollWidth <= list.clientWidth) return
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return
      const canScroll =
        event.deltaY > 0
          ? list.scrollLeft + list.clientWidth < list.scrollWidth
          : list.scrollLeft > 0
      if (!canScroll) return
      event.preventDefault()
      list.scrollBy({ left: event.deltaY, behavior: 'instant' })
    }
    list.addEventListener('wheel', onWheel, { passive: false })
    return () => list.removeEventListener('wheel', onWheel)
  }, [hasMany])

  // Give the stage and visible thumbnails a head start over speculative work.
  const nextSrc = hasMany ? images[(activeIndex + 1) % total].src : undefined
  const previousSrc = hasMany
    ? images[(activeIndex - 1 + total) % total].src
    : undefined
  useEffect(() => {
    if (!hasMany || !settled) return
    const candidates = [nextSrc, previousSrc].filter(
      (src): src is string =>
        typeof src === 'string' &&
        src.length > 0 &&
        !failedSourcesRef.current.has(src) &&
        !loadedSourcesRef.current.has(src)
    )
    const preloads: HTMLImageElement[] = []
    for (const src of new Set(candidates)) {
      const preload = new Image()
      preload.src =
        src.startsWith('http') || src.startsWith('file://')
          ? `imagecache://${encodeURIComponent(src)}`
          : src
      preloads.push(preload)
    }
    return () => {
      for (const preload of preloads) {
        if (!preload.complete) {
          preload.src = ''
        }
      }
    }
  }, [hasMany, settled, nextSrc, previousSrc])

  const markLoaded = (src: string) => () => {
    setLoadedSources((previous) => {
      if (previous.has(src)) return previous
      const next = new Set(previous)
      next.add(src)
      return next
    })
  }

  const markFailed =
    (src: string) => (event: React.SyntheticEvent<HTMLImageElement>) => {
      if (event.currentTarget.getAttribute('src')?.startsWith('imagecache:')) {
        return
      }
      setFailedSources((previous) => new Set(previous).add(src))
    }

  const showsPlaceholder = (src: string) =>
    Boolean(placeholder) && failedSources.has(src)

  if (total === 0) {
    if (!placeholder) return null
    return (
      <section className={classNames('Carousel', className)} aria-label={label}>
        <div className="Carousel__stage">
          {badge && <div className="Carousel__badge">{badge}</div>}
          <div className="Carousel__placeholder">{placeholder}</div>
        </div>
      </section>
    )
  }

  const image = images[activeIndex]
  const canZoom = !failedSources.has(image.src)

  const handleFocus = () => {
    setHasKeyboardFocus(lastInputRef.current === 'keyboard')
  }

  const handleBlur = (event: React.FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setHasKeyboardFocus(false)
    }
  }

  const closeFullscreen = () => {
    setIsFullscreen(false)
    zoomButtonRef.current?.focus({ preventScroll: true })
  }

  const playLabel = isPlaying
    ? t('carousel.pause', 'Pause slideshow')
    : t('carousel.play', 'Play slideshow')
  const expandLabel = t('carousel.expand', 'View image full screen')

  return (
    <section
      className={classNames('Carousel', className)}
      aria-roledescription={t('carousel.roleDescription', 'carousel')}
      aria-label={label}
      onFocus={handleFocus}
      onBlur={handleBlur}
    >
      <div className="Carousel__stage">
        {badge && <div className="Carousel__badge">{badge}</div>}
        {(canZoom || canAutoplay) && (
          <div className="Carousel__controls">
            {canZoom && (
              <Button
                ref={zoomButtonRef}
                variant="ghost"
                size="sm"
                className="Carousel__control"
                aria-label={expandLabel}
                title={expandLabel}
                onClick={() => setIsFullscreen(true)}
                icon={<Icon glyph={Maximize2} size="sm" />}
              />
            )}
            {canAutoplay && (
              <Button
                variant="ghost"
                size="sm"
                className="Carousel__control"
                aria-label={playLabel}
                title={playLabel}
                onClick={() => setIsPausedByUser((paused) => !paused)}
                icon={<Icon glyph={isPlaying ? Pause : Play} size="sm" />}
              />
            )}
          </div>
        )}

        <div
          className="Carousel__slides"
          aria-live={isRotating || isFullscreen ? 'off' : 'polite'}
          aria-atomic="true"
        >
          <div
            key={image.src}
            role="group"
            aria-roledescription={t('carousel.slide', 'slide')}
            aria-label={t('carousel.position', '{{index}} of {{total}}', {
              index: activeIndex + 1,
              total
            })}
            className="Carousel__slide"
          >
            {showsPlaceholder(image.src) ? (
              <div className="Carousel__placeholder">{placeholder}</div>
            ) : (
              <>
                {image.thumbnail &&
                  image.thumbnail !== image.src &&
                  !loadedSources.has(image.src) &&
                  !failedSources.has(image.thumbnail) && (
                    <CachedImage
                      src={image.thumbnail}
                      alt=""
                      aria-hidden="true"
                      loading="eager"
                      className={classNames(
                        'Carousel__image',
                        'Carousel__image--preview',
                        {
                          'Carousel__image--contain': image.fit === 'contain'
                        }
                      )}
                    />
                  )}
                <CachedImage
                  src={image.src}
                  alt={image.alt}
                  loading="eager"
                  onLoad={markLoaded(image.src)}
                  onError={markFailed(image.src)}
                  className={classNames('Carousel__image', {
                    'Carousel__image--contain': image.fit === 'contain'
                  })}
                />
              </>
            )}
          </div>
        </div>
      </div>

      {hasMany && (
        <div className="Carousel__thumbnails" ref={thumbnailsRef}>
          {images.map((item, index) => {
            const thumbnailSrc = resolveThumbnailSource(item, failedSources)

            return (
              <button
                key={item.src}
                type="button"
                className={classNames('Carousel__thumbnail', {
                  'Carousel__thumbnail--active': index === activeIndex
                })}
                aria-label={t('carousel.show', 'Show image {{index}}', {
                  index: index + 1
                })}
                aria-current={index === activeIndex ? 'true' : undefined}
                onClick={() => setCurrent(index)}
              >
                {showsPlaceholder(thumbnailSrc) ? (
                  <div className="Carousel__placeholder" aria-hidden="true">
                    {placeholder}
                  </div>
                ) : (
                  <CachedImage
                    src={thumbnailSrc}
                    alt=""
                    loading={index < 5 ? 'eager' : 'lazy'}
                    onError={markFailed(thumbnailSrc)}
                    className={classNames('Carousel__thumbnailImage', {
                      'Carousel__image--contain': item.fit === 'contain'
                    })}
                  />
                )}
              </button>
            )
          })}
        </div>
      )}

      {isFullscreen && (
        <FullscreenViewer
          images={images}
          index={activeIndex}
          label={label}
          failedSources={failedSources}
          placeholder={placeholder}
          onChange={setCurrent}
          onClose={closeFullscreen}
        />
      )}
    </section>
  )
}

export default Carousel
