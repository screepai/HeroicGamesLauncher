import { Checkbox, FormControlLabel } from '@mui/material'
import { CloudUpload, FileArchive, LoaderCircle } from 'lucide-react'
import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import type {
  LocalLibraryArchiveExtractionProgress,
  LocalLibraryArchiveInfo,
  LocalLibraryWatchEntry
} from 'common/types'
import {
  TextInputField,
  Alert,
  Button,
  Icon,
  ProgressBar,
  Stepper
} from 'frontend/components/UI'
import {
  ModalContent,
  ModalFooter,
  ModalHeader
} from 'frontend/components/UI/Modal'
import { middleEllipsis } from './logic'
import {
  ArchiveContentsSelection,
  type ArchiveContentsSelectionActions,
  type ArchiveContentsSelectionModel
} from './ArchiveContentsSelection'

export type ArchiveExtractionStage =
  | 'prompt'
  | 'multipart-prompt'
  | 'multipart-waiting'
  | 'loading'
  | 'selection'
  | 'nested-selection'
  | 'extracting'
  | 'shorekeeper-uploading'
  | 'delete-prompt'
  | 'deleting'

type ExtractedFolder = {
  folderPath: string
  title: string
}

export function ArchiveExtractionHeader({
  isNestedArchive,
  stage
}: {
  isNestedArchive: boolean
  stage: ArchiveExtractionStage
}) {
  const { t } = useTranslation()
  let title: string

  switch (stage) {
    case 'prompt':
      title = isNestedArchive
        ? t('box.local-library-archive.nested-title', 'Nested archive detected')
        : t('box.local-library-archive.title', 'Compressed archive detected')
      break
    case 'multipart-prompt':
    case 'multipart-waiting':
      title = t(
        'box.local-library-archive.multipart-title',
        'Multipart archive detected'
      )
      break
    case 'loading':
      title = t('box.local-library-archive.loading-title', 'Reading archive')
      break
    case 'extracting':
      title = t(
        'box.local-library-archive.extracting-title',
        'Extracting archive'
      )
      break
    case 'nested-selection':
      title = t(
        'box.local-library-archive.nested-archives-title',
        'Nested archives found'
      )
      break
    case 'shorekeeper-uploading':
      title = t(
        'box.local-library-archive.shorekeeper-uploading-title',
        'Uploading to Shorekeeper'
      )
      break
    case 'delete-prompt':
    case 'deleting':
      title = t(
        'box.local-library-archive.complete-title',
        'Extraction complete'
      )
      break
    default:
      title = t(
        'box.local-library-archive.contents-title',
        'Choose archive contents'
      )
  }

  return <ModalHeader>{title}</ModalHeader>
}

export function ArchivePrompt({
  deletePreviousArchiveControl,
  displayArchiveName,
  isNestedArchive,
  previousArchiveFileName,
  source,
  title
}: {
  deletePreviousArchiveControl: ReactNode
  displayArchiveName: string
  isNestedArchive: boolean
  previousArchiveFileName?: string
  source: 'manual' | 'watcher'
  title: string
}) {
  const { t } = useTranslation()

  return (
    <>
      {isNestedArchive ? (
        <Alert variant="info">
          {t(
            'box.local-library-archive.nested-message',
            'Heroic found "{{title}}" inside "{{archive}}". Extract it to continue to the game files.',
            { title, archive: previousArchiveFileName }
          )}
        </Alert>
      ) : (
        <p>
          {source === 'manual'
            ? t(
                'box.local-library-archive.manual-message',
                'Do you want to extract the archive "{{title}}" before adding the game?',
                { title }
              )
            : t(
                'box.local-library-archive.message',
                'The archive "{{title}}" was added to your watched local library. Do you want to extract it before adding the game?',
                { title }
              )}
        </p>
      )}
      <code className="archivePath">{displayArchiveName}</code>
      {deletePreviousArchiveControl}
    </>
  )
}

function MissingPartsAlert({ parts }: { parts: number[] }) {
  const { t } = useTranslation()

  if (parts.length === 0) {
    return null
  }

  return (
    <Alert variant="warning">
      {t('box.local-library-archive.multipart-missing', {
        count: parts.length,
        parts: parts.join(', '),
        defaultValue_one: 'Part {{parts}} is missing from the folder.',
        defaultValue_other: 'Parts {{parts}} are missing from the folder.'
      })}
    </Alert>
  )
}

export function MultipartArchiveStatus({
  archiveInfo,
  displayArchiveName,
  hideMissingParts,
  waiting
}: {
  archiveInfo: LocalLibraryArchiveInfo
  displayArchiveName: string
  /** The same information is already shown as the step's error. */
  hideMissingParts: boolean
  waiting: boolean
}) {
  const { t } = useTranslation()

  return (
    <>
      <p>
        {waiting
          ? t(
              'box.local-library-archive.waiting-message',
              'Wait for all archive parts to finish downloading, then choose Check available parts.'
            )
          : t(
              'box.local-library-archive.multipart-message',
              'Heroic cannot tell from the filename whether more parts are still coming. Use the available parts to let 7-Zip verify the archive, or wait for more parts.'
            )}
      </p>
      <p>
        {t('box.local-library-archive.parts-found', '{{count}} part found', {
          count: archiveInfo.partPaths.length
        })}
      </p>
      <code className="archivePath">{displayArchiveName}</code>
      {!hideMissingParts && (
        <MissingPartsAlert parts={archiveInfo.missingParts} />
      )}
    </>
  )
}

export function NestedArchiveCandidates({
  archives,
  extractedFolder,
  onOpenArchive,
  previousArchivePath
}: {
  archives: LocalLibraryWatchEntry[]
  extractedFolder: ExtractedFolder
  onOpenArchive: (
    archive: LocalLibraryWatchEntry,
    previousArchivePath: string | null
  ) => void
  previousArchivePath: string | null
}) {
  const { t } = useTranslation()

  return (
    <>
      <Alert variant="info">
        {t(
          'box.local-library-archive.nested-candidates-message',
          'Heroic found {{count}} nested archive inside "{{folder}}". Extract it, or keep this folder as-is.',
          { count: archives.length, folder: extractedFolder.title }
        )}
      </Alert>
      <div className="archiveNestedCandidates" role="list">
        {archives.map((archive) => {
          const archiveName =
            archive.folderPath.split(/[\\/]/).pop() ?? archive.folderPath
          return (
            <div
              className="archiveNestedCandidate"
              key={archive.folderPath}
              role="listitem"
            >
              <div className="archiveNestedCandidateInfo">
                <Icon glyph={FileArchive} size="lg" />
                <div>
                  <strong>{archive.title}</strong>
                  <code title={archive.folderPath}>{archiveName}</code>
                </div>
              </div>
              <Button
                className="archiveNestedCandidateButton"
                variant="secondary"
                size="sm"
                onClick={() => onOpenArchive(archive, previousArchivePath)}
              >
                {t(
                  'box.local-library-archive.extract-this-archive',
                  'Extract this archive'
                )}
              </Button>
            </div>
          )
        })}
      </div>
      <p className="archiveNestedRetentionNote">
        {t(
          'box.local-library-archive.nested-retention-note',
          'Unselected archives and loose files will remain inside "{{folder}}".',
          { folder: extractedFolder.title }
        )}
      </p>
    </>
  )
}

/** Folder path in muted text on top, the file name below, both shortened in the middle. */
function ProgressFile({
  fullPath,
  value
}: {
  fullPath?: string
  value: string
}) {
  const separator = fullPath ? value.lastIndexOf('/') : -1
  if (separator === -1) {
    return <code title={fullPath}>{middleEllipsis(value, 60)}</code>
  }
  return (
    <>
      <code className="archiveExtractionCurrentFolder" title={fullPath}>
        {middleEllipsis(value.slice(0, separator + 1), 48)}
      </code>
      <code title={fullPath}>
        {middleEllipsis(value.slice(separator + 1), 60)}
      </code>
    </>
  )
}

export function ArchiveBusyState({
  progress,
  stage
}: {
  progress: LocalLibraryArchiveExtractionProgress
  stage: 'loading' | 'extracting' | 'shorekeeper-uploading' | 'deleting'
}) {
  const { t } = useTranslation()

  if (stage !== 'extracting' && stage !== 'shorekeeper-uploading') {
    return (
      <div className="archiveExtractionLoading">
        <Icon
          glyph={LoaderCircle}
          size="xl"
          className="archiveExtractionSpinner"
        />
        <span>
          {stage === 'loading'
            ? t(
                'box.local-library-archive.reading',
                'Reading archive contents...'
              )
            : t(
                'box.local-library-archive.deleting',
                'Deleting original archive...'
              )}
        </span>
      </div>
    )
  }

  const isShorekeeper = stage === 'shorekeeper-uploading'
  const progressTitle = isShorekeeper
    ? t(
        'box.local-library-archive.shorekeeper-uploading',
        'Uploading and extracting on Shorekeeper...'
      )
    : t(
        'box.local-library-archive.extracting',
        'Extracting selected contents...'
      )
  const currentFile =
    progress.file ??
    (isShorekeeper
      ? t(
          'box.local-library-archive.shorekeeper-preparing',
          'Starting upload to Shorekeeper...'
        )
      : t('box.local-library-archive.preparing', 'Preparing extraction...'))

  return (
    <div className="archiveExtractionProgress">
      <strong>{progressTitle}</strong>
      <ProgressBar
        value={progress.percent}
        size="md"
        showValue
        label={progressTitle}
      />
      <div className="archiveExtractionCurrentFile">
        <span className="archiveExtractionCurrentFileLabel">
          {isShorekeeper
            ? t('box.local-library-archive.shorekeeper-status', 'Status')
            : t(
                'box.local-library-archive.current-file',
                'Currently extracting'
              )}
        </span>
        <ProgressFile value={currentFile} fullPath={progress.file} />
      </div>
    </div>
  )
}

export type ArchiveQueueInfo = {
  position: number
  total: number
  onSkipAll: () => void
}

export function ArchiveQueueBar({
  disabled,
  queue
}: {
  disabled: boolean
  queue: ArchiveQueueInfo
}) {
  const { t } = useTranslation()

  return (
    <div className="archiveQueueBar">
      <span role="status">
        {t(
          'box.local-library-archive.queue-position',
          '{{position}} of {{total}} new items',
          { position: queue.position, total: queue.total }
        )}
      </span>
      <Button
        variant="ghost"
        size="sm"
        onClick={queue.onSkipAll}
        disabled={disabled}
      >
        {t('box.local-library-archive.skip-all', 'Skip all')}
      </Button>
    </div>
  )
}

export function ArchiveDeletePrompt({
  archiveInfo,
  displayArchiveName,
  extractedFolder,
  title
}: {
  archiveInfo: LocalLibraryArchiveInfo | null
  displayArchiveName: string
  extractedFolder: ExtractedFolder | null
  title: string
}) {
  const { t } = useTranslation()

  return (
    <>
      {extractedFolder && (
        <Alert variant="success">
          {t(
            'box.local-library-archive.extracted-to',
            'Extracted to "{{folder}}".',
            { folder: extractedFolder.folderPath }
          )}
        </Alert>
      )}
      <p>
        {archiveInfo?.isMultipart
          ? t(
              'box.local-library-archive.delete-multipart-message',
              'Do you want to delete all {{count}} parts of "{{title}}" now that extraction is complete?',
              { count: archiveInfo.partPaths.length, title }
            )
          : t(
              'box.local-library-archive.delete-message',
              'Do you want to delete the original archive now that extraction is complete?'
            )}
      </p>
      <code className="archivePath">{displayArchiveName}</code>
    </>
  )
}

type ContentModel = {
  archiveInfo: LocalLibraryArchiveInfo | null
  displayArchiveName: string
  error: string
  /** info: a normal next step (e.g. password needed), warning: something failed. */
  errorVariant: 'info' | 'warning'
  extractedFolder: ExtractedFolder | null
  extractionProgress: LocalLibraryArchiveExtractionProgress
  isNestedArchive: boolean
  nestedArchives: LocalLibraryWatchEntry[]
  password: string
  passwordRequired: boolean
  passwordSource: 'saved' | 'entered' | null
  rememberPassword: boolean
  previousArchiveFileName?: string
  previousArchivePath: string | null
  promptCleanupControl: ReactNode
  queue?: ArchiveQueueInfo
  selection: ArchiveContentsSelectionModel
  selectionCleanupControls: ReactNode
  source: 'manual' | 'watcher'
  stage: ArchiveExtractionStage
  title: string
}

type ContentActions = {
  onOpenArchive: (
    archive: LocalLibraryWatchEntry,
    previousArchivePath: string | null
  ) => void
  onPasswordChange: (password: string) => void
  onRememberPasswordChange: (remember: boolean) => void
  /** Enter in the password field: runs the step's primary action. */
  onPasswordSubmit: () => void
  selection: ArchiveContentsSelectionActions
}

function ArchiveStageContent({
  actions,
  model
}: {
  actions: ContentActions
  model: ContentModel
}) {
  switch (model.stage) {
    case 'prompt':
      return (
        <ArchivePrompt
          deletePreviousArchiveControl={model.promptCleanupControl}
          displayArchiveName={model.displayArchiveName}
          isNestedArchive={model.isNestedArchive}
          previousArchiveFileName={model.previousArchiveFileName}
          source={model.source}
          title={model.title}
        />
      )
    case 'multipart-prompt':
    case 'multipart-waiting':
      return model.archiveInfo ? (
        <MultipartArchiveStatus
          archiveInfo={model.archiveInfo}
          displayArchiveName={model.displayArchiveName}
          hideMissingParts={model.error !== ''}
          waiting={model.stage === 'multipart-waiting'}
        />
      ) : null
    case 'nested-selection':
      return model.extractedFolder ? (
        <NestedArchiveCandidates
          archives={model.nestedArchives}
          extractedFolder={model.extractedFolder}
          onOpenArchive={actions.onOpenArchive}
          previousArchivePath={model.previousArchivePath}
        />
      ) : null
    case 'loading':
    case 'extracting':
    case 'shorekeeper-uploading':
    case 'deleting':
      return (
        <ArchiveBusyState
          progress={model.extractionProgress}
          stage={model.stage}
        />
      )
    case 'selection':
      return (
        <ArchiveContentsSelection
          actions={actions.selection}
          cleanupControls={model.selectionCleanupControls}
          isNestedArchive={model.isNestedArchive}
          model={model.selection}
          nestedArchiveTitle={model.title}
          previousArchiveFileName={model.previousArchiveFileName}
        />
      )
    case 'delete-prompt':
      return (
        <ArchiveDeletePrompt
          archiveInfo={model.archiveInfo}
          displayArchiveName={model.displayArchiveName}
          extractedFolder={model.extractedFolder}
          title={model.title}
        />
      )
  }
}

function getActiveStep(stage: ArchiveExtractionStage): number {
  switch (stage) {
    case 'prompt':
    case 'multipart-prompt':
    case 'multipart-waiting':
      return 0
    case 'loading':
    case 'selection':
    case 'nested-selection':
      return 1
    case 'extracting':
    case 'shorekeeper-uploading':
      return 2
    default:
      return 3
  }
}

export function ArchiveExtractionContent({
  actions,
  model
}: {
  actions: ContentActions
  model: ContentModel
}) {
  const { t } = useTranslation()
  const showPassword =
    model.passwordRequired &&
    (model.stage === 'prompt' || model.stage === 'selection')

  const steps = [
    { title: t('box.local-library-archive.step.detect', 'Detect') },
    { title: t('box.local-library-archive.step.choose', 'Choose') },
    { title: t('box.local-library-archive.step.extract', 'Extract') },
    { title: t('box.local-library-archive.step.finish', 'Finish') }
  ]

  return (
    <ModalContent className="archiveExtractionContent">
      <Stepper
        className="archiveStepper"
        steps={steps}
        activeStep={getActiveStep(model.stage)}
      />
      {model.queue && model.queue.total > 1 && (
        <ArchiveQueueBar
          queue={model.queue}
          disabled={
            model.stage === 'loading' ||
            model.stage === 'extracting' ||
            model.stage === 'shorekeeper-uploading' ||
            model.stage === 'deleting'
          }
        />
      )}
      <ArchiveStageContent actions={actions} model={model} />
      {showPassword && (
        <div className="archivePasswordField">
          <TextInputField
            htmlId="archive-extraction-password"
            label={t('box.local-library-archive.password', 'Archive password')}
            value={model.password}
            onChange={actions.onPasswordChange}
            type="password"
            autoComplete="off"
            autoFocus
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                event.preventDefault()
                actions.onPasswordSubmit()
              }
            }}
          />
          <FormControlLabel
            className="archiveDeletePreviousLabel"
            control={
              <Checkbox
                className="archiveDeletePreviousCheckbox"
                checked={model.rememberPassword}
                onChange={(event) =>
                  actions.onRememberPasswordChange(event.target.checked)
                }
                size="small"
              />
            }
            label={t(
              'box.local-library-archive.remember-password',
              'Remember this password'
            )}
          />
        </div>
      )}
      {model.error && <Alert variant={model.errorVariant}>{model.error}</Alert>}
    </ModalContent>
  )
}

type FooterActions = {
  onCancel: () => void
  onCancelExtraction: () => void
  /** Dismiss the "stop extraction?" question and keep going. */
  onKeepExtracting: () => void
  /** Answer "yes" to the "stop extraction?" question. */
  onConfirmStop: () => void
  onCheckParts: () => void
  onDeleteArchive: () => void
  onExtractSelection: () => void
  onFinish: () => void
  onPrepareArchive: () => void
  onUploadToShorekeeper?: () => void
  onUseAvailableParts: () => void
  onUseFolderAsIs: () => void
  onWaitForParts: () => void
}

export function ArchiveExtractionFooter({
  actions,
  archiveInfo,
  canExtractSelection,
  canUploadToShorekeeper,
  cancelLocked,
  confirmingStop,
  extractBlockedReason,
  failed,
  isBusy,
  passwordMissing,
  queued,
  stage
}: {
  actions: FooterActions
  archiveInfo: LocalLibraryArchiveInfo | null
  canExtractSelection: boolean
  canUploadToShorekeeper?: boolean
  /** The running job can no longer be stopped (e.g. Shorekeeper is extracting). */
  cancelLocked?: boolean
  /** Stopping a long extraction asks first; this shows that question. */
  confirmingStop?: boolean
  /** The last attempt failed (a password prompt is not a failure). */
  failed: boolean
  /** Why "Extract Selected" is disabled, when the user can't fix it by typing. */
  extractBlockedReason?: string
  isBusy: boolean
  passwordMissing: boolean
  /** Part of a batch of new items: Cancel reads "Skip". */
  queued?: boolean
  stage: ArchiveExtractionStage
}) {
  const { t } = useTranslation()

  if (stage === 'extracting' && confirmingStop) {
    return (
      <ModalFooter className="archiveFooter">
        <p className="archiveFooterHint" role="alert">
          {t(
            'box.local-library-archive.stop-confirm',
            'Stop extracting? Everything extracted so far will be discarded.'
          )}
        </p>
        <Button variant="secondary" onClick={actions.onKeepExtracting}>
          {t('box.local-library-archive.keep-extracting', 'Keep extracting')}
        </Button>
        <Button variant="danger" onClick={actions.onConfirmStop}>
          {t('box.local-library-archive.stop-extraction', 'Stop extraction')}
        </Button>
      </ModalFooter>
    )
  }

  return (
    <ModalFooter className="archiveFooter">
      {stage === 'selection' && extractBlockedReason && (
        <p className="archiveFooterHint" id="archive-extract-blocked">
          {extractBlockedReason}
        </p>
      )}
      {stage !== 'delete-prompt' && (
        <Button
          variant="secondary"
          onClick={
            stage === 'extracting' || stage === 'shorekeeper-uploading'
              ? actions.onCancelExtraction
              : actions.onCancel
          }
          disabled={
            cancelLocked ||
            (isBusy &&
              stage !== 'extracting' &&
              stage !== 'shorekeeper-uploading')
          }
        >
          {stage === 'extracting'
            ? t('box.local-library-archive.stop-extraction', 'Stop extraction')
            : stage === 'shorekeeper-uploading'
              ? t(
                  'box.local-library-archive.stop-shorekeeper-upload',
                  'Cancel upload'
                )
              : queued && stage === 'prompt'
                ? t('box.local-library-archive.skip', 'Skip')
                : t('button.cancel', 'Cancel')}
        </Button>
      )}
      {stage === 'prompt' && (
        <>
          {canUploadToShorekeeper && actions.onUploadToShorekeeper && (
            <Button
              variant="secondary"
              icon={<CloudUpload size={15} />}
              onClick={actions.onUploadToShorekeeper}
              disabled={passwordMissing}
            >
              {t(
                'box.local-library-archive.upload-to-shorekeeper',
                'Upload & extract on Shorekeeper'
              )}
            </Button>
          )}
          <Button
            variant="primary"
            onClick={actions.onPrepareArchive}
            disabled={passwordMissing}
          >
            {failed
              ? t('button.retry', 'Retry')
              : canUploadToShorekeeper
                ? t('box.local-library-archive.extract-here', 'Extract here')
                : t('box.extract', 'Extract')}
          </Button>
        </>
      )}
      {stage === 'multipart-prompt' && archiveInfo && (
        <>
          <Button variant="secondary" onClick={actions.onUseAvailableParts}>
            {t(
              'box.local-library-archive.use-available-parts',
              'Use available parts'
            )}
          </Button>
          <Button variant="primary" onClick={actions.onWaitForParts}>
            {t(
              'box.local-library-archive.wait-for-parts',
              'Wait for more parts'
            )}
          </Button>
        </>
      )}
      {stage === 'multipart-waiting' && (
        <Button variant="primary" onClick={actions.onCheckParts}>
          {t(
            'box.local-library-archive.check-available-parts',
            'Check available parts'
          )}
        </Button>
      )}
      {stage === 'nested-selection' && (
        <Button variant="primary" onClick={actions.onUseFolderAsIs}>
          {t('box.local-library-archive.use-folder-as-is', 'Use folder as-is')}
        </Button>
      )}
      {stage === 'selection' && (
        <Button
          variant="primary"
          onClick={actions.onExtractSelection}
          disabled={!canExtractSelection}
          aria-describedby={
            extractBlockedReason ? 'archive-extract-blocked' : undefined
          }
        >
          {t('box.extract-selected', 'Extract Selected')}
        </Button>
      )}
      {stage === 'delete-prompt' && (
        <>
          <Button variant="secondary" onClick={actions.onFinish}>
            {t('box.local-library-archive.keep-archive', 'Keep Archive')}
          </Button>
          <Button variant="danger" onClick={actions.onDeleteArchive}>
            {t('box.local-library-archive.delete-archive', 'Delete Archive')}
          </Button>
        </>
      )}
    </ModalFooter>
  )
}
