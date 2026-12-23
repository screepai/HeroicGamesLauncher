import React, {
  ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState
} from 'react'
import { Dialog as MuiDialog, IconButton } from '@mui/material'
import { X } from 'lucide-react'
import classNames from 'classnames'

import Icon from 'frontend/components/UI/Icon'
import ContextProvider from 'frontend/state/ContextProvider'

type ModalSize = 'sm' | 'md' | 'lg'
type ModalTone = 'default' | 'destructive' | 'error'

interface ModalProps {
  children: ReactNode
  onClose: () => void
  size?: ModalSize
  tone?: ModalTone
  fullHeight?: boolean
  showCloseButton?: boolean
  className?: string
  disableBackdropClose?: boolean
  disableEscapeKeyDown?: boolean
  /** Called before closing; return false to keep the modal open. */
  onCloseRequest?: () => boolean
}

export const Modal: React.FC<ModalProps> = ({
  children,
  onClose,
  size = 'md',
  tone = 'default',
  fullHeight = false,
  showCloseButton = false,
  className,
  disableBackdropClose = false,
  disableEscapeKeyDown = false,
  onCloseRequest
}) => {
  const [open, setOpen] = useState(true)
  const { disableDialogBackdropClose } = useContext(ContextProvider)

  // Captured during the first render, before MUI moves focus into the dialog.
  const previouslyFocused = useRef<HTMLElement | null>(null)
  if (previouslyFocused.current === null) {
    previouslyFocused.current = document.activeElement as HTMLElement | null
  }

  useEffect(() => {
    // MUI focuses the dialog paper on open; restore the opener on unmount so
    // the gamepad does not end up with nothing focused. The page did not move
    // while the dialog was open, and scrolling to an opener in a sticky toolbar
    // would push the page up by its scroll padding.
    const opener = previouslyFocused.current
    return () => {
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])

  const close = useCallback(() => {
    if (onCloseRequest && !onCloseRequest()) return
    setOpen(false)
    onClose()
  }, [onClose, onCloseRequest])

  return (
    <MuiDialog
      open={open}
      disableEscapeKeyDown={disableEscapeKeyDown}
      // Handled above: MUI's own restore scrolls the page.
      disableRestoreFocus
      onClose={(e, reason) => {
        if (disableBackdropClose && reason === 'backdropClick') return
        if (disableDialogBackdropClose && reason === 'backdropClick') return
        close()
      }}
      scroll="paper"
      maxWidth={false}
      PaperProps={{
        className: classNames(
          'Modal',
          `Modal--${size}`,
          `Modal--${tone}`,
          { 'Modal--fullHeight': fullHeight },
          className
        )
      }}
    >
      <IconButton
        aria-label="close"
        className="Modal__closeButton"
        onClick={close}
        // showCloseButton used for gamepad back actions, should always be in DOM
        sx={{ display: showCloseButton ? 'inline-flex' : 'none' }}
      >
        <Icon glyph={X} size="lg" />
      </IconButton>
      {children}
    </MuiDialog>
  )
}
