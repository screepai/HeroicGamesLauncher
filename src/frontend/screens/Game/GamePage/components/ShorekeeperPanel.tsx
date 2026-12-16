import { useContext, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CloudDownload, HardDrive, RefreshCw, Server } from 'lucide-react'
import type { GameInfo } from 'common/types'
import type { ShorekeeperRemoteSaveMeta } from 'common/types/shorekeeper'
import { formatSize } from 'common/format'
import { Alert, Badge, Button, PathSelectionBox } from 'frontend/components/UI'
import useAppSetting from 'frontend/hooks/useAppSetting'
import useSetting from 'frontend/hooks/useSetting'
import ContextProvider from 'frontend/state/ContextProvider'
import { useDisplayUnits } from 'frontend/state/DisplayUnits'
import {
  isShorekeeperTransferActive,
  runShorekeeperAction,
  useShorekeeperTransfers
} from 'frontend/state/ShorekeeperTransfers'
import { describeShorekeeperError } from 'frontend/helpers/shorekeeperErrors'
import './ShorekeeperPanel.css'

interface Props {
  gameInfo: GameInfo
}

export default function ShorekeeperPanel({ gameInfo }: Props) {
  const { t } = useTranslation()
  const { refreshLibrary } = useContext(ContextProvider)
  const shorekeeperEnabled = useAppSetting('shorekeeperEnabled', false)
  const units = useDisplayUnits((state) => state.units)
  const [savePath, setSavePath] = useSetting('shorekeeperSavePath', '')

  const appName = gameInfo.app_name
  const progress = useShorekeeperTransfers((state) => state.progress[appName])
  const busy = useShorekeeperTransfers((state) =>
    isShorekeeperTransferActive(state, appName)
  )
  const [statusMessage, setStatusMessage] = useState<string>('')
  const [statusIsError, setStatusIsError] = useState(false)
  const [conflict, setConflict] = useState<ShorekeeperRemoteSaveMeta | null>(
    null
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

      {sk && (
        <div className="shorekeeperPanel__actions">
          <Button
            size="sm"
            variant="primary"
            icon={<CloudDownload size={15} />}
            disabled={busy}
            onClick={() => void handleInstallLocal()}
          >
            {sk.mode === 'cached'
              ? t(
                  'shorekeeper.panel.reverifyCache',
                  'Update / verify local cache'
                )
              : t('shorekeeper.panel.cacheLocal', 'Download & cache locally')}
          </Button>
          {!sk.isArchive && (
            <Button
              size="sm"
              variant="secondary"
              icon={<Server size={15} />}
              disabled={busy || sk.mode === 'nas-direct'}
              onClick={() => void handleUseNas()}
            >
              {t('shorekeeper.panel.useNas', 'Play directly from NAS')}
            </Button>
          )}
        </div>
      )}

      {progress &&
        (progress.status === 'downloading' ||
          progress.status === 'extracting') && (
          <div className="shorekeeperPanel__progress">
            <span className="shorekeeperPanel__meta">
              {progress.status === 'extracting'
                ? t('shorekeeper.panel.extracting', 'Extracting archive…')
                : `${progress.percent}% • ${formatSize(progress.downloadedBytes, units)} / ${formatSize(progress.totalBytes, units)} (${progress.currentFile})`}
            </span>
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
              disabled={busy}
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
              disabled={busy}
              onClick={() => void handleSyncSaves('upload')}
            >
              {t('shorekeeper.panel.keepLocal', 'Keep local & upload')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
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
