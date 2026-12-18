import {
  KeyboardEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState
} from 'react'
import { createPortal } from 'react-dom'
import type { LucideIcon } from 'lucide-react'
import MenuItem from 'frontend/components/UI/MenuItem'

export interface RowMenuItem {
  id: string
  label: string
  glyph: LucideIcon
  disabled?: boolean
  title?: string
  onSelect: () => void
}

interface RowMenuProps {
  x: number
  y: number
  label: string
  items: RowMenuItem[]
  onClose: () => void
}

const MARGIN = 8

export default function RowMenu({ x, y, label, items, onClose }: RowMenuProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: x, top: y })

  // Keep the menu inside the window once we know its size
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const { width, height } = node.getBoundingClientRect()
    setPosition({
      left: Math.max(MARGIN, Math.min(x, window.innerWidth - width - MARGIN)),
      top: Math.max(MARGIN, Math.min(y, window.innerHeight - height - MARGIN))
    })
  }, [x, y, items.length])

  useEffect(() => {
    const first = ref.current?.querySelector<HTMLButtonElement>(
      'button:not(:disabled)'
    )
    first?.focus()
  }, [])

  useEffect(() => {
    const onPointerDown = (event: MouseEvent) => {
      if (!ref.current?.contains(event.target as Node)) onClose()
    }
    const close = () => onClose()
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    document.addEventListener('scroll', close, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
      document.removeEventListener('scroll', close, true)
    }
  }, [onClose])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // The menu is portalled, but React still bubbles its events up to the list
    event.stopPropagation()
    const buttons = Array.from(
      ref.current?.querySelectorAll<HTMLButtonElement>(
        'button:not(:disabled)'
      ) ?? []
    )
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
    let next = -1
    if (event.key === 'ArrowDown') next = (current + 1) % buttons.length
    else if (event.key === 'ArrowUp')
      next = (current - 1 + buttons.length) % buttons.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = buttons.length - 1
    else if (event.key === 'Escape' || event.key === 'Tab') {
      event.preventDefault()
      event.stopPropagation()
      onClose()
      return
    }
    if (next >= 0) {
      event.preventDefault()
      buttons[next]?.focus()
    }
  }

  return createPortal(
    <div
      ref={ref}
      className="gameFilesMenu"
      role="menu"
      aria-label={label}
      style={{ left: position.left, top: position.top }}
      onKeyDown={onKeyDown}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      {items.map((item) => (
        <MenuItem
          key={item.id}
          glyph={item.glyph}
          disabled={item.disabled}
          title={item.title}
          onClick={() => {
            onClose()
            item.onSelect()
          }}
        >
          {item.label}
        </MenuItem>
      ))}
    </div>,
    document.body
  )
}
