import { EventEmitter } from 'node:events'
import type { WebContents } from 'electron'
import { sendFrontendMessage } from 'backend/ipc'
import { watchEventStream } from 'backend/shorekeeper/eventStream'
import { getWalkthroughProgress } from '../progress'
import { watchWalkthroughProgress } from '../progressWatch'

jest.mock('backend/ipc', () => ({ sendFrontendMessage: jest.fn() }))
jest.mock('backend/shorekeeper/eventStream', () => ({
  watchEventStream: jest.fn()
}))
jest.mock('backend/shorekeeper/walkthroughHub', () => ({
  resolveHubGameKey: (appName: string) => `key ${appName}`
}))
jest.mock('../progress', () => ({ getWalkthroughProgress: jest.fn() }))

const progress = { checked: ['0:0:aabbccdd'], updatedAt: '2026-12-23' }
const watches = () =>
  jest.mocked(watchEventStream).mock.calls.map(([options]) => options)

let page: WebContents

beforeEach(() => {
  page = new EventEmitter() as unknown as WebContents
  jest.clearAllMocks()
  jest.mocked(getWalkthroughProgress).mockResolvedValue(progress)
})

describe('watchWalkthroughProgress', () => {
  it('passes on the merged progress after a change', async () => {
    watchWalkthroughProgress(page, 'vn', 'sideload', 'https://guide')
    const [watch] = watches()
    expect(watch.path).toBe('/api/phone/events?gameKey=key%20vn')

    await watch.onEvents(new Set(['ping']), watch.lifetime)
    expect(sendFrontendMessage).not.toHaveBeenCalled()

    await watch.onEvents(new Set(['state']), watch.lifetime)
    expect(sendFrontendMessage).toHaveBeenCalledWith(
      'walkthrough.progressChanged',
      { appName: 'vn', runner: 'sideload', url: 'https://guide', progress }
    )
  })

  it('stops the last watch for a new guide or when the guide closes', async () => {
    watchWalkthroughProgress(page, 'vn', 'sideload', 'https://a')
    watchWalkthroughProgress(page, 'vn', 'sideload', 'https://b')
    const [first, second] = watches()
    expect(first.lifetime.aborted).toBe(true)
    expect(second.lifetime.aborted).toBe(false)

    const update = second.onEvents(new Set(['state']), second.lifetime)
    watchWalkthroughProgress(page, 'vn', 'sideload', null)
    await update
    expect(second.lifetime.aborted).toBe(true)
    expect(watches()).toHaveLength(2)
    expect(sendFrontendMessage).not.toHaveBeenCalled()
  })

  it('stops when the page reloads or goes away, not on in-app navigation', () => {
    const navigate = (isSameDocument: boolean) =>
      (page as unknown as EventEmitter).emit('did-start-navigation', {
        isMainFrame: true,
        isSameDocument
      })
    watchWalkthroughProgress(page, 'vn', 'sideload', 'https://a')
    navigate(true)
    expect(watches()[0].lifetime.aborted).toBe(false)
    navigate(false)
    expect(watches()[0].lifetime.aborted).toBe(true)

    watchWalkthroughProgress(page, 'vn', 'sideload', 'https://a')
    ;(page as unknown as EventEmitter).emit('destroyed')
    expect(watches()[1].lifetime.aborted).toBe(true)
    expect((page as unknown as EventEmitter).eventNames()).toEqual([])
  })

  it('drops an answer that belongs to a replaced connection', async () => {
    watchWalkthroughProgress(page, 'vn', 'sideload', 'https://a')
    await watches()[0].onEvents(new Set(['state']), AbortSignal.abort())
    expect(sendFrontendMessage).not.toHaveBeenCalled()
  })
})
