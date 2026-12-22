import './ShorekeeperSettings.css'

import { useContext, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { FolderOpen, Plug, RefreshCw, Upload } from 'lucide-react'
import ShorekeeperUploadModal from 'frontend/components/UI/ShorekeeperUploadModal'
import {
  Alert,
  Button,
  PathSelectionBox,
  TextInputField,
  ToggleSwitch
} from 'frontend/components/UI'
import useSetting from 'frontend/hooks/useSetting'
import { describeShorekeeperError } from 'frontend/helpers/shorekeeperErrors'
import ContextProvider from 'frontend/state/ContextProvider'

export default function ShorekeeperSettings() {
  const { t } = useTranslation()
  const { showDialogModal } = useContext(ContextProvider)
  const [enabled, setEnabled] = useSetting('shorekeeperEnabled', false)
  const [url, setUrl] = useSetting('shorekeeperUrl', '')
  const [smbMountPath, setSmbMountPath] = useSetting(
    'shorekeeperSmbMountPath',
    ''
  )
  const [smartDrivePath, setSmartDrivePath] = useSetting(
    'shorekeeperSmartDrivePath',
    ''
  )
  const [localCacheDir, setLocalCacheDir] = useSetting(
    'shorekeeperLocalCacheDir',
    ''
  )
  const [saveBackupDir, setSaveBackupDir] = useSetting(
    'shorekeeperSaveBackupDir',
    ''
  )
  const [deviceName, setDeviceName] = useSetting('shorekeeperDeviceName', '')
  const [autoSyncSaves, setAutoSyncSaves] = useSetting(
    'shorekeeperAutoSyncSaves',
    false
  )
  const [syncScreenshots, setSyncScreenshots] = useSetting(
    'shorekeeperSyncScreenshots',
    false
  )

  const [hasToken, setHasToken] = useState(false)
  const [tokenInput, setTokenInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [showUploadModal, setShowUploadModal] = useState(false)
  const [feedback, setFeedback] = useState<{
    tone: 'info' | 'warning' | 'error'
    text: string
  } | null>(null)

  useEffect(() => {
    void window.api.shorekeeper.hasToken().then(setHasToken)
  }, [])

  const handleSaveToken = async () => {
    const trimmed = tokenInput.trim()
    if (!trimmed) return
    try {
      await window.api.shorekeeper.setToken(tokenInput)
      setHasToken(true)
      setTokenInput('')
      setFeedback({
        tone: 'info',
        text: t(
          'setting.shorekeeper.tokenSaved',
          'Shorekeeper bearer token saved securely.'
        )
      })
    } catch (error) {
      setFeedback({
        tone: 'error',
        text: describeShorekeeperError(error, t)
      })
    }
  }

  const clearToken = async () => {
    try {
      await window.api.shorekeeper.setToken('')
      setHasToken(false)
      setTokenInput('')
      setFeedback({
        tone: 'info',
        text: t(
          'setting.shorekeeper.tokenCleared',
          'Shorekeeper token cleared.'
        )
      })
    } catch (error) {
      setFeedback({
        tone: 'error',
        text: describeShorekeeperError(error, t)
      })
    }
  }

  const handleClearToken = () => {
    showDialogModal({
      title: t(
        'setting.shorekeeper.clearTokenTitle',
        'Clear Shorekeeper token?'
      ),
      message: t(
        'setting.shorekeeper.clearTokenConfirm',
        'The stored bearer token will be removed. Syncing with Shorekeeper will stop until you save a new one.'
      ),
      buttons: [
        {
          text: t('setting.shorekeeper.clearToken', 'Clear token'),
          variant: 'dangerSubtle',
          onClick: () => void clearToken()
        },
        { text: t('box.cancel', 'Cancel') }
      ]
    })
  }

  const handleTest = async () => {
    setBusy(true)
    setFeedback(null)
    try {
      const health = await window.api.shorekeeper.testConnection({
        url,
        ...(tokenInput.trim() ? { token: tokenInput.trim() } : {}),
        deviceName: deviceName || undefined
      })
      setFeedback({
        tone: 'info',
        text: t(
          'setting.shorekeeper.connected',
          'Connected to {{host}} ({{count}} visual novels{{smb}}).',
          {
            host: health.hostName,
            count: health.libraryCount,
            smb: health.smbShareHint ? `, SMB: ${health.smbShareHint}` : ''
          }
        )
      })
    } catch (error) {
      setFeedback({
        tone: 'error',
        text: describeShorekeeperError(error, t)
      })
    } finally {
      setBusy(false)
    }
  }

  const handleSyncNow = async () => {
    setBusy(true)
    setFeedback(null)
    try {
      const result = await window.api.shorekeeper.syncAll()
      if (result.error) {
        setFeedback({ tone: 'error', text: result.error })
      } else {
        setFeedback({
          tone: 'info',
          text: t(
            'setting.shorekeeper.synced',
            'Synced Shorekeeper: +{{added}} added, {{updated}} updated, metadata synced ({{up}}↑ / {{down}}↓ screenshots).',
            {
              added: result.catalogAdded,
              updated: result.catalogUpdated,
              up: result.screenshotsUploaded,
              down: result.screenshotsDownloaded
            }
          )
        })
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <div id="shorekeeperSettings" className="shorekeeperSettings">
      <ToggleSwitch
        htmlId="shorekeeperEnabled"
        value={enabled}
        handleChange={() => setEnabled(!enabled)}
        title={t(
          'setting.shorekeeper.enable',
          'Enable Shorekeeper Network Library'
        )}
        description={t(
          'setting.shorekeeper.enableDescription',
          'Load visual novels, VNDB metadata, reading logs, screenshots, and saves from your Shorekeeper NAS server.'
        )}
      />

      <TextInputField
        htmlId="shorekeeperUrl"
        label={t('setting.shorekeeper.url', 'Shorekeeper server URL')}
        placeholder="http://shorekeeper:7842"
        value={url}
        disabled={!enabled}
        onChange={setUrl}
      />

      <div className="shorekeeperSettings__tokenRow">
        <div className="shorekeeperSettings__tokenInput">
          <TextInputField
            htmlId="shorekeeperToken"
            label={t('setting.shorekeeper.token', 'Bearer token')}
            placeholder={
              hasToken
                ? t(
                    'setting.shorekeeper.tokenConfigured',
                    'Token stored (enter a new one to replace)'
                  )
                : t(
                    'setting.shorekeeper.tokenPlaceholder',
                    'Paste token from Shorekeeper data/token.txt'
                  )
            }
            value={tokenInput}
            type="password"
            disabled={!enabled}
            onChange={setTokenInput}
          />
        </div>
        <Button
          size="sm"
          variant="secondary"
          disabled={!enabled || !tokenInput.trim()}
          onClick={() => void handleSaveToken()}
        >
          {t('setting.shorekeeper.saveToken', 'Save token')}
        </Button>
        {hasToken && (
          <Button
            size="sm"
            variant="dangerSubtle"
            disabled={!enabled}
            onClick={handleClearToken}
          >
            {t('setting.shorekeeper.clearToken', 'Clear token')}
          </Button>
        )}
      </div>

      <TextInputField
        htmlId="shorekeeperDeviceName"
        label={t(
          'setting.shorekeeper.deviceName',
          'Device name (e.g. demiurge, kagari)'
        )}
        placeholder="demiurge"
        value={deviceName}
        disabled={!enabled}
        onChange={setDeviceName}
      />

      <PathSelectionBox
        htmlId="shorekeeperSmbMountPath"
        label={t(
          'setting.shorekeeper.smbMountPath',
          'SMB / NFS mounted library folder (optional, for direct NAS play)'
        )}
        placeholder="/mnt/shorekeeper/vns"
        path={smbMountPath}
        onPathChange={setSmbMountPath}
        pathDialogTitle={t(
          'setting.shorekeeper.selectSmbMount',
          'Select mounted Shorekeeper NAS folder'
        )}
        type="directory"
      />

      <PathSelectionBox
        htmlId="shorekeeperSmartDrivePath"
        label={t(
          'setting.shorekeeper.smartDrivePath',
          'Smart NAS drive (optional, faster NAS play away from home)'
        )}
        placeholder="V:\"
        path={smartDrivePath}
        onPathChange={setSmartDrivePath}
        pathDialogTitle={t(
          'setting.shorekeeper.selectSmartDrive',
          'Select the smart NAS drive'
        )}
        type="directory"
      />

      <PathSelectionBox
        htmlId="shorekeeperLocalCacheDir"
        label={t(
          'setting.shorekeeper.localCacheDir',
          'Local cache directory (for on-demand downloads)'
        )}
        placeholder="/home/user/Games/Shorekeeper"
        path={localCacheDir}
        onPathChange={setLocalCacheDir}
        pathDialogTitle={t(
          'setting.shorekeeper.selectCacheDir',
          'Select local cache directory'
        )}
        type="directory"
      />

      <PathSelectionBox
        htmlId="shorekeeperSaveBackupDir"
        label={t(
          'setting.shorekeeper.saveBackupDir',
          'Save safety backup folder (optional)'
        )}
        placeholder={t(
          'setting.shorekeeper.saveBackupDirPlaceholder',
          'Leave empty to use the Heroic config folder'
        )}
        path={saveBackupDir}
        onPathChange={setSaveBackupDir}
        pathDialogTitle={t(
          'setting.shorekeeper.selectSaveBackupDir',
          'Select save safety backup directory'
        )}
        type="directory"
      />

      <ToggleSwitch
        htmlId="shorekeeperAutoSyncSaves"
        value={autoSyncSaves}
        disabled={!enabled}
        handleChange={() => setAutoSyncSaves(!autoSyncSaves)}
        title={t(
          'setting.shorekeeper.autoSyncSaves',
          'Auto-sync VN saves on launch & exit'
        )}
        description={t(
          'setting.shorekeeper.autoSyncSavesDescription',
          'Automatically creates a local safety backup before overwriting and stops on dual-sided conflicts.'
        )}
      />

      <ToggleSwitch
        htmlId="shorekeeperSyncScreenshots"
        value={syncScreenshots}
        disabled={!enabled}
        handleChange={() => setSyncScreenshots(!syncScreenshots)}
        title={t(
          'setting.shorekeeper.syncScreenshots',
          'Sync captured screenshots across devices'
        )}
      />

      <div className="shorekeeperSettings__actions">
        <Button
          size="sm"
          variant="secondary"
          icon={<Plug size={15} />}
          disabled={!enabled || busy || !url}
          onClick={() => void handleTest()}
        >
          {t('setting.shorekeeper.testConnection', 'Test connection')}
        </Button>
        <Button
          size="sm"
          variant="primary"
          icon={<RefreshCw size={15} />}
          disabled={!enabled || busy || !url || !hasToken}
          onClick={() => void handleSyncNow()}
        >
          {busy
            ? t('setting.shorekeeper.syncing', 'Syncing…')
            : t('setting.shorekeeper.syncNow', 'Sync library & metadata now')}
        </Button>
        <Button
          size="sm"
          variant="secondary"
          icon={<Upload size={15} />}
          disabled={!enabled || busy || !url || !hasToken}
          onClick={() => setShowUploadModal(true)}
        >
          {t('shorekeeper.upload.title', 'Upload archive to Shorekeeper')}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<FolderOpen size={15} />}
          onClick={() =>
            void window.api.shorekeeper
              .openSaveBackupsFolder()
              .catch((error: unknown) =>
                setFeedback({
                  tone: 'error',
                  text: describeShorekeeperError(error, t)
                })
              )
          }
        >
          {t('setting.shorekeeper.openSaveBackups', 'Open save backups folder')}
        </Button>
      </div>

      {showUploadModal && (
        <ShorekeeperUploadModal onClose={() => setShowUploadModal(false)} />
      )}

      {feedback && <Alert variant={feedback.tone}>{feedback.text}</Alert>}
    </div>
  )
}
