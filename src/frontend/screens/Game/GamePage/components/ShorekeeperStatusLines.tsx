import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GameInfo } from 'common/types'
import type { ShorekeeperGameStatus } from 'common/types/shorekeeper'
import type { SaveFolderInfo } from 'backend/shorekeeper/saveLocations'
import { Badge, Skeleton } from 'frontend/components/UI'
import { getIntlLocale } from 'frontend/helpers'
import {
  describeSaveSource,
  formatRelativeTime,
  middleEllipsis
} from './shorekeeperStatusFormat'

interface Props {
  gameInfo: GameInfo
  /** Changes whenever a sync or detection finished, to reload both lines. */
  refreshKey: string
}

/** Where the game was last played, when its saves last synced, and where they live. */
export default function ShorekeeperStatusLines({
  gameInfo,
  refreshKey
}: Props) {
  const { t, i18n } = useTranslation()
  const locale = getIntlLocale(i18n.language)
  const appName = gameInfo.app_name
  const nasEngine = gameInfo.shorekeeper?.engine ?? null
  const installed = gameInfo.is_installed

  const [status, setStatus] = useState<ShorekeeperGameStatus | null>(null)
  const [saveInfo, setSaveInfo] = useState<SaveFolderInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [localEngine, setLocalEngine] = useState<'unknown' | 'yes' | 'no'>(
    'unknown'
  )

  useEffect(() => {
    let active = true
    void Promise.allSettled([
      window.api.shorekeeper.getGameStatus(appName),
      window.api.shorekeeper.getSaveFolderInfo(appName)
    ]).then(([statusResult, saveResult]) => {
      if (!active) return
      setStatus(statusResult.status === 'fulfilled' ? statusResult.value : null)
      setSaveInfo(saveResult.status === 'fulfilled' ? saveResult.value : null)
      setLoading(false)
    })
    return () => {
      active = false
    }
  }, [appName, refreshKey])

  // The local page prints "Engine: X" when it can detect one; only show the
  // NAS-detected engine when that label is missing.
  useEffect(() => {
    if (!nasEngine) return
    if (!installed) {
      setLocalEngine('no')
      return
    }
    let active = true
    setLocalEngine('unknown')
    window.api.vnEngine
      .detectForGame(appName, gameInfo.runner)
      .then(({ engine }) => {
        if (active) setLocalEngine(engine ? 'yes' : 'no')
      })
      .catch(() => {
        if (active) setLocalEngine('no')
      })
    return () => {
      active = false
    }
  }, [appName, gameInfo.runner, nasEngine, installed])

  if (loading) {
    return (
      <div className="shorekeeperPanel__info" aria-hidden="true">
        <Skeleton width="55%" height="16px" />
        <Skeleton width="40%" height="16px" />
        <Skeleton width="70%" height="24px" />
      </div>
    )
  }

  const lastPlayedAgo = formatRelativeTime(status?.lastPlayedAt, locale)
  const syncedAgo = formatRelativeTime(status?.savesSyncedAt, locale)
  const device = status?.isThisDevice
    ? t('shorekeeper.status.this-pc', 'this PC')
    : status?.lastPlayedDevice
  const showLastPlayed = Boolean(lastPlayedAgo || device)

  const chip = saveInfo?.source
    ? describeSaveSource(saveInfo.source, saveInfo.engine, t)
    : null

  return (
    <div className="shorekeeperPanel__info">
      {status && (
        <>
          {showLastPlayed && (
            <p className="shorekeeperPanel__infoLine">
              {device && lastPlayedAgo
                ? t(
                    'shorekeeper.status.last-played',
                    'Last played on {{device}} · {{time}}',
                    { device, time: lastPlayedAgo }
                  )
                : device
                  ? t(
                      'shorekeeper.status.last-played-device',
                      'Last played on {{device}}',
                      { device }
                    )
                  : t(
                      'shorekeeper.status.last-played-time',
                      'Last played {{time}}',
                      { time: lastPlayedAgo }
                    )}
            </p>
          )}
          <p className="shorekeeperPanel__infoLine">
            {syncedAgo
              ? t('shorekeeper.status.saves-synced', 'Saves synced {{time}}', {
                  time: syncedAgo
                })
              : t(
                  'shorekeeper.status.saves-not-synced',
                  'Saves not synced yet'
                )}
          </p>
        </>
      )}
      {nasEngine && localEngine === 'no' && (
        <p className="shorekeeperPanel__infoLine">
          {t('shorekeeper.status.engine', 'Engine: {{engine}}', {
            engine: nasEngine
          })}
        </p>
      )}
      {saveInfo &&
        (saveInfo.path && chip ? (
          <p className="shorekeeperPanel__infoLine shorekeeperPanel__saves">
            <span className="shorekeeperPanel__savesLabel">
              {t('shorekeeper.saves.label', 'Saves:')}
            </span>
            <span className="shorekeeperPanel__path" title={saveInfo.path}>
              <span aria-hidden="true">{middleEllipsis(saveInfo.path)}</span>
              <span className="shorekeeperPanel__sr">{saveInfo.path}</span>
            </span>
            <Badge variant={chip.variant}>{chip.label}</Badge>
          </p>
        ) : (
          <p className="shorekeeperPanel__infoLine">
            {t(
              'shorekeeper.saves.not-found',
              "Save folder not found yet — it's detected after you play"
            )}
          </p>
        ))}
    </div>
  )
}
