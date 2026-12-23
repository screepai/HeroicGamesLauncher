/**
 * @jest-environment jsdom
 */
import { act, render, screen } from '@testing-library/react'
import type { GameInfo } from 'common/types'
import ShorekeeperPanel from '../ShorekeeperPanel'

jest.mock('../ShorekeeperPanel.css', () => ({}))
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, fallback?: string) => fallback ?? key,
    i18n: { language: 'en' }
  })
}))
jest.mock('react-router-dom', () => ({ useNavigate: () => jest.fn() }))
jest.mock('frontend/state/ContextProvider', () => {
  const { createContext } = jest.requireActual<typeof import('react')>('react')
  return { __esModule: true, default: createContext({}) }
})
jest.mock('frontend/hooks/useAppSetting', () => ({
  __esModule: true,
  default: () => true
}))
jest.mock('frontend/hooks/useSetting', () => ({
  __esModule: true,
  default: () => ['', jest.fn()]
}))
jest.mock('frontend/helpers', () => ({ getIntlLocale: () => 'en' }))
jest.mock('frontend/helpers/shorekeeperErrors', () => ({
  describeShorekeeperError: String
}))
jest.mock('frontend/components/UI', () => ({
  Alert: () => null,
  Badge: () => null,
  Button: () => null,
  PathSelectionBox: () => null,
  Skeleton: () => null,
  TextInputField: () => null,
  ToggleSwitch: () => null
}))

const gameInfo = {
  app_name: 'vn-1',
  runner: 'sideload',
  title: 'VN',
  is_installed: true,
  isVisualNovel: true,
  install: {}
} as GameInfo

describe('ShorekeeperPanel', () => {
  it('shows the new sync time once a closed game has synced its saves', async () => {
    const status: { savesSyncedAt?: string; savesInSync: boolean | null } = {
      savesInSync: null
    }
    let changeRuntime: (payload: unknown) => void = () => undefined
    let changeSaveStatus: (event: unknown, appName: string) => void
    Object.assign(window, {
      api: {
        gameRuntime: {
          get: () => Promise.resolve({ running: true, operation: null }),
          onChanged: (listener: typeof changeRuntime) => {
            changeRuntime = listener
            return () => undefined
          }
        },
        shorekeeper: {
          getGameStatus: () => Promise.resolve({ ...status }),
          getSaveFolderInfo: () => Promise.resolve(null),
          onProgress: () => () => undefined,
          onSaveStatusChanged: (listener: typeof changeSaveStatus) => {
            changeSaveStatus = listener
            return () => undefined
          }
        }
      }
    })

    render(<ShorekeeperPanel gameInfo={gameInfo} />)
    expect(await screen.findByText('Saves not synced yet')).toBeTruthy()

    status.savesSyncedAt = new Date().toISOString()
    await act(async () =>
      changeRuntime({ appName: 'vn-1', running: false, operation: null })
    )

    expect(await screen.findByText(/^Saves synced/)).toBeTruthy()

    // A background check cleared the sync state of this game
    delete status.savesSyncedAt
    await act(async () => changeSaveStatus({}, 'another'))
    expect(screen.queryByText('Saves not synced yet')).toBeNull()
    await act(async () => changeSaveStatus({}, 'vn-1'))
    expect(await screen.findByText('Saves not synced yet')).toBeTruthy()
  })
})
