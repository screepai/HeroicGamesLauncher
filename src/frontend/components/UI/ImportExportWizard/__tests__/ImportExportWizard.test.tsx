/**
 * @jest-environment jsdom
 */
import React from 'react'
import { act, render, screen } from '@testing-library/react'

import ImportExportWizard from '../index'

const mockReact = React

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, fallback?: unknown) =>
      typeof fallback === 'string' ? fallback : _key
  })
}))

jest.mock('frontend/components/UI/Modal', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) =>
    mockReact.createElement('div', null, children)
  return {
    Modal: passthrough,
    ModalHeader: passthrough,
    ModalContent: passthrough,
    ModalFooter: passthrough
  }
})

jest.mock('frontend/components/UI', () => ({
  Alert: ({ children }: { children?: React.ReactNode }) =>
    mockReact.createElement('div', { role: 'alert' }, children),
  Button: ({
    children,
    onClick
  }: {
    children?: React.ReactNode
    onClick?: () => void
  }) => mockReact.createElement('button', { onClick }, children),
  PathSelectionBox: () => mockReact.createElement('div')
}))

jest.mock('../steps', () => {
  const Pick = ({ validating }: { validating: boolean }) =>
    mockReact.createElement('p', null, validating ? 'Validating...' : 'idle')
  const Nothing = () => null
  return {
    StepCredentials: Nothing,
    StepDone: Nothing,
    StepGlobalSettings: Nothing,
    StepLibrarySystem: Nothing,
    StepPerGame: Nothing,
    StepPickFile: Pick,
    StepSummary: Nothing
  }
})

describe('ImportExportWizard', () => {
  it('does not show a stale validating spinner after close and reopen', async () => {
    let finishValidation: (report: unknown) => void = () => undefined
    Object.assign(window, {
      api: {
        validateHeroicBackup: jest.fn(
          () =>
            new Promise((resolve) => {
              finishValidation = resolve
            })
        )
      }
    })

    const { rerender } = render(
      <ImportExportWizard
        open
        initialFilePath="/tmp/backup.zip"
        onClose={() => undefined}
      />
    )
    expect(await screen.findByText('Validating...')).toBeTruthy()

    rerender(<ImportExportWizard open={false} onClose={() => undefined} />)
    rerender(<ImportExportWizard open onClose={() => undefined} />)
    expect(screen.queryByText('Validating...')).toBeNull()
    expect(screen.getByText('idle')).toBeTruthy()

    // The old request finishing must not change the reopened wizard either
    await act(async () => {
      finishValidation({ ok: false, errors: ['late'] })
    })
    expect(screen.queryByText('Validating...')).toBeNull()
  })
})
