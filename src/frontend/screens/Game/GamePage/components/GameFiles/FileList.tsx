import { DragEvent, KeyboardEvent, MouseEvent, useEffect, useRef } from 'react'
import { useTranslation } from 'react-i18next'
import {
  Ellipsis,
  File,
  FileArchive,
  FileImage,
  FileText,
  Folder
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import classNames from 'classnames'
import type { GameFileEntry } from 'common/types/gameFiles'
import Button from 'frontend/components/UI/Button'
import Icon from 'frontend/components/UI/Icon'
import NameInput from './NameInput'
import type { DropHandlers } from './Breadcrumbs'
import {
  formatBytes,
  formatDate,
  formatRelativeTime,
  validateName,
  type NameProblem,
  type SelectionMods
} from './utils'

const ARCHIVE = /\.(zip|7z|rar|tar|gz|xz|bz2)$/i
const IMAGE = /\.(png|jpe?g|webp|gif|bmp|avif)$/i
const TEXT = /\.(txt|md|json|ini|cfg|log|xml|yaml|yml|csv)$/i

function iconFor(entry: GameFileEntry): LucideIcon {
  if (entry.isDir) return Folder
  if (ARCHIVE.test(entry.name)) return FileArchive
  if (IMAGE.test(entry.name)) return FileImage
  if (TEXT.test(entry.name)) return FileText
  return File
}

interface FileListProps {
  entries: GameFileEntry[]
  locale: string
  selected: string[]
  activeRel: string | null
  busy: boolean
  readOnly: boolean
  renamingRel: string | null
  creating: boolean
  dropTarget: string | null
  describeProblem: (problem: NameProblem) => string
  onRowClick: (rel: string, mods: SelectionMods) => void
  onKeyboardSelect: (rel: string, mods: SelectionMods) => void
  onOpenFolder: (entry: GameFileEntry) => void
  onGoUp: () => void
  onStartRename: (rel: string) => void
  onRenameSubmit: (rel: string, name: string) => Promise<string | null>
  onRenameCancel: () => void
  onCreateSubmit: (name: string) => Promise<string | null>
  onCreateCancel: () => void
  onMenu: (rel: string, anchor: { x: number; y: number }) => void
  onSelectAll: () => void
  onClearSelection: () => void
  getDragProps: (entry: GameFileEntry) => {
    draggable: boolean
    onDragStart: (event: DragEvent<HTMLElement>) => void
    onDragEnd: (event: DragEvent<HTMLElement>) => void
  }
  getDropProps: (relPath: string) => DropHandlers
}

export default function FileList({
  entries,
  locale,
  selected,
  activeRel,
  busy,
  readOnly,
  renamingRel,
  creating,
  dropTarget,
  describeProblem,
  onRowClick,
  onKeyboardSelect,
  onOpenFolder,
  onGoUp,
  onStartRename,
  onRenameSubmit,
  onRenameCancel,
  onCreateSubmit,
  onCreateCancel,
  onMenu,
  onSelectAll,
  onClearSelection,
  getDragProps,
  getDropProps
}: FileListProps) {
  const { t } = useTranslation('gamepage')
  const rows = useRef(new Map<string, HTMLDivElement>())
  const now = Date.now()
  const names = entries.map((entry) => entry.name)

  // Roving tabindex: the active row, or the first one, is the tab stop
  const tabStop =
    activeRel && entries.some((entry) => entry.relPath === activeRel)
      ? activeRel
      : (entries[0]?.relPath ?? null)

  // Give focus back to the row once an inline edit closes
  const wasEditing = useRef(false)
  const editing = renamingRel !== null || creating
  useEffect(() => {
    if (wasEditing.current && !editing && tabStop) {
      rows.current.get(tabStop)?.focus()
    }
    wasEditing.current = editing
  }, [editing, tabStop])

  const focusRow = (rel: string) => rows.current.get(rel)?.focus()

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Inline inputs and the row buttons keep their own keys
    if (
      event.target instanceof HTMLElement &&
      event.target.closest('input, button')
    ) {
      return
    }
    const mods = { ctrl: event.ctrlKey || event.metaKey, shift: event.shiftKey }
    // The row the key was pressed on, which is the focused one
    const focusedRel =
      event.target instanceof HTMLElement
        ? event.target.closest<HTMLElement>('[data-rel]')?.dataset.rel
        : undefined
    const index = entries.findIndex(
      (entry) => entry.relPath === (focusedRel ?? tabStop)
    )
    const move = (next: number) => {
      const target = entries[Math.max(0, Math.min(entries.length - 1, next))]
      if (!target) return
      event.preventDefault()
      // Ctrl+arrows only moves focus, like a native list
      onKeyboardSelect(target.relPath, {
        ctrl: false,
        shift: mods.shift
      })
      focusRow(target.relPath)
    }

    switch (event.key) {
      case 'ArrowDown':
        move(index + 1)
        break
      case 'ArrowUp':
        move(index - 1)
        break
      case 'Home':
        move(0)
        break
      case 'End':
        move(entries.length - 1)
        break
      case 'PageDown':
        move(index + 8)
        break
      case 'PageUp':
        move(index - 8)
        break
      case 'Enter': {
        const entry = entries[index]
        if (entry?.isDir) {
          event.preventDefault()
          onOpenFolder(entry)
        }
        break
      }
      case 'Backspace':
        event.preventDefault()
        onGoUp()
        break
      case ' ':
        if (entries[index]) {
          event.preventDefault()
          onKeyboardSelect(entries[index].relPath, { ctrl: true, shift: false })
        }
        break
      case 'F2':
        if (entries[index] && !readOnly) {
          event.preventDefault()
          onStartRename(entries[index].relPath)
        }
        break
      case 'ContextMenu':
      case 'F10':
        if (event.key === 'F10' && !event.shiftKey) break
        if (entries[index]) {
          event.preventDefault()
          const rect = rows.current
            .get(entries[index].relPath)
            ?.getBoundingClientRect()
          onMenu(entries[index].relPath, {
            x: (rect?.left ?? 0) + 48,
            y: (rect?.top ?? 0) + (rect?.height ?? 0)
          })
        }
        break
      case 'a':
      case 'A':
        if (mods.ctrl) {
          event.preventDefault()
          onSelectAll()
        }
        break
      case 'Escape':
        onClearSelection()
        break
      default:
    }
  }

  const stop = (event: MouseEvent) => event.stopPropagation()

  return (
    <div
      className="gameFiles__list"
      role="grid"
      aria-label={t('gameFiles.list.label', 'Files')}
      aria-multiselectable="true"
      aria-busy={busy}
      onKeyDown={onKeyDown}
    >
      <div role="row" className="gameFiles__row gameFiles__row--head">
        <div
          role="columnheader"
          className="gameFiles__cell gameFiles__cell--name"
        >
          {t('gameFiles.col.name', 'Name')}
        </div>
        <div
          role="columnheader"
          className="gameFiles__cell gameFiles__cell--size"
        >
          {t('gameFiles.col.size', 'Size')}
        </div>
        <div
          role="columnheader"
          className="gameFiles__cell gameFiles__cell--modified"
        >
          {t('gameFiles.col.modified', 'Modified')}
        </div>
        <div
          role="columnheader"
          className="gameFiles__cell gameFiles__cell--menu"
        >
          <span className="gameFiles__srOnly">
            {t('gameFiles.col.actions', 'Actions')}
          </span>
        </div>
      </div>

      {creating && (
        <div role="row" className="gameFiles__row gameFiles__row--new">
          <div
            role="gridcell"
            className="gameFiles__cell gameFiles__cell--name"
          >
            <Icon glyph={Folder} size="lg" className="gameFiles__fileIcon" />
            <NameInput
              initial=""
              isDir
              label={t('gameFiles.newFolderInput.label', 'New folder name')}
              placeholder={t(
                'gameFiles.newFolderInput.placeholder',
                'Folder name'
              )}
              validate={(name) => {
                const problem = validateName(name, names)
                return problem ? describeProblem(problem) : null
              }}
              onSubmit={onCreateSubmit}
              onCancel={onCreateCancel}
            />
          </div>
        </div>
      )}

      {entries.map((entry) => {
        const isSelected = selected.includes(entry.relPath)
        const isRenaming = renamingRel === entry.relPath
        const meta = [
          entry.isDir ? null : formatBytes(entry.size, locale),
          formatRelativeTime(entry.mtimeMs, now, locale)
        ]
          .filter(Boolean)
          .join(' · ')
        const dropProps = entry.isDir ? getDropProps(entry.relPath) : undefined

        return (
          <div
            key={entry.relPath}
            ref={(node) => {
              if (node) rows.current.set(entry.relPath, node)
              else rows.current.delete(entry.relPath)
            }}
            role="row"
            aria-selected={isSelected}
            tabIndex={tabStop === entry.relPath ? 0 : -1}
            data-rel={entry.relPath}
            className={classNames('gameFiles__row', {
              'gameFiles__row--selected': isSelected,
              'gameFiles__row--folder': entry.isDir,
              'gameFiles__row--drop': dropTarget === entry.relPath
            })}
            onClick={(event) =>
              onRowClick(entry.relPath, {
                ctrl: event.ctrlKey || event.metaKey,
                shift: event.shiftKey
              })
            }
            onDoubleClick={() => {
              if (entry.isDir && !isRenaming) onOpenFolder(entry)
            }}
            onContextMenu={(event) => {
              event.preventDefault()
              onMenu(entry.relPath, { x: event.clientX, y: event.clientY })
            }}
            {...(isRenaming ? {} : getDragProps(entry))}
            {...dropProps}
          >
            <div
              role="gridcell"
              className="gameFiles__cell gameFiles__cell--name"
            >
              <Icon
                glyph={iconFor(entry)}
                size="lg"
                className={classNames('gameFiles__fileIcon', {
                  'gameFiles__fileIcon--folder': entry.isDir
                })}
              />
              {isRenaming ? (
                <NameInput
                  initial={entry.name}
                  isDir={entry.isDir}
                  label={t('gameFiles.rename.label', 'New name for {{name}}', {
                    name: entry.name
                  })}
                  validate={(name) => {
                    const problem = validateName(name, names, entry.name)
                    return problem ? describeProblem(problem) : null
                  }}
                  onSubmit={(name) => onRenameSubmit(entry.relPath, name)}
                  onCancel={onRenameCancel}
                />
              ) : (
                <span className="gameFiles__nameBox">
                  <span className="gameFiles__name" title={entry.name}>
                    {entry.name}
                  </span>
                  <span className="gameFiles__sub">{meta}</span>
                </span>
              )}
              {entry.isDir && dropTarget === entry.relPath && (
                <span className="gameFiles__dropTag" aria-hidden="true">
                  {t('gameFiles.move.into', 'Move into “{{name}}”', {
                    name: entry.name
                  })}
                </span>
              )}
            </div>
            <div
              role="gridcell"
              className="gameFiles__cell gameFiles__cell--size"
            >
              {entry.isDir ? '' : formatBytes(entry.size, locale)}
            </div>
            <div
              role="gridcell"
              className="gameFiles__cell gameFiles__cell--modified"
              title={formatDate(entry.mtimeMs, locale)}
            >
              {formatRelativeTime(entry.mtimeMs, now, locale)}
            </div>
            <div
              role="gridcell"
              className="gameFiles__cell gameFiles__cell--menu"
            >
              <Button
                variant="ghost"
                size="sm"
                className="gameFiles__rowButton"
                tabIndex={tabStop === entry.relPath ? 0 : -1}
                aria-haspopup="menu"
                aria-label={t('gameFiles.row.menu', 'Actions for {{name}}', {
                  name: entry.name
                })}
                icon={<Icon glyph={Ellipsis} size="md" />}
                onClick={(event) => {
                  stop(event)
                  const rect = event.currentTarget.getBoundingClientRect()
                  onMenu(entry.relPath, { x: rect.right - 200, y: rect.bottom })
                }}
                onDoubleClick={stop}
              />
            </div>
          </div>
        )
      })}
    </div>
  )
}
