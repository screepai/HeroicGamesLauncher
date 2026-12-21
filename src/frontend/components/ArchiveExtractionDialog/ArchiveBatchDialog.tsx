import { useContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Checkbox } from '@mui/material'
import { CloudUpload } from 'lucide-react'

import type { ShorekeeperFolderReview } from 'common/types/shorekeeper'
import { isValidFolderName } from './logic'
import type { LocalLibraryWatchEntry } from 'common/types'
import { isShorekeeperArchiveName } from 'common/local_library_archive'
import { Alert, Button, ProgressBar } from 'frontend/components/UI'
import {
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader
} from 'frontend/components/UI/Modal'
import { describeShorekeeperError } from 'frontend/helpers/shorekeeperErrors'
import ContextProvider from 'frontend/state/ContextProvider'
import {
  isShorekeeperTransferActive,
  runShorekeeperAction,
  useShorekeeperTransfers
} from 'frontend/state/ShorekeeperTransfers'

const UPLOAD_KEY = '__shorekeeper_upload__'

type FolderReview = ShorekeeperFolderReview & {
  relativePath: string
  name: string
}

function suggestFolder(review: ShorekeeperFolderReview): FolderReview {
  const root = review.folders[0]
  const exe = root.executable
  const parent = exe?.includes('/') ? exe.slice(0, exe.lastIndexOf('/')) : ''
  const folder = review.folders.find((f) => f.relativePath === parent) ?? root
  return {
    ...review,
    relativePath: folder.relativePath,
    name: folder.relativePath.split('/').pop() || review.destinationName
  }
}

function validName(name: string) {
  return (
    isValidFolderName(name) &&
    !name.startsWith('.') &&
    name.length <= 140 &&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(name)
  )
}

export type ArchiveBatch = {
  archives: LocalLibraryWatchEntry[]
  onFinish: (
    reviewed: LocalLibraryWatchEntry[],
    handled: Set<string>,
    errors: Map<string, string>
  ) => void
}

export default function ArchiveBatchDialog({
  archives,
  onFinish,
  askToDelete,
  prepared
}: ArchiveBatch & {
  askToDelete: boolean
  prepared?: {
    review: ShorekeeperFolderReview
    cleanupSignature?: string
    archive: LocalLibraryWatchEntry
  }
}) {
  const { t } = useTranslation()
  const { refreshLibrary } = useContext(ContextProvider)
  const progress = useShorekeeperTransfers(
    (state) => state.progress[UPLOAD_KEY]
  )
  const busy = useShorekeeperTransfers((state) =>
    isShorekeeperTransferActive(state, UPLOAD_KEY)
  )
  const [excluded, setExcluded] = useState(new Set<string>())
  const [snapshot, setSnapshot] = useState<
    LocalLibraryWatchEntry[] | undefined
  >(prepared ? [prepared.archive] : undefined)
  const [current, setCurrent] = useState('')
  const [completed, setCompleted] = useState(new Set<string>())
  const [errors, setErrors] = useState(new Map<string, string>())
  const [warning, setWarning] = useState('')
  const [stopping, setStopping] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [reviews, setReviews] = useState(
    () =>
      new Map<string, FolderReview>(
        prepared
          ? [[prepared.archive.folderPath, suggestFolder(prepared.review)]]
          : []
      )
  )
  const [publishing, setPublishing] = useState(false)
  const outstanding = useRef(
    new Set<string>(prepared ? [prepared.review.id] : [])
  )
  const stop = useRef(false)
  const cleanup = useRef(
    new Map<string, string>(
      prepared?.cleanupSignature
        ? [[prepared.archive.folderPath, prepared.cleanupSignature]]
        : []
    )
  )
  useEffect(() => {
    stop.current = false
    const pending = outstanding.current
    return () => {
      stop.current = true
      // StrictMode immediately remounts effects. Do not discard a prepared
      // single-archive review on that simulated unmount.
      queueMicrotask(() => {
        if (!stop.current) return
        for (const id of pending)
          void window.api.shorekeeper.finishFolderReview({ id }).catch(() => {})
        pending.clear()
      })
    }
  }, [])

  const items = snapshot ?? archives
  const selected = items.filter(
    ({ folderPath }) =>
      isShorekeeperArchiveName(folderPath) && !excluded.has(folderPath)
  )
  const choosing = !snapshot
  const running = !!current || deleting || publishing
  const reviewing = reviews.size > 0 && !current
  const names = [...reviews.values()].map((r) => r.name.trim().toLowerCase())
  const valid = names.every(validName) && new Set(names).size === names.length
  const updateReview = (path: string, review: FolderReview) => {
    setReviews((prev) => new Map(prev).set(path, review))
    setErrors((prev) => {
      const next = new Map(prev)
      next.delete(path)
      return next
    })
  }
  const finish = () => onFinish(items, completed, errors)
  const skip = () =>
    onFinish(items, new Set(items.map((item) => item.folderPath)), errors)

  const upload = async () => {
    // The backend has one archive transfer slot. Freeze the confirmed list
    // before the first request, including when new downloads finish mid-job.
    setSnapshot(items)
    const successes = new Set<string>()
    for (const { folderPath } of selected) {
      if (stop.current) break
      setCurrent(folderPath)
      try {
        const result = await runShorekeeperAction(UPLOAD_KEY, () =>
          window.api.shorekeeper.uploadArchive({
            archivePath: folderPath,
            extractOnServer: true,
            deleteArchive: true,
            reviewFolders: true
          })
        )
        if (result.status === 'cancelled') break
        if (result.status === 'error') throw new Error(result.error)
        if (result.cleanupSignature)
          cleanup.current.set(folderPath, result.cleanupSignature)
        if (result.review) {
          const review = suggestFolder(result.review)
          if (stop.current) {
            await window.api.shorekeeper.finishFolderReview({ id: review.id })
            break
          }
          outstanding.current.add(review.id)
          setReviews((prev) => new Map(prev).set(folderPath, review))
          continue
        }
        successes.add(folderPath)
        void window.api.acknowledgeLibraryArchives([folderPath])
        setCompleted(new Set(successes))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        setErrors((previous) => new Map(previous).set(folderPath, message))
      }
    }
    if (successes.size) {
      try {
        await refreshLibrary({ library: 'sideload', runInBackground: true })
      } catch (error) {
        setWarning(describeShorekeeperError(error, t))
      }
    }
    setCurrent('')
  }

  const cancel = async () => {
    stop.current = true
    setStopping(true)
    if (progress?.status === 'uploading') {
      try {
        await window.api.shorekeeper.cancelTransfer(UPLOAD_KEY)
      } catch (error) {
        setWarning(describeShorekeeperError(error, t))
      }
    }
  }

  const publish = async () => {
    setPublishing(true)
    const successes = new Set(completed)
    for (const [folderPath, review] of reviews) {
      // Stop batch cancels further uploads, not already prepared folders.
      if (!outstanding.current.has(review.id)) break
      try {
        await window.api.shorekeeper.finishFolderReview({
          id: review.id,
          selection: {
            relativePath: review.relativePath,
            destinationName: review.name.trim()
          }
        })
        outstanding.current.delete(review.id)
        successes.add(folderPath)
        void window.api.acknowledgeLibraryArchives([folderPath])
        setCompleted(new Set(successes))
        setReviews((prev) => {
          const next = new Map(prev)
          next.delete(folderPath)
          return next
        })
        setErrors((prev) => {
          const next = new Map(prev)
          next.delete(folderPath)
          return next
        })
      } catch (error) {
        setErrors((prev) =>
          new Map(prev).set(
            folderPath,
            error instanceof Error ? error.message : String(error)
          )
        )
      }
    }
    if (successes.size > completed.size) {
      try {
        await window.api.shorekeeper.refreshReviewedFolders()
        await refreshLibrary({ library: 'sideload', runInBackground: true })
      } catch (error) {
        setWarning(describeShorekeeperError(error, t))
      }
    }
    setPublishing(false)
  }

  const deleteOriginals = async () => {
    setDeleting(true)
    const failed: string[] = []
    for (const path of completed) {
      try {
        const signature = cleanup.current.get(path)
        if (!signature) {
          failed.push(path)
          continue
        }
        await window.api.deleteLocalLibraryArchive(path, signature)
      } catch {
        failed.push(path)
      }
    }
    setDeleting(false)
    if (!failed.length) return finish()
    setWarning(
      t(
        'box.local-library-archive.delete-error',
        'Unable to delete the original archive.'
      ) +
        ' ' +
        failed.join(', ')
    )
  }

  return (
    <Modal
      size="lg"
      onClose={choosing ? skip : finish}
      onCloseRequest={() => !running}
      showCloseButton={!running}
    >
      <ModalHeader>
        {t(
          'box.local-library-archive.batch-title',
          'New archives ({{total}})',
          { total: items.length }
        )}
      </ModalHeader>
      <ModalContent className="archiveBatch">
        {choosing ? (
          <p>
            {t(
              'box.local-library-archive.batch-help',
              'Choose archives to upload and extract on Shorekeeper. You can review the rest individually.'
            )}
          </p>
        ) : reviewing ? (
          <p>
            {t(
              'box.local-library-archive.review-folders',
              'Choose the folder to keep from each archive. Only its contents will go into the named folder in your Shorekeeper library. Pending folders expire after two hours.'
            )}
          </p>
        ) : (
          <strong role="status">
            {t(
              'box.local-library-archive.batch-progress',
              '{{done}} of {{total}} extracted on Shorekeeper',
              { done: completed.size + reviews.size, total: selected.length }
            )}
          </strong>
        )}
        {current && (
          <div className="archiveBatchProgress">
            <span>{current.split(/[\\/]/).pop()}</span>
            {progress?.status === 'extracting' ? (
              t(
                'shorekeeper.upload.extractingOnServer',
                'Extracting archive on Shorekeeper…'
              )
            ) : (
              <ProgressBar
                value={
                  progress?.status === 'uploading'
                    ? progress.percent
                    : undefined
                }
                showValue
                label={current}
              />
            )}
          </div>
        )}
        <div className="archiveBatchList">
          {items.map(({ folderPath }) => {
            const supported = isShorekeeperArchiveName(folderPath)
            const checked = supported && !excluded.has(folderPath)
            const error = errors.get(folderPath)
            const review = reviews.get(folderPath)
            if (review && reviewing) {
              const folder = review.folders.find(
                (f) => f.relativePath === review.relativePath
              )!
              const outside = review.folders[0].files - folder.files
              const name = review.name.trim()
              const duplicate =
                names.filter((n) => n === name.toLowerCase()).length > 1
              return (
                <div
                  className="archiveBatchRow archiveFolderReview"
                  key={folderPath}
                >
                  <strong>{folderPath.split(/[\\/]/).pop()}</strong>
                  <div className="archiveFolderFields">
                    <label>
                      {t(
                        'box.local-library-archive.folder-source',
                        'Folder to keep'
                      )}
                      <select
                        disabled={publishing}
                        value={review.relativePath}
                        onChange={(e) => {
                          const relativePath = e.target.value
                          updateReview(folderPath, {
                            ...review,
                            relativePath,
                            name:
                              relativePath.split('/').pop() ||
                              review.destinationName
                          })
                        }}
                      >
                        {review.folders.map((f) => (
                          <option key={f.relativePath} value={f.relativePath}>
                            {f.relativePath ||
                              t(
                                'box.local-library-archive.folder-all',
                                'Entire archive'
                              )}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      {t(
                        'box.local-library-archive.folder-destination',
                        'Library folder name'
                      )}
                      <input
                        disabled={publishing}
                        value={review.name}
                        onChange={(e) =>
                          updateReview(folderPath, {
                            ...review,
                            name: e.target.value
                          })
                        }
                      />
                    </label>
                  </div>
                  <small>
                    {folder.executable ||
                      t(
                        'box.local-library-archive.no-exe',
                        'No game executable detected'
                      )}
                    {outside > 0 &&
                      ' · ' +
                        t(
                          'box.local-library-archive.outside-folder',
                          'Files excluded: {{total}}',
                          { total: outside }
                        )}
                  </small>
                  {(!validName(name) || duplicate) && (
                    <small role="alert">
                      {t(
                        'box.local-library-archive.folder-invalid',
                        'Enter a valid, unique folder name.'
                      )}
                    </small>
                  )}
                  {error && (
                    <small role="alert">
                      {describeShorekeeperError(error, t)}
                    </small>
                  )}
                </div>
              )
            }
            return (
              <label
                className="archiveBatchRow"
                key={folderPath}
                title={folderPath}
              >
                <Checkbox
                  size="small"
                  disabled={!choosing || !supported}
                  checked={checked}
                  onChange={() => {
                    const next = new Set(excluded)
                    if (checked) next.add(folderPath)
                    else next.delete(folderPath)
                    setExcluded(next)
                  }}
                />
                <span className="archiveBatchName">
                  {folderPath.split(/[\\/]/).pop()}
                </span>
                {!supported && (
                  <small>
                    {t(
                      'box.local-library-archive.batch-local',
                      'Local extraction only'
                    )}
                  </small>
                )}
                {review && (
                  <small>
                    {t(
                      'box.local-library-archive.ready-review',
                      'Ready to review'
                    )}
                  </small>
                )}
                {completed.has(folderPath) && (
                  <small>
                    {t(
                      'box.local-library-archive.complete-title',
                      'Extraction complete'
                    )}
                  </small>
                )}
                {error !== undefined && (
                  <small role="alert">
                    {describeShorekeeperError(error, t)}
                  </small>
                )}
              </label>
            )
          })}
        </div>
        {warning && <Alert variant="warning">{warning}</Alert>}
        {!choosing &&
          !running &&
          !reviewing &&
          completed.size < items.length && (
            <p>
              {t(
                'box.local-library-archive.batch-remaining',
                'You can review the remaining archives individually.'
              )}
            </p>
          )}
      </ModalContent>
      <ModalFooter>
        {choosing ? (
          <>
            <Button variant="ghost" onClick={skip}>
              {t('box.local-library-archive.skip-all', 'Skip all')}
            </Button>
            <Button variant="secondary" onClick={finish}>
              {t(
                'box.local-library-archive.batch-review',
                'Review individually'
              )}
            </Button>
            <Button
              icon={<CloudUpload size={15} />}
              disabled={!selected.length || busy}
              onClick={() => void upload()}
            >
              {t(
                'box.local-library-archive.batch-upload',
                'Upload & extract on Shorekeeper ({{total}})',
                { total: selected.length }
              )}
            </Button>
          </>
        ) : current ? (
          <Button
            variant="secondary"
            disabled={stopping}
            onClick={() => void cancel()}
          >
            {stopping
              ? t('box.local-library-archive.batch-stopping', 'Stopping…')
              : t('box.local-library-archive.batch-stop', 'Stop batch')}
          </Button>
        ) : reviewing || publishing ? (
          <>
            <Button variant="secondary" disabled={publishing} onClick={finish}>
              {t(
                'box.local-library-archive.review-cancel',
                'Discard pending folders'
              )}
            </Button>
            <Button
              disabled={!valid || publishing}
              onClick={() => void publish()}
            >
              {publishing
                ? t('box.local-library-archive.publishing', 'Saving folders…')
                : t(
                    'box.local-library-archive.publish',
                    'Save folders ({{total}})',
                    { total: reviews.size }
                  )}
            </Button>
          </>
        ) : (
          <>
            <Button disabled={deleting} onClick={finish}>
              {t('box.local-library-archive.batch-continue', 'Continue')}
            </Button>
            {askToDelete && completed.size > 0 && !warning && (
              <Button
                variant="danger"
                disabled={deleting}
                onClick={() => void deleteOriginals()}
              >
                {t(
                  'box.local-library-archive.batch-delete',
                  'Delete successfully extracted local archives ({{total}})',
                  { total: completed.size }
                )}
              </Button>
            )}
          </>
        )}
      </ModalFooter>
    </Modal>
  )
}
