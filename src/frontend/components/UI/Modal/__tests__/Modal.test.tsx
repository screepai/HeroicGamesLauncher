/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { Modal } from '../components/Modal'

jest.mock('../../Icon/index.css', () => ({}))
jest.mock('frontend/state/ContextProvider', () => {
  const { createContext } = jest.requireActual<typeof import('react')>('react')
  return {
    __esModule: true,
    default: createContext({ disableDialogBackdropClose: false })
  }
})

const Page = () => {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button onClick={() => setOpen(true)}>Options</button>
      {open && (
        <Modal onClose={() => setOpen(false)} showCloseButton>
          Content
        </Modal>
      )}
    </>
  )
}

describe('Modal', () => {
  afterEach(() => jest.restoreAllMocks())

  it('gives focus back on close without scrolling the page', () => {
    render(<Page />)
    const opener = screen.getByText('Options')
    opener.focus()
    fireEvent.click(opener)
    const focus = jest.spyOn(opener, 'focus')

    fireEvent.click(screen.getByLabelText('close'))

    expect(document.activeElement).toBe(opener)
    expect(focus.mock.calls).toEqual([[{ preventScroll: true }]])
  })
})
