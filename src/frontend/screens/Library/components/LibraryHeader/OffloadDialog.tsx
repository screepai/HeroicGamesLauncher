import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties
} from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { HardDriveUpload } from 'lucide-react'
import type {
  ShorekeeperOffloadCandidate,
  ShorekeeperOffloadStep
} from 'common/types/shorekeeper'
import { formatSize } from 'common/format'
import {
  Alert,
  Badge,
  Button,
  CachedImage,
  EmptyState,
  Skeleton
} from 'frontend/components/UI'
import Checkbox from 'frontend/components/UI/Checkbox'
import {
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader
} from 'frontend/components/UI/Modal'
import { getIntlLocale } from 'frontend/helpers'
import { describeShorekeeperError } from 'frontend/helpers/shorekeeperErrors'
import ContextProvider from 'frontend/state/ContextProvider'
import { runShorekeeperAction } from 'frontend/state/ShorekeeperTransfers'
import { readGameRuntime } from 'frontend/screens/Game/useGameRuntime'
import { useDisplayUnits } from 'frontend/state/DisplayUnits'
import fallbackImage from 'frontend/assets/heroic_card.jpg'
import {
  OFFLOAD_STEPS,
  getDefaultOffloadSelection,
  keepOffloadSelection,
  getOffloadStepIndex,
  resultToStatus,
  sumSelectedBytes,
  summarizeOffload,
  type OffloadItemStatus
} from './offloadModel'
import './OffloadDialog.css'

type Props = {
  onClose: () => void
}

type Phase = 'loading' | 'error' | 'select' | 'running' | 'finished'

function getStepLabel(
  t: TFunction,
  step: ShorekeeperOffloadStep,
  percent?: number
): string {
  switch (step) {
    case 'preflight':
      return t('shorekeeper.offload.step.preflight', 'Getting ready…')
    case 'uploading':
      return typeof percent === 'number'
        ? t(
            'shorekeeper.offload.step.uploadingPercent',
            'Uploading {{percent}}%',
            {
              percent: Math.round(percent)
            }
          )
        : t('shorekeeper.offload.step.uploading', 'Uploading…')
    case 'verifying':
      return t('shorekeeper.offload.step.verifying', 'Verifying copy…')
    case 'syncing-saves':
      return t('shorekeeper.offload.step.syncingSaves', 'Syncing saves…')
    case 'backing-up-saves':
      return t('shorekeeper.offload.step.backingUp', 'Backing up saves…')
    case 'removing-local':
      return t('shorekeeper.offload.step.removing', 'Removing local files…')
    case 'done':
      return t('shorekeeper.offload.step.done', 'Done')
    default:
      return t('shorekeeper.offload.step.error', 'Failed')
  }
}

function getStepFailedLabel(
  t: TFunction,
  step: ShorekeeperOffloadStep
): string | null {
  switch (step) {
    case 'uploading':
      return t('shorekeeper.offload.failedAt.uploading', 'while uploading')
    case 'verifying':
      return t(
        'shorekeeper.offload.failedAt.verifying',
        'while verifying the copy'
      )
    case 'syncing-saves':
      return t(
        'shorekeeper.offload.failedAt.syncingSaves',
        'while syncing saves'
      )
    case 'backing-up-saves':
      return t(
        'shorekeeper.offload.failedAt.backingUp',
        'while backing up saves'
      )
    case 'removing-local':
      return t(
        'shorekeeper.offload.failedAt.removing',
        'while removing local files'
      )
    default:
      return null
  }
}

function StepTrack({ status }: { status: OffloadItemStatus }) {
  const current =
    status.state === 'active'
      ? getOffloadStepIndex(status.step)
      : status.state === 'done'
        ? OFFLOAD_STEPS.length
        : -1
  return (
    <div className="offloadSteps" aria-hidden="true">
      {OFFLOAD_STEPS.map((step, index) => {
        let fill = 0
        let pulsing = false
        if (index < current) fill = 1
        else if (index === current && status.state === 'active') {
          if (step === 'uploading' && typeof status.percent === 'number') {
            fill = Math.min(1, Math.max(0, status.percent / 100))
          } else {
            pulsing = true
          }
        }
        return (
          <span
            key={step}
            className={
              pulsing
                ? 'offloadSteps__seg offloadSteps__seg--pulse'
                : 'offloadSteps__seg'
            }
            style={{ '--offload-fill': fill } as CSSProperties}
          />
        )
      })}
    </div>
  )
}

export default function OffloadDialog({ onClose }: Props) {
  const { t, i18n } = useTranslation()
  const locale = getIntlLocale(i18n.language)
  const { sideloadedLibrary, refreshLibrary } = useContext(ContextProvider)
  const units = useDisplayUnits((state) => state.units)

  const [phase, setPhase] = useState<Phase>('loading')
  const [candidates, setCandidates] = useState<ShorekeeperOffloadCandidate[]>(
    []
  )
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [queue, setQueue] = useState<ShorekeeperOffloadCandidate[]>([])
  const [statuses, setStatuses] = useState<Record<string, OffloadItemStatus>>(
    {}
  )
  const [confirmClose, setConfirmClose] = useState(false)
  const [stopRequested, setStopRequested] = useState(false)
  const runningRef = useRef(false)
  const stopRef = useRef(false)

  const loadCandidates = useCallback(async () => {
    setPhase('loading')
    try {
      const list = await window.api.shorekeeper.getOffloadCandidates()
      setCandidates(list)
      setSelected(getDefaultOffloadSelection(list))
      setPhase('select')
    } catch {
      setPhase('error')
    }
  }, [])

  useEffect(() => {
    void loadCandidates()
  }, [loadCandidates])

  // While the user is still choosing, follow library, metadata and play
  // changes. A list that arrives after the move started is dropped.
  const choosing = phase === 'select'
  const knownLibrary = useRef(sideloadedLibrary)
  useEffect(() => {
    if (!choosing) return
    let latest = 0
    const reload = async () => {
      const id = ++latest
      try {
        const list = await window.api.shorekeeper.getOffloadCandidates()
        if (id !== latest) return
        setCandidates(list)
        setSelected((prev) => keepOffloadSelection(prev, list))
      } catch {
        // Keep the list on screen
      }
    }
    if (knownLibrary.current !== sideloadedLibrary) {
      knownLibrary.current = sideloadedLibrary
      void reload()
    }
    const unsubscribe = [
      window.api.shorekeeper.onCatalogChanged(() => void reload()),
      window.api.readingLog.onActiveSessionChanged((_event, session) => {
        if (!session) void reload()
      })
    ]
    return () => {
      latest = -1
      unsubscribe.forEach((stop) => stop())
    }
  }, [choosing, sideloadedLibrary])

  const dateFormatter = useMemo(
    () => new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }),
    [locale]
  )

  const coverByApp = useMemo(() => {
    const map = new Map<string, string>()
    for (const game of sideloadedLibrary ?? []) {
      const cover = game.art_square || game.art_cover
      if (cover) map.set(game.app_name, cover)
    }
    return map
  }, [sideloadedLibrary])

  const selectedBytes = useMemo(
    () => sumSelectedBytes(candidates, selected),
    [candidates, selected]
  )
  const summary = useMemo(
    () =>
      summarizeOffload(
        queue.map((c) => statuses[c.appName] ?? { state: 'pending' as const })
      ),
    [queue, statuses]
  )
  const activeItem = queue.find((c) => statuses[c.appName]?.state === 'active')
  const activeStatus = activeItem ? statuses[activeItem.appName] : undefined
  const completedCount = queue.filter((c) => {
    const s = statuses[c.appName]?.state
    return s === 'done' || s === 'error' || s === 'skipped'
  }).length

  const toggle = (appName: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(appName)) next.delete(appName)
      else next.add(appName)
      return next
    })

  const setStatus = (appName: string, status: OffloadItemStatus) =>
    setStatuses((prev) => ({ ...prev, [appName]: status }))

  const handleStart = async () => {
    if (runningRef.current) return
    const items = candidates.filter((c) => selected.has(c.appName))
    if (items.length === 0) return
    runningRef.current = true
    stopRef.current = false
    setStopRequested(false)
    setConfirmClose(false)
    setQueue(items)
    setStatuses(
      Object.fromEntries(items.map((c) => [c.appName, { state: 'pending' }]))
    )
    setPhase('running')

    const unsubscribe = window.api.shorekeeper.onOffloadProgress(
      (_event, progress) => {
        if (progress.step === 'error') return
        setStatuses((prev) =>
          prev[progress.appName]?.state === 'active' ||
          prev[progress.appName]?.state === 'pending'
            ? {
                ...prev,
                [progress.appName]: {
                  state: 'active',
                  step: progress.step,
                  percent: progress.percent,
                  message: progress.message
                }
              }
            : prev
        )
      }
    )

    try {
      for (const item of items) {
        if (stopRef.current) {
          setStatus(item.appName, { state: 'skipped' })
          continue
        }
        const runtime = await readGameRuntime(item.appName)
        if (runtime.running) {
          setStatus(item.appName, {
            state: 'error',
            step: 'preflight',
            error: t('gameRuntime.running', 'Game is running')
          })
          continue
        }
        setStatus(item.appName, { state: 'active', step: 'preflight' })
        try {
          // Tracked so the game's own page shows it busy for every step
          const result = await runShorekeeperAction(
            item.appName,
            () => window.api.shorekeeper.offloadGame(item.appName),
            'offload'
          )
          setStatus(
            item.appName,
            resultToStatus(result, (raw) => describeShorekeeperError(raw, t))
          )
        } catch (error) {
          setStatus(item.appName, {
            state: 'error',
            step: 'error',
            error: describeShorekeeperError(error, t)
          })
        }
      }
    } finally {
      unsubscribe()
      runningRef.current = false
      setConfirmClose(false)
      setPhase('finished')
      void refreshLibrary({ library: 'sideload', runInBackground: true })
    }
  }

  const handleCloseRequest = () => {
    if (!runningRef.current) return true
    setConfirmClose(true)
    return false
  }

  const handleStop = () => {
    stopRef.current = true
    setStopRequested(true)
    setConfirmClose(false)
  }

  const running = phase === 'running'
  const rows = phase === 'running' || phase === 'finished' ? queue : candidates

  const renderSelectRow = (candidate: ShorekeeperOffloadCandidate) => {
    const cover = coverByApp.get(candidate.appName)
    const checked = selected.has(candidate.appName)
    return (
      <li key={candidate.appName}>
        <label className="offloadRow" data-checked={checked}>
          <Checkbox
            checked={checked}
            onChange={() => toggle(candidate.appName)}
            inputProps={{
              'aria-label': t('shorekeeper.offload.select', 'Move {{title}}', {
                title: candidate.title
              })
            }}
          />
          <CachedImage
            src={cover || fallbackImage}
            fallback={fallbackImage}
            className="offloadRow__cover"
            alt=""
          />
          <span className="offloadRow__body">
            <span className="offloadRow__title">{candidate.title}</span>
            <span className="offloadRow__meta">
              <span>{formatSize(candidate.sizeBytes, units)}</span>
              <span>
                {candidate.lastPlayedAt
                  ? t(
                      'shorekeeper.offload.lastPlayed',
                      'Last played {{date}}',
                      {
                        date: dateFormatter.format(
                          new Date(candidate.lastPlayedAt)
                        )
                      }
                    )
                  : t('shorekeeper.offload.neverPlayed', 'Never played')}
              </span>
            </span>
            <span className="offloadRow__badges">
              {candidate.reason === 'finished-on-vndb' ? (
                <Badge variant="success">
                  {t('shorekeeper.offload.reason.finished', 'Finished on VNDB')}
                </Badge>
              ) : (
                <Badge variant="neutral">
                  {t(
                    'shorekeeper.offload.reason.stale',
                    'Not played in a while'
                  )}
                </Badge>
              )}
              {!candidate.onNas && (
                <Badge variant="info">
                  {t('shorekeeper.offload.notOnNas', 'Uploaded first')}
                </Badge>
              )}
              {candidate.saveFolderLocation === 'unknown' && (
                <Badge variant="warning">
                  {t(
                    'shorekeeper.offload.saveUnknown',
                    'Save location unknown'
                  )}
                </Badge>
              )}
            </span>
          </span>
        </label>
      </li>
    )
  }

  const renderRunRow = (candidate: ShorekeeperOffloadCandidate) => {
    const cover = coverByApp.get(candidate.appName)
    const status: OffloadItemStatus = statuses[candidate.appName] ?? {
      state: 'pending'
    }
    let label: string
    let variant: 'neutral' | 'accent' | 'success' | 'error' = 'neutral'
    if (status.state === 'active') {
      label = getStepLabel(t, status.step, status.percent)
      variant = 'accent'
    } else if (status.state === 'done') {
      label = t('shorekeeper.offload.freed', 'Freed {{size}}', {
        size: formatSize(status.freedBytes, units)
      })
      variant = 'success'
    } else if (status.state === 'error') {
      label = t('shorekeeper.offload.failed', 'Failed')
      variant = 'error'
    } else if (status.state === 'skipped') {
      label = t('shorekeeper.offload.skipped', 'Skipped')
    } else {
      label = t('shorekeeper.offload.waiting', 'Waiting')
    }
    const failedAt =
      status.state === 'error' ? getStepFailedLabel(t, status.step) : null

    return (
      <li key={candidate.appName} className="offloadRow offloadRow--run">
        <CachedImage
          src={cover || fallbackImage}
          fallback={fallbackImage}
          className="offloadRow__cover"
          alt=""
        />
        <span className="offloadRow__body">
          <span className="offloadRow__head">
            <span className="offloadRow__title">{candidate.title}</span>
            <Badge variant={variant}>{label}</Badge>
          </span>
          {(status.state === 'active' || status.state === 'pending') && (
            <StepTrack status={status} />
          )}
          {status.state === 'error' && (
            <span className="offloadRow__error" role="alert">
              {failedAt
                ? t(
                    'shorekeeper.offload.errorAt',
                    'Stopped {{where}}: {{reason}}',
                    { where: failedAt, reason: status.error }
                  )
                : status.error}
              {status.step !== 'removing-local' && status.step !== 'error'
                ? ` ${t(
                    'shorekeeper.offload.nothingDeleted',
                    'Nothing was deleted from this PC.'
                  )}`
                : ''}
            </span>
          )}
        </span>
      </li>
    )
  }

  return (
    <Modal
      onClose={onClose}
      onCloseRequest={handleCloseRequest}
      showCloseButton
      size="md"
      className="offloadDialog"
    >
      <ModalHeader>
        {t('shorekeeper.offload.title', 'Free up space')}
      </ModalHeader>
      <ModalContent>
        <div className="offload">
          <p className="offload__intro">
            {t(
              'shorekeeper.offload.intro',
              'Move finished VNs to Shorekeeper. They stay in your library and reinstall in one click.'
            )}
          </p>
          <p className="offload__safety">
            {t(
              'shorekeeper.offload.safety',
              'Before anything is deleted, Heroic uploads and verifies the copy on your NAS, syncs your saves and makes a safety backup.'
            )}
          </p>

          {confirmClose && (
            <Alert
              variant="warning"
              actionsPlacement="block"
              actions={
                <>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => setConfirmClose(false)}
                  >
                    {t('shorekeeper.offload.keepGoing', 'Keep going')}
                  </Button>
                  <Button size="sm" variant="danger" onClick={handleStop}>
                    {t('shorekeeper.offload.stopAfter', 'Stop after this game')}
                  </Button>
                </>
              }
            >
              {t(
                'shorekeeper.offload.confirmClose',
                'A game is being moved right now. It will finish safely, but the rest will be skipped if you stop.'
              )}
            </Alert>
          )}

          {phase === 'loading' && (
            <ul className="offload__list" aria-busy="true">
              {[0, 1, 2].map((i) => (
                <li key={i} className="offloadRow offloadRow--skeleton">
                  <Skeleton width="40px" height="56px" radius="6px" />
                  <span className="offloadRow__body">
                    <Skeleton width="60%" height="1em" />
                    <Skeleton width="35%" height="0.8em" />
                  </span>
                </li>
              ))}
            </ul>
          )}

          {phase === 'error' && (
            <Alert
              variant="error"
              actions={
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => void loadCandidates()}
                >
                  {t('vnHub.retry', 'Retry')}
                </Button>
              }
            >
              {t(
                'shorekeeper.offload.loadError',
                'Could not check which VNs can be moved. Make sure Shorekeeper is reachable and try again.'
              )}
            </Alert>
          )}

          {phase === 'select' && candidates.length === 0 && (
            <EmptyState
              glyph={HardDriveUpload}
              title={t(
                'shorekeeper.offload.empty',
                'Nothing to free up — no finished VNs installed locally.'
              )}
            />
          )}

          {(phase === 'select' ||
            phase === 'running' ||
            phase === 'finished') &&
            rows.length > 0 && (
              <>
                {phase === 'select' && (
                  <div className="offload__toolbar">
                    <span aria-live="polite">
                      {t(
                        'shorekeeper.offload.selectedCount',
                        '{{selected}} of {{total}} selected',
                        { selected: selected.size, total: candidates.length }
                      )}
                    </span>
                    <span className="offload__toolbarActions">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() =>
                          setSelected(new Set(candidates.map((c) => c.appName)))
                        }
                      >
                        {t('shorekeeper.offload.selectAll', 'Select all')}
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setSelected(new Set())}
                      >
                        {t('shorekeeper.offload.selectNone', 'Select none')}
                      </Button>
                    </span>
                  </div>
                )}
                {running && (
                  <p className="offload__progressLine" role="status">
                    {stopRequested
                      ? t(
                          'shorekeeper.offload.stopping',
                          'Finishing the current game, then stopping…'
                        )
                      : t(
                          'shorekeeper.offload.progressLine',
                          'Moving {{done}} of {{total}}{{step}}',
                          {
                            done: Math.min(completedCount + 1, queue.length),
                            total: queue.length,
                            step:
                              activeStatus?.state === 'active'
                                ? ` · ${getStepLabel(t, activeStatus.step, activeStatus.percent)}`
                                : ''
                          }
                        )}
                  </p>
                )}
                {phase === 'finished' && (
                  <Alert
                    variant={summary.failed > 0 ? 'warning' : 'success'}
                    title={
                      summary.failed > 0
                        ? t(
                            'shorekeeper.offload.summaryFailed',
                            'Freed {{size}} · {{count}} failed',
                            {
                              size: formatSize(summary.freedBytes, units),
                              count: summary.failed
                            }
                          )
                        : t('shorekeeper.offload.summary', 'Freed {{size}}', {
                            size: formatSize(summary.freedBytes, units)
                          })
                    }
                  >
                    {summary.skipped > 0
                      ? t(
                          'shorekeeper.offload.summarySkipped',
                          '{{count}} skipped because you stopped early.',
                          { count: summary.skipped }
                        )
                      : summary.failed > 0
                        ? t(
                            'shorekeeper.offload.summaryFailedHint',
                            'Check the reason shown on each game that failed. You can try it again later.'
                          )
                        : t(
                            'shorekeeper.offload.summaryDone',
                            'Moved games stay in your library. Install them again from their page whenever you like.'
                          )}
                  </Alert>
                )}
                <ul className="offload__list">
                  {rows.map((candidate) =>
                    phase === 'select'
                      ? renderSelectRow(candidate)
                      : renderRunRow(candidate)
                  )}
                </ul>
              </>
            )}
        </div>
      </ModalContent>
      <ModalFooter className="offload__footer">
        {phase === 'select' && candidates.length > 0 ? (
          <>
            <span className="offload__total" aria-live="polite">
              {t('shorekeeper.offload.free', 'Free {{size}}', {
                size: formatSize(selectedBytes, units)
              })}
            </span>
            <span className="offload__footerActions">
              <Button variant="secondary" onClick={onClose}>
                {t('button.cancel', 'Cancel')}
              </Button>
              <Button
                variant="primary"
                icon={<HardDriveUpload size={16} />}
                disabled={selected.size === 0}
                onClick={() => void handleStart()}
              >
                {t('shorekeeper.offload.move', 'Move to Shorekeeper')}
              </Button>
            </span>
          </>
        ) : running ? (
          <span className="offload__footerActions">
            <Button
              variant="secondary"
              disabled={stopRequested}
              onClick={handleStop}
            >
              {t('shorekeeper.offload.stopAfter', 'Stop after this game')}
            </Button>
          </span>
        ) : (
          <span className="offload__footerActions">
            <Button variant="primary" onClick={onClose}>
              {t('button.close', 'Close')}
            </Button>
          </span>
        )}
      </ModalFooter>
    </Modal>
  )
}
