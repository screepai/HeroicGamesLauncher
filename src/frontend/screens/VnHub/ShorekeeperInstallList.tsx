import './ShorekeeperInstallList.css'

import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import { useTranslation } from 'react-i18next'
import { NavLink } from 'react-router-dom'
import type { TFunction } from 'i18next'
import { CloudDownload, RefreshCw } from 'lucide-react'
import type { VndbShorekeeperAvailabilityItem } from 'backend/shorekeeper/vndbAvailability'
import { formatSize } from 'common/format'
import {
  Alert,
  Badge,
  Button,
  CachedImage,
  Skeleton
} from 'frontend/components/UI'
import { getIntlLocale } from 'frontend/helpers'
import { describeShorekeeperError } from 'frontend/helpers/shorekeeperErrors'
import useAppSetting from 'frontend/hooks/useAppSetting'
import ContextProvider from 'frontend/state/ContextProvider'
import { useDisplayUnits } from 'frontend/state/DisplayUnits'
import {
  isShorekeeperTransferActive,
  runShorekeeperAction,
  useShorekeeperTransfers
} from 'frontend/state/ShorekeeperTransfers'
import fallbackImage from 'frontend/assets/heroic_card.jpg'
import {
  VNDB_LABEL,
  formatUpdatedAgo,
  groupAvailability
} from './shorekeeperGroups'

export interface ShorekeeperListCover {
  imageUrl?: string
}

type Props = {
  /** null while the VNDB lists are still loading. */
  vndbLinked: boolean | null
  /** Cover art by VNDB id, taken from the already-loaded VNDB lists. */
  covers: ReadonlyMap<string, ShorekeeperListCover>
  /** Names of custom VNDB labels by id. */
  customLabelNames: ReadonlyMap<number, string>
}

function getBuiltInLabelName(t: TFunction, labelId: number): string | null {
  switch (labelId) {
    case VNDB_LABEL.playing:
      return t('vnHub.shorekeeper.label.playing', 'Playing')
    case VNDB_LABEL.finished:
      return t('vnHub.shorekeeper.label.finished', 'Finished')
    case VNDB_LABEL.stalled:
      return t('vnHub.shorekeeper.label.stalled', 'Stalled')
    case VNDB_LABEL.dropped:
      return t('vnHub.shorekeeper.label.dropped', 'Dropped')
    case VNDB_LABEL.wishlist:
      return t('vnHub.shorekeeper.label.wishlist', 'Wishlist')
    default:
      return null
  }
}

function InstallCard({
  item,
  cover,
  installedHere,
  onInstalled
}: {
  item: VndbShorekeeperAvailabilityItem
  cover?: string
  installedHere: boolean
  onInstalled: (vndbId: string) => void
}) {
  const { t } = useTranslation()
  const { refreshLibrary } = useContext(ContextProvider)
  const units = useDisplayUnits((state) => state.units)
  const appName = item.libraryAppName ?? item.catalogItem.id
  const transferActive = useShorekeeperTransfers((state) =>
    isShorekeeperTransferActive(state, appName)
  )
  const transfer = useShorekeeperTransfers((state) => state.progress[appName])
  const [error, setError] = useState<string | null>(null)

  const handleInstall = async () => {
    setError(null)
    try {
      const res = await runShorekeeperAction(appName, () =>
        window.api.shorekeeper.installLocal(appName)
      )
      if (res.status === 'done') {
        onInstalled(item.vndbId)
        await refreshLibrary({ library: 'sideload', runInBackground: true })
      } else if (res.status === 'error') {
        setError(
          res.error
            ? describeShorekeeperError(res.error, t)
            : t('shorekeeper.install.failed', 'The download did not complete.')
        )
      }
    } catch (installError) {
      setError(describeShorekeeperError(installError, t))
    }
  }

  const downloadPercent =
    transfer && transfer.status === 'downloading'
      ? Math.round(transfer.percent)
      : null

  return (
    <li className="skInstallCard">
      <CachedImage
        src={cover || fallbackImage}
        fallback={fallbackImage}
        className="skInstallCard__cover"
        alt=""
      />
      <div className="skInstallCard__body">
        <span className="skInstallCard__title" title={item.title}>
          {item.title}
        </span>
        <span className="skInstallCard__meta">
          {formatSize(item.catalogItem.sizeBytes, units)}
          {item.catalogItem.isArchive
            ? ` · ${t('vnHub.shorekeeper.archive', 'Archive')}`
            : ''}
        </span>
        <div className="skInstallCard__action">
          {installedHere ? (
            <Badge variant="success">
              {t('vnHub.shorekeeper.installed', 'Installed')}
            </Badge>
          ) : (
            <Button
              size="sm"
              variant="primary"
              icon={<CloudDownload size={15} />}
              disabled={transferActive}
              aria-label={t(
                'vnHub.shorekeeper.installTitle',
                'Install {{title}}',
                {
                  title: item.title
                }
              )}
              onClick={() => void handleInstall()}
            >
              {transferActive
                ? downloadPercent !== null
                  ? t(
                      'vnHub.shorekeeper.installingPercent',
                      'Installing {{percent}}%',
                      { percent: downloadPercent }
                    )
                  : t('vnHub.shorekeeper.installing', 'Installing…')
                : t('vnHub.shorekeeper.install', 'Install')}
            </Button>
          )}
        </div>
        {transferActive && !installedHere && (
          <div
            className="skInstallCard__bar"
            role="progressbar"
            aria-label={t(
              'vnHub.shorekeeper.installProgress',
              'Install progress'
            )}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={downloadPercent ?? undefined}
          >
            <div
              className="skInstallCard__fill"
              style={{ width: `${downloadPercent ?? 0}%` }}
            />
          </div>
        )}
        {error && (
          <span className="skInstallCard__error" role="alert">
            {error}
          </span>
        )}
      </div>
    </li>
  )
}

export default function ShorekeeperInstallList({
  vndbLinked,
  covers,
  customLabelNames
}: Props) {
  const { t, i18n } = useTranslation()
  const locale = getIntlLocale(i18n.language)
  const shorekeeperEnabled = useAppSetting('shorekeeperEnabled', false)

  const { sideloadedLibrary } = useContext(ContextProvider)

  const [items, setItems] = useState<VndbShorekeeperAvailabilityItem[] | null>(
    null
  )
  const [refreshing, setRefreshing] = useState(false)
  const [loadError, setLoadError] = useState(false)
  const [updatedAt, setUpdatedAt] = useState<number | null>(null)
  const [now, setNow] = useState(() => Date.now())
  const [installedHere, setInstalledHere] = useState<Set<string>>(new Set())

  const latestLoad = useRef(0)

  const load = useCallback(async (forceRefresh: boolean) => {
    latestLoad.current += 1
    setRefreshing(true)
    setLoadError(false)
    try {
      const result =
        await window.api.shorekeeper.getVndbListAvailability(forceRefresh)
      setItems(result)
      setUpdatedAt(Date.now())
      setInstalledHere(new Set())
    } catch {
      setLoadError(true)
    } finally {
      setRefreshing(false)
    }
  }, [])

  const shouldLoad = shorekeeperEnabled && vndbLinked !== false
  useEffect(() => {
    if (shouldLoad) void load(false)
  }, [shouldLoad, load])

  // Follow changes without the "Refreshing…" state, and keep the shown list
  // if the server can't be reached.
  const reload = useCallback(async () => {
    const id = ++latestLoad.current
    try {
      const result = await window.api.shorekeeper.getVndbListAvailability(false)
      if (id !== latestLoad.current) return
      setItems(result)
      setUpdatedAt(Date.now())
      // A VN just installed from this list keeps its place
      const installed = new Set(
        result
          .filter((item) => item.installedLocally)
          .map((item) => item.vndbId)
      )
      setInstalledHere(
        (prev) => new Set([...prev].filter((id) => installed.has(id)))
      )
      setLoadError(false)
    } catch {
      // The next change or the Refresh button tries again
    }
  }, [])

  useEffect(() => {
    if (!shouldLoad) return
    return window.api.shorekeeper.onCatalogChanged(() => void reload())
  }, [shouldLoad, reload])

  // Installs, removals and moves on this PC
  const shownLibrary = useRef(sideloadedLibrary)
  useEffect(() => {
    if (shownLibrary.current === sideloadedLibrary) return
    shownLibrary.current = sideloadedLibrary
    if (shouldLoad) void reload()
  }, [sideloadedLibrary, shouldLoad, reload])

  // Keep "Updated 3 min ago" honest without re-fetching.
  useEffect(() => {
    if (updatedAt === null) return
    const timer = window.setInterval(() => setNow(Date.now()), 30_000)
    return () => window.clearInterval(timer)
  }, [updatedAt])

  const groups = useMemo(
    () => groupAvailability(items ?? [], installedHere),
    [items, installedHere]
  )

  const markInstalled = useCallback(
    (vndbId: string) => setInstalledHere((prev) => new Set(prev).add(vndbId)),
    []
  )

  if (!shorekeeperEnabled) return null

  const title = t('vnHub.shorekeeper.title', 'On your Shorekeeper')

  if (vndbLinked === false) {
    return (
      <section className="skInstall" aria-labelledby="skInstallTitle">
        <div className="skInstall__header">
          <h3 id="skInstallTitle">{title}</h3>
        </div>
        <p className="skInstall__note">
          {t(
            'vnHub.shorekeeper.notLinked',
            'Link your VNDB account to see which VNs on your list are on Shorekeeper.'
          )}{' '}
          <NavLink to="/settings/advanced" className="skInstall__link">
            {t('vnHub.shorekeeper.openVndbSettings', 'Open VNDB settings')}
          </NavLink>
        </p>
      </section>
    )
  }

  const loading = items === null && !loadError

  return (
    <section
      className="skInstall"
      aria-labelledby="skInstallTitle"
      aria-busy={refreshing}
    >
      <div className="skInstall__header">
        <h3 id="skInstallTitle">{title}</h3>
        <div className="skInstall__headerActions">
          {updatedAt !== null && (
            <span className="skInstall__updated">
              {t('vnHub.shorekeeper.updated', 'Updated {{when}}', {
                when: formatUpdatedAgo(updatedAt, now, locale)
              })}
            </span>
          )}
          <Button
            size="sm"
            variant="secondary"
            className={refreshing ? 'skInstall__refresh--spinning' : undefined}
            icon={<RefreshCw size={15} />}
            disabled={refreshing || vndbLinked === null}
            onClick={() => void load(true)}
          >
            {refreshing
              ? t('vnHub.forYou.refreshing', 'Refreshing…')
              : t('vnHub.forYou.refresh', 'Refresh')}
          </Button>
        </div>
      </div>

      {loadError && (
        <Alert
          variant="error"
          actions={
            <Button
              size="sm"
              variant="secondary"
              disabled={refreshing}
              onClick={() => void load(true)}
            >
              {t('vnHub.retry', 'Retry')}
            </Button>
          }
        >
          {t(
            'vnHub.shorekeeper.error',
            'Could not check Shorekeeper. Make sure it is reachable and try again.'
          )}
        </Alert>
      )}

      {(loading || vndbLinked === null) && !loadError && (
        <ul className="skInstall__grid" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <li key={i} className="skInstallCard skInstallCard--skeleton">
              <Skeleton width="56px" height="80px" radius="6px" />
              <div className="skInstallCard__body">
                <Skeleton width="70%" height="1em" />
                <Skeleton width="30%" height="0.8em" />
                <Skeleton width="90px" height="36px" radius="8px" />
              </div>
            </li>
          ))}
        </ul>
      )}

      {items !== null && groups.length === 0 && !loadError && (
        <p className="skInstall__note">
          {t(
            'vnHub.shorekeeper.empty',
            "Everything on your list that's on Shorekeeper is installed."
          )}
        </p>
      )}

      {items !== null &&
        groups.map((group) => {
          const name =
            (group.labelId !== null
              ? (getBuiltInLabelName(t, group.labelId) ??
                customLabelNames.get(group.labelId) ??
                group.items[0]?.labelNames[0])
              : null) ?? t('vnHub.shorekeeper.label.other', 'Other')
          const headingId = `skGroup-${group.labelId ?? 'other'}`
          return (
            <div
              key={group.labelId ?? 'other'}
              className="skInstall__group"
              role="group"
              aria-labelledby={headingId}
            >
              <h4 id={headingId} className="skInstall__groupTitle">
                {name}
                <span className="skInstall__count">{group.items.length}</span>
              </h4>
              <ul className="skInstall__grid">
                {group.items.map((item) => (
                  <InstallCard
                    key={item.vndbId}
                    item={item}
                    cover={covers.get(item.vndbId)?.imageUrl}
                    installedHere={installedHere.has(item.vndbId)}
                    onInstalled={markInstalled}
                  />
                ))}
              </ul>
            </div>
          )
        })}
    </section>
  )
}
