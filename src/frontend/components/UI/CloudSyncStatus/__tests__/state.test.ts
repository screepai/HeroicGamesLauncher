import type { TFunction } from 'i18next'
import { cloudSyncStateLabel } from '../state'

describe('cloudSyncStateLabel', () => {
  it('translates only the requested state', () => {
    const translate = jest.fn((_key: string, fallback: string) => fallback)
    const label = cloudSyncStateLabel(
      translate as unknown as TFunction,
      'conflicts'
    )
    expect(label).toBe('Steam Cloud saves conflict with this PC')
    expect(translate).toHaveBeenCalledTimes(1)
  })
})
