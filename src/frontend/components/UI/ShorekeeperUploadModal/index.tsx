import { DragEvent, useContext, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Upload, X } from 'lucide-react'
import { formatSize } from 'common/format'
import { isShorekeeperArchiveName } from 'common/local_library_archive'
import {
  Alert,
  Button,
  PathSelectionBox,
  TextInputField,
  ToggleSwitch
} from 'frontend/components/UI'
import {
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader
} from 'frontend/components/UI/Modal'
import ContextProvider from 'frontend/state/ContextProvider'
import { useDisplayUnits } from 'frontend/state/DisplayUnits'
import {
  isShorekeeperTransferActive,
  runShorekeeperAction,
  useShorekeeperTransfers
} from 'frontend/state/ShorekeeperTransfers'
import { describeShorekeeperError } from 'frontend/helpers/shorekeeperErrors'
import './index.css'

const UPLOAD_KEY = '__shorekeeper_upload__'
const hasFiles = (event: DragEvent) =>
  Array.from(event.dataTransfer?.types ?? []).includes('Files')

interface Props {
  onClose: () => void
}

export default function ShorekeeperUploadModal({ onClose }: Props) {
  const { t } = useTranslation()
  const { refreshLibrary } = useContext(ContextProvider)
  const units = useDisplayUnits((state) => state.units)

  const [archivePath, setArchivePath] = useState('')
  const [extractOnServer, setExtractOnServer] = useState(true)
  const [deleteArchive, setDeleteArchive] = useState(true)
  const [password, setPassword] = useState('')
  const [feedback, setFeedback] = useState<{
    tone: 'success' | 'error' | 'info'
    text: string
  } | null>(null)

  const [dragging, setDragging] = useState(false)
  const [cancelPending, setCancelPending] = useState(false)
  const dragDepth = useRef(0)

  const progress = useShorekeeperTransfers(
    (state) => state.progress[UPLOAD_KEY]
  )
  const busy = useShorekeeperTransfers((state) =>
    isShorekeeperTransferActive(state, UPLOAD_KEY)
  )

  const handleCancel = async () => {
    setCancelPending(true)
    try {
      await window.api.shorekeeper.cancelTransfer(UPLOAD_KEY)
    } catch (error) {
      setFeedback({ tone: 'error', text: describeShorekeeperError(error, t) })
    } finally {
      setCancelPending(false)
    }
  }

  const handleDragEnter = (event: DragEvent) => {
    if (busy || !hasFiles(event)) return
    event.preventDefault()
    dragDepth.current += 1
    setDragging(true)
  }

  const handleDragOver = (event: DragEvent) => {
    if (busy || !hasFiles(event)) return
    event.preventDefault()
  }

  const handleDragLeave = (event: DragEvent) => {
    if (busy || !hasFiles(event)) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }

  const handleDrop = (event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    if (busy) return
    const file = event.dataTransfer.files[0]
    if (!file) return
    const path = window.api.shorekeeper.getPathForFile(file)
    if (path && isShorekeeperArchiveName(file.name)) {
      setArchivePath(path)
      setFeedback(null)
    } else {
      setFeedback({
        tone: 'error',
        text: t(
          'shorekeeper.upload.dropUnsupported',
          'That file isn’t a supported archive. Use .zip, .7z, .rar, .tar.gz or .tar.xz.'
        )
      })
    }
  }

  const handleUpload = async () => {
    if (!archivePath.trim()) return
    setFeedback(null)
    try {
      const res = await runShorekeeperAction(UPLOAD_KEY, () =>
        window.api.shorekeeper.uploadArchive({
          archivePath: archivePath.trim(),
          extractOnServer,
          deleteArchive: extractOnServer && deleteArchive,
          password: password || undefined
        })
      )
      if (res.status === 'done') {
        await refreshLibrary({ library: 'sideload', runInBackground: true })
        setFeedback({
          tone: 'success',
          text: res.extracted
            ? t(
                'shorekeeper.upload.extractedSuccess',
                'Uploaded and extracted "{{title}}" on Shorekeeper. Ready for direct NAS play or local caching on all clients.',
                { title: res.extracted.title }
              )
            : t(
                'shorekeeper.upload.uploadedSuccess',
                'Uploaded "{{title}}" to Shorekeeper. All Heroic clients will pick it up on sync.',
                { title: res.uploaded?.title ?? archivePath }
              )
        })
        setArchivePath('')
        setPassword('')
      } else if (res.status === 'cancelled') {
        setFeedback({
          tone: 'info',
          text: t('shorekeeper.upload.cancelled', 'Upload cancelled.')
        })
      } else {
        setFeedback({
          tone: 'error',
          text: describeShorekeeperError(res.error, t)
        })
      }
    } catch (error) {
      setFeedback({
        tone: 'error',
        text: describeShorekeeperError(error, t)
      })
    }
  }

  return (
    <Modal
      onClose={busy ? () => undefined : onClose}
      showCloseButton={!busy}
      size="md"
    >
      <ModalHeader>
        {t('shorekeeper.upload.title', 'Upload archive to Shorekeeper')}
      </ModalHeader>
      <ModalContent>
        <div
          className="shorekeeperUploadModal"
          onDragEnter={handleDragEnter}
          onDragOver={handleDragOver}
          onDragLeave={handleDragLeave}
          onDrop={handleDrop}
        >
          <PathSelectionBox
            htmlId="shorekeeperArchivePath"
            label={t(
              'shorekeeper.upload.selectArchive',
              'Visual novel archive (.zip, .7z, .rar, .tar.gz, .tar.xz)'
            )}
            path={archivePath}
            onPathChange={setArchivePath}
            type="file"
            pathDialogTitle={t(
              'shorekeeper.upload.chooseArchive',
              'Choose archive to upload to Shorekeeper'
            )}
            pathDialogFilters={[
              {
                name: t('shorekeeper.upload.archiveFilter', 'Archives'),
                extensions: ['zip', '7z', '001', 'rar', 'gz', 'xz']
              }
            ]}
          />
          {!archivePath.trim() && (
            <div
              className={
                dragging
                  ? 'shorekeeperUploadModal__drop shorekeeperUploadModal__drop--active'
                  : 'shorekeeperUploadModal__drop'
              }
            >
              <Upload size={20} aria-hidden="true" />
              <span>
                {t(
                  'shorekeeper.upload.dropHint',
                  '…or drop an archive file here'
                )}
              </span>
            </div>
          )}

          <ToggleSwitch
            htmlId="shorekeeperExtractAfterUpload"
            value={extractOnServer}
            disabled={busy}
            handleChange={() => setExtractOnServer((prev) => !prev)}
            title={t(
              'shorekeeper.upload.extractOnServer',
              'Extract on Shorekeeper after upload'
            )}
            description={t(
              'shorekeeper.upload.extractOnServerDesc',
              'Unpacks the archive on the NAS so every Heroic client can play directly over SMB/NFS or download files without extracting locally.'
            )}
          />

          {extractOnServer && (
            <>
              <ToggleSwitch
                htmlId="shorekeeperDeleteArchiveAfterExtract"
                value={deleteArchive}
                disabled={busy}
                handleChange={() => setDeleteArchive((prev) => !prev)}
                title={t(
                  'shorekeeper.upload.deleteArchive',
                  'Delete archive on Shorekeeper after extraction'
                )}
              />
              <TextInputField
                htmlId="shorekeeperArchivePassword"
                label={t(
                  'shorekeeper.upload.password',
                  'Archive password (optional)'
                )}
                placeholder={t(
                  'shorekeeper.upload.passwordPlaceholder',
                  'Leave blank: saved passwords are tried automatically'
                )}
                type="password"
                value={password}
                disabled={busy}
                onChange={setPassword}
              />
            </>
          )}

          {progress &&
            (progress.status === 'uploading' ||
              progress.status === 'extracting') && (
              <div className="shorekeeperUploadModal__progress">
                <div className="shorekeeperUploadModal__metaRow">
                  <span className="shorekeeperUploadModal__meta">
                    {progress.status === 'extracting'
                      ? t(
                          'shorekeeper.upload.extractingOnServer',
                          'Extracting archive on Shorekeeper…'
                        )
                      : t(
                          'shorekeeper.upload.uploadingProgress',
                          'Uploading… {{percent}}% ({{sent}} / {{total}})',
                          {
                            percent: progress.percent,
                            sent: formatSize(progress.downloadedBytes, units),
                            total: formatSize(progress.totalBytes, units)
                          }
                        )}
                  </span>
                  {progress.status === 'uploading' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      icon={<X size={15} />}
                      disabled={cancelPending}
                      onClick={() => void handleCancel()}
                    >
                      {t('shorekeeper.transfer.cancel', 'Cancel transfer')}
                    </Button>
                  )}
                </div>
                <div
                  className="shorekeeperUploadModal__track"
                  role="progressbar"
                  aria-label={t(
                    'shorekeeper.upload.progressLabel',
                    'Shorekeeper archive upload progress'
                  )}
                  aria-valuenow={progress.percent}
                  aria-valuemin={0}
                  aria-valuemax={100}
                >
                  <div
                    className="shorekeeperUploadModal__fill"
                    style={{ width: `${progress.percent}%` }}
                  />
                </div>
              </div>
            )}

          {feedback && <Alert variant={feedback.tone}>{feedback.text}</Alert>}
        </div>
      </ModalContent>
      <ModalFooter>
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          {t('button.close', 'Close')}
        </Button>
        <Button
          variant="primary"
          icon={<Upload size={15} />}
          disabled={busy || !archivePath.trim()}
          onClick={() => void handleUpload()}
        >
          {busy
            ? t('shorekeeper.upload.working', 'Working…')
            : t('shorekeeper.upload.submit', 'Upload to Shorekeeper')}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
