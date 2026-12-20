import { useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { LocalLibraryWatchEntry } from 'common/types'
import useAppSetting from 'frontend/hooks/useAppSetting'
import ContextProvider from 'frontend/state/ContextProvider'
import {
  openInstallGameModal,
  useInstallGameModal
} from 'frontend/state/InstallGameModal'

import ArchiveExtractionDialog from './ArchiveExtractionDialog'
import type { ArchiveBatch } from './ArchiveExtractionDialog/ArchiveBatchDialog'
import type { ArchiveQueueInfo } from './ArchiveExtractionDialog/ArchiveExtractionStages'

type WatchItem = LocalLibraryWatchEntry & {
  individual?: boolean
  uploadError?: string
}

export default function LocalLibraryWatcherHandler() {
  const { t } = useTranslation()
  const { dialogModalOptions, showDialogModal } = useContext(ContextProvider)
  const enableLocalLibraryWatcher = useAppSetting(
    'enableLocalLibraryWatcher',
    true
  )
  const installModalOpen = useInstallGameModal((state) => state.isOpen)
  const [pendingFolders, setPendingFolders] = useState<WatchItem[]>([])
  const [currentFolder, setCurrentFolder] = useState<WatchItem | null>(null)
  // Items of this batch that were already answered, so the prompt can say
  // "2 of 3 new items". Starts over once the queue is empty.
  const [handledCount, setHandledCount] = useState(0)
  const queueTotal =
    handledCount + (currentFolder ? 1 : 0) + pendingFolders.length
  const queuePosition = handledCount + 1

  const finishCurrent = useCallback(() => {
    if (currentFolder?.isArchive)
      void window.api.acknowledgeLibraryArchives([currentFolder.folderPath])
    setHandledCount((count) => count + 1)
    setCurrentFolder(null)
  }, [currentFolder])

  const skipAll = useCallback(() => {
    const skipped = [currentFolder, ...pendingFolders].flatMap((entry) =>
      entry?.isArchive ? [entry.folderPath] : []
    )
    if (skipped.length) void window.api.acknowledgeLibraryArchives(skipped)
    setPendingFolders([])
    setHandledCount(0)
    setCurrentFolder(null)
  }, [currentFolder, pendingFolders])

  const queue = useMemo<ArchiveQueueInfo | undefined>(
    () =>
      queueTotal > 1
        ? { position: queuePosition, total: queueTotal, onSkipAll: skipAll }
        : undefined,
    [queuePosition, queueTotal, skipAll]
  )

  useEffect(() => {
    if (!currentFolder && pendingFolders.length === 0 && handledCount !== 0) {
      setHandledCount(0)
    }
  }, [currentFolder, handledCount, pendingFolders.length])

  useEffect(() => {
    if (!enableLocalLibraryWatcher) {
      return
    }

    let active = true

    const appendPendingFolders = (folders: LocalLibraryWatchEntry[]): void => {
      if (!active || folders.length === 0) {
        return
      }

      setPendingFolders((current) => {
        const currentFolderPaths = new Set(
          current.map((pendingFolder) => pendingFolder.folderPath)
        )
        const newFolders = folders.filter(({ folderPath }) => {
          if (currentFolderPaths.has(folderPath)) return false
          currentFolderPaths.add(folderPath)
          return true
        })

        if (newFolders.length === 0) {
          return current
        }

        return [...current, ...newFolders]
      })
    }

    const drainPendingFolders = (): void => {
      void window.api.drainLocalLibraryWatcherQueue().then(appendPendingFolders)
    }

    const handleFolderAdded = (): void => drainPendingFolders()

    const removeListener: () => void =
      window.api.handleLocalLibraryFolderAdded(handleFolderAdded)
    // Also catch messages missed while the window was hidden or restoring.
    window.addEventListener('focus', drainPendingFolders)
    void window.api
      .drainLocalLibraryWatcherQueue(true)
      .then(appendPendingFolders)

    return () => {
      window.removeEventListener('focus', drainPendingFolders)
      active = false
      removeListener()
    }
  }, [enableLocalLibraryWatcher])

  useEffect(() => {
    if (enableLocalLibraryWatcher) {
      return
    }

    setPendingFolders([])
    setHandledCount(0)
    if (currentFolder && !currentFolder.isArchive) {
      showDialogModal({ showDialog: false })
    }
    setCurrentFolder(null)
  }, [currentFolder, enableLocalLibraryWatcher, showDialogModal])

  useEffect(() => {
    if (
      currentFolder ||
      installModalOpen ||
      dialogModalOptions.showDialog ||
      pendingFolders.length === 0
    ) {
      return
    }

    const [nextFolder, ...remainingFolders] = pendingFolders
    setPendingFolders(remainingFolders)
    setCurrentFolder(nextFolder)
  }, [
    currentFolder,
    dialogModalOptions.showDialog,
    installModalOpen,
    pendingFolders
  ])

  useEffect(() => {
    if (!currentFolder || currentFolder.isArchive) {
      return
    }

    const closePrompt = () => {
      showDialogModal({ showDialog: false })
      finishCurrent()
    }

    const message = t(
      'box.local-library-folder-added.message',
      'The folder "{{title}}" was added to your watched local library.\n\n{{folderPath}}\n\nDo you want to add it as a game?',
      currentFolder
    )

    showDialogModal({
      title:
        queueTotal > 1
          ? `${t(
              'box.local-library-folder-added.title',
              'New game folder found'
            )} · ${t(
              'box.local-library-archive.queue-position',
              '{{position}} of {{total}} new items',
              { position: queuePosition, total: queueTotal }
            )}`
          : t('box.local-library-folder-added.title', 'New game folder found'),
      message,
      buttons: [
        {
          text: t('add_game', 'Add Game'),
          onClick: () =>
            openInstallGameModal({
              appName: '',
              runner: 'sideload',
              gameInfo: null,
              sideloadTitle: currentFolder.title,
              sideloadDefaultPath: currentFolder.folderPath
            })
        },
        {
          text: t('box.no', 'No')
        },
        ...(queueTotal > 1
          ? [
              {
                text: t('box.local-library-archive.skip-all', 'Skip all'),
                variant: 'ghost' as const,
                onClick: skipAll
              }
            ]
          : [])
      ],
      onClose: closePrompt
    })
  }, [
    currentFolder,
    finishCurrent,
    queuePosition,
    queueTotal,
    showDialogModal,
    skipAll,
    t
  ])

  if (currentFolder?.isArchive) {
    const archives = [currentFolder, ...pendingFolders].filter(
      (entry) => entry.isArchive && !entry.individual
    )
    const finishBatch: ArchiveBatch['onFinish'] = (
      reviewed,
      handled,
      errors
    ) => {
      // Only consume the snapshot the user saw. Later arrivals and
      // ordinary game folders stay in the queue.
      if (handled.size) void window.api.acknowledgeLibraryArchives([...handled])
      const paths = new Set(reviewed.map((entry) => entry.folderPath))
      setPendingFolders((pending) =>
        [currentFolder, ...pending]
          .filter((entry) => !handled.has(entry.folderPath))
          .map((entry) =>
            paths.has(entry.folderPath)
              ? {
                  ...entry,
                  individual: true,
                  uploadError: errors.get(entry.folderPath)
                }
              : entry
          )
      )
      setHandledCount((count) => count + handled.size)
      setCurrentFolder(null)
    }
    return (
      <ArchiveExtractionDialog
        key={currentFolder.folderPath}
        archive={currentFolder}
        uploadError={currentFolder.uploadError}
        batch={
          !currentFolder.individual && archives.length > 1
            ? {
                archives,
                onFinish: finishBatch
              }
            : undefined
        }
        queue={queue}
        onClose={finishCurrent}
        onExtracted={(folder) => {
          setPendingFolders((folders) =>
            folders.filter(
              (pendingFolder) => pendingFolder.folderPath !== folder.folderPath
            )
          )
          void openInstallGameModal({
            appName: '',
            runner: 'sideload',
            gameInfo: null,
            sideloadTitle: folder.title,
            sideloadDefaultPath: folder.folderPath
          })
          finishCurrent()
        }}
      />
    )
  }

  return null
}
