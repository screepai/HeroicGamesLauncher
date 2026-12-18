import './LocaleEmulatorPath.css'

import { useCallback, useContext, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { WandSparkles } from 'lucide-react'
import type {
  EnsureLocaleEmulatorResult,
  LocaleEmulatorProgress,
  LocaleEmulatorStatus
} from 'backend/localeEmulator/provision'
import {
  Alert,
  Button,
  PathSelectionBox,
  ProgressBar
} from 'frontend/components/UI'
import useSetting from 'frontend/hooks/useSetting'
import ContextProvider from 'frontend/state/ContextProvider'

type Outcome = { variant: 'success' | 'error' | 'info'; message: string }

function describeStatus(t: TFunction, status: LocaleEmulatorStatus): string {
  const name = status.version
    ? t('setting.locale-emulator-status.name', 'Locale Emulator {{version}}', {
        version: status.version
      })
    : t('setting.locale-emulator-status.nameNoVersion', 'Locale Emulator')

  if (!status.exists) {
    return t('setting.locale-emulator-status.notSetUp', 'Not set up')
  }
  switch (status.source) {
    case 'shorekeeper':
      return t(
        'setting.locale-emulator-status.shorekeeper',
        '{{name}} · set up from Shorekeeper',
        { name }
      )
    case 'official':
      return t(
        'setting.locale-emulator-status.official',
        '{{name}} · downloaded from the official release',
        { name }
      )
    default:
      return t(
        'setting.locale-emulator-status.existing',
        '{{name}} · your own copy',
        { name }
      )
  }
}

function describeEnsureResult(
  t: TFunction,
  result: EnsureLocaleEmulatorResult
): Outcome {
  if (result.status === 'ready') {
    const message = t(
      'setting.locale-emulator-ready',
      'Locale Emulator is ready: {{path}}',
      { path: result.path }
    )
    return {
      variant: 'success',
      message: result.usedFallbackDir
        ? `${message} ${result.fallbackReason ?? ''}`.trim()
        : message
    }
  }
  if (result.status === 'unavailable') {
    if (result.reason === 'shorekeeper-no-copy') {
      return {
        variant: 'info',
        message: t(
          'setting.locale-emulator-unavailable.noCopy',
          'Shorekeeper does not have a copy of Locale Emulator yet.'
        )
      }
    }
    if (result.reason === 'shorekeeper-not-configured') {
      return {
        variant: 'info',
        message: t(
          'setting.locale-emulator-unavailable.notConfigured',
          'Shorekeeper is not set up, so there is no shared copy to use.'
        )
      }
    }
    return {
      variant: 'info',
      message: t(
        'setting.locale-emulator-unavailable.notWindows',
        'Locale Emulator is only available on Windows.'
      )
    }
  }
  // The backend's error text (including the Windows Security message) is shown as-is.
  return { variant: 'error', message: result.error }
}

const LocaleEmulatorPath = () => {
  const { t } = useTranslation()
  const { platform } = useContext(ContextProvider)
  const [localeEmulatorPath, setLocaleEmulatorPath] = useSetting(
    'localeEmulatorPath',
    ''
  )
  const [status, setStatus] = useState<LocaleEmulatorStatus | null>(null)
  const [installing, setInstalling] = useState(false)
  const [progress, setProgress] = useState<LocaleEmulatorProgress | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const mounted = useRef(true)
  const isWindows = platform === 'win32'

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  const refreshStatus = useCallback(async () => {
    try {
      const next = await window.api.localeEmulator.status()
      if (mounted.current) setStatus(next)
    } catch {
      // The status line is a courtesy; the path field keeps working without it.
    }
  }, [])

  // Re-read when the user edits the path by hand.
  useEffect(() => {
    if (isWindows) void refreshStatus()
  }, [isWindows, localeEmulatorPath, refreshStatus])

  useEffect(() => {
    if (!isWindows) return
    return window.api.localeEmulator.onProgress((_event, next) =>
      setProgress(next)
    )
  }, [isWindows])

  const handleSetUp = async () => {
    setInstalling(true)
    setOutcome(null)
    setProgress(null)
    try {
      const result = await window.api.localeEmulator.ensure()
      if (!mounted.current) return
      setOutcome(describeEnsureResult(t, result))
      if (result.status === 'ready') {
        // The backend stored the path; mirror it in the field.
        setLocaleEmulatorPath(result.path)
      }
    } catch (error) {
      if (mounted.current) {
        setOutcome({
          variant: 'error',
          message: error instanceof Error ? error.message : String(error)
        })
      }
    } finally {
      if (mounted.current) {
        setInstalling(false)
        setProgress(null)
      }
      void refreshStatus()
    }
  }

  if (!isWindows) {
    return null
  }

  const notSetUp = status !== null && !status.exists
  const progressPercent =
    progress && progress.total > 0
      ? (progress.done / progress.total) * 100
      : undefined

  return (
    <PathSelectionBox
      type="file"
      onPathChange={setLocaleEmulatorPath}
      path={localeEmulatorPath}
      pathDialogTitle={t(
        'box.locale-emulator-path',
        'Select Locale Emulator executable'
      )}
      pathDialogDefaultPath={localeEmulatorPath}
      pathDialogFilters={[
        {
          name: t('box.windows-executable', 'Windows executable'),
          extensions: ['exe']
        }
      ]}
      placeholder={t(
        'setting.locale-emulator-path-placeholder',
        'Select Locale Emulator executable...'
      )}
      label={t('setting.locale-emulator-path', 'Locale Emulator executable')}
      htmlId="locale_emulator_path"
      afterInput={
        <div className="localeEmulatorStatus">
          <div className="localeEmulatorStatus__row">
            <span
              className="localeEmulatorStatus__text"
              role="status"
              data-state={
                status === null
                  ? 'loading'
                  : status.exists
                    ? 'ready'
                    : 'missing'
              }
            >
              {status === null
                ? t('setting.locale-emulator-status.checking', 'Checking…')
                : describeStatus(t, status)}
            </span>
            {notSetUp && (
              <Button
                size="sm"
                variant="secondary"
                icon={<WandSparkles size={15} />}
                disabled={installing}
                onClick={() => void handleSetUp()}
              >
                {installing
                  ? t('setting.locale-emulator-setting-up', 'Setting up…')
                  : t('setting.locale-emulator-set-up', 'Set up automatically')}
              </Button>
            )}
          </div>

          {notSetUp && status.shorekeeperHasCopy === false && !installing && (
            <p className="localeEmulatorStatus__hint">
              {t(
                'setting.locale-emulator-hint-official',
                'Heroic will download the official release and share it with your other devices through Shorekeeper.'
              )}
            </p>
          )}

          {installing && (
            <div className="localeEmulatorStatus__progress">
              <ProgressBar
                value={progressPercent}
                label={t(
                  'setting.locale-emulator-progress',
                  'Locale Emulator setup progress'
                )}
              />
              <span className="localeEmulatorStatus__current">
                {progress
                  ? t(
                      'setting.locale-emulator-progress-detail',
                      '{{done}} of {{total}} · {{current}}',
                      {
                        done: progress.done,
                        total: progress.total,
                        current: progress.current
                      }
                    )
                  : t(
                      'setting.locale-emulator-progress-start',
                      'Looking for Locale Emulator…'
                    )}
              </span>
            </div>
          )}

          {outcome && !installing && (
            <Alert variant={outcome.variant}>{outcome.message}</Alert>
          )}
        </div>
      }
    />
  )
}

export default LocaleEmulatorPath
