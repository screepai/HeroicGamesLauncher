import { useMemo } from 'react'
import type { TFunction } from 'i18next'
import { useTranslation } from 'react-i18next'
import {
  Cloud,
  CloudAlert,
  CloudCheck,
  CloudOff,
  RefreshCw
} from 'lucide-react'
import type { LucideIcon } from 'lucide-react'

import type { SteamCloudSyncState } from 'common/types/steam'

/** Icon shown for each sync outcome, in the library and in the modal. */
export const CLOUD_SYNC_ICONS: Record<SteamCloudSyncState, LucideIcon> = {
  unknown: Cloud,
  ok: CloudCheck,
  // A plain circling arrow — a spinning cloud reads as odd. Arrows point
  // clockwise to match the spin direction.
  syncing: RefreshCw,
  conflicts: CloudAlert,
  incomplete: CloudAlert,
  failed: CloudOff
}

/** States that warrant the attention dot. */
export function issueLevel(
  state: SteamCloudSyncState
): 'none' | 'warning' | 'error' {
  if (state === 'conflicts' || state === 'failed') return 'error'
  if (state === 'incomplete') return 'warning'
  return 'none'
}

/** One human-readable line for a single state. Translates only that state. */
export function cloudSyncStateLabel(
  t: TFunction,
  state: SteamCloudSyncState
): string {
  switch (state) {
    case 'unknown':
      return t('cloudSync.state.unknown', 'Steam Cloud saves — not synced yet')
    case 'ok':
      return t('cloudSync.state.ok', 'Steam Cloud saves are up to date')
    case 'syncing':
      return t('cloudSync.state.syncing', 'Syncing Steam Cloud saves…')
    case 'conflicts':
      return t(
        'cloudSync.state.conflicts',
        'Steam Cloud saves conflict with this PC'
      )
    case 'incomplete':
      return t('cloudSync.state.incomplete', 'Steam Cloud sync incomplete')
    case 'failed':
      return t('cloudSync.state.failed', 'Steam Cloud sync failed')
  }
}

const CLOUD_SYNC_STATES: SteamCloudSyncState[] = [
  'unknown',
  'ok',
  'syncing',
  'conflicts',
  'incomplete',
  'failed'
]

/**
 * The label for one state, used by every library card. Cards without a Steam
 * Cloud state translate nothing.
 */
export function useCloudSyncStateLabel(state: SteamCloudSyncState | undefined) {
  const { t } = useTranslation()
  return useMemo(() => (state ? cloudSyncStateLabel(t, state) : ''), [t, state])
}

/** One human-readable line per state, used as tooltip and modal heading. */
export function useCloudSyncStateLabels(): Record<SteamCloudSyncState, string> {
  const { t } = useTranslation()
  return useMemo(
    () =>
      Object.fromEntries(
        CLOUD_SYNC_STATES.map((state) => [state, cloudSyncStateLabel(t, state)])
      ) as Record<SteamCloudSyncState, string>,
    [t]
  )
}
