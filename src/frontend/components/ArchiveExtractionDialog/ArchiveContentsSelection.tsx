import { useMemo, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import { Check, Info, TriangleAlert } from 'lucide-react'
import { useDisplayUnits } from 'frontend/state/DisplayUnits'
import { formatSize } from 'common/format'
import {
  PathSelectionBox,
  TextInputField,
  Alert,
  Button,
  Icon
} from 'frontend/components/UI'
import { ArchiveTreeItem, type ArchiveTreeNode } from './ArchiveTree'
import { summarizeSelection } from './logic'
import type { ArchiveSpaceState } from './useArchiveSpaceCheck'

export type ArchiveContentsSelectionModel = {
  defaultDestinationDirectory?: string
  destinationDirectory: string
  destinationDirectoryValid: boolean
  finalRootPath: string | null
  folderName: string
  folderNameValid: boolean
  nameEncoding?: 'cp932'
  passwordSource: 'saved' | 'entered' | null
  selectedPaths: Set<string>
  /** Entries "Select all" would pick (everything, or the final folder). */
  selectableCount: number
  /** How many of those are currently selected. */
  selectedCount: number
  space: ArchiveSpaceState
  tree: ArchiveTreeNode[]
}

export type ArchiveContentsSelectionActions = {
  onDestinationDirectoryChange: (path: string) => void
  onFolderNameChange: (name: string) => void
  onSelectFinalRoot: (node: ArchiveTreeNode) => void
  onSelectAll: () => void
  onSelectNone: () => void
  onTogglePaths: (paths: string[], selected: boolean) => void
  onUseAutomaticRoot: () => void
}

type Props = {
  actions: ArchiveContentsSelectionActions
  cleanupControls: ReactNode
  isNestedArchive: boolean
  model: ArchiveContentsSelectionModel
  nestedArchiveTitle: string
  previousArchiveFileName?: string
}

function getFinalFolderPath(directory: string, folderName: string): string {
  const trimmedDirectory = directory.replace(/[\\/]+$/, '')
  const separator =
    directory.lastIndexOf('\\') > directory.lastIndexOf('/') ? '\\' : '/'
  return `${trimmedDirectory}${separator}${folderName.trim()}`
}

function ArchiveOutputSettings({
  actions,
  isNestedArchive,
  model
}: {
  actions: ArchiveContentsSelectionActions
  isNestedArchive: boolean
  model: ArchiveContentsSelectionModel
}) {
  const { t } = useTranslation()
  const showOutputPreview =
    isNestedArchive && model.destinationDirectoryValid && model.folderNameValid

  return (
    <section
      className="archiveOutputSettings"
      aria-labelledby="archive-output-settings-label"
    >
      <div className="archiveOutputSettingsHeader">
        <strong id="archive-output-settings-label">
          {t('box.local-library-archive.output-location', 'Output location')}
        </strong>
        <span>
          {t(
            'box.local-library-archive.output-location-help',
            'Choose the parent directory and name for the extracted game.'
          )}
        </span>
      </div>

      {isNestedArchive && (
        <PathSelectionBox
          htmlId="archive-extraction-destination"
          type="directory"
          path={model.destinationDirectory}
          onPathChange={actions.onDestinationDirectoryChange}
          pathDialogTitle={t(
            'box.local-library-archive.destination-dialog',
            'Select extraction destination'
          )}
          pathDialogDefaultPath={
            model.destinationDirectory || model.defaultDestinationDirectory
          }
          placeholder={t(
            'box.local-library-archive.destination-placeholder',
            'Select where to create the final game folder...'
          )}
          label={t('box.local-library-archive.destination', 'Parent directory')}
          afterInput={
            <span className="smallMessage">
              {t(
                'box.local-library-archive.destination-help',
                'Choose any directory outside the temporary archive folder.'
              )}
            </span>
          }
          noDeleteButton
        />
      )}

      {!model.destinationDirectoryValid && (
        <Alert variant="warning">
          {t(
            'box.local-library-archive.destination-required',
            'Choose an extraction destination.'
          )}
        </Alert>
      )}

      <TextInputField
        htmlId="archive-extraction-folder-name"
        label={t('box.local-library-archive.folder-name', 'Final folder name')}
        value={model.folderName}
        onChange={actions.onFolderNameChange}
        warning={
          model.folderNameValid
            ? undefined
            : t(
                'box.local-library-archive.invalid-folder-name',
                'Enter a valid folder name.'
              )
        }
      />

      {showOutputPreview && (
        <div className="archiveOutputPreview" role="status">
          <span>
            {t('box.local-library-archive.output-preview', 'Final game folder')}
          </span>
          <code>
            {getFinalFolderPath(model.destinationDirectory, model.folderName)}
          </code>
        </div>
      )}
    </section>
  )
}

function ArchiveSpaceLine({ space }: { space: ArchiveSpaceState }) {
  const { t } = useTranslation()
  const units = useDisplayUnits((state) => state.units)

  // Reserve the row while the first answer is on its way so nothing shifts.
  if (space.status === 'pending') {
    return <div className="archiveSpaceLine" aria-hidden />
  }
  if (space.status !== 'ready' || !space.result) {
    return null
  }

  const { requiredBytes, freeBytes, enough } = space.result
  const needed = formatSize(requiredBytes, units)
  const free = formatSize(freeBytes, units)

  return (
    <div
      className={
        enough
          ? 'archiveSpaceLine'
          : 'archiveSpaceLine archiveSpaceLine--insufficient'
      }
      role="status"
    >
      {!enough && <Icon glyph={TriangleAlert} size="md" />}
      <span>
        {/* When space is short the footer explains why Extract is disabled;
            here the same numbers just turn red to avoid saying it twice. */}
        {t(
          'box.local-library-archive.space-ok',
          'Needs {{needed}} · {{free}} free',
          { needed, free }
        )}
      </span>
    </div>
  )
}

function ArchiveSelectionSummaryText({
  summary
}: {
  summary: ReturnType<typeof summarizeSelection>
}) {
  const { t } = useTranslation()
  const units = useDisplayUnits((state) => state.units)

  return (
    <span className="archiveSelectionSummary" aria-live="polite">
      {t('box.local-library-archive.selection-summary', {
        count: summary.selectedFiles,
        size: formatSize(summary.selectedBytes, units),
        defaultValue_one: '{{count}} file · {{size}} selected',
        defaultValue_other: '{{count}} files · {{size}} selected'
      })}
    </span>
  )
}

export function ArchiveContentsSelection({
  actions,
  cleanupControls,
  isNestedArchive,
  model,
  nestedArchiveTitle,
  previousArchiveFileName
}: Props) {
  const { t } = useTranslation()
  const summary = useMemo(
    () => summarizeSelection(model.tree, model.selectedPaths),
    [model.tree, model.selectedPaths]
  )
  const allSelected = model.selectableCount === model.selectedCount

  return (
    <>
      {isNestedArchive && (
        <Alert variant="info">
          {t(
            'box.local-library-archive.nested-selection-message',
            'Heroic opened "{{title}}" from "{{archive}}". Choose the contents to extract.',
            {
              title: nestedArchiveTitle,
              archive: previousArchiveFileName
            }
          )}
        </Alert>
      )}

      {model.nameEncoding === 'cp932' && (
        <p className="archiveNote">
          <Icon glyph={Info} size="md" />
          <span>
            {t(
              'box.local-library-archive.names-converted',
              'File names were converted from Japanese (Shift-JIS).'
            )}
          </span>
        </p>
      )}

      {model.passwordSource === 'saved' && (
        <p className="archiveNote">
          <Icon glyph={Info} size="md" />
          <span>
            {t(
              'box.local-library-archive.unlocked-with-saved',
              'Unlocked with a saved password.'
            )}
          </span>
        </p>
      )}

      {cleanupControls}

      <ArchiveOutputSettings
        actions={actions}
        isNestedArchive={isNestedArchive}
        model={model}
      />

      <div
        className="archiveFinalRoot"
        role="group"
        aria-labelledby="archive-final-root-label"
      >
        <div className="archiveFinalRootHeader">
          <strong id="archive-final-root-label">
            {t('box.local-library-archive.final-folder', 'Final folder')}
          </strong>
          <span>
            {t(
              'box.local-library-archive.final-folder-help',
              'Choose Automatic, or mark a directory in the archive as the final folder.'
            )}
          </span>
        </div>
        <Button
          className="archiveAutomaticRootButton"
          variant={model.finalRootPath === null ? 'primary' : 'secondary'}
          aria-pressed={model.finalRootPath === null}
          icon={
            model.finalRootPath === null ? (
              <Icon glyph={Check} size="sm" />
            ) : undefined
          }
          onClick={actions.onUseAutomaticRoot}
        >
          <span className="archiveAutomaticRootText">
            <strong>
              {t('box.local-library-archive.automatic-folder', 'Automatic')}
            </strong>
            <small>
              {t(
                'box.local-library-archive.automatic-folder-description',
                'Let Heroic choose from the archive structure.'
              )}
            </small>
          </span>
        </Button>
      </div>

      <section
        className="archiveContents"
        aria-labelledby="archive-contents-label"
      >
        <div className="archiveContentsHeader">
          <div className="archiveContentsHeading">
            <strong id="archive-contents-label">
              {t('box.local-library-archive.contents-label', 'Contents')}
            </strong>
            <ArchiveSelectionSummaryText summary={summary} />
          </div>
          <div className="archiveContentsActions">
            <Button
              variant="ghost"
              size="sm"
              onClick={actions.onSelectAll}
              disabled={allSelected}
            >
              {t('box.select-all', 'Select All')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={actions.onSelectNone}
              disabled={model.selectedCount === 0}
            >
              {t('box.unselect-all', 'Unselect All')}
            </Button>
          </div>
        </div>
        <ArchiveSpaceLine space={model.space} />
        <div
          className="archiveTree"
          role="group"
          aria-label={t('box.local-library-archive.contents-label', 'Contents')}
        >
          <ul>
            {model.tree.map((node) => (
              <ArchiveTreeItem
                key={node.path}
                node={node}
                selectedPaths={model.selectedPaths}
                finalRootPath={model.finalRootPath}
                onToggle={actions.onTogglePaths}
                onSelectFinalRoot={actions.onSelectFinalRoot}
              />
            ))}
          </ul>
        </div>
      </section>
    </>
  )
}
