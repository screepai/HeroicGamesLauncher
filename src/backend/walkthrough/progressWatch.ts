import type { WebContents } from 'electron'
import { sendFrontendMessage } from 'backend/ipc'
import { watchEventStream } from 'backend/shorekeeper/eventStream'
import { resolveHubGameKey } from 'backend/shorekeeper/walkthroughHub'
import type { Runner } from 'common/types'
import { getWalkthroughProgress } from './progress'

let current: AbortController | undefined

/**
 * Follows ticks made on the phone or another PC while a guide is open. Only
 * one guide shows at a time, so a new watch replaces the last; a null URL
 * just stops it. A page that reloads or goes away can't say so itself.
 */
export function watchWalkthroughProgress(
  page: WebContents,
  appName: string,
  runner: Runner,
  url: string | null
): void {
  current?.abort()
  current = undefined
  if (!url?.trim()) return
  const watch = new AbortController()
  current = watch
  const stop = () => watch.abort()
  const onNavigation = (event: {
    isMainFrame: boolean
    isSameDocument: boolean
  }) => {
    if (event.isMainFrame && !event.isSameDocument) stop()
  }
  page.on('destroyed', stop)
  page.on('render-process-gone', stop)
  page.on('did-start-navigation', onNavigation)
  watch.signal.addEventListener(
    'abort',
    () => {
      page.off('destroyed', stop)
      page.off('render-process-gone', stop)
      page.off('did-start-navigation', onNavigation)
    },
    { once: true }
  )
  const gameKey = resolveHubGameKey(appName, runner)
  watchEventStream({
    path: `/api/phone/events?gameKey=${encodeURIComponent(gameKey)}`,
    lifetime: watch.signal,
    onEvents: async (names, signal) => {
      if (!names.has('state')) return
      const progress = await getWalkthroughProgress(appName, runner, url)
      if (signal.aborted || watch.signal.aborted) return
      sendFrontendMessage('walkthrough.progressChanged', {
        appName,
        runner,
        url,
        progress
      })
    }
  })
}
