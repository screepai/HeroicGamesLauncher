import { addListener, sendFrontendMessage } from '../ipc'
import { initOnlineMonitor, isOnline } from '../online_monitor'
import type { ConnectivityStatus } from 'common/types'

jest.mock('electron', () => ({ net: { isOnline: () => false } }))
jest.mock('../ipc', () => ({
  addHandler: jest.fn(),
  addListener: jest.fn(),
  sendFrontendMessage: jest.fn()
}))
jest.mock('../logger', () => ({ logInfo: jest.fn(), LogPrefix: {} }))
jest.mock('axios', () => ({ head: jest.fn() }))
const { head } = jest.requireMock<{ head: jest.Mock }>('axios')

let change: (event: unknown, status: ConnectivityStatus) => void

beforeEach(() => {
  jest.useFakeTimers()
  initOnlineMonitor()
  const listener = jest
    .mocked(addListener)
    .mock.calls.find(([channel]) => channel === 'connectivity-changed')!
  change = listener[1] as typeof change
})

afterEach(() => {
  change(null, 'offline')
  jest.useRealTimers()
})

it('does not retry an aborted check after going offline', async () => {
  head.mockRejectedValue(new Error('offline'))
  change(null, 'check-online')
  change(null, 'offline')
  await jest.advanceTimersByTimeAsync(10000)
  expect(head).toHaveBeenCalledTimes(4)
  expect(sendFrontendMessage).toHaveBeenLastCalledWith('connectivity-changed', {
    status: 'offline',
    retryIn: 0
  })
})

it('ignores success from a superseded check and lets the current one retry', async () => {
  head.mockResolvedValue({})
  change(null, 'check-online')
  head.mockRejectedValue(new Error('offline'))
  change(null, 'check-online')
  await jest.advanceTimersByTimeAsync(0)
  expect(isOnline()).toBe(false)
  expect(sendFrontendMessage).toHaveBeenLastCalledWith('connectivity-changed', {
    status: 'check-online',
    retryIn: 5
  })
  head.mockResolvedValue({})
  await jest.advanceTimersByTimeAsync(5000)
  expect(isOnline()).toBe(true)
  expect(jest.getTimerCount()).toBe(0)
})

it('cancels the previous countdown when starting another check', async () => {
  head.mockRejectedValue(new Error('offline'))
  change(null, 'check-online')
  await jest.advanceTimersByTimeAsync(1000)
  change(null, 'check-online')
  expect(sendFrontendMessage).toHaveBeenLastCalledWith('connectivity-changed', {
    status: 'check-online',
    retryIn: 0
  })
  change(null, 'online')
  await jest.advanceTimersByTimeAsync(20000)
  expect(head).toHaveBeenCalledTimes(8)
  expect(isOnline()).toBe(true)
})
