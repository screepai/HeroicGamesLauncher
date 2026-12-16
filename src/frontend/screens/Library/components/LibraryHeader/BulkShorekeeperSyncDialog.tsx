import { useContext, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CloudUpload, XCircle } from 'lucide-react'
import type { GameInfo } from 'common/types'
import { formatSize } from 'common/format'
import { Alert, Badge, Button, ToggleSwitch } from 'frontend/components/UI'
import {
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader
} from 'frontend/components/UI/Modal'
import ContextProvider from 'frontend/state/ContextProvider'
import { useDisplayUnits } from 'frontend/state/DisplayUnits'
import {
  runShorekeeperAction,
  useShorekeeperTransfers
} from 'frontend/state/ShorekeeperTransfers'
import { describeShorekeeperError } from 'frontend/helpers/shorekeeperErrors'
import './BulkShorekeeperSyncDialog.css'

type Props = {
  games: GameInfo[]
  onClose: () => void
  onComplete?: () => void
}

type ItemStatus =
  | { state: 'pending' }
  | { state: 'uploading' }
  | {
      state: 'done'
      uploadedFiles: number
      skippedFiles: number
      removedLocal: boolean
    }
  | { state: 'cancelled' }
  | { state: 'error'; error: string }

export function isShorekeeperPushableGame(game: GameInfo): boolean {
  return (
    game.runner === 'sideload' &&
    game.is_installed &&
    Boolean(game.install.install_path || game.folder_name) &&
    game.shorekeeper?.mode !== 'nas-direct' &&
    !game.install.is_dlc
  )
}

export default function BulkShorekeeperSyncDialog({
  games,
  onClose,
  onComplete
}: Props) {
  const { t } = useTranslation()
  const { refreshLibrary } = useContext(ContextProvider)
  const units = useDisplayUnits((state) => state.units)
  const progressByApp = useShorekeeperTransfers((state) => state.progress)

  const { eligibleGames, skippedCount } = useMemo(() => {
    const seen = new Set<string>()
    const eligible: GameInfo[] = []
    let skipped = 0
    for (const game of games) {
      const key = `${game.runner}:${game.app_name}`
      if (seen.has(key)) continue
      seen.add(key)
      if (isShorekeeperPushableGame(game)) {
        eligible.push(game)
      } else {
        skipped += 1
      }
    }
    return { eligibleGames: eligible, skippedCount: skipped }
  }, [games])

  const [removeLocal, setRemoveLocal] = useState(false)
  const [running, setRunning] = useState(false)
  const [finished, setFinished] = useState(false)
  const [activeAppName, setActiveAppName] = useState<string | null>(null)
  const [statuses, setStatuses] = useState<Record<string, ItemStatus>>({})
  const cancelRequestedRef = useRef(false)
  const activeAppRef = useRef<string | null>(null)

  const completedCount = useMemo(
    () =>
      eligibleGames.filter((g) => {
        const s = statuses[g.app_name]?.state
        return s === 'done' || s === 'error' || s === 'cancelled'
      }).length,
    [eligibleGames, statuses]
  )

  const succeededCount = useMemo(
    () =>
      eligibleGames.filter((g) => statuses[g.app_name]?.state === 'done')
        .length,
    [eligibleGames, statuses]
  )

  const handleStart = async () => {
    if (running || eligibleGames.length === 0) return
    cancelRequestedRef.current = false
    setRunning(true)
    setFinished(false)

    const initial: Record<string, ItemStatus> = {}
    for (const g of eligibleGames) {
      initial[g.app_name] = { state: 'pending' }
    }
    setStatuses(initial)

    try {
      for (const game of eligibleGames) {
        if (cancelRequestedRef.current) {
          setStatuses((prev) => ({
            ...prev,
            [game.app_name]: { state: 'cancelled' }
          }))
          continue
        }

        activeAppRef.current = game.app_name
        setActiveAppName(game.app_name)
        setStatuses((prev) => ({
          ...prev,
          [game.app_name]: { state: 'uploading' }
        }))

        try {
          const res = await runShorekeeperAction(game.app_name, () =>
            window.api.shorekeeper.pushLocalGame({
              appName: game.app_name,
              removeLocalAfterUpload: removeLocal
            })
          )
          if (res.status === 'done') {
            setStatuses((prev) => ({
              ...prev,
              [game.app_name]: {
                state: 'done',
                uploadedFiles: res.uploadedFiles ?? 0,
                skippedFiles: res.skippedFiles ?? 0,
                removedLocal: Boolean(res.removedLocal)
              }
            }))
          } else if (res.status === 'cancelled') {
            cancelRequestedRef.current = true
            setStatuses((prev) => ({
              ...prev,
              [game.app_name]: { state: 'cancelled' }
            }))
          } else {
            setStatuses((prev) => ({
              ...prev,
              [game.app_name]: {
                state: 'error',
                error: describeShorekeeperError(res.error, t)
              }
            }))
          }
        } catch (error) {
          setStatuses((prev) => ({
            ...prev,
            [game.app_name]: {
              state: 'error',
              error: describeShorekeeperError(error, t)
            }
          }))
        }
      }

      await refreshLibrary({ library: 'sideload', runInBackground: true })
      setFinished(true)
      if (!cancelRequestedRef.current) {
        onComplete?.()
      }
    } finally {
      activeAppRef.current = null
      setActiveAppName(null)
      setRunning(false)
    }
  }

  const handleCancelBatch = () => {
    cancelRequestedRef.current = true
    const current = activeAppRef.current
    if (current) {
      void window.api.shorekeeper.cancelTransfer(current)
    }
  }

  return (
    <Modal
      onClose={running ? () => undefined : onClose}
      showCloseButton={!running}
      size="md"
    >
      <ModalHeader>
        {t(
          'shorekeeper.bulk.title',
          'Sync selected visual novels to Shorekeeper'
        )}
      </ModalHeader>
      <ModalContent>
        <div className="bulkShorekeeperSync">
          <p className="bulkShorekeeperSync__summary">
            {t(
              'shorekeeper.bulk.summary',
              '{{count}} locally installed visual novel(s) will be uploaded incrementally to Shorekeeper. Files already matching on the NAS are skipped automatically.',
              { count: eligibleGames.length }
            )}
          </p>

          {skippedCount > 0 && (
            <Alert variant="info">
              {t(
                'shorekeeper.bulk.skippedNote',
                '{{count}} selected item(s) were skipped because they are not locally installed sideloaded titles or are already playing directly from NAS.',
                { count: skippedCount }
              )}
            </Alert>
          )}

          {eligibleGames.length > 0 && (
            <>
              <ToggleSwitch
                htmlId="bulkShorekeeperRemoveLocal"
                value={removeLocal}
                disabled={running}
                handleChange={() => setRemoveLocal((prev) => !prev)}
                title={t(
                  'shorekeeper.bulk.removeLocal',
                  'Remove local copies after each verified upload'
                )}
                description={t(
                  'shorekeeper.bulk.removeLocalDesc',
                  'Frees local disk space after each VN is verified on Shorekeeper. Switches to direct NAS play if your SMB/NFS mount is configured, otherwise keeps them as Remote.'
                )}
              />

              {removeLocal && (
                <Alert variant="warning">
                  {t(
                    'shorekeeper.bulk.removeLocalWarning',
                    'Local game folders will be deleted once uploaded and finalized on Shorekeeper. Make sure your NAS has enough free space.'
                  )}
                </Alert>
              )}

              {(running || finished) && (
                <div className="bulkShorekeeperSync__overall">
                  <span className="bulkShorekeeperSync__meta">
                    {running
                      ? t(
                          'shorekeeper.bulk.batchProgress',
                          'Syncing {{done}} / {{total}}…',
                          {
                            done: completedCount,
                            total: eligibleGames.length
                          }
                        )
                      : t(
                          'shorekeeper.bulk.batchDone',
                          'Finished: {{succeeded}} / {{total}} synced to Shorekeeper.',
                          {
                            succeeded: succeededCount,
                            total: eligibleGames.length
                          }
                        )}
                  </span>
                  <div
                    className="bulkShorekeeperSync__track"
                    role="progressbar"
                    aria-label={t(
                      'shorekeeper.bulk.progressLabel',
                      'Shorekeeper batch sync progress'
                    )}
                    aria-valuenow={Math.round(
                      (completedCount / eligibleGames.length) * 100
                    )}
                    aria-valuemin={0}
                    aria-valuemax={100}
                  >
                    <div
                      className="bulkShorekeeperSync__fill"
                      style={{
                        width: `${Math.round((completedCount / eligibleGames.length) * 100)}%`
                      }}
                    />
                  </div>
                </div>
              )}

              <ul className="bulkShorekeeperSync__list">
                {eligibleGames.map((game) => {
                  const st = statuses[game.app_name] ?? { state: 'pending' }
                  const prog =
                    activeAppName === game.app_name
                      ? progressByApp[game.app_name]
                      : undefined
                  const title = game.overrides?.title || game.title

                  return (
                    <li
                      key={game.app_name}
                      className="bulkShorekeeperSync__item"
                    >
                      <div className="bulkShorekeeperSync__itemRow">
                        <span className="bulkShorekeeperSync__itemTitle">
                          {title}
                        </span>
                        {st.state === 'pending' && (
                          <Badge variant="neutral">
                            {t('shorekeeper.bulk.statusPending', 'Pending')}
                          </Badge>
                        )}
                        {st.state === 'uploading' && (
                          <Badge variant="accent">
                            {prog
                              ? `${prog.percent}%`
                              : t(
                                  'shorekeeper.bulk.statusUploading',
                                  'Uploading…'
                                )}
                          </Badge>
                        )}
                        {st.state === 'done' && (
                          <Badge variant="success">
                            {st.uploadedFiles === 0
                              ? t(
                                  'shorekeeper.bulk.statusUpToDate',
                                  'Up to date'
                                )
                              : t(
                                  'shorekeeper.bulk.statusUploaded',
                                  '{{count}} files uploaded',
                                  { count: st.uploadedFiles }
                                )}
                          </Badge>
                        )}
                        {st.state === 'cancelled' && (
                          <Badge variant="warning">
                            {t('shorekeeper.bulk.statusCancelled', 'Cancelled')}
                          </Badge>
                        )}
                        {st.state === 'error' && (
                          <Badge variant="error">
                            {t('shorekeeper.bulk.statusError', 'Failed')}
                          </Badge>
                        )}
                      </div>
                      {st.state === 'uploading' && prog && (
                        <div className="bulkShorekeeperSync__itemMeta">
                          {formatSize(prog.downloadedBytes, units)} /{' '}
                          {formatSize(prog.totalBytes, units)}
                          {prog.currentFile ? ` • ${prog.currentFile}` : ''}
                        </div>
                      )}
                      {st.state === 'error' && (
                        <div className="bulkShorekeeperSync__itemError">
                          {st.error}
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            </>
          )}
        </div>
      </ModalContent>
      <ModalFooter>
        {running ? (
          <Button
            variant="dangerSubtle"
            icon={<XCircle size={15} />}
            onClick={handleCancelBatch}
          >
            {t('shorekeeper.bulk.cancelBatch', 'Cancel remaining')}
          </Button>
        ) : (
          <Button variant="secondary" onClick={onClose}>
            {t('button.close', 'Close')}
          </Button>
        )}
        {!finished && (
          <Button
            variant={removeLocal ? 'danger' : 'primary'}
            icon={<CloudUpload size={15} />}
            disabled={running || eligibleGames.length === 0}
            onClick={() => void handleStart()}
          >
            {running
              ? t('shorekeeper.upload.working', 'Working…')
              : t('shorekeeper.bulk.start', 'Sync {{count}} to Shorekeeper', {
                  count: eligibleGames.length
                })}
          </Button>
        )}
      </ModalFooter>
    </Modal>
  )
}
