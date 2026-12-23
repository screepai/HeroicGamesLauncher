import { useContext, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArchiveRestore,
  CloudDownload,
  CloudUpload,
  HardDrive,
  Lock,
  RefreshCw,
  Server,
  Trash2,
  X
} from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import type { GameInfo } from 'common/types'
import type { ShorekeeperRemoteSaveMeta } from 'common/types/shorekeeper'
import { formatSize } from 'common/format'
import {
  Alert,
  Badge,
  Button,
  PathSelectionBox,
  TextInputField,
  ToggleSwitch
} from 'frontend/components/UI'
import useAppSetting from 'frontend/hooks/useAppSetting'
import useSetting from 'frontend/hooks/useSetting'
import ContextProvider from 'frontend/state/ContextProvider'
import { useDisplayUnits } from 'frontend/state/DisplayUnits'
import {
  getShorekeeperActionKind,
  isShorekeeperTransferActive,
  runShorekeeperAction,
  useShorekeeperTransfers
} from 'frontend/state/ShorekeeperTransfers'
import { describeShorekeeperError } from 'frontend/helpers/shorekeeperErrors'
import {
  getRuntimeBusyReason,
  useGameRuntime
} from 'frontend/screens/Game/useGameRuntime'
import ShorekeeperStatusLines from './ShorekeeperStatusLines'
import './ShorekeeperPanel.css'

interface Props {
  gameInfo: GameInfo
}

export default function ShorekeeperPanel({ gameInfo }: Props) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { refreshLibrary } = useContext(ContextProvider)
  const shorekeeperEnabled = useAppSetting('shorekeeperEnabled', false)
  const units = useDisplayUnits((state) => state.units)
  const [savePath, setSavePath] = useSetting('shorekeeperSavePath', '')
  const [showServerExtract, setShowServerExtract] = useState(false)
  const [extractPassword, setExtractPassword] = useState('')
  const [deleteArchiveAfterExtract, setDeleteArchiveAfterExtract] =
    useState(true)
  const [showPushBox, setShowPushBox] = useState(false)
  const [removeLocalAfterPush, setRemoveLocalAfterPush] = useState(false)
  const [cancelPending, setCancelPending] = useState(false)
  const [statusRefresh, setStatusRefresh] = useState(0)

  const appName = gameInfo.app_name
  const progress = useShorekeeperTransfers((state) => state.progress[appName])
  const transferBusy = useShorekeeperTransfers((state) =>
    isShorekeeperTransferActive(state, appName)
  )
  const actionKind = useShorekeeperTransfers((state) =>
    getShorekeeperActionKind(state, appName)
  )
  const runtime = useGameRuntime(appName)
  // Any tracked step (transfer, offload...) blocks every action; a running
  // game only blocks what touches its files or saves.
  const busy = transferBusy || runtime.operation !== null
  const filesLocked = busy || runtime.running
  const busyReason =
    runtime.running || runtime.operation !== null || actionKind === 'offload'
      ? getRuntimeBusyReason(t, runtime, actionKind)
      : null
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [statusIsError, setStatusIsError] = useState(false)
  const [conflict, setConflict] = useState<ShorekeeperRemoteSaveMeta | null>(
    null
  )

  useEffect(
    () =>
      window.api.shorekeeper.onSaveStatusChanged((_event, changedApp) => {
        if (changedApp === appName) setStatusRefresh((count) => count + 1)
      }),
    [appName]
  )

  const sk = gameInfo.shorekeeper
  if (!sk && !(shorekeeperEnabled && gameInfo.isVisualNovel)) {
    return null
  }

  const showStatus = (message: string, isError = false) => {
    setStatusMessage(message)
    setStatusIsError(isError)
  }

  const showFailure = (error: unknown) =>
    showStatus(describeShorekeeperError(error, t), true)

  const refreshSideloadLibrary = () =>
    refreshLibrary({ library: 'sideload', runInBackground: true })

  const cancelLabel = t('shorekeeper.transfer.cancel', 'Cancel transfer')
  const cancelledMessage = t(
    'shorekeeper.transfer.cancelled',
    'Transfer cancelled. Nothing was changed on this PC.'
  )

  const handleCancelTransfer = async () => {
    setCancelPending(true)
    try {
      await window.api.shorekeeper.cancelTransfer(appName)
    } catch (error) {
      showFailure(error)
    } finally {
      setCancelPending(false)
    }
  }

  const handleInstallLocal = async () => {
    showStatus('')
    try {
      const res = await runShorekeeperAction(appName, () =>
        window.api.shorekeeper.installLocal(appName)
      )
      if (res.status === 'done') {
        showStatus(
          t(
            'shorekeeper.panel.cachedSuccess',
            'Downloaded and cached locally at {{path}}.',
            { path: res.installPath }
          )
        )
        await refreshSideloadLibrary()
      } else if (res.status === 'cancelled') {
        showStatus(cancelledMessage)
      } else {
        showStatus(describeShorekeeperError(res.error, t), true)
      }
    } catch (error) {
      showFailure(error)
    }
  }

  const handleUseNas = async () => {
    showStatus('')
    try {
      const res = await runShorekeeperAction(appName, async () =>
        window.api.shorekeeper.useNasDirect(appName)
      )
      if (res.status === 'done') {
        showStatus(
          t(
            'shorekeeper.panel.nasLinked',
            'Configured for direct play from NAS ({{path}}).',
            { path: res.installPath }
          )
        )
        await refreshSideloadLibrary()
      } else {
        showStatus(describeShorekeeperError(res.error, t), true)
      }
    } catch (error) {
      showFailure(error)
    }
  }

  const handleRemoveLocalCache = async () => {
    showStatus('')
    try {
      const res = await runShorekeeperAction(appName, () =>
        window.api.shorekeeper.removeLocalCache(appName)
      )
      if (res.status === 'done') {
        showStatus(
          res.mode === 'nas-direct'
            ? t(
                'shorekeeper.panel.localCacheRemovedNas',
                'Removed local copy to free disk space. Switched to direct NAS play.'
              )
            : t(
                'shorekeeper.panel.localCacheRemovedRemote',
                'Removed local copy to free disk space. The VN remains available on Shorekeeper.'
              )
        )
        await refreshSideloadLibrary()
      } else {
        showStatus(describeShorekeeperError(res.error, t), true)
      }
    } catch (error) {
      showFailure(error)
    }
  }

  const handleExtractOnServer = async () => {
    showStatus('')
    try {
      const res = await runShorekeeperAction(appName, () =>
        window.api.shorekeeper.extractOnServer({
          appName,
          password: extractPassword || undefined,
          deleteArchive: deleteArchiveAfterExtract
        })
      )
      if (res.status === 'done' && res.game) {
        setShowServerExtract(false)
        setExtractPassword('')
        await refreshSideloadLibrary()
        showStatus(
          t(
            'shorekeeper.panel.extractedOnServer',
            'Extracted "{{title}}" on Shorekeeper! All Heroic clients can now play it from NAS or cache it.',
            { title: res.game.title }
          )
        )
        const nextGame = await window.api.getGameInfo(res.game.id, 'sideload')
        if (nextGame) {
          void navigate(`/gamepage/sideload/${nextGame.app_name}`, {
            replace: true,
            state: { gameInfo: nextGame }
          })
        }
      } else {
        showStatus(describeShorekeeperError(res.error, t), true)
      }
    } catch (error) {
      showFailure(error)
    }
  }

  const handlePushLocalToServer = async () => {
    showStatus('')
    try {
      const res = await runShorekeeperAction(appName, () =>
        window.api.shorekeeper.pushLocalGame({
          appName,
          removeLocalAfterUpload: removeLocalAfterPush
        })
      )
      if (res.status === 'done') {
        setShowPushBox(false)
        await refreshSideloadLibrary()
        showStatus(
          res.removedLocal
            ? res.mode === 'nas-direct'
              ? t(
                  'shorekeeper.panel.pushedNasDirect',
                  'Synced to Shorekeeper, removed local copy, and switched to direct NAS play.'
                )
              : t(
                  'shorekeeper.panel.pushedRemovedLocal',
                  'Synced to Shorekeeper and removed local copy to free disk space.'
                )
            : t(
                'shorekeeper.panel.pushedKeptLocal',
                'Synced to Shorekeeper ({{uploaded}} uploaded, {{skipped}} already up to date). Local copy kept.',
                {
                  uploaded: res.uploadedFiles ?? 0,
                  skipped: res.skippedFiles ?? 0
                }
              )
        )
      } else if (res.status === 'cancelled') {
        showStatus(cancelledMessage)
      } else {
        showStatus(describeShorekeeperError(res.error, t), true)
      }
    } catch (error) {
      showFailure(error)
    }
  }

  const handleDetectSaveFolder = async () => {
    showStatus('')
    try {
      const detected = await runShorekeeperAction(appName, async () =>
        window.api.shorekeeper.detectSaveFolder(appName)
      )
      if (detected) {
        setSavePath(detected)
        showStatus(
          t(
            'shorekeeper.panel.saveDetected',
            'Detected save folder: {{path}}',
            { path: detected }
          )
        )
      } else {
        showStatus(
          t(
            'shorekeeper.panel.saveNotDetected',
            'Could not auto-detect a save folder; choose one manually.'
          )
        )
      }
    } catch (error) {
      showFailure(error)
    } finally {
      setStatusRefresh((count) => count + 1)
    }
  }

  const handleSyncSaves = async (
    resolution: 'auto' | 'upload' | 'download' = 'auto'
  ) => {
    setConflict(null)
    showStatus('')
    try {
      const res = await runShorekeeperAction(appName, async () =>
        window.api.shorekeeper.syncSaves({
          appName,
          saveFolderOverride: savePath || undefined,
          resolution
        })
      )
      if (res.status === 'conflict') {
        setConflict(res.remoteMeta)
      } else if (res.status === 'error') {
        showStatus(describeShorekeeperError(res.error, t), true)
      } else if (res.status === 'downloaded') {
        showStatus(
          res.backupPath
            ? t(
                'shorekeeper.panel.savesDownloadedBackup',
                'Downloaded saves from Shorekeeper (previous local saves backed up).'
              )
            : t(
                'shorekeeper.panel.savesDownloaded',
                'Downloaded saves from Shorekeeper.'
              )
        )
      } else if (res.status === 'uploaded') {
        showStatus(
          t('shorekeeper.panel.savesUploaded', 'Uploaded saves to Shorekeeper.')
        )
      } else if (res.status === 'no-save-folder') {
        showStatus(
          res.message ||
            t('shorekeeper.panel.saveNotDetected', 'No save folder configured.')
        )
      } else {
        showStatus(
          t('shorekeeper.panel.savesUpToDate', 'Saves are already up to date.')
        )
      }
    } catch (error) {
      showFailure(error)
    } finally {
      setStatusRefresh((count) => count + 1)
    }
  }

  return (
    <section className="shorekeeperPanel">
      <div className="shorekeeperPanel__header">
        <h3 className="shorekeeperPanel__title">
          {t('shorekeeper.panel.title', 'Shorekeeper NAS & Save Sync')}
        </h3>
        {sk && (
          <Badge variant={sk.mode === 'remote' ? 'neutral' : 'accent'}>
            {sk.mode === 'cached'
              ? t('shorekeeper.mode.cached', 'Cached locally')
              : sk.mode === 'nas-direct'
                ? t('shorekeeper.mode.nasDirect', 'Direct play (NAS)')
                : t('shorekeeper.mode.remote', 'Remote on Shorekeeper')}
            {sk.sizeBytes ? ` • ${formatSize(sk.sizeBytes, units)}` : ''}
          </Badge>
        )}
      </div>

      {shorekeeperEnabled && (
        <ShorekeeperStatusLines
          gameInfo={gameInfo}
          // A closed game stops "running" only after its saves have synced.
          refreshKey={`${statusRefresh}|${savePath}|${runtime.running}`}
        />
      )}

      {(sk || (shorekeeperEnabled && gameInfo.is_installed)) && (
        <div className="shorekeeperPanel__actions">
          {sk && (
            <>
              <Button
                size="sm"
                variant="primary"
                icon={<CloudDownload size={15} />}
                disabled={filesLocked}
                onClick={() => void handleInstallLocal()}
              >
                {sk.mode === 'cached'
                  ? t(
                      'shorekeeper.panel.reverifyCache',
                      'Update / verify local cache'
                    )
                  : t(
                      'shorekeeper.panel.cacheLocal',
                      'Download & cache locally'
                    )}
              </Button>
              {sk.isArchive ? (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<ArchiveRestore size={15} />}
                  disabled={busy}
                  aria-expanded={showServerExtract}
                  onClick={() => {
                    setShowServerExtract((prev) => !prev)
                    setShowPushBox(false)
                  }}
                >
                  {t(
                    'shorekeeper.panel.extractOnServer',
                    'Extract on Shorekeeper'
                  )}
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Server size={15} />}
                  disabled={filesLocked || sk.mode === 'nas-direct'}
                  onClick={() => void handleUseNas()}
                >
                  {t('shorekeeper.panel.useNas', 'Play directly from NAS')}
                </Button>
              )}
              {sk.mode === 'cached' && (
                <Button
                  size="sm"
                  variant="dangerSubtle"
                  icon={<Trash2 size={15} />}
                  disabled={filesLocked}
                  onClick={() => void handleRemoveLocalCache()}
                >
                  {t('shorekeeper.panel.removeLocalCache', 'Remove local copy')}
                </Button>
              )}
            </>
          )}
          {shorekeeperEnabled &&
            gameInfo.is_installed &&
            sk?.mode !== 'nas-direct' && (
              <Button
                size="sm"
                variant={sk ? 'secondary' : 'primary'}
                icon={<CloudUpload size={15} />}
                disabled={filesLocked}
                aria-expanded={showPushBox}
                onClick={() => {
                  setShowPushBox((prev) => !prev)
                  setShowServerExtract(false)
                }}
              >
                {sk
                  ? t(
                      'shorekeeper.panel.syncLocalToServer',
                      'Sync local files to Shorekeeper'
                    )
                  : t(
                      'shorekeeper.panel.uploadLocalToServer',
                      'Upload to Shorekeeper'
                    )}
              </Button>
            )}
        </div>
      )}

      {busyReason && (
        <p className="shorekeeperPanel__meta shorekeeperPanel__busyReason">
          <Lock size={13} aria-hidden="true" /> {busyReason}
        </p>
      )}

      {shorekeeperEnabled &&
        gameInfo.is_installed &&
        sk?.mode !== 'nas-direct' &&
        showPushBox && (
          <div className="shorekeeperPanel__extractBox">
            <ToggleSwitch
              htmlId="shorekeeperRemoveLocalAfterPush"
              value={removeLocalAfterPush}
              disabled={busy}
              handleChange={() => setRemoveLocalAfterPush((prev) => !prev)}
              title={t(
                'shorekeeper.panel.removeLocalAfterPush',
                'Remove local copy after upload completes'
              )}
              description={t(
                'shorekeeper.panel.removeLocalAfterPushDesc',
                'Frees local disk space once verified on Shorekeeper. Switches to direct NAS play if your SMB/NFS mount is configured, otherwise keeps the game as Remote.'
              )}
            />
            {removeLocalAfterPush && (
              <Alert variant="warning">
                {t(
                  'shorekeeper.panel.removeLocalWarning',
                  'Local files for {{title}} will be deleted from this PC after Shorekeeper confirms the upload.',
                  { title: gameInfo.title }
                )}
              </Alert>
            )}
            <div className="shorekeeperPanel__actions">
              <Button
                size="sm"
                variant={removeLocalAfterPush ? 'danger' : 'primary'}
                icon={<CloudUpload size={15} />}
                disabled={filesLocked}
                onClick={() => void handlePushLocalToServer()}
              >
                {removeLocalAfterPush
                  ? t(
                      'shorekeeper.panel.confirmPushAndRemove',
                      'Upload, then delete local copy'
                    )
                  : t(
                      'shorekeeper.panel.confirmPushToServer',
                      'Start upload to Shorekeeper'
                    )}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => setShowPushBox(false)}
              >
                {t('button.cancel', 'Cancel')}
              </Button>
            </div>
          </div>
        )}

      {sk?.isArchive && showServerExtract && (
        <div className="shorekeeperPanel__extractBox">
          <ToggleSwitch
            htmlId="shorekeeperPanelDeleteArchive"
            value={deleteArchiveAfterExtract}
            disabled={busy}
            handleChange={() => setDeleteArchiveAfterExtract((prev) => !prev)}
            title={t(
              'shorekeeper.upload.deleteArchive',
              'Delete archive on Shorekeeper after extraction'
            )}
          />
          <TextInputField
            htmlId="shorekeeperPanelExtractPassword"
            label={t(
              'shorekeeper.upload.password',
              'Archive password (optional)'
            )}
            placeholder={t(
              'shorekeeper.upload.passwordPlaceholder',
              'Leave blank if not password-protected'
            )}
            type="password"
            value={extractPassword}
            disabled={busy}
            onChange={setExtractPassword}
          />
          <div className="shorekeeperPanel__actions">
            <Button
              size="sm"
              variant="primary"
              icon={<ArchiveRestore size={15} />}
              disabled={busy}
              onClick={() => void handleExtractOnServer()}
            >
              {t(
                'shorekeeper.panel.confirmExtractOnServer',
                'Start extraction on Shorekeeper'
              )}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => setShowServerExtract(false)}
            >
              {t('button.cancel', 'Cancel')}
            </Button>
          </div>
        </div>
      )}

      {progress &&
        (progress.status === 'downloading' ||
          progress.status === 'uploading' ||
          progress.status === 'extracting') && (
          <div className="shorekeeperPanel__progress">
            <div className="shorekeeperPanel__metaRow">
              <span className="shorekeeperPanel__meta">
                {progress.status === 'extracting'
                  ? t('shorekeeper.panel.extracting', 'Extracting archive…')
                  : progress.status === 'uploading'
                    ? t(
                        'shorekeeper.panel.uploadingToServer',
                        'Uploading to Shorekeeper… {{percent}}% • {{sent}} / {{total}} ({{file}})',
                        {
                          percent: progress.percent,
                          sent: formatSize(progress.downloadedBytes, units),
                          total: formatSize(progress.totalBytes, units),
                          file: progress.currentFile
                        }
                      )
                    : `${progress.percent}% • ${formatSize(progress.downloadedBytes, units)} / ${formatSize(progress.totalBytes, units)} (${progress.currentFile})`}
              </span>
              {progress.status !== 'extracting' && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<X size={15} />}
                  disabled={cancelPending}
                  onClick={() => void handleCancelTransfer()}
                >
                  {cancelLabel}
                </Button>
              )}
            </div>
            <div
              className="shorekeeperPanel__progressTrack"
              role="progressbar"
              aria-label={t(
                'shorekeeper.panel.progressLabel',
                'Shorekeeper transfer progress'
              )}
              aria-valuenow={progress.percent}
              aria-valuemin={0}
              aria-valuemax={100}
            >
              <div
                className="shorekeeperPanel__progressFill"
                style={{ width: `${progress.percent}%` }}
              />
            </div>
          </div>
        )}

      {shorekeeperEnabled && (
        <>
          <PathSelectionBox
            htmlId="shorekeeperSavePath"
            label={t(
              'shorekeeper.panel.saveFolder',
              'Visual novel save folder (for Shorekeeper sync)'
            )}
            path={savePath || ''}
            onPathChange={setSavePath}
            type="directory"
            pathDialogTitle={t(
              'shorekeeper.panel.selectSaveFolder',
              'Select save folder'
            )}
          />
          <div className="shorekeeperPanel__actions">
            <Button
              size="sm"
              variant="secondary"
              icon={<HardDrive size={15} />}
              disabled={busy}
              onClick={() => void handleDetectSaveFolder()}
            >
              {t(
                'shorekeeper.panel.autoDetectSaves',
                'Auto-detect save folder'
              )}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw size={15} />}
              disabled={filesLocked}
              onClick={() => void handleSyncSaves('auto')}
            >
              {t('shorekeeper.panel.syncSaves', 'Sync saves now')}
            </Button>
          </div>
        </>
      )}

      {conflict && (
        <Alert
          variant="warning"
          title={t('shorekeeper.panel.conflictTitle', 'Save conflict detected')}
        >
          <p>
            {t(
              'shorekeeper.panel.conflictBody',
              'Both local saves and Shorekeeper saves (from {{device}} at {{time}}) changed since the last sync.',
              {
                device: conflict.deviceName,
                time: new Date(conflict.updatedAt).toLocaleString()
              }
            )}
          </p>
          <div className="shorekeeperPanel__actions">
            <Button
              size="sm"
              variant="primary"
              disabled={filesLocked}
              onClick={() => void handleSyncSaves('upload')}
            >
              {t('shorekeeper.panel.keepLocal', 'Keep local & upload')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={filesLocked}
              onClick={() => void handleSyncSaves('download')}
            >
              {t(
                'shorekeeper.panel.useRemote',
                'Download Shorekeeper copy (backs up local)'
              )}
            </Button>
          </div>
        </Alert>
      )}

      <span
        role="status"
        aria-live="polite"
        className={
          statusIsError
            ? 'shorekeeperPanel__meta shorekeeperPanel__meta--error'
            : 'shorekeeperPanel__meta'
        }
      >
        {statusMessage}
      </span>
    </section>
  )
}
