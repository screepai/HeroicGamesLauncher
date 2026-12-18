/**
 * @jest-environment jsdom
 */
import {
  getGameAvailability,
  invalidateGameAvailability
} from '../availabilityCache'

const probe = jest.fn<Promise<boolean>, []>()

beforeEach(() => {
  window.localStorage.clear()
  invalidateGameAvailability()
  probe.mockReset()
  ;(window as unknown as { api: unknown }).api = { isGameAvailable: probe }
})

describe('getGameAvailability', () => {
  it('asks the backend once for repeated mounts of the same game', async () => {
    probe.mockResolvedValue(true)
    await getGameAvailability('a', 'gog')
    await getGameAvailability('a', 'gog')
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('shares one request between cards that mount together', async () => {
    probe.mockResolvedValue(false)
    const [first, second] = await Promise.all([
      getGameAvailability('a', 'gog'),
      getGameAvailability('a', 'gog')
    ])
    expect([first, second]).toEqual([false, false])
    expect(probe).toHaveBeenCalledTimes(1)
  })

  it('keeps games of different runners apart', async () => {
    probe.mockResolvedValue(true)
    await getGameAvailability('a', 'gog')
    await getGameAvailability('a', 'legendary')
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('asks again after one game is invalidated, and leaves others alone', async () => {
    probe.mockResolvedValue(true)
    await getGameAvailability('a', 'gog')
    await getGameAvailability('b', 'gog')
    invalidateGameAvailability('a')
    await getGameAvailability('a', 'gog')
    await getGameAvailability('b', 'gog')
    expect(probe).toHaveBeenCalledTimes(3)
  })

  it('asks again for every game after a library refresh', async () => {
    probe.mockResolvedValue(true)
    await getGameAvailability('a', 'gog')
    await getGameAvailability('b', 'gog')
    invalidateGameAvailability()
    await getGameAvailability('a', 'gog')
    await getGameAvailability('b', 'gog')
    expect(probe).toHaveBeenCalledTimes(4)
  })

  it('asks again once the answer is older than its lifetime', async () => {
    probe.mockResolvedValue(true)
    let time = 0
    await getGameAvailability('a', 'gog', undefined, () => time)
    time = 59_999
    await getGameAvailability('a', 'gog', undefined, () => time)
    expect(probe).toHaveBeenCalledTimes(1)
    time = 60_000
    await getGameAvailability('a', 'gog', undefined, () => time)
    expect(probe).toHaveBeenCalledTimes(2)
  })

  it('does not cache an answer that was requested before an invalidation', async () => {
    let resolveProbe: (value: boolean) => void = () => undefined
    probe.mockImplementationOnce(
      () => new Promise<boolean>((resolve) => (resolveProbe = resolve))
    )
    const stale = getGameAvailability('a', 'gog')
    invalidateGameAvailability('a')
    resolveProbe(true)
    await stale
    probe.mockResolvedValue(false)
    await expect(getGameAvailability('a', 'gog')).resolves.toBe(false)
  })
})
