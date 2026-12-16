import React, { type ReactElement } from 'react'
import Menu from '@mui/material/Menu'
import MenuItem from '@mui/material/MenuItem'
import './index.css'
import { ListItemIcon } from '@mui/material'

export interface Item {
  icon: ReactElement
  label: string
  onclick: () => void
  show: boolean
  tone?: 'default' | 'danger'
}

interface Props {
  children: React.ReactNode
  items: Item[]
  disabled?: boolean
  className?: string
  onOpenChange?: (open: boolean) => void
}

function ContextMenu({
  children,
  items,
  className,
  disabled = false,
  onOpenChange
}: Props) {
  const [contextMenu, setContextMenu] = React.useState<{
    mouseX: number
    mouseY: number
  } | null>(null)
  const hasVisibleItems = items.some((item) => item.show)

  const handleContextMenu = (event: React.MouseEvent) => {
    if (disabled || !hasVisibleItems) {
      if (disabled) {
        event.preventDefault()
      }
      return
    }

    event.preventDefault()
    onOpenChange?.(contextMenu === null)
    setContextMenu(
      contextMenu === null
        ? {
            mouseX: event.clientX,
            mouseY: event.clientY - 2
          }
        : null
    )
  }

  const handleClose = () => {
    onOpenChange?.(false)
    setContextMenu(null)
  }

  const handleClick = (callback: { (): void }) => {
    handleClose()
    callback()
  }

  return (
    <div
      className={className}
      onContextMenu={handleContextMenu}
      style={{
        cursor: !disabled && hasVisibleItems ? 'context-menu' : undefined
      }}
    >
      {children}
      <Menu
        open={contextMenu !== null}
        onClose={handleClose}
        anchorReference="anchorPosition"
        className="contextMenu"
        anchorPosition={
          contextMenu !== null
            ? { top: contextMenu.mouseY, left: contextMenu.mouseX }
            : { top: 0, left: 0 }
        }
      >
        {items.map(
          ({ label, onclick, show, icon, tone = 'default' }, i) =>
            show && (
              <MenuItem
                key={i}
                className={
                  tone === 'danger' ? 'contextMenu__item--danger' : undefined
                }
                onClick={() => handleClick(onclick)}
              >
                <ListItemIcon>{icon}</ListItemIcon>
                {label}
              </MenuItem>
            )
        )}
      </Menu>
    </div>
  )
}

export default React.memo(ContextMenu)
