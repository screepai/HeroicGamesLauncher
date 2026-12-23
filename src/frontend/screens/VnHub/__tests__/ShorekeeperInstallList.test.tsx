/**
 * @jest-environment jsdom
 */
import { act, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import type { VndbShorekeeperAvailabilityItem } from 'backend/shorekeeper/vndbAvailability'
import ShorekeeperInstallList from '../ShorekeeperInstallList'

jest.mock('../ShorekeeperInstallList.css', () => ({}))
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    i18n: { language: 'en' }
  })
}))
jest.mock('react-router-dom', () => ({ NavLink: () => null }))
jest.mock('frontend/assets/heroic_card.jpg', () => 'fallback.jpg')
jest.mock('frontend/state/ContextProvider', () => {
  const { createContext } = jest.requireActual<typeof import('react')>('react')
  return {
    __esModule: true,
    default: createContext({ sideloadedLibrary: [] })
  }
})
jest.mock('frontend/state/DisplayUnits', () => ({
  useDisplayUnits: () => 'si'
}))
jest.mock('frontend/state/ShorekeeperTransfers', () => ({
  isShorekeeperTransferActive: () => false,
  runShorekeeperAction: jest.fn(),
  useShorekeeperTransfers: () => undefined
}))
jest.mock('frontend/hooks/useAppSetting', () => ({
  __esModule: true,
  default: () => true
}))
jest.mock('frontend/helpers', () => ({ getIntlLocale: () => 'en' }))
jest.mock('frontend/helpers/shorekeeperErrors', () => ({
  describeShorekeeperError: String
}))
jest.mock('frontend/components/UI', () => ({
  Alert: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Badge: () => null,
  Button: ({ children }: { children: ReactNode }) => (
    <button>{children}</button>
  ),
  CachedImage: () => null,
  Skeleton: () => null
}))

const item = (title: string): VndbShorekeeperAvailabilityItem => ({
  vndbId: title,
  title,
  labelIds: [5],
  labelNames: ['Wishlist'],
  catalogItem: { id: title, title, sizeBytes: 1, isArchive: false },
  installedLocally: false
})

describe('ShorekeeperInstallList', () => {
  it('follows server changes quietly and keeps the list when a reload fails', async () => {
    const getVndbListAvailability = jest.fn(() =>
      Promise.resolve([item('First VN')])
    )
    let changed: () => void = () => undefined
    Object.assign(window, {
      api: {
        shorekeeper: {
          getVndbListAvailability,
          onCatalogChanged: (listener: () => void) => {
            changed = listener
            return () => undefined
          }
        }
      }
    })
    render(
      <ShorekeeperInstallList
        vndbLinked
        covers={new Map()}
        customLabelNames={new Map()}
      />
    )
    await screen.findByText('First VN')

    let finish: (items: VndbShorekeeperAvailabilityItem[]) => void = () =>
      undefined
    getVndbListAvailability.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve
      })
    )
    act(() => changed())
    expect(screen.queryByText('Refreshing…')).toBeNull()
    await act(async () => finish([item('First VN'), item('Second VN')]))
    expect(screen.getByText('Second VN')).toBeTruthy()

    getVndbListAvailability.mockRejectedValueOnce(new Error('offline'))
    await act(async () => changed())
    expect(screen.getByText('Second VN')).toBeTruthy()
    expect(screen.queryByText('Retry')).toBeNull()
  })
})
