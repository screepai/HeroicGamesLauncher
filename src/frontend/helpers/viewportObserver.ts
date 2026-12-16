type VisibilityListener = (visible: boolean) => void

/** Share one observer per list and address actual elements, including duplicate games. */
export function createViewportObserver(rootMargin: string) {
  const listeners = new Map<Element, VisibilityListener>()
  let observer: IntersectionObserver | undefined

  return (element: Element, listener: VisibilityListener) => {
    if (typeof IntersectionObserver === 'undefined') {
      listener(true)
      return
    }

    observer ??= new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          listeners.get(entry.target)?.(entry.isIntersecting)
        }
      },
      { rootMargin }
    )
    listeners.set(element, listener)
    observer.observe(element)

    return () => {
      listeners.delete(element)
      observer?.unobserve(element)
      if (!listeners.size) {
        observer?.disconnect()
        observer = undefined
      }
    }
  }
}
