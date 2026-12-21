import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useTranslation } from 'react-i18next'
import { Checkbox, FormControlLabel } from '@mui/material'
import type { ShorekeeperFolderReview } from 'common/types/shorekeeper'
import type { TFunction } from 'i18next'

import type {
  LocalLibraryArchiveExtractionProgress,
  LocalLibraryArchiveInfo,
  LocalLibraryWatchEntry
} from 'common/types'
import {
  DEFAULT_ARCHIVE_PASSWORDS,
  getArchivePart,
  getArchivePasswordCandidates,
  isShorekeeperArchiveName
} from 'common/local_library_archive'
import useAppSetting, {
  APP_SETTING_CHANGED_EVENT
} from 'frontend/hooks/useAppSetting'
import ContextProvider from 'frontend/state/ContextProvider'
import {
  runShorekeeperAction,
  useShorekeeperTransfers
} from 'frontend/state/ShorekeeperTransfers'
import { describeShorekeeperError } from 'frontend/helpers/shorekeeperErrors'
import { formatSize } from 'common/format'
import { useDisplayUnits } from 'frontend/state/DisplayUnits'
import { Modal } from 'frontend/components/UI/Modal'
import {
  buildArchiveTree,
  getAllSelectablePaths,
  getSelectablePaths,
  type ArchiveTreeNode
} from './ArchiveExtractionDialog/ArchiveTree'
import {
  ArchiveExtractionContent,
  ArchiveExtractionFooter,
  ArchiveExtractionHeader,
  type ArchiveExtractionStage,
  type ArchiveQueueInfo
} from './ArchiveExtractionDialog/ArchiveExtractionStages'
import {
  addRememberedPassword,
  isArchivePartsError,
  isIncompleteArchiveError,
  isPasswordError,
  isValidFolderName,
  parseNotEnoughSpaceError,
  shouldConfirmCancel
} from './ArchiveExtractionDialog/logic'
import { useArchiveSpaceCheck } from './ArchiveExtractionDialog/useArchiveSpaceCheck'

import ArchiveBatchDialog, {
  type ArchiveBatch
} from './ArchiveExtractionDialog/ArchiveBatchDialog'

import './ArchiveExtractionDialog/index.css'

type Props = {
  archive: LocalLibraryWatchEntry
  onClose: () => void
  onExtracted: (folder: { folderPath: string; title: string }) => void
  source?: 'manual' | 'watcher'
  /** Set when this archive is one of several new items waiting in the watcher. */
  queue?: ArchiveQueueInfo
  batch?: ArchiveBatch
  uploadError?: string
}

const DEFAULT_PASSWORD_LIST = [...DEFAULT_ARCHIVE_PASSWORDS]

type ExtractedFolder = {
  folderPath: string
  title: string
}

function getArchiveErrorMessage(
  error: unknown,
  t: TFunction,
  fallbackMessage: string,
  hadPassword = false
): string {
  if (isPasswordError(error)) {
    return hadPassword
      ? t(
          'box.local-library-archive.password-wrong',
          'That password did not work. Check it and try again.'
        )
      : t(
          'box.local-library-archive.password-needed',
          'This archive is password protected. Enter the password to continue.'
        )
  }
  if (isIncompleteArchiveError(error)) {
    return t(
      'box.local-library-archive.incomplete',
      'The archive is incomplete. Add the remaining parts and try again.'
    )
  }
  const notEnoughSpace = parseNotEnoughSpaceError(error)
  if (notEnoughSpace) {
    return t(
      'box.local-library-archive.space-insufficient',
      'Not enough space — needs {{needed}}, {{free}} free on this drive',
      notEnoughSpace
    )
  }
  return error instanceof Error ? error.message : fallbackMessage
}

export default function ArchiveExtractionDialog({
  archive,
  onClose,
  onExtracted,
  queue,
  batch,
  uploadError,
  source = 'watcher'
}: Props) {
  const { t } = useTranslation()
  const { refreshLibrary } = useContext(ContextProvider)
  const cancelRequested = useRef(false)
  const cleanup = useRef(new Map<string, string>())
  const deleteOriginal = (path: string) =>
    window.api.deleteLocalLibraryArchive(path, cleanup.current.get(path))
  const extractionStartedAt = useRef<number | null>(null)
  const units = useDisplayUnits((state) => state.units)
  const askToDeleteArchiveAfterExtraction = useAppSetting(
    'askToDeleteArchiveAfterExtraction',
    true
  )
  const shorekeeperEnabled = useAppSetting('shorekeeperEnabled', false)
  const savedPasswords = useAppSetting(
    'archivePasswords',
    DEFAULT_PASSWORD_LIST
  )
  const shorekeeperUploadProgress = useShorekeeperTransfers(
    (state) => state.progress['__shorekeeper_upload__']
  )
  const [prepared, setPrepared] = useState<{
    review: ShorekeeperFolderReview
    cleanupSignature?: string
    archive: LocalLibraryWatchEntry
  }>()
  const [activeArchive, setActiveArchive] = useState(archive)
  const [stage, setStage] = useState<ArchiveExtractionStage>('prompt')
  const [tree, setTree] = useState<ArchiveTreeNode[]>([])
  const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set())
  const [folderName, setFolderName] = useState(activeArchive.title)
  const [destinationDirectory, setDestinationDirectory] = useState(
    activeArchive.extractionDestinationDirectory ?? ''
  )
  const [password, setPassword] = useState('')
  const [passwordRequired, setPasswordRequired] = useState(false)
  const [rememberPassword, setRememberPassword] = useState(true)
  const [passwordSource, setPasswordSource] = useState<
    'saved' | 'entered' | null
  >(null)
  const [archiveInfo, setArchiveInfo] =
    useState<LocalLibraryArchiveInfo | null>(null)
  const [finalRootPath, setFinalRootPath] = useState<string | null>(null)
  const [extractedFolder, setExtractedFolder] =
    useState<ExtractedFolder | null>(null)
  const [extractionProgress, setExtractionProgress] =
    useState<LocalLibraryArchiveExtractionProgress>({ percent: 0 })
  const [nestedArchives, setNestedArchives] = useState<
    LocalLibraryWatchEntry[]
  >([])
  const [previousArchivePath, setPreviousArchivePath] = useState<string | null>(
    null
  )
  const [deletePreviousArchive, setDeletePreviousArchive] = useState(false)
  const [
    deleteNestedArchiveAfterExtraction,
    setDeleteNestedArchiveAfterExtraction
  ] = useState(false)
  const [confirmingStop, setConfirmingStop] = useState(false)
  const [error, setError] = useState('')
  const [errorVariant, setErrorVariant] = useState<'info' | 'warning'>(
    'warning'
  )

  const resetArchiveDialog = useCallback(
    (
      nextArchive: LocalLibraryWatchEntry,
      nextPreviousArchivePath: string | null = null
    ) => {
      setActiveArchive(nextArchive)
      setStage('prompt')
      setTree([])
      setSelectedPaths(new Set())
      setFolderName(nextArchive.title)
      setDestinationDirectory(nextArchive.extractionDestinationDirectory ?? '')
      setPassword('')
      setPasswordRequired(false)
      setPasswordSource(null)
      setArchiveInfo(null)
      setFinalRootPath(null)
      setExtractedFolder(null)
      setExtractionProgress({ percent: 0 })
      setNestedArchives([])
      setPreviousArchivePath(nextPreviousArchivePath)
      setDeletePreviousArchive(false)
      setDeleteNestedArchiveAfterExtraction(false)
      setConfirmingStop(false)
      setError('')
    },
    []
  )

  useEffect(() => {
    resetArchiveDialog(archive)
    if (uploadError) {
      setError(describeShorekeeperError(uploadError, t))
      setPasswordRequired(isPasswordError(new Error(uploadError)))
    }
  }, [archive, resetArchiveDialog, uploadError, t])

  useEffect(
    () =>
      window.api.onLocalLibraryArchiveExtractionProgress(
        (_event, archivePath, progress) => {
          const currentArchivePath =
            archiveInfo?.archivePath ?? activeArchive.folderPath
          if (archivePath === currentArchivePath) {
            setExtractionProgress(progress)
          }
        }
      ),
    [activeArchive.folderPath, archiveInfo?.archivePath]
  )

  const archiveFileName =
    activeArchive.folderPath.split(/[\\/]/).pop() ?? activeArchive.folderPath
  const previousArchiveFileName = previousArchivePath?.split(/[\\/]/).pop()
  const isNestedArchive = previousArchivePath !== null
  const shouldOfferNestedArchiveCleanup =
    isNestedArchive && !activeArchive.cleanupAfterExtractionPath
  const displayArchiveName =
    archiveInfo?.isMultipart || getArchivePart(archiveFileName)
      ? activeArchive.title
      : activeArchive.folderPath

  // The typed password worked: keep it for next time, starting from the list
  // that is in effect now so the default is not lost.
  const rememberEnteredPassword = (value: string) => {
    const effective = getArchivePasswordCandidates(savedPasswords)
    const next = addRememberedPassword(effective, value)
    if (
      next.length === effective.length &&
      next.every((entry, index) => entry === effective[index])
    ) {
      return
    }
    window.api.setSetting({
      appName: 'default',
      key: 'archivePasswords',
      value: next
    })
    window.dispatchEvent(
      new CustomEvent(APP_SETTING_CHANGED_EVENT, {
        detail: { key: 'archivePasswords', value: next }
      })
    )
  }

  const loadArchive = async (archivePath: string) => {
    setStage('loading')
    setError('')

    try {
      const entries = await window.api.listLocalLibraryArchive({
        archivePath,
        password: password || undefined
      })
      const archiveTree = buildArchiveTree(entries)
      const isEncrypted = entries.some((entry) => entry.isEncrypted)
      // An older backend has no such handler: treat that as "unknown".
      const source = isEncrypted
        ? await window.api
            .getLocalLibraryArchivePasswordSource(archivePath)
            .catch(() => null)
        : null
      setTree(archiveTree)
      setSelectedPaths(new Set(getAllSelectablePaths(archiveTree)))
      setPasswordSource(source)
      // A saved password unlocked it, so there is nothing to ask for.
      setPasswordRequired(isEncrypted && source !== 'saved')
      if (isEncrypted && password && source !== 'saved' && rememberPassword) {
        rememberEnteredPassword(password)
      }
      setStage('selection')
    } catch (loadError) {
      if (isPasswordError(loadError)) {
        setPasswordRequired(true)
      }
      setErrorVariant(
        isPasswordError(loadError) && !password ? 'info' : 'warning'
      )
      setError(
        getArchiveErrorMessage(
          loadError,
          t,
          t(
            'box.local-library-archive.read-error',
            'Unable to read the archive.'
          ),
          password.length > 0
        )
      )
      setStage(
        archiveInfo?.isMultipart && isArchivePartsError(loadError)
          ? 'multipart-waiting'
          : 'prompt'
      )
    }
  }

  const inspectArchive = async (
    archiveToInspect = activeArchive
  ): Promise<LocalLibraryArchiveInfo | null> => {
    setStage('loading')
    setError('')

    try {
      const info = await window.api.inspectLocalLibraryArchive(
        archiveToInspect.folderPath
      )
      setArchiveInfo(info)
      return info
    } catch (inspectionError) {
      setErrorVariant('warning')
      setError(
        inspectionError instanceof Error
          ? inspectionError.message
          : t(
              'box.local-library-archive.read-error',
              'Unable to read the archive.'
            )
      )
      setStage('prompt')
      return null
    }
  }

  const prepareArchive = async (archiveToPrepare = activeArchive) => {
    const info = await inspectArchive(archiveToPrepare)
    if (!info) {
      return
    }

    if (info.isMultipart) {
      setStage('multipart-prompt')
      return
    }

    await loadArchive(info.archivePath)
  }

  const openNestedArchive = (
    nestedArchive: LocalLibraryWatchEntry,
    nextPreviousArchivePath: string | null,
    shouldPrepareImmediately = false
  ) => {
    resetArchiveDialog(nestedArchive, nextPreviousArchivePath)
    if (shouldPrepareImmediately) {
      void prepareArchive(nestedArchive)
    }
  }

  const finishWaiting = async () => {
    const info = await inspectArchive()
    if (!info) {
      return
    }

    if (info.missingParts.length > 0) {
      setErrorVariant('warning')
      setError(
        t('box.local-library-archive.multipart-missing', {
          count: info.missingParts.length,
          parts: info.missingParts.join(', '),
          defaultValue_one: 'Part {{parts}} is missing from the folder.',
          defaultValue_other: 'Parts {{parts}} are missing from the folder.'
        })
      )
      setStage('multipart-waiting')
      return
    }

    await loadArchive(info.archivePath)
  }

  const togglePaths = useCallback((paths: string[], selected: boolean) => {
    setSelectedPaths((currentPaths) => {
      const nextPaths = new Set(currentPaths)
      for (const path of paths) {
        if (selected) {
          nextPaths.add(path)
        } else {
          nextPaths.delete(path)
        }
      }
      return nextPaths
    })
  }, [])

  const selectFinalRoot = useCallback((node: ArchiveTreeNode) => {
    setFinalRootPath(node.path)
    setFolderName(node.name)
    setSelectedPaths(new Set(getSelectablePaths(node)))
  }, [])

  const useAutomaticRoot = () => {
    setFinalRootPath(null)
    setSelectedPaths(new Set(getAllSelectablePaths(tree)))
  }

  const deletePreviousArchiveIfRequested = async (): Promise<string | null> => {
    if (!deletePreviousArchive || !previousArchivePath) {
      return previousArchivePath
    }

    await deleteOriginal(previousArchivePath)
    setPreviousArchivePath(null)
    return null
  }

  const deleteNestedArchiveIfRequested = async (
    archivePath: string
  ): Promise<string | null> => {
    if (
      !deleteNestedArchiveAfterExtraction ||
      !shouldOfferNestedArchiveCleanup
    ) {
      return archivePath
    }

    try {
      await deleteOriginal(archivePath)
      return null
    } catch (deletionError) {
      setErrorVariant('warning')
      setError(
        deletionError instanceof Error
          ? deletionError.message
          : t(
              'box.local-library-archive.delete-nested-archive-error',
              'Unable to delete the selected nested archive.'
            )
      )
      return archivePath
    }
  }

  const continueAfterExtraction = async (
    nextExtractedFolder: ExtractedFolder,
    retainedActiveArchivePath: string | null,
    retainedPreviousArchivePath: string | null
  ) => {
    const foundNestedArchives = await window.api
      .findLocalLibraryNestedArchives(nextExtractedFolder.folderPath)
      .catch(() => [])

    if (foundNestedArchives.length > 0) {
      const nextPreviousArchivePath = activeArchive.cleanupAfterExtractionPath
        ? retainedPreviousArchivePath
        : (retainedActiveArchivePath ?? retainedPreviousArchivePath)
      const [nestedArchive] = foundNestedArchives
      if (
        foundNestedArchives.length === 1 &&
        nestedArchive.cleanupAfterExtractionPath
      ) {
        openNestedArchive(nestedArchive, nextPreviousArchivePath, true)
        return
      }

      setNestedArchives(foundNestedArchives)
      setExtractedFolder(nextExtractedFolder)
      setPreviousArchivePath(nextPreviousArchivePath)
      setStage('nested-selection')
      return
    }

    if (
      askToDeleteArchiveAfterExtraction &&
      !activeArchive.cleanupAfterExtractionPath &&
      retainedActiveArchivePath
    ) {
      setExtractedFolder(nextExtractedFolder)
      setStage('delete-prompt')
      return
    }

    onExtracted(nextExtractedFolder)
  }

  const extractArchive = async () => {
    if (
      !isValidFolderName(folderName) ||
      selectedPaths.size === 0 ||
      (isNestedArchive && !destinationDirectory.trim())
    ) {
      return
    }

    setStage('extracting')
    setExtractionProgress({ percent: 0 })
    setError('')
    setConfirmingStop(false)
    cancelRequested.current = false
    extractionStartedAt.current = Date.now()

    try {
      const nextExtractedFolder = await window.api.extractLocalLibraryArchive({
        archivePath: archiveInfo?.archivePath ?? activeArchive.folderPath,
        cleanupPath: activeArchive.cleanupAfterExtractionPath,
        destinationDirectory: destinationDirectory.trim() || undefined,
        destinationName: folderName.trim(),
        password: password || undefined,
        rootPath: finalRootPath ?? undefined,
        selectedPaths: [...selectedPaths]
      })
      const activeArchivePath =
        archiveInfo?.archivePath ?? activeArchive.folderPath
      cleanup.current.set(
        activeArchivePath,
        nextExtractedFolder.cleanupSignature
      )
      // A failed or cancelled inner extraction must leave the outer source intact.
      let retainedPreviousArchivePath = previousArchivePath
      try {
        retainedPreviousArchivePath = await deletePreviousArchiveIfRequested()
      } catch (error) {
        setErrorVariant('warning')
        setError(String(error))
      }
      const retainedActiveArchivePath =
        await deleteNestedArchiveIfRequested(activeArchivePath)
      await continueAfterExtraction(
        nextExtractedFolder,
        retainedActiveArchivePath,
        retainedPreviousArchivePath
      )
    } catch (extractionError) {
      if (
        extractionError instanceof Error &&
        /extraction was cancelled/i.test(extractionError.message)
      ) {
        setStage('selection')
        return
      }
      if (isPasswordError(extractionError)) {
        setPasswordRequired(true)
      }
      setErrorVariant(
        isPasswordError(extractionError) && !password ? 'info' : 'warning'
      )
      setError(
        getArchiveErrorMessage(
          extractionError,
          t,
          t(
            'box.local-library-archive.extract-error',
            'Unable to extract the archive.'
          ),
          password.length > 0
        )
      )
      setStage(
        archiveInfo?.isMultipart && isArchivePartsError(extractionError)
          ? 'multipart-waiting'
          : 'selection'
      )
    }
  }

  // Stopping early is free; after a while the user is asked first.
  const requestStop = () => {
    if (
      stage === 'extracting' &&
      shouldConfirmCancel(extractionStartedAt.current, Date.now())
    ) {
      setConfirmingStop(true)
      return
    }
    cancelExtraction()
  }

  const cancelExtraction = () => {
    setConfirmingStop(false)
    cancelRequested.current = true
    if (stage === 'shorekeeper-uploading') {
      void window.api.shorekeeper.cancelTransfer('__shorekeeper_upload__')
      return
    }
    void window.api.cancelLocalLibraryArchiveExtraction(
      archiveInfo?.archivePath ?? activeArchive.folderPath
    )
  }

  const uploadArchiveToShorekeeper = async () => {
    setStage('shorekeeper-uploading')
    setError('')
    try {
      const targetArchivePath =
        archiveInfo?.archivePath ?? activeArchive.folderPath
      const res = await runShorekeeperAction('__shorekeeper_upload__', () =>
        window.api.shorekeeper.uploadArchive({
          archivePath: targetArchivePath,
          extractOnServer: true,
          reviewFolders: true,
          deleteArchive: true,
          password: password || undefined
        })
      )
      if (res.status === 'cancelled') {
        setStage('prompt')
        return
      }
      if (res.status === 'error') {
        if (isPasswordError(new Error(res.error ?? ''))) {
          setPasswordRequired(true)
        }
        setErrorVariant('warning')
        setError(describeShorekeeperError(res.error, t))
        setStage('prompt')
        return
      }
      if (res.review) {
        setPrepared({
          review: res.review,
          cleanupSignature: res.cleanupSignature,
          archive: { ...activeArchive, folderPath: targetArchivePath }
        })
        setStage('prompt')
        return
      }
      if (res.cleanupSignature)
        cleanup.current.set(targetArchivePath, res.cleanupSignature)
      await refreshLibrary({ library: 'sideload', runInBackground: true })
      if (
        askToDeleteArchiveAfterExtraction &&
        !activeArchive.cleanupAfterExtractionPath
      ) {
        setStage('delete-prompt')
      } else {
        onClose()
      }
    } catch (uploadError) {
      if (isPasswordError(uploadError)) {
        setPasswordRequired(true)
      }
      setErrorVariant('warning')
      setError(describeShorekeeperError(uploadError, t))
      setStage('prompt')
    }
  }

  const finishExtraction = () => {
    if (extractedFolder) {
      onExtracted(extractedFolder)
    } else {
      onClose()
    }
  }

  const useExtractedFolderAsIs = () => {
    if (!extractedFolder) {
      return
    }

    setNestedArchives([])
    if (
      askToDeleteArchiveAfterExtraction &&
      !activeArchive.cleanupAfterExtractionPath
    ) {
      setStage('delete-prompt')
    } else {
      onExtracted(extractedFolder)
    }
  }

  const deleteArchive = async () => {
    setStage('deleting')
    setError('')

    try {
      await deleteOriginal(archiveInfo?.archivePath ?? activeArchive.folderPath)
      finishExtraction()
    } catch (deletionError) {
      setErrorVariant('warning')
      setError(
        deletionError instanceof Error
          ? deletionError.message
          : t(
              'box.local-library-archive.delete-error',
              'Unable to delete the original archive.'
            )
      )
      setStage('delete-prompt')
    }
  }

  const isBusy =
    stage === 'loading' ||
    stage === 'extracting' ||
    stage === 'shorekeeper-uploading' ||
    stage === 'deleting'
  const canUploadToShorekeeper =
    shorekeeperEnabled &&
    !isNestedArchive &&
    isShorekeeperArchiveName(archiveFileName)
  const effectiveProgress: LocalLibraryArchiveExtractionProgress =
    stage === 'shorekeeper-uploading'
      ? {
          percent: shorekeeperUploadProgress?.percent ?? 0,
          file:
            shorekeeperUploadProgress?.status === 'extracting'
              ? t(
                  'shorekeeper.upload.extractingOnServer',
                  'Extracting archive on Shorekeeper…'
                )
              : shorekeeperUploadProgress?.currentFile || archiveFileName
        }
      : extractionProgress
  const folderNameValid = isValidFolderName(folderName)
  const destinationDirectoryValid =
    !isNestedArchive || destinationDirectory.trim().length > 0
  const passwordMissing = passwordRequired && password.length === 0
  // "Select all" respects a chosen final folder: nothing outside it is picked.
  const selectablePaths = useMemo(() => {
    if (finalRootPath) {
      const findNode = (
        nodes: ArchiveTreeNode[]
      ): ArchiveTreeNode | undefined => {
        for (const node of nodes) {
          if (node.path === finalRootPath) {
            return node
          }
          const found = findNode(node.children)
          if (found) {
            return found
          }
        }
        return undefined
      }
      const root = findNode(tree)
      return root ? getSelectablePaths(root) : []
    }
    return getAllSelectablePaths(tree)
  }, [finalRootPath, tree])
  const selectedCount = useMemo(
    () => selectablePaths.filter((path) => selectedPaths.has(path)).length,
    [selectablePaths, selectedPaths]
  )
  const allSelected =
    selectablePaths.length > 0 && selectedCount === selectablePaths.length

  const space = useArchiveSpaceCheck({
    archivePath: archiveInfo?.archivePath ?? activeArchive.folderPath,
    password: password || undefined,
    destinationDirectory: destinationDirectory.trim() || undefined,
    selectedPaths:
      allSelected && !finalRootPath ? undefined : [...selectedPaths],
    enabled: stage === 'selection' && selectedPaths.size > 0
  })
  const notEnoughSpace =
    space.status === 'ready' && space.result?.enough === false
  const extractBlockedReason =
    notEnoughSpace && space.result
      ? t(
          'box.local-library-archive.space-insufficient',
          'Not enough space — needs {{needed}}, {{free}} free on this drive',
          {
            needed: formatSize(space.result.requiredBytes, units),
            free: formatSize(space.result.freeBytes, units)
          }
        )
      : undefined
  const canExtractSelection =
    folderNameValid &&
    destinationDirectoryValid &&
    selectedPaths.size > 0 &&
    !passwordMissing &&
    !notEnoughSpace
  const closeDialog = stage === 'delete-prompt' ? finishExtraction : onClose

  // Enter in the password field does what the primary footer button does.
  const submitPassword = () => {
    if (stage === 'prompt' && !passwordMissing) {
      void prepareArchive()
    } else if (stage === 'selection' && canExtractSelection) {
      void extractArchive()
    }
  }
  const deletePreviousArchiveControl = previousArchivePath && (
    <FormControlLabel
      className="archiveDeletePreviousLabel"
      control={
        <Checkbox
          className="archiveDeletePreviousCheckbox"
          checked={deletePreviousArchive}
          onChange={(event) => setDeletePreviousArchive(event.target.checked)}
          size="small"
        />
      }
      label={t(
        'box.local-library-archive.delete-previous-archive',
        'Delete the previous archive "{{archive}}" when extracting this one',
        { archive: previousArchiveFileName }
      )}
    />
  )
  const deleteNestedArchiveControl = shouldOfferNestedArchiveCleanup && (
    <FormControlLabel
      className="archiveDeletePreviousLabel"
      control={
        <Checkbox
          className="archiveDeletePreviousCheckbox"
          checked={deleteNestedArchiveAfterExtraction}
          onChange={(event) =>
            setDeleteNestedArchiveAfterExtraction(event.target.checked)
          }
          size="small"
        />
      }
      label={t(
        'box.local-library-archive.delete-nested-archive',
        'Delete this nested archive "{{archive}}" after extraction',
        { archive: archiveFileName }
      )}
    />
  )
  const archiveCleanupControls = (deleteNestedArchiveControl ||
    deletePreviousArchiveControl) && (
    <div
      className="archiveCleanupOptions"
      role="group"
      aria-label={t('box.local-library-archive.cleanup-title', 'Cleanup')}
    >
      <strong>{t('box.local-library-archive.cleanup-title', 'Cleanup')}</strong>
      {deleteNestedArchiveControl}
      {deletePreviousArchiveControl}
    </div>
  )

  if (prepared) {
    return (
      <ArchiveBatchDialog
        key={prepared.review.id}
        archives={[prepared.archive]}
        prepared={prepared}
        askToDelete={
          askToDeleteArchiveAfterExtraction &&
          !activeArchive.cleanupAfterExtractionPath
        }
        onFinish={(_, handled) => {
          if (handled.size) onClose()
          else setPrepared(undefined)
        }}
      />
    )
  }

  if (
    batch &&
    shorekeeperEnabled &&
    stage === 'prompt' &&
    !isNestedArchive &&
    !error &&
    !passwordRequired &&
    batch.archives.some((entry) => isShorekeeperArchiveName(entry.folderPath))
  ) {
    return (
      <ArchiveBatchDialog
        {...batch}
        askToDelete={askToDeleteArchiveAfterExtraction}
      />
    )
  }

  return (
    <Modal
      size="lg"
      onClose={closeDialog}
      disableBackdropClose={isBusy}
      disableEscapeKeyDown={isBusy}
      showCloseButton={!isBusy}
      className="ArchiveExtractionDialog"
    >
      <ArchiveExtractionHeader
        isNestedArchive={isNestedArchive}
        stage={stage}
      />
      <ArchiveExtractionContent
        model={{
          archiveInfo,
          displayArchiveName,
          error,
          errorVariant,
          extractedFolder,
          extractionProgress: effectiveProgress,
          isNestedArchive,
          nestedArchives,
          password,
          passwordRequired,
          passwordSource,
          rememberPassword,
          previousArchiveFileName,
          previousArchivePath,
          promptCleanupControl: deletePreviousArchiveControl,
          queue,
          selection: {
            defaultDestinationDirectory:
              activeArchive.extractionDestinationDirectory,
            destinationDirectory,
            destinationDirectoryValid,
            finalRootPath,
            folderName,
            folderNameValid,
            nameEncoding: archiveInfo?.nameEncoding,
            passwordSource,
            selectableCount: selectablePaths.length,
            selectedCount,
            selectedPaths,
            space,
            tree
          },
          selectionCleanupControls: archiveCleanupControls,
          source,
          stage,
          title: activeArchive.title
        }}
        actions={{
          onOpenArchive: openNestedArchive,
          onPasswordChange: setPassword,
          onRememberPasswordChange: setRememberPassword,
          onPasswordSubmit: submitPassword,
          selection: {
            onDestinationDirectoryChange: setDestinationDirectory,
            onFolderNameChange: setFolderName,
            onSelectFinalRoot: selectFinalRoot,
            onSelectAll: () => setSelectedPaths(new Set(selectablePaths)),
            onSelectNone: () => setSelectedPaths(new Set()),
            onTogglePaths: togglePaths,
            onUseAutomaticRoot: useAutomaticRoot
          }
        }}
      />
      <ArchiveExtractionFooter
        stage={stage}
        archiveInfo={archiveInfo}
        canExtractSelection={canExtractSelection}
        canUploadToShorekeeper={canUploadToShorekeeper}
        cancelLocked={
          stage === 'shorekeeper-uploading' &&
          shorekeeperUploadProgress?.status === 'extracting'
        }
        confirmingStop={confirmingStop}
        extractBlockedReason={extractBlockedReason}
        failed={error !== '' && errorVariant === 'warning'}
        isBusy={isBusy}
        passwordMissing={passwordMissing}
        queued={(queue?.total ?? 0) > 1}
        actions={{
          onCancel: onClose,
          onCancelExtraction:
            stage === 'shorekeeper-uploading' ? cancelExtraction : requestStop,
          onConfirmStop: cancelExtraction,
          onKeepExtracting: () => setConfirmingStop(false),
          onCheckParts: () => void finishWaiting(),
          onDeleteArchive: () => void deleteArchive(),
          onExtractSelection: () => void extractArchive(),
          onFinish: finishExtraction,
          onPrepareArchive: () => void prepareArchive(),
          onUploadToShorekeeper: () => void uploadArchiveToShorekeeper(),
          onUseAvailableParts: () =>
            archiveInfo && void loadArchive(archiveInfo.archivePath),
          onUseFolderAsIs: useExtractedFolderAsIs,
          onWaitForParts: () => setStage('multipart-waiting')
        }}
      />
    </Modal>
  )
}
