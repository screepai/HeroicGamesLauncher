/**
 * @jest-environment jsdom
 */
const storeNew = jest.fn()
const storeGet = jest.fn(() => undefined)
const storeHas = jest.fn(() => false)

beforeAll(() => {
  ;(window as unknown as { api: unknown }).api = {
    storeNew,
    storeGet,
    storeHas,
    storeSet: jest.fn(),
    storeDelete: jest.fn()
  }
})

describe('electronStores', () => {
  it('opens no store until it is used', async () => {
    const stores = await import('../electronStores')
    expect(storeNew).not.toHaveBeenCalled()

    stores.configStore.get_nodefault('theme')
    expect(storeNew).toHaveBeenCalledTimes(1)
    expect(storeNew).toHaveBeenLastCalledWith('configStore', { cwd: 'store' })

    // a second access to the same store does not open it again
    stores.configStore.get_nodefault('theme')
    expect(storeNew).toHaveBeenCalledTimes(1)

    // each cache store opens on its own first access
    stores.libraryStore.get('library')
    expect(storeNew).toHaveBeenCalledTimes(2)
    expect(storeNew).toHaveBeenLastCalledWith('legendary_library', {
      cwd: 'store_cache',
      name: 'legendary_library',
      clearInvalidConfig: true
    })
  })
})
