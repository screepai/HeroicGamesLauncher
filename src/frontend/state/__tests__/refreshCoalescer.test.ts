import { RefreshCoalescer, mergeRefreshRequests } from '../refreshCoalescer'

describe('RefreshCoalescer', () => {
  it('runs the first request and finishes cleanly when nothing queued', () => {
    const c = new RefreshCoalescer<string>()
    expect(c.acquire({ library: 'gog' })).toBe(true)
    expect(c.release()).toBeUndefined()
    expect(c.busy).toBe(false)
  })

  it('queues requests made during a run and returns one merged follow-up', () => {
    const c = new RefreshCoalescer<string>()
    c.acquire({ library: 'gog', runInBackground: true })
    expect(c.acquire({ library: 'gog', checkForUpdates: true })).toBe(false)
    expect(c.acquire({ library: 'legendary', runInBackground: false })).toBe(
      false
    )
    const next = c.release()
    expect(next).toEqual({
      checkForUpdates: true,
      fullRefresh: undefined,
      runInBackground: false,
      library: undefined
    })
    // exactly one more run, then idle
    expect(c.busy).toBe(true)
    expect(c.release()).toBeUndefined()
    expect(c.busy).toBe(false)
  })

  it('still refuses when something other than a refresh is busy', () => {
    const c = new RefreshCoalescer<string>()
    expect(c.acquire({}, true)).toBe(false)
    expect(c.busy).toBe(false)
    expect(c.release()).toBeUndefined()
  })

  it('keeps the library when every request names the same one', () => {
    expect(
      mergeRefreshRequests({ library: 'gog' }, { library: 'gog' }).library
    ).toBe('gog')
  })
})
