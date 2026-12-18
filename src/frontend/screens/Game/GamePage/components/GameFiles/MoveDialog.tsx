import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowUp, ChevronRight, Folder } from 'lucide-react'
import type { Runner } from 'common/types'
import type { GameFileEntry, GameFilesSource } from 'common/types/gameFiles'
import Button from 'frontend/components/UI/Button'
import Icon from 'frontend/components/UI/Icon'
import Skeleton from 'frontend/components/UI/Skeleton'
import {
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader
} from 'frontend/components/UI/Modal'
import { baseName, isSameOrInside, parentRel } from './utils'

interface MoveDialogProps {
  appName: string
  runner: Runner
  source: GameFilesSource
  rootLabel: string
  startDir: string
  /** relPaths being moved, they and their children can't be targets. */
  moving: string[]
  onConfirm: (destDir: string) => void
  onClose: () => void
}

export default function MoveDialog({
  appName,
  runner,
  source,
  rootLabel,
  startDir,
  moving,
  onConfirm,
  onClose
}: MoveDialogProps) {
  const { t } = useTranslation('gamepage')
  const [dir, setDir] = useState(startDir)
  const [folders, setFolders] = useState<GameFileEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setError(null)
    void (async () => {
      try {
        const result = await window.api.gameFiles.list(
          appName,
          runner,
          dir,
          source
        )
        if (cancelled) return
        if (result.ok) {
          setFolders(result.entries.filter((entry) => entry.isDir))
        } else {
          setError(result.error)
          setFolders([])
        }
      } catch (caught) {
        if (cancelled) return
        setError(caught instanceof Error ? caught.message : String(caught))
        setFolders([])
      }
    })()
    return () => {
      cancelled = true
    }
  }, [appName, runner, source, dir])

  const visible = useMemo(
    () =>
      (folders ?? []).filter(
        (folder) => !moving.some((rel) => isSameOrInside(rel, folder.relPath))
      ),
    [folders, moving]
  )

  const insideMoved = moving.some((rel) => isSameOrInside(rel, dir))
  const alreadyThere = moving.every((rel) => parentRel(rel) === dir)
  const canMove = !insideMoved && !alreadyThere

  const title =
    moving.length === 1
      ? t('gameFiles.move.titleOne', 'Move “{{name}}” to…', {
          name: baseName(moving[0])
        })
      : t('gameFiles.move.titleMany', 'Move {{count}} items to…', {
          count: moving.length
        })

  return (
    <Modal onClose={onClose} size="sm" showCloseButton>
      <ModalHeader>{title}</ModalHeader>
      <ModalContent className="gameFilesMove">
        <div className="gameFilesMove__where">
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('gameFiles.move.up', 'Up one folder')}
            disabled={dir === ''}
            icon={<Icon glyph={ArrowUp} size="md" />}
            onClick={() => setDir(parentRel(dir))}
          />
          <span className="gameFilesMove__path" title={dir || rootLabel}>
            {dir || rootLabel}
          </span>
        </div>

        {error && (
          <p className="gameFilesMove__error" role="alert">
            {error}
          </p>
        )}

        {folders === null ? (
          <div className="gameFilesMove__skeleton" aria-hidden="true">
            <Skeleton height="40px" />
            <Skeleton height="40px" />
            <Skeleton height="40px" />
          </div>
        ) : (
          <ul
            className="gameFilesMove__list"
            aria-label={t('gameFiles.move.folders', 'Folders')}
          >
            {visible.length === 0 && !error && (
              <li className="gameFilesMove__empty">
                {t('gameFiles.move.noFolders', 'No folders in here.')}
              </li>
            )}
            {visible.map((folder) => (
              <li key={folder.relPath}>
                <button
                  type="button"
                  className="gameFilesMove__folder"
                  onClick={() => setDir(folder.relPath)}
                >
                  <Icon glyph={Folder} size="md" />
                  <span className="gameFilesMove__folderName">
                    {folder.name}
                  </span>
                  <Icon glyph={ChevronRight} size="sm" />
                </button>
              </li>
            ))}
          </ul>
        )}

        {!canMove && !insideMoved && (
          <p className="gameFilesMove__hint">
            {t(
              'gameFiles.move.alreadyHere',
              'It’s already in this folder. Pick another one.'
            )}
          </p>
        )}
      </ModalContent>
      <ModalFooter>
        <Button variant="ghost" onClick={onClose}>
          {t('gameFiles.cancel', 'Cancel')}
        </Button>
        <Button disabled={!canMove} onClick={() => onConfirm(dir)}>
          {t('gameFiles.move.here', 'Move here')}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
