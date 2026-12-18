import { useEffect, useRef, type RefObject } from 'react'

/**
 * Keeps the selected tab visible when the strip overflows, including after
 * the window is resized. Scrolls only the strip itself, never the page.
 *
 * Reading tab geometry right after a tab change charges the whole new panel's
 * layout to the click, so the read is skipped while the strip fits (overflow
 * is cached from a ResizeObserver) and deferred to the next frame otherwise.
 */
export function useRevealSelectedTab(
  rootRef: RefObject<HTMLElement>,
  tabsRef: RefObject<Array<HTMLElement | null>>,
  selectedIndex: number,
  stripKey: string
) {
  // Unknown until the observer reports; assume overflow where it can't run.
  const overflows = useRef(typeof ResizeObserver === 'undefined')
  const scheduleRef = useRef<() => void>(() => undefined)

  useEffect(() => {
    let frame = 0
    const reveal = () => {
      frame = 0
      const root = rootRef.current
      const tab = tabsRef.current?.[selectedIndex]
      if (!root || !tab) return

      const rootBox = root.getBoundingClientRect()
      const tabBox = tab.getBoundingClientRect()
      if (tabBox.left < rootBox.left) {
        root.scrollLeft += tabBox.left - rootBox.left
      } else if (tabBox.right > rootBox.right) {
        root.scrollLeft += tabBox.right - rootBox.right
      }
    }
    const schedule = () => {
      if (!overflows.current || frame) return
      frame = requestAnimationFrame(reveal)
    }
    scheduleRef.current = schedule

    schedule()
    window.addEventListener('resize', schedule)
    return () => {
      window.removeEventListener('resize', schedule)
      if (frame) cancelAnimationFrame(frame)
      scheduleRef.current = () => undefined
    }
  }, [rootRef, tabsRef, selectedIndex, stripKey])

  useEffect(() => {
    const root = rootRef.current
    if (!root || typeof ResizeObserver === 'undefined') return

    const observer = new ResizeObserver(() => {
      // Layout is already clean inside the callback, so these reads are free.
      overflows.current = root.scrollWidth > root.clientWidth
      scheduleRef.current()
    })
    observer.observe(root)
    tabsRef.current?.forEach((tab) => tab && observer.observe(tab))
    return () => observer.disconnect()
  }, [rootRef, tabsRef, stripKey])
}
