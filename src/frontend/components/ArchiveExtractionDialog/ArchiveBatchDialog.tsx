import { useContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Checkbox } from '@mui/material'
import { CloudUpload } from 'lucide-react'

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
  askToDelete
}: ArchiveBatch & { askToDelete: boolean }) {
  const { t } = useTranslation()
  const { refreshLibrary } = useContext(ContextProvider)
  const progress = useShorekeeperTransfers(
    (state) => state.progress[UPLOAD_KEY]
  )
  const busy = useShorekeeperTransfers((state) =>
    isShorekeeperTransferActive(state, UPLOAD_KEY)
  )
  const [excluded, setExcluded] = useState(new Set<string>())
  const [snapshot, setSnapshot] = useState<LocalLibraryWatchEntry[]>()
  const [current, setCurrent] = useState('')
  const [completed, setCompleted] = useState(new Set<string>())
  const [errors, setErrors] = useState(new Map<string, string>())
  const [warning, setWarning] = useState('')
  const [stopping, setStopping] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const stop = useRef(false)
  const cleanup = useRef(new Map<string, string>())
  useEffect(() => {
    stop.current = false
    return () => {
      stop.current = true
    }
  }, [])

  const items = snapshot ?? archives
  const selected = items.filter(
    ({ folderPath }) =>
      isShorekeeperArchiveName(folderPath) && !excluded.has(folderPath)
  )
  const choosing = !snapshot
  const running = !!current || deleting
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
            deleteArchive: true
          })
        )
        if (result.status === 'cancelled') break
        if (result.status === 'error') throw new Error(result.error)
        if (result.cleanupSignature)
          cleanup.current.set(folderPath, result.cleanupSignature)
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

  const deleteOriginals = async () => {
    setDeleting(true)
    const failed: string[] = []
    for (const path of completed) {
      try {
        await window.api.deleteLocalLibraryArchive(
          path,
          cleanup.current.get(path)
        )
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
        ) : (
          <strong role="status">
            {t(
              'box.local-library-archive.batch-progress',
              '{{done}} of {{total}} extracted on Shorekeeper',
              { done: completed.size, total: selected.length }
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
        {!choosing && !running && completed.size < items.length && (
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
