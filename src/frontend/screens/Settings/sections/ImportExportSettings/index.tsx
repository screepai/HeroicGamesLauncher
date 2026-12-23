import { useContext, useEffect, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useTranslation } from 'react-i18next'
import {
  Cloud,
  CloudUpload,
  Download,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload
} from 'lucide-react'

import {
  Alert,
  Button,
  Icon,
  PathSelectionBox,
  SettingRow,
  SettingsCard
} from 'frontend/components/UI'
import Checkbox from 'frontend/components/UI/Checkbox'
import ImportExportWizard from 'frontend/components/UI/ImportExportWizard'
import useSetting from 'frontend/hooks/useSetting'
import { describeShorekeeperError } from 'frontend/helpers/shorekeeperErrors'
import ContextProvider from 'frontend/state/ContextProvider'
import {
  ALL_STAGES,
  DEFAULT_EXPORT_STAGES,
  stageLabels,
  timestampedBackupName
} from 'frontend/components/UI/ImportExportWizard/labels'

import type {
  HeroicApplyResult,
  HeroicBackupStageId,
  HeroicExportResult,
  HeroicRollbackSnapshot
} from 'common/types/importExport'
import type { ShorekeeperBackupItem } from 'common/types/shorekeeper'

function formatBackupSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

interface ImportExportNavState {
  openImport?: boolean
}

export default function ImportExportSettings() {
  const { t } = useTranslation()
  const { showDialogModal } = useContext(ContextProvider)
  const location = useLocation()
  const navigate = useNavigate()
  const [openImportFromNav] = useState(() =>
    Boolean((location.state as ImportExportNavState | null)?.openImport)
  )

  const [selectedStages, setSelectedStages] = useState<
    Set<HeroicBackupStageId>
  >(new Set(DEFAULT_EXPORT_STAGES))
  const [outputDir, setOutputDir] = useState('')
  const [outputName, setOutputName] = useState(timestampedBackupName())
  const [exportInFlight, setExportInFlight] = useState(false)
  const [exportResult, setExportResult] = useState<HeroicExportResult | null>(
    null
  )

  const [wizardOpen, setWizardOpen] = useState(openImportFromNav)
  const [wizardInitialPath, setWizardInitialPath] = useState<string | null>(
    null
  )

  const [shorekeeperEnabled] = useSetting('shorekeeperEnabled', false)
  const [skBackups, setSkBackups] = useState<ShorekeeperBackupItem[]>([])
  const [skLoading, setSkLoading] = useState(false)
  const [skUploading, setSkUploading] = useState(false)
  const [skDownloadingFile, setSkDownloadingFile] = useState<string | null>(
    null
  )
  const [skDeletingFile, setSkDeletingFile] = useState<string | null>(null)
  const [skStatus, setSkStatus] = useState<{
    variant: 'success' | 'error'
    message: string
  } | null>(null)

  const [rollbackSnapshot, setRollbackSnapshot] =
    useState<HeroicRollbackSnapshot | null>(null)
  const [rollbackInFlight, setRollbackInFlight] = useState(false)
  const [rollbackResult, setRollbackResult] =
    useState<HeroicApplyResult | null>(null)

  useEffect(() => {
    refreshRollback().catch(() => null)
    window.api
      .getHomeDir()
      .then((home) => setOutputDir(home))
      .catch(() => null)
  }, [])

  useEffect(() => {
    if (shorekeeperEnabled) {
      void refreshShorekeeperBackups()
    } else {
      setSkBackups([])
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shorekeeperEnabled])

  // Backups added or deleted from another device
  useEffect(() => {
    if (!shorekeeperEnabled) return
    let latest = 0
    return window.api.shorekeeper.onBackupsChanged(() => {
      const id = ++latest
      window.api.shorekeeper
        .listBackups()
        .then((items) => {
          if (id === latest) setSkBackups(items)
        })
        .catch(() => null)
    })
  }, [shorekeeperEnabled])

  async function refreshShorekeeperBackups() {
    if (!window.api?.shorekeeper?.listBackups) return
    setSkLoading(true)
    try {
      const items = await window.api.shorekeeper.listBackups()
      setSkBackups(items)
    } catch (err) {
      setSkStatus({
        variant: 'error',
        message: t(
          'import-export.shorekeeper.listFailed',
          'Could not load Shorekeeper backups: {{error}}',
          { error: describeShorekeeperError(err, t) }
        )
      })
    } finally {
      setSkLoading(false)
    }
  }

  async function runShorekeeperBackup() {
    if (selectedStages.size === 0 || !window.api?.shorekeeper?.uploadBackup) {
      return
    }
    setSkUploading(true)
    setSkStatus(null)
    try {
      const res = await window.api.shorekeeper.uploadBackup({
        stages: Array.from(selectedStages)
      })
      if (res.ok && res.backup) {
        setSkStatus({
          variant: 'success',
          message: t(
            'import-export.shorekeeper.uploadSuccess',
            'Backed up to Shorekeeper as {{fileName}}.',
            { fileName: res.backup.fileName }
          )
        })
        await refreshShorekeeperBackups()
      } else {
        setSkStatus({
          variant: 'error',
          message: res.error
            ? describeShorekeeperError(res.error, t)
            : t(
                'import-export.shorekeeper.uploadFailed',
                'Failed to upload backup to Shorekeeper.'
              )
        })
      }
    } catch (err) {
      setSkStatus({
        variant: 'error',
        message: describeShorekeeperError(err, t)
      })
    } finally {
      setSkUploading(false)
    }
  }

  async function runShorekeeperRestore(fileName: string) {
    if (!window.api?.shorekeeper?.downloadBackup) return
    setSkDownloadingFile(fileName)
    setSkStatus(null)
    try {
      const res = await window.api.shorekeeper.downloadBackup(fileName)
      if (res.ok && res.localPath) {
        setWizardInitialPath(res.localPath)
        setWizardOpen(true)
      } else {
        setSkStatus({
          variant: 'error',
          message: res.error
            ? describeShorekeeperError(res.error, t)
            : t(
                'import-export.shorekeeper.downloadFailed',
                'Failed to download backup from Shorekeeper.'
              )
        })
      }
    } catch (err) {
      setSkStatus({
        variant: 'error',
        message: describeShorekeeperError(err, t)
      })
    } finally {
      setSkDownloadingFile(null)
    }
  }

  function confirmShorekeeperDelete(fileName: string) {
    showDialogModal({
      showDialog: true,
      title: t(
        'import-export.shorekeeper.deleteConfirmTitle',
        'Delete this backup?'
      ),
      message: t(
        'import-export.shorekeeper.deleteConfirmMessage',
        '{{fileName}} will be removed from Shorekeeper. This cannot be undone.',
        { fileName }
      ),
      buttons: [
        {
          text: t('box.yes'),
          onClick: () => {
            void runShorekeeperDelete(fileName)
          }
        },
        { text: t('box.no'), onClick: () => null }
      ],
      type: 'MESSAGE'
    })
  }

  async function runShorekeeperDelete(fileName: string) {
    if (!window.api?.shorekeeper?.deleteBackup) return
    setSkDeletingFile(fileName)
    setSkStatus(null)
    try {
      const ok = await window.api.shorekeeper.deleteBackup(fileName)
      if (ok) {
        setSkBackups((prev) =>
          prev.filter((item) => item.fileName !== fileName)
        )
      } else {
        setSkStatus({
          variant: 'error',
          message: t(
            'import-export.shorekeeper.deleteFailed',
            'Could not delete backup {{fileName}}.',
            { fileName }
          )
        })
      }
    } catch (err) {
      setSkStatus({
        variant: 'error',
        message: describeShorekeeperError(err, t)
      })
    } finally {
      setSkDeletingFile(null)
    }
  }

  useEffect(() => {
    if (openImportFromNav) {
      navigate(location.pathname, { replace: true, state: null })
    }
  }, [openImportFromNav, navigate, location.pathname])

  async function refreshRollback() {
    const snap = await window.api.getRollbackSnapshot()
    setRollbackSnapshot(snap)
  }

  function toggleStage(stage: HeroicBackupStageId) {
    setSelectedStages((prev) => {
      const next = new Set(prev)
      if (next.has(stage)) next.delete(stage)
      else next.add(stage)
      return next
    })
  }

  async function runExport() {
    if (!outputDir) return
    setExportInFlight(true)
    setExportResult(null)
    try {
      const sep = outputDir.includes('\\') ? '\\' : '/'
      const dir = outputDir.endsWith(sep) ? outputDir.slice(0, -1) : outputDir
      const finalPath = `${dir}${sep}${outputName}`
      const result = await window.api.exportHeroicBackup({
        outputPath: finalPath,
        stages: Array.from(selectedStages)
      })
      setExportResult(result)
      // Refresh the auto-generated filename for the next export
      setOutputName(timestampedBackupName())
    } catch (err) {
      setExportResult({ success: false, error: String(err) })
    } finally {
      setExportInFlight(false)
    }
  }

  function confirmRollback() {
    showDialogModal({
      showDialog: true,
      title: t('import-export.rollback.confirm-title', 'Rollback last import?'),
      message: t(
        'import-export.rollback.confirm-message',
        'This will revert settings, logins and library changes made by the last import. This cannot be undone.'
      ),
      buttons: [
        {
          text: t('box.yes'),
          onClick: () => {
            void runRollback()
          }
        },
        { text: t('box.no'), onClick: () => null }
      ],
      type: 'MESSAGE'
    })
  }

  async function runRollback() {
    setRollbackInFlight(true)
    setRollbackResult(null)
    try {
      const result = await window.api.rollbackHeroicBackup()
      setRollbackResult(result)
      if (result.ok) setRollbackSnapshot(null)
    } catch (err) {
      setRollbackResult({
        ok: false,
        stages: [],
        gamesQueuedForDownload: [],
        wineVersionsQueuedForDownload: [],
        warnings: [],
        errors: [String(err)]
      })
    } finally {
      setRollbackInFlight(false)
    }
  }

  return (
    <div className="settingsSections">
      <SettingsCard
        glyph={Download}
        title={t('import-export.export.title', 'Export Heroic')}
        description={t(
          'import-export.export.hint',
          'Bundle Heroic settings, logins and library into a single zip file you can restore later or move to another machine.'
        )}
        meta={t(
          'import-export.export.summary',
          '{{count}} of {{total}} included',
          {
            count: selectedStages.size,
            total: ALL_STAGES.length
          }
        )}
      >
        {ALL_STAGES.map((stage) => (
          <SettingRow
            key={stage}
            label={stageLabels(t)[stage]}
            description={
              stage === 'secrets'
                ? t(
                    'import-export.export.secretsWarning',
                    'Warning: your SteamGridDB and VNDB keys are written to the backup file without encryption. Keep the file private.'
                  )
                : undefined
            }
            htmlFor={`ie-export-${stage}`}
          >
            <Checkbox
              inputProps={{ id: `ie-export-${stage}` }}
              checked={selectedStages.has(stage)}
              onChange={() => toggleStage(stage)}
            />
          </SettingRow>
        ))}

        <PathSelectionBox
          htmlId="ie-export-dir"
          type="directory"
          label={t('import-export.export.output', 'Output folder')}
          path={outputDir}
          onPathChange={setOutputDir}
          pathDialogTitle={t(
            'import-export.export.pickDir',
            'Choose where to save the backup'
          )}
          pathDialogDefaultPath={outputDir}
          placeholder={t(
            'import-export.export.output-placeholder',
            'Pick a folder...'
          )}
          noDeleteButton
        />

        <SettingRow
          label={t('import-export.export.filename', 'Filename')}
          description={outputName}
        >
          <Button
            variant="primary"
            disabled={exportInFlight || selectedStages.size === 0 || !outputDir}
            onClick={runExport}
          >
            {exportInFlight
              ? t('import-export.export.running', 'Exporting...')
              : t('import-export.export.run', 'Export')}
          </Button>
        </SettingRow>

        {exportResult?.success && (
          <Alert variant="success">
            {t('import-export.export.done', 'Saved to')}&nbsp;
            <code>{exportResult.path}</code>
          </Alert>
        )}
        {exportResult && !exportResult.success && (
          <Alert variant="error">
            {t('import-export.export.failed', 'Export failed')}:{' '}
            {exportResult.error}
          </Alert>
        )}
      </SettingsCard>

      <SettingsCard
        glyph={Cloud}
        title={t('import-export.shorekeeper.title', 'Shorekeeper NAS backups')}
        description={t(
          'import-export.shorekeeper.hint',
          'Back up your Heroic theme, appearance preferences, settings, lists, categories, reading log, and VNDB matches directly to Shorekeeper and restore them on any device.'
        )}
      >
        {!shorekeeperEnabled ? (
          <Alert variant="info">
            {t(
              'import-export.shorekeeper.disabledHint',
              'Enable Shorekeeper NAS in General Settings to back up and load Heroic configurations over your network.'
            )}
          </Alert>
        ) : (
          <>
            <div className="settingsManualSyncRowContainer">
              <SettingRow
                className="settingsManualSyncRow"
                label={t(
                  'import-export.shorekeeper.backupNow',
                  'Back up current configuration to Shorekeeper'
                )}
                description={t(
                  'import-export.shorekeeper.backupNowHint',
                  'Uses the {{count}} selected stages above (including theme, lists, categories, reading log, and settings).',
                  { count: selectedStages.size }
                )}
              >
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <Button
                    variant="secondary"
                    icon={<Icon glyph={RefreshCw} size="sm" />}
                    onClick={() => void refreshShorekeeperBackups()}
                    disabled={skLoading}
                  >
                    {t('import-export.shorekeeper.refresh', 'Refresh')}
                  </Button>
                  <Button
                    variant="primary"
                    icon={<Icon glyph={CloudUpload} size="sm" />}
                    onClick={() => void runShorekeeperBackup()}
                    disabled={skUploading || selectedStages.size === 0}
                  >
                    {skUploading
                      ? t('import-export.shorekeeper.uploading', 'Backing up…')
                      : t(
                          'import-export.shorekeeper.uploadButton',
                          'Back up to Shorekeeper'
                        )}
                  </Button>
                </div>
              </SettingRow>
            </div>

            {skStatus && (
              <Alert variant={skStatus.variant}>{skStatus.message}</Alert>
            )}

            {skLoading && skBackups.length === 0 ? (
              <p className="fieldCaption">
                {t(
                  'import-export.shorekeeper.loading',
                  'Loading backups from Shorekeeper…'
                )}
              </p>
            ) : skBackups.length === 0 ? (
              <p className="fieldCaption">
                {t(
                  'import-export.shorekeeper.empty',
                  'No Heroic configuration backups stored on Shorekeeper yet.'
                )}
              </p>
            ) : (
              skBackups.map((backup) => {
                const details = [
                  backup.deviceName,
                  backup.platform,
                  new Date(backup.createdAt).toLocaleString(),
                  formatBackupSize(backup.sizeBytes)
                ]
                  .filter(Boolean)
                  .join(' · ')

                return (
                  <div
                    key={backup.fileName}
                    className="settingsManualSyncRowContainer"
                  >
                    <SettingRow
                      className="settingsManualSyncRow"
                      label={backup.fileName}
                      description={details}
                    >
                      <div style={{ display: 'flex', gap: '8px' }}>
                        <Button
                          variant="secondary"
                          size="sm"
                          icon={<Icon glyph={Download} size="sm" />}
                          onClick={() =>
                            void runShorekeeperRestore(backup.fileName)
                          }
                          disabled={skDownloadingFile !== null}
                        >
                          {skDownloadingFile === backup.fileName
                            ? t(
                                'import-export.shorekeeper.loadingBackup',
                                'Loading…'
                              )
                            : t(
                                'import-export.shorekeeper.restoreButton',
                                'Load & restore'
                              )}
                        </Button>
                        <Button
                          variant="dangerSubtle"
                          size="sm"
                          icon={<Icon glyph={Trash2} size="sm" />}
                          aria-label={t(
                            'import-export.shorekeeper.deleteButtonNamed',
                            'Delete backup {{fileName}}',
                            { fileName: backup.fileName }
                          )}
                          title={t(
                            'import-export.shorekeeper.deleteButton',
                            'Delete backup'
                          )}
                          onClick={() =>
                            confirmShorekeeperDelete(backup.fileName)
                          }
                          disabled={skDeletingFile === backup.fileName}
                        />
                      </div>
                    </SettingRow>
                  </div>
                )
              })
            )}
          </>
        )}
      </SettingsCard>

      <SettingsCard
        glyph={Upload}
        title={t('import-export.import.title', 'Import a Heroic backup')}
      >
        <SettingRow
          label={t('import-export.import.row', 'Restore from a backup file')}
          description={t(
            'import-export.import.hint',
            'Start a step-by-step wizard to preview and apply a previously exported Heroic backup.'
          )}
        >
          <Button
            variant="primary"
            onClick={() => {
              setWizardInitialPath(null)
              setWizardOpen(true)
            }}
          >
            {t('import-export.import.open', 'Open import wizard')}
          </Button>
        </SettingRow>

        {rollbackSnapshot && (
          <SettingRow
            label={t('import-export.rollback.run', 'Rollback last import')}
            description={
              <>
                {t(
                  'import-export.rollback.hint',
                  'A rollback snapshot was saved during the last import. Use this button to revert to that state.'
                )}
                <span className="fieldCaption">
                  <span className="fieldCaption__label">
                    {t('import-export.rollback.saved', 'Saved')}
                  </span>
                  <span className="fieldCaption__value">
                    {new Date(rollbackSnapshot.createdAt).toLocaleString()}
                  </span>
                </span>
              </>
            }
          >
            <Button
              variant="dangerSubtle"
              icon={<Icon glyph={RotateCcw} size="md" />}
              onClick={confirmRollback}
              disabled={rollbackInFlight}
            >
              {rollbackInFlight
                ? t('import-export.rollback.running', 'Rolling back...')
                : t('import-export.rollback.run', 'Rollback last import')}
            </Button>
          </SettingRow>
        )}

        {rollbackResult?.ok && (
          <Alert variant="success">
            {t(
              'import-export.rollback.done',
              'Rollback applied. Restart Heroic to apply all changes.'
            )}
          </Alert>
        )}
        {rollbackResult && !rollbackResult.ok && (
          <Alert variant="error">
            {t('import-export.rollback.failed', 'Rollback failed')}:{' '}
            {rollbackResult.errors.join(', ')}
          </Alert>
        )}
      </SettingsCard>

      <ImportExportWizard
        open={wizardOpen}
        initialFilePath={wizardInitialPath}
        onClose={async () => {
          setWizardOpen(false)
          setWizardInitialPath(null)
          await refreshRollback()
        }}
      />
    </div>
  )
}
