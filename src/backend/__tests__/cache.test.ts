import Store from 'electron-store'
import CacheStore from '../cache'

jest.mock('electron-store')

describe('backend/cache.ts', () => {
  const testStore = new CacheStore<string>('test_store')
  const internalStore = new Store({
    cwd: 'store_cache',
    name: 'test_store'
  })

  const now = new Date()
  jest.useFakeTimers().setSystemTime(now)

  afterEach(testStore.clear)
  afterAll(jest.useRealTimers)

  test('Value is written', () => {
    testStore.set('foo', 'bar')
    expect(internalStore.get('foo')).toBe('bar')
  })

  test('Timestamp is written', () => {
    testStore.set('foo', 'bar')
    expect(internalStore.get('__timestamp.foo')).toBe(now.toString())
  })

  test('Valid value is returned', () => {
    testStore.set('foo', 'bar')
    expect(testStore.get('foo')).toBe('bar')
  })

  test('Invalid value is cleared', () => {
    const eight_hours_ago = new Date(now).setHours(now.getHours() - 8)
    jest.setSystemTime(eight_hours_ago)
    testStore.set('foo', 'bar')
    jest.setSystemTime(now)
    expect(testStore.get('foo')).toBe(undefined)
    expect(internalStore.has('foo')).toBe(false)
    expect(internalStore.has('__timestamp.foo')).toBe(false)
  })

  test('Custom lifetime works', () => {
    const testStore2 = new CacheStore<string>('test_store_2', 60)
    const three_hours_ago = new Date(now).setHours(now.getHours() - 3)
    jest.setSystemTime(three_hours_ago)
    testStore2.set('foo', 'bar')
    jest.setSystemTime(now)
    expect(testStore2.get('foo')).toBe(undefined)
  })

  test('Allows having no expiration time', () => {
    const testStore2 = new CacheStore<string>('test_store_2', null)
    const three_hours_ago = new Date(now).setHours(now.getHours() - 3)
    jest.setSystemTime(three_hours_ago)
    testStore2.set('foo', 'bar')
    jest.setSystemTime(now)
    expect(testStore2.get('foo')).toBe('bar')
  })

  test('set() writes both value and timestamp in a single backing store.set call', () => {
    const setSpy = jest.spyOn(Store.prototype, 'set')
    const writeSpy = jest.spyOn(Store.prototype as any, '_write')
    setSpy.mockClear()
    writeSpy.mockClear()

    testStore.set('batched', 'val')

    expect(setSpy).toHaveBeenCalledTimes(1)
    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(internalStore.get('batched')).toBe('val')
    expect(internalStore.get('__timestamp.batched')).toBe(now.toString())

    setSpy.mockRestore()
    writeSpy.mockRestore()
  })

  test('delete() removes both value and timestamp in one write, and skips write when absent', () => {
    testStore.set('nested.key', 'val')
    const writeSpy = jest.spyOn(Store.prototype as any, '_write')
    writeSpy.mockClear()

    testStore.delete('nested.key')

    expect(writeSpy).toHaveBeenCalledTimes(1)
    expect(internalStore.has('nested.key')).toBe(false)
    expect(internalStore.has('__timestamp.nested.key')).toBe(false)

    // Deleting an already-absent key performs zero writes
    writeSpy.mockClear()
    testStore.delete('nested.key')
    expect(writeSpy).not.toHaveBeenCalled()

    writeSpy.mockRestore()
  })

  test('clear() skips disk writes when store is missing or already empty', () => {
    const freshStore = new CacheStore<string>('never_written_store')
    const writeSpy = jest.spyOn(Store.prototype as any, '_write')
    writeSpy.mockClear()

    freshStore.clear()
    expect(writeSpy).not.toHaveBeenCalled()

    freshStore.set('k', 'v')
    writeSpy.mockClear()
    freshStore.clear()
    expect(writeSpy).toHaveBeenCalledTimes(1)

    // Second clear on now-empty store performs zero writes
    writeSpy.mockClear()
    freshStore.clear()
    expect(writeSpy).not.toHaveBeenCalled()

    writeSpy.mockRestore()
  })

  test('in-memory mode still batches set/delete/clear and commits cleanly', () => {
    const memStore = new CacheStore<string>('mem_batch_store', null)
    memStore.use_in_memory()
    memStore.set('a', '1')
    memStore.set('b', '2')
    memStore.delete('a')
    expect(memStore.get('a')).toBeUndefined()
    expect(memStore.get('b')).toBe('2')
    memStore.commit()

    expect(memStore.get('a')).toBeUndefined()
    expect(memStore.get('b')).toBe('2')
    memStore.clear()
  })
})
