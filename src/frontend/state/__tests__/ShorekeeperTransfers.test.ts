import {
  getShorekeeperActionKind,
  isShorekeeperTransferActive,
  runShorekeeperAction,
  useShorekeeperTransfers
} from '../ShorekeeperTransfers'

const deferred = () => {
  let resolve: () => void = () => undefined
  const promise = new Promise<void>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

const isBusy = (appName: string) =>
  isShorekeeperTransferActive(useShorekeeperTransfers.getState(), appName)

describe('runShorekeeperAction', () => {
  beforeEach(() => {
    useShorekeeperTransfers.setState({ progress: {}, inFlight: {} })
  })

  it('keeps the game busy until every overlapping action has finished', async () => {
    const first = deferred()
    const second = deferred()
    const a = runShorekeeperAction('vn', () => first.promise)
    const b = runShorekeeperAction('vn', () => second.promise)
    expect(isBusy('vn')).toBe(true)

    first.resolve()
    await a
    expect(isBusy('vn')).toBe(true)

    second.resolve()
    await b
    expect(isBusy('vn')).toBe(false)
  })

  it('clears the busy flag when the action throws', async () => {
    await expect(
      runShorekeeperAction('vn', () => Promise.reject(new Error('boom')))
    ).rejects.toThrow('boom')
    expect(isBusy('vn')).toBe(false)
  })

  it('does not wipe progress owned by a running action', async () => {
    const running = deferred()
    const a = runShorekeeperAction('vn', () => running.promise)
    useShorekeeperTransfers.getState().setProgress('vn', {
      appName: 'vn',
      status: 'uploading',
      percent: 40
    } as never)
    const b = runShorekeeperAction('vn', () => Promise.resolve())
    await b
    expect(useShorekeeperTransfers.getState().progress.vn?.status).toBe(
      'uploading'
    )
    running.resolve()
    await a
  })

  it('reports the kind of the newest action', async () => {
    const running = deferred()
    const a = runShorekeeperAction('vn', () => running.promise, 'offload')
    expect(
      getShorekeeperActionKind(useShorekeeperTransfers.getState(), 'vn')
    ).toBe('offload')
    expect(
      getShorekeeperActionKind(useShorekeeperTransfers.getState(), 'other')
    ).toBeNull()
    running.resolve()
    await a
    expect(
      getShorekeeperActionKind(useShorekeeperTransfers.getState(), 'vn')
    ).toBeNull()
  })
})
