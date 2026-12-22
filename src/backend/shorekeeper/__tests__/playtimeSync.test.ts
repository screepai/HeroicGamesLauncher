import Store from 'electron-store'
import { tsStore } from 'backend/constants/key_value_stores'
import { TypeCheckedStoreBackend } from 'backend/electron_store'
import { syncShorekeeperMetadata } from '../sync'

jest.mock('electron-store')
jest.mock('backend/config', () => ({
  GlobalConfig: { get: () => ({ getSettings: () => ({}) }) }
}))
jest.mock('backend/game_overrides', () => ({ getAllGameOverrides: () => ({}) }))
jest.mock('backend/reading_log', () => ({ getReadingSessions: () => [] }))
jest.mock('backend/vndb/matches', () => ({ getAllStoredMatches: () => ({}) }))
jest.mock('backend/vndb/electronStore', () => ({}))
jest.mock('backend/screenshots', () => ({}))
jest.mock('backend/gameRuntime', () => ({}))
jest.mock('backend/ipc', () => ({}))
jest.mock('backend/logger', () => ({}))
jest.mock('../transfers', () => ({}))
jest.mock('../watchedShare', () => ({}))
jest.mock('../saves', () => ({}))
jest.mock('backend/storeManagers/sideload/electronStores', () => ({
  libraryStore: {
    get: () => [
      { app_name: 'local.game', shorekeeper: { id: 'first' } },
      { app_name: 'local.game', shorekeeper: { id: 'second' } },
      { app_name: 'other', shorekeeper: { id: 'second' } }
    ]
  }
}))

const mockPost = jest.fn<Promise<unknown>, []>()
jest.mock('../client', () => ({
  getShorekeeperConfig: () => ({ url: 'http://localhost' }),
  normalizeShorekeeperUrl: (url: string) => url,
  getShorekeeperDeviceName: () => 'test',
  postShorekeeperMetadata: () => mockPost()
}))

afterEach(() => {
  jest.restoreAllMocks()
})

test('applies playtime once with the same dotted paths and alias order as individual writes', async () => {
  const latest = {
    'local.game': { firstPlayed: 'old', lastPlayed: 'old', totalPlayed: 42 },
    other: { firstPlayed: 'keep', lastPlayed: 'old', totalPlayed: 99, extra: 1 }
  }
  const playtime = {
    first: { firstPlayed: 'a', lastPlayed: 'b', totalPlayed: 8 },
    second: { lastPlayed: 'c', totalPlayed: 3, lastPlayedDevice: 'remote' },
    'local.game': { lastPlayed: 'local', totalPlayed: 0 },
    'escaped\\.game': { firstPlayed: '', totalPlayed: 0 }
  }
  const concurrent = new TypeCheckedStoreBackend('timestampStore', {
    cwd: 'store',
    name: 'timestamp'
  })
  tsStore.replace({})
  mockPost.mockResolvedValue({ playtime }).mockImplementationOnce(() => {
    concurrent.replace(latest)
    return Promise.resolve({ playtime })
  })

  const expected = new Store({
    cwd: 'store',
    name: 'reference'
  })
  expected.store = latest
  expected.set('first.firstPlayed', 'a')
  expected.set('first.lastPlayed', 'b')
  expected.set('first.totalPlayed', 8)
  expected.set('second.lastPlayed', 'c')
  expected.set('second.totalPlayed', 3)
  expected.set('local.game.lastPlayed', 'local')
  expected.set('local.game.totalPlayed', 0)
  expected.set('escaped\\.game.totalPlayed', 0)
  expected.set('local.game.firstPlayed', 'a')
  expected.set('local.game.lastPlayed', 'b')
  expected.set('local.game.totalPlayed', 8)
  expected.set('local.game.lastPlayed', 'c')
  expected.set('other.lastPlayed', 'c')

  const set = jest.spyOn(tsStore, 'set')
  const replace = jest.spyOn(tsStore, 'replace')
  await syncShorekeeperMetadata()
  expect(tsStore.raw_store).toEqual(expected.store)
  expect(set).not.toHaveBeenCalled()
  expect(replace).toHaveBeenCalledTimes(1)

  // The direct pass temporarily lowers the alias total, then the aliases restore it.
  await syncShorekeeperMetadata()
  expect(set).not.toHaveBeenCalled()
  expect(replace).toHaveBeenCalledTimes(1)
})

test('skips unchanged playtime, including zero totals', async () => {
  const playtime = {
    game: { firstPlayed: 'a', lastPlayed: 'b', totalPlayed: 0 }
  }
  tsStore.replace(playtime)
  mockPost.mockResolvedValue({ playtime })
  const set = jest.spyOn(tsStore, 'set')
  const replace = jest.spyOn(tsStore, 'replace')
  await syncShorekeeperMetadata()
  expect(set).not.toHaveBeenCalled()
  expect(replace).not.toHaveBeenCalled()
})
