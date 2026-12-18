import { useLayoutEffect, useRef, useState } from 'react'

const overscan = 500

interface CardWindow {
  columns: number
  height: number
  /** Rendered width of one card, in CSS pixels. */
  width: number
  gap: number
  start: number
  end: number
}

/** Read the responsive grid from CSS. Only the row range changes while scrolling. */
export function useCardWindow(
  count: number,
  grid: boolean,
  wideFirst: boolean
) {
  const listRef = useRef<HTMLDivElement>(null)
  const probeRef = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState<CardWindow | null | undefined>(null)

  useLayoutEffect(() => {
    const list = listRef.current
    const probe = probeRef.current
    if (!list || !probe || !count) return
    if (typeof ResizeObserver === 'undefined') {
      setRange(undefined)
      return
    }

    let columns = 0
    let height = 0
    let width = 0
    let gap = 0
    let rows = 0
    let frame = 0

    const update = () => {
      if (!height) return
      const top = list.getBoundingClientRect().top
      const stride = height + gap
      const start = Math.max(
        0,
        Math.min(rows, Math.floor((-top - overscan) / stride))
      )
      const end = Math.min(
        rows,
        Math.max(0, Math.ceil((window.innerHeight - top + overscan) / stride))
      )
      setRange((last) =>
        last &&
        last.columns === columns &&
        last.height === height &&
        last.width === width &&
        last.gap === gap &&
        last.start === start &&
        last.end === end
          ? last
          : { columns, height, width, gap, start, end }
      )
    }

    const measure = () => {
      const style = getComputedStyle(list)
      const tracks = style.gridTemplateColumns
      const probeRect = probe.getBoundingClientRect()
      height = probeRect.height
      width = probeRect.width
      if (!height || !tracks || tracks === 'none') {
        // Non-grid themes and environments without layout can still show the list.
        setRange(undefined)
        return
      }
      columns = tracks.split(' ').length
      gap = parseFloat(style.rowGap) || 0
      const extra = wideFirst && columns > 1 ? 1 : 0
      rows = Math.ceil((count + extra) / columns)
      update()
    }

    const schedule = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0
          update()
        })
    }
    measure()
    const resize = new ResizeObserver(measure)
    resize.observe(list)
    resize.observe(probe)
    // The toolbar, recent games and category sections can move this list.
    const listing = list.closest('.listing')
    if (listing) resize.observe(listing)
    window.addEventListener('resize', schedule)
    // Distant categories need no per-frame work. The observer also catches
    // lists moving into view when other sections change height.
    const viewport =
      typeof IntersectionObserver === 'undefined'
        ? undefined
        : new IntersectionObserver(
            ([entry]) => {
              if (entry.isIntersecting)
                document.body.addEventListener('scroll', schedule)
              else document.body.removeEventListener('scroll', schedule)
              update()
            },
            { rootMargin: `${overscan}px` }
          )
    if (viewport) viewport.observe(list)
    else document.body.addEventListener('scroll', schedule)
    return () => {
      viewport?.disconnect()
      cancelAnimationFrame(frame)
      resize.disconnect()
      window.removeEventListener('resize', schedule)
      document.body.removeEventListener('scroll', schedule)
    }
  }, [count, grid, wideFirst])

  return { listRef, probeRef, range }
}
