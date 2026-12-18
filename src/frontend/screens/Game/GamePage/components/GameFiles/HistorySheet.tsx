import { forwardRef } from 'react'
import { useTranslation } from 'react-i18next'
import { Undo2, X } from 'lucide-react'
import Badge from 'frontend/components/UI/Badge'
import Button from 'frontend/components/UI/Button'
import Icon from 'frontend/components/UI/Icon'
import Skeleton from 'frontend/components/UI/Skeleton'
import type { GameFileOp } from 'common/types/gameFiles'
import { formatDate, formatRelativeTime, parseUndoError } from './utils'

interface HistorySheetProps {
  ops: GameFileOp[]
  loading: boolean
  loadError: string | null
  locale: string
  undoingId: string | null
  undoErrors: Record<string, string>
  readOnly: boolean
  onUndo: (opId: string) => void
  onClose: () => void
}

const HistorySheet = forwardRef<HTMLElement, HistorySheetProps>(
  function HistorySheet(
    {
      ops,
      loading,
      loadError,
      locale,
      undoingId,
      undoErrors,
      readOnly,
      onUndo,
      onClose
    },
    ref
  ) {
    const { t } = useTranslation('gamepage')

    return (
      <aside
        ref={ref}
        className="gameFiles__sheet"
        aria-labelledby="gameFilesHistoryTitle"
        tabIndex={-1}
      >
        <header className="gameFiles__sheetHeader">
          <h3 id="gameFilesHistoryTitle" className="gameFiles__sheetTitle">
            {t('gameFiles.history.title', 'History')}
          </h3>
          <Button
            variant="ghost"
            size="sm"
            aria-label={t('gameFiles.history.close', 'Close history')}
            icon={<Icon glyph={X} size="md" />}
            onClick={onClose}
          />
        </header>
        <p className="gameFiles__sheetNote">
          {t(
            'gameFiles.history.note',
            'Replaced files are kept, so every change here can be undone.'
          )}
        </p>

        {loading && ops.length === 0 && (
          <div className="gameFiles__sheetSkeleton" aria-hidden="true">
            <Skeleton height="54px" />
            <Skeleton height="54px" />
            <Skeleton height="54px" />
          </div>
        )}

        {loadError && (
          <p className="gameFiles__sheetEmpty" role="alert">
            {loadError}
          </p>
        )}

        {!loading && !loadError && ops.length === 0 && (
          <p className="gameFiles__sheetEmpty">
            {t('gameFiles.history.empty', 'Nothing has been changed yet.')}
          </p>
        )}

        {ops.length > 0 && (
          <ol className="gameFiles__ops">
            {ops.map((op) => {
              const failure = undoErrors[op.id]
                ? parseUndoError(undoErrors[op.id])
                : null
              const undoing = undoingId === op.id
              return (
                <li key={op.id} className="gameFiles__op">
                  <div className="gameFiles__opMain">
                    <div className="gameFiles__opText">
                      <span
                        className={
                          op.undone
                            ? 'gameFiles__opSummary gameFiles__opSummary--undone'
                            : 'gameFiles__opSummary'
                        }
                      >
                        {op.summary}
                      </span>
                      <time
                        className="gameFiles__opTime"
                        dateTime={op.at}
                        title={formatDate(op.at, locale)}
                      >
                        {formatRelativeTime(op.at, Date.now(), locale)}
                      </time>
                    </div>
                    {op.undone ? (
                      <Badge variant="neutral">
                        {t('gameFiles.history.undone', 'Undone')}
                      </Badge>
                    ) : (
                      <Button
                        variant="secondary"
                        size="sm"
                        icon={<Icon glyph={Undo2} size="sm" />}
                        disabled={!op.undoable || readOnly || undoing}
                        title={
                          readOnly
                            ? t(
                                'gameFiles.runningNotice',
                                'Close the game to change its files'
                              )
                            : undefined
                        }
                        onClick={() => onUndo(op.id)}
                      >
                        {undoing
                          ? t('gameFiles.history.undoing', 'Undoing…')
                          : t('gameFiles.undo', 'Undo')}
                      </Button>
                    )}
                  </div>
                  {failure && (
                    <div className="gameFiles__opError" role="alert">
                      <p>
                        {failure.paths.length > 0
                          ? t(
                              'gameFiles.history.undoChanged',
                              'Can’t undo this: these files changed since it was made.'
                            )
                          : failure.message}
                      </p>
                      {failure.paths.length > 0 && (
                        <ul>
                          {failure.paths.map((path) => (
                            <li key={path}>{path}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
        )}
      </aside>
    )
  }
)

export default HistorySheet
