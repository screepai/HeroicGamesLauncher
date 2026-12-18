import { DragEvent, useEffect, useRef } from 'react'
import { ChevronRight } from 'lucide-react'
import classNames from 'classnames'
import Icon from 'frontend/components/UI/Icon'
import type { Crumb } from './utils'

export interface DropHandlers {
  onDragEnter: (event: DragEvent<HTMLElement>) => void
  onDragOver: (event: DragEvent<HTMLElement>) => void
  onDragLeave: (event: DragEvent<HTMLElement>) => void
  onDrop: (event: DragEvent<HTMLElement>) => void
}

interface BreadcrumbsProps {
  label: string
  crumbs: Crumb[]
  dropTarget: string | null
  getDropProps: (relPath: string) => DropHandlers
  onNavigate: (relPath: string) => void
}

export default function Breadcrumbs({
  label,
  crumbs,
  dropTarget,
  getDropProps,
  onNavigate
}: BreadcrumbsProps) {
  const ref = useRef<HTMLElement>(null)

  // Long paths scroll sideways inside the bar; keep the current folder visible
  useEffect(() => {
    const node = ref.current
    if (node) node.scrollLeft = node.scrollWidth
  }, [crumbs.length])

  return (
    <nav ref={ref} className="gameFiles__crumbs" aria-label={label}>
      <ol className="gameFiles__crumbList">
        {crumbs.map((crumb, index) => {
          const current = index === crumbs.length - 1
          return (
            <li key={crumb.relPath || '/'} className="gameFiles__crumbItem">
              {index > 0 && (
                <Icon
                  glyph={ChevronRight}
                  size="sm"
                  className="gameFiles__crumbSep"
                />
              )}
              <button
                type="button"
                className={classNames('gameFiles__crumb', {
                  'gameFiles__crumb--current': current,
                  'gameFiles__crumb--drop': dropTarget === crumb.relPath
                })}
                aria-current={current ? 'page' : undefined}
                onClick={() => onNavigate(crumb.relPath)}
                {...getDropProps(crumb.relPath)}
              >
                {crumb.label}
              </button>
            </li>
          )
        })}
      </ol>
    </nav>
  )
}
