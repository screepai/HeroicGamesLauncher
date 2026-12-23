import { createRemoteCache } from '../remoteCache'

describe('createRemoteCache', () => {
  it('shares one request between concurrent and repeated callers', async () => {
    const fetch = jest.fn().mockResolvedValue({ a: 1 })
    const cache = createRemoteCache({ fetch, ttlMs: 1000 })
    const [first, second] = await Promise.all([cache.get(), cache.get()])
    await cache.get()
    expect(first).toBe(second)
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('refetches after the lifetime expires', async () => {
    let time = 0
    const fetch = jest.fn().mockResolvedValue(1)
    const cache = createRemoteCache({ fetch, ttlMs: 1000, now: () => time })
    await cache.get()
    time = 999
    await cache.get()
    expect(fetch).toHaveBeenCalledTimes(1)
    time = 1000
    await cache.get()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('refetches after a change event invalidates it', async () => {
    const fetch = jest.fn().mockResolvedValue(1)
    let fire: () => void = () => undefined
    const cache = createRemoteCache({
      fetch,
      ttlMs: 1000,
      subscribe: ({ invalidate }) => {
        fire = invalidate
      }
    })
    await cache.get()
    fire()
    await cache.get()
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('serves the payload of a change event without a new request', async () => {
    const fetch = jest.fn().mockResolvedValue('old')
    let push: (value: string) => void = () => undefined
    const cache = createRemoteCache<string>({
      fetch,
      ttlMs: 1000,
      subscribe: ({ set }) => {
        push = set
      }
    })
    await cache.get()
    push('new')
    await expect(cache.get()).resolves.toBe('new')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('peeks at the last value until it is invalidated', async () => {
    const cache = createRemoteCache({
      fetch: () => Promise.resolve('value'),
      ttlMs: 1000
    })
    expect(cache.peek()).toBeUndefined()
    await cache.get()
    expect(cache.peek()).toBe('value')
    cache.set('new')
    expect(cache.peek()).toBe('new')
    cache.invalidate()
    expect(cache.peek()).toBeUndefined()
  })

  it('subscribes once and does not keep a failed read', async () => {
    const fetch = jest
      .fn()
      .mockRejectedValueOnce(new Error('nope'))
      .mockResolvedValue('ok')
    const subscribe = jest.fn()
    const cache = createRemoteCache<string>({ fetch, ttlMs: 1000, subscribe })
    await expect(cache.get()).rejects.toThrow('nope')
    await expect(cache.get()).resolves.toBe('ok')
    expect(subscribe).toHaveBeenCalledTimes(1)
  })
})
