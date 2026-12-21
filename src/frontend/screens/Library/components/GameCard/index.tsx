import './index.css'

import {
  memo,
  useLayoutEffect,
  useContext,
  CSSProperties,
  useMemo,
  useRef,
  useState,
  useEffect
} from 'react'

import { FavouriteGame, GameInfo, Runner } from 'common/types'
import { Link, useNavigate } from 'react-router-dom'
import {
  ArrowUpCircle,
  Check,
  FolderOutput,
  Search,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
  Heart,
  HeartOff,
  List,
  ListX,
  MoreVertical,
  Pencil,
  Play,
  Settings,
  Trash2,
  Users,
  X
} from 'lucide-react'
import {
  getGameInfo,
  getProgress,
  getStoreName,
  sendKill
} from 'frontend/helpers'
import { install, launch, updateGame } from 'frontend/helpers/library'
import { isGameHidden, isHiddenByDefault } from 'frontend/helpers/hiddenGames'
import { useTranslation } from 'react-i18next'
import ContextProvider from 'frontend/state/ContextProvider'
import {
  Badge,
  CachedImage,
  GameActionButton,
  Icon,
  StoreBadge,
  SvgButton,
  Tooltip
} from 'frontend/components/UI'
import ContextMenu, { Item } from '../ContextMenu'

import classNames from 'classnames'
import CloudSyncStatus from 'frontend/components/UI/CloudSyncStatus'
import UninstallModal, {
  type UninstallAction
} from 'frontend/components/UI/UninstallModal'
import { getCardStatus, getImageFormatting } from './constants'
import { recallGameInfo, rememberGameInfo } from './gameInfoCache'
import { hasStatus } from 'frontend/hooks/hasStatus'
import fallBackImage from 'frontend/assets/heroic_card.jpg'
import LibraryContext from '../../LibraryContext'
import { formatSize } from 'common/format'
import { useDisplayUnits } from 'frontend/state/DisplayUnits'
import useGlobalState from 'frontend/state/GlobalStateV2'
import EditGameDialog from 'frontend/components/UI/EditGameDialog'
import { openInstallGameModal } from 'frontend/state/InstallGameModal'
import VndbSyncButton from '../LibraryHeader/VndbSyncButton'
import BulkGameMigrationDialog, {
  isMigratableGame
} from '../LibraryHeader/BulkGameMigrationDialog'
import { getGameVndbMatchKey } from 'common/vndb'

interface Card {
  handleGameCardClick: (appName: string, runner: Runner, game: GameInfo) => void
  pin: (key: string, index?: number) => void
  index: number
  total: number
  cardKey: string
  hasUpdate: boolean
  isRecent: boolean
  justPlayed: boolean
  gameInfo: GameInfo
  forceCard?: boolean
  dataTour?: string
  /** Pixel width to request the cover at; omitted keeps the original image. */
  coverWidth?: number
}

const storage: Storage = window.localStorage

const PENDING_STATUSES = ['launching', 'syncing-saves', 'uninstalling']

const GameCard = ({
  hasUpdate,
  handleGameCardClick,
  pin,
  cardKey,
  index,
  total,
  forceCard,
  isRecent = false,
  justPlayed = false,
  gameInfo: gameInfoFromProps,
  dataTour,
  coverWidth
}: Card) => {
  const [gameInfo, setGameInfo] = useState<GameInfo>(gameInfoFromProps)
  const [showUninstallModal, setShowUninstallModal] = useState(false)
  const [uninstallAction, setUninstallAction] = useState<UninstallAction>()
  const [showVndbSyncDialog, setShowVndbSyncDialog] = useState(false)
  const [showMigrationDialog, setShowMigrationDialog] = useState(false)
  const [isLaunching, setIsLaunching] = useState(false)
  const [focused, setFocused] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [syncOpen, setSyncOpen] = useState(false)

  // A menu/dialog may move focus into a portal outside the scrolling grid.
  const keepMounted =
    focused ||
    menuOpen ||
    syncOpen ||
    showVndbSyncDialog ||
    showUninstallModal ||
    showMigrationDialog ||
    isLaunching
  useLayoutEffect(() => {
    if (!keepMounted) return
    pin(cardKey, index)
    return () => pin(cardKey)
  }, [cardKey, index, keepMounted, pin])

  function buttonClick() {
    const { app_name, runner } = gameInfoFromProps
    if (runner !== 'sideload')
      handleGameCardClick(app_name, runner, gameInfoFromProps)
  }

  // A cover fetched from the store API to replace a missing/unreachable Steam
  // library image (see handleCoverError).
  const [steamCover, setSteamCover] = useState<string>()
  const triedSteamCover = useRef(false)
  const coverErrorCount = useRef(0)

  const { t } = useTranslation('gamepage')
  const { t: t2 } = useTranslation()
  const navigate = useNavigate()

  const {
    hiddenGames,
    favouriteGames,
    showDialogModal,
    activeController,
    connectivity
  } = useContext(ContextProvider)
  const { openGameSettingsModal, openGameLogsModal, openGameCategoriesModal } =
    useGlobalState.keys(
      'openGameSettingsModal',
      'openGameLogsModal',
      'openGameCategoriesModal'
    )

  const {
    layout,
    enableVndbIntegration,
    showVndbActionsOnGameCards,
    vndbMatches,
    setVndbMatches,
    isSelectingGames,
    isGameSelected,
    startGameSelection,
    toggleGameSelection
  } = useContext(LibraryContext)

  const {
    art_logo: logo = undefined,
    app_name: appName,
    runner,
    is_installed: isInstalled,
    install: gameInstallInfo
  } = gameInfoFromProps
  const title = gameInfoFromProps.overrides?.title || gameInfoFromProps.title
  const selected = isGameSelected(gameInfoFromProps)
  const holdTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const holdStartRef = useRef<{ x: number; y: number } | null>(null)
  const suppressNextClickRef = useRef(false)
  const art_cover =
    gameInfoFromProps.overrides?.art_cover || gameInfoFromProps.art_cover
  const cover =
    gameInfoFromProps.overrides?.art_square || gameInfoFromProps.art_square

  // Steam's library_600x900 portrait is often missing
  // only after its real CDN URL fails fetch a wiki portrait.
  const handleCoverError = (): void => {
    if (runner !== 'steam' || triedSteamCover.current) return
    coverErrorCount.current += 1
    if (coverErrorCount.current < 2) return
    triedSteamCover.current = true
    if (cover?.startsWith('http')) {
      void window.api.removeImageFromCache(cover)
    }
    window.api
      .getWikiGameInfo(gameInfo.title, appName, runner)
      .then((info) => {
        // No art anywhere: Heroic's card
        setSteamCover(info?.pcgamingwiki?.cover || fallBackImage)
      })
      .catch(() => setSteamCover(fallBackImage))
  }

  // No art anywhere: Heroic's card
  const handleCoverGone = (): void => {
    if (runner === 'steam' && steamCover !== fallBackImage) {
      setSteamCover(fallBackImage)
    }
  }

  const isInstallable =
    gameInfo.installable === undefined || gameInfo.installable // If it's undefined we assume it's installable

  const itchioStatus = gameInfo.itchio_status
  // Owned games need no tag; only hint when the game is free or not owned.
  const showItchioStatus =
    !!gameInfo.itchio_source &&
    (itchioStatus === 'free' || itchioStatus === 'unowned')
  const itchioLocked = itchioStatus === 'unowned' && !isInstalled

  const units = useDisplayUnits((state) => state.units)
  const installSizeBytes = gameInstallInfo?.install_size_bytes
  const size =
    installSizeBytes !== undefined
      ? formatSize(installSizeBytes, units)
      : (gameInstallInfo?.install_size ?? '0')

  const { status, folder, label, progress, previousProgress } = hasStatus(
    runner === 'sideload' ? gameInfoFromProps : gameInfo,
    size,
    'card'
  )

  const isBrowserGame = gameInfo.install.platform === 'Browser'

  // Start reading details in parallel with the installed-game probe.
  // A successful probe only confirms the install, so avoid a second IPC call.
  const infoStatus = status ?? 'installed'
  const infoReadRef = useRef(false)
  useEffect(() => {
    setIsLaunching(false)
    // On mount, a sideloaded game's library entry is the same store record the
    // backend would return, so there is nothing newer to ask for. A later
    // status change still reads the details again.
    const firstRun = !infoReadRef.current
    infoReadRef.current = true
    if (runner === 'sideload' && firstRun) {
      setGameInfo(gameInfoFromProps)
      return
    }
    const known = recallGameInfo(gameInfoFromProps, infoStatus)
    if (known) {
      setGameInfo(known)
      return
    }
    let current = true
    void getGameInfo(appName, runner).then(
      (newInfo) => {
        if (newInfo) rememberGameInfo(gameInfoFromProps, infoStatus, newInfo)
        if (current && newInfo) setGameInfo(newInfo)
      },
      (error) => console.warn('Failed to refresh game details', error)
    )
    return () => {
      current = false
    }
    // The entry object is read when the effect runs; a new one refetches on the next mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appName, runner, infoStatus])

  function handleUpdate() {
    if (gameInfo.runner !== 'sideload')
      void updateGame({ appName, runner, gameInfo })
  }

  const itchioBundle = gameInfo.itchio_source === 'bundle'

  const itchioStatusLabel =
    itchioStatus === 'free'
      ? t('itchio.status.free', 'Free')
      : itchioStatus === 'unowned'
        ? t('itchio.status.unowned', 'Not owned')
        : ''

  function openGameDetails() {
    if (itchioLocked) {
      openItchioLockedModal()
      return
    }
    void navigate(`/gamepage/${runner}/${appName}`, { state: { gameInfo } })
  }

  async function addItchioGameToCatalog() {
    const result = await window.api.itchioAddGameToCatalog(appName)
    if (result.status === 'done') {
      showDialogModal({
        title: t('itchio.catalog.added.title', 'Added to your catalog'),
        message: t(
          'itchio.catalog.added.message',
          'The game was added to your "heroic" collection on itch.io.'
        ),
        buttons: [{ text: t2('box.ok', 'OK') }]
      })
      return
    }
    showDialogModal({
      title: t('itchio.catalog.failed.title', 'Could not add to your catalog'),
      message: result.error ?? '',
      buttons: [{ text: t2('box.ok', 'OK') }]
    })
  }

  function openItchioLockedModal() {
    showDialogModal({
      title: t('itchio.locked.title', 'Not available in Heroic'),
      message: t(
        'itchio.locked.message',
        "Heroic can't install this game because you don't own it and it isn't free on itch.io. You can add it to your itch.io catalog to keep it in this library."
      ),
      buttons: [
        {
          text: t('itchio.locked.add', 'Add to catalog'),
          onClick: () => void addItchioGameToCatalog()
        },
        {
          text: t('itchio.locked.open', 'Open on itch.io'),
          onClick: () => {
            if (gameInfo.store_url)
              window.api.openExternalUrl(gameInfo.store_url)
          }
        },
        { text: t2('box.cancel', 'Cancel') }
      ]
    })
  }

  const grid = forceCard || layout === 'grid'

  const cancelSelectionHold = () => {
    if (holdTimeoutRef.current) {
      clearTimeout(holdTimeoutRef.current)
      holdTimeoutRef.current = null
    }
    holdStartRef.current = null
  }

  useEffect(() => {
    return () => {
      if (holdTimeoutRef.current) {
        clearTimeout(holdTimeoutRef.current)
      }
    }
  }, [])

  const handleSelectionPointerDown = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    if (
      isSelectingGames ||
      event.button !== 0 ||
      (event.target as HTMLElement).closest('button')
    ) {
      return
    }

    holdStartRef.current = { x: event.clientX, y: event.clientY }
    holdTimeoutRef.current = setTimeout(() => {
      suppressNextClickRef.current = true
      startGameSelection(gameInfoFromProps)
      cancelSelectionHold()
    }, 500)
  }

  const handleSelectionPointerMove = (
    event: React.PointerEvent<HTMLDivElement>
  ) => {
    const start = holdStartRef.current
    if (
      start &&
      (Math.abs(event.clientX - start.x) > 8 ||
        Math.abs(event.clientY - start.y) > 8)
    ) {
      cancelSelectionHold()
    }
  }

  const handleSelectionClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (suppressNextClickRef.current) {
      event.preventDefault()
      event.stopPropagation()
      suppressNextClickRef.current = false
      return
    }

    if (!isSelectingGames) {
      return
    }

    event.preventDefault()
    event.stopPropagation()
    toggleGameSelection(gameInfoFromProps)
  }

  const {
    isInstalling,
    isMoving,
    notSupportedGame,
    isUninstalling,
    isQueued,
    isPlaying,
    notAvailable,
    isUpdating,
    haveStatus
  } = getCardStatus(status)

  // A move fills the cover in like an install does.
  const installingGrayscale =
    isInstalling || isMoving ? `${125 - getProgress(progress)}%` : '100%'

  const handleRemoveFromQueue = () => {
    window.api.removeFromDMQueue(appName)
  }

  const renderIcon = () => {
    if (!isInstallable) {
      return (
        <GameActionButton
          iconOnly={grid}
          action="unavailable"
          label={t(
            'label.game.not-installable-game',
            'Game is NOT Installable'
          )}
        />
      )
    }

    if (notSupportedGame) {
      return (
        <GameActionButton
          iconOnly={grid}
          action="unavailable"
          label={t(
            'label.game.third-party-game',
            'Third-Party Game NOT Supported'
          )}
        />
      )
    }
    if (isUninstalling) {
      return (
        <GameActionButton
          action="busy"
          iconOnly={grid}
          label={t('status.uninstalling')}
        />
      )
    }
    if (isQueued) {
      return (
        <GameActionButton
          iconOnly={grid}
          action="queue"
          label={t('button.queue.remove', 'Remove from Queue')}
          onClick={() => handleRemoveFromQueue()}
        />
      )
    }
    if (isPlaying) {
      return (
        <GameActionButton
          iconOnly={grid}
          action="stop"
          label={t('label.playing.stop')}
          title={`${t('label.playing.stop')} (${title})`}
          onClick={() => handlePlay(runner)}
        />
      )
    }
    if (isInstalling || isQueued) {
      return (
        <GameActionButton
          iconOnly={grid}
          action="cancel"
          label={t('button.cancel')}
          title={`${t('button.cancel')} (${title})`}
          onClick={() => handlePlay(runner)}
        />
      )
    }
    if (isInstalled) {
      const disabled =
        isLaunching ||
        ['syncing-saves', 'launching', 'winetricks', 'redist'].includes(status!)
      return (
        <GameActionButton
          iconOnly={grid}
          action={notAvailable ? 'unavailable' : 'play'}
          label={
            notAvailable
              ? t('status.unavailable', 'Not available')
              : t('button.play', 'Play')
          }
          title={
            notAvailable
              ? t('status.unavailable', 'Not available')
              : `${t('label.playing.start')} (${title})`
          }
          disabled={disabled}
          onClick={() => handlePlay(runner)}
        />
      )
    }
    return (
      <GameActionButton
        iconOnly={grid}
        action="install"
        variant={grid ? undefined : 'ghost'}
        label={t('button.install')}
        title={`${t('button.install')} (${title})`}
        onClick={() => buttonClick()}
      />
    )
  }

  const isHiddenGame = useMemo(
    () => isGameHidden(gameInfo, hiddenGames),
    [hiddenGames, gameInfo]
  )

  const isFavouriteGame = useMemo(() => {
    return !!favouriteGames.list.find(
      (favouriteGame: FavouriteGame) => favouriteGame.appName === appName
    )
  }, [favouriteGames, appName])

  const onUninstallClick = function (action: UninstallAction) {
    setUninstallAction(action)
    setShowUninstallModal(true)
  }

  const isSideloaded = runner === 'sideload'
  const isVndbLinked =
    enableVndbIntegration &&
    Boolean(vndbMatches[getGameVndbMatchKey(gameInfoFromProps)]?.vndbId)
  const showVndbSync =
    enableVndbIntegration &&
    showVndbActionsOnGameCards &&
    Boolean(gameInfoFromProps.isVisualNovel) &&
    !gameInfoFromProps.install.is_dlc

  const handleEdit = () => {
    if (isSideloaded) {
      void openInstallGameModal({ appName, runner, gameInfo })
      return
    }

    showDialogModal({
      showDialog: true,
      title: t('edit-game.title', 'Edit Game'),
      message: (
        <EditGameDialog
          gameInfo={gameInfo}
          backdropClick={() => showDialogModal({ showDialog: false })}
        />
      )
    })
  }

  const items: Item[] = [
    {
      // remove from install queue
      label: t('button.queue.remove'),
      onclick: () => handleRemoveFromQueue(),
      show: isQueued && !isInstalling,
      icon: <Icon glyph={X} size="md" />
    },
    {
      // stop if running
      label: t('label.playing.stop'),
      onclick: async () => handlePlay(runner),
      show: isPlaying,
      icon: <Icon glyph={X} size="md" />
    },
    {
      // launch game
      label: t('label.playing.start'),
      onclick: async () => handlePlay(runner),
      show: isInstalled && !isPlaying && !isUpdating && !isQueued,
      icon: <Icon glyph={Play} size="md" />
    },
    {
      // update
      label: t('button.update', 'Update'),
      onclick: handleUpdate,
      show: hasUpdate && !isUpdating && !isQueued,
      icon: <Icon glyph={ArrowUpCircle} size="md" />
    },
    {
      // install
      label: t('button.install'),
      onclick: () => buttonClick(),
      show: !isInstalled && !isQueued && isInstallable,
      icon: <Icon glyph={Download} size="md" />
    },
    {
      // cancel installation/update
      label: t('button.cancel'),
      onclick: async () => handlePlay(runner),
      show: isInstalling || isUpdating,
      icon: <Icon glyph={X} size="md" />
    },
    {
      // open the game page
      label: t('button.details', 'Details'),
      onclick: openGameDetails,
      show: true,
      icon: <Icon glyph={ExternalLink} size="md" />
    },
    {
      label: t2('vndb.sync.title', 'Sync VNDB Titles'),
      onclick: () => setShowVndbSyncDialog(true),
      show: showVndbSync,
      icon: <Icon glyph={Search} size="md" />
    },
    {
      // settings
      label: t('submenu.settings', 'Settings'),
      onclick: () => openGameSettingsModal(gameInfo),
      show: isInstalled && !isUninstalling && !isBrowserGame,
      icon: <Icon glyph={Settings} size="md" />
    },
    {
      label: t('submenu.logs', 'Logs'),
      onclick: () => openGameLogsModal(gameInfo),
      show: isInstalled && !isUninstalling && !isBrowserGame,
      icon: <Icon glyph={FileText} size="md" />
    },
    {
      label: t('library.migration.game-button', 'Migrate Game'),
      onclick: () => setShowMigrationDialog(true),
      show:
        isMigratableGame(gameInfo) &&
        !isUpdating &&
        !isPlaying &&
        !isUninstalling,
      icon: <Icon glyph={FolderOutput} size="md" />
    },
    {
      label: isSideloaded
        ? t('button.sideload.edit', 'Edit App/Game')
        : t('edit-game.title', 'Edit Game'),
      onclick: handleEdit,
      show: true,
      icon: <Icon glyph={Pencil} size="md" />
    },
    {
      // hide
      label: t('button.hide_game', 'Hide Game'),
      onclick: () => hiddenGames.add(appName, title),
      show: !isHiddenGame,
      icon: <Icon glyph={EyeOff} size="md" />
    },
    {
      // unhide
      label: t('button.unhide_game', 'Unhide Game'),
      onclick: () =>
        hiddenGames.remove(
          appName,
          isHiddenByDefault(gameInfo) ? title : undefined
        ),
      show: isHiddenGame,
      icon: <Icon glyph={Eye} size="md" />
    },
    {
      label: t('button.add_to_favourites', 'Add To Favourites'),
      onclick: () => favouriteGames.add(appName, title),
      show: !isFavouriteGame,
      icon: <Icon glyph={Heart} size="md" />
    },
    {
      label: t('submenu.categories', 'Categories'),
      onclick: () => openGameCategoriesModal(gameInfo),
      show: true,
      icon: <Icon glyph={List} size="md" />
    },
    {
      label: t('button.remove_from_favourites', 'Remove From Favourites'),
      onclick: () => favouriteGames.remove(appName),
      show: isFavouriteGame,
      icon: <Icon glyph={HeartOff} size="md" />
    },
    {
      label: t('button.remove_from_recent', 'Remove From Recent'),
      onclick: async () => window.api.removeRecentGame(appName),
      show: isRecent,
      icon: <Icon glyph={ListX} size="md" />
    },
    {
      label: t('gamepage:box.uninstall.heroicOnly', 'Uninstall in Heroic'),
      onclick: () => onUninstallClick('heroicOnly'),
      show:
        isInstalled && !isUpdating && !isPlaying && !gameInfo.install.is_dlc,
      icon: <Icon glyph={ListX} size="md" />
    },
    {
      label: t('gamepage:box.uninstall.entirely', 'Uninstall entirely'),
      onclick: () => onUninstallClick('entirely'),
      show: isInstalled && !isUpdating && !isPlaying,
      icon: <Icon glyph={Trash2} size="md" />,
      tone: 'danger'
    }
  ]

  const wrapperClasses = classNames(grid ? 'gameCard' : 'gameListItem', {
    installed: isInstalled,
    hidden: isHiddenGame,
    notAvailable: notAvailable,
    gamepad: activeController,
    justPlayed: justPlayed,
    selectionMode: isSelectingGames,
    selected
  })

  const imgClasses = classNames('gameImg', { installed: isInstalled })
  const logoClasses = classNames('gameLogo', { installed: isInstalled })

  const showUpdateButton =
    hasUpdate && !isUpdating && !isQueued && !notAvailable

  return (
    <div
      className="gameCardWrapper"
      role="listitem"
      aria-posinset={index + 1}
      aria-setsize={total}
      onFocusCapture={() => setFocused(true)}
      onBlurCapture={({ currentTarget, relatedTarget }) => {
        // Keep the source row until Tab has reached the spacer. Otherwise the
        // gap grows during blur and Shift+Tab can jump to the wrong game.
        if (relatedTarget?.classList.contains('gameListSpacer')) {
          requestAnimationFrame(() => {
            if (!currentTarget.contains(document.activeElement))
              setFocused(false)
          })
        } else setFocused(false)
      }}
    >
      {showUninstallModal && (
        <UninstallModal
          appName={appName}
          runner={runner}
          isDlc={Boolean(gameInfo.install.is_dlc)}
          initialAction={uninstallAction}
          onClose={() => {
            setShowUninstallModal(false)
            setUninstallAction(undefined)
          }}
        />
      )}
      {showVndbSync && showVndbSyncDialog && (
        <VndbSyncButton
          list={[gameInfoFromProps]}
          autoOpen
          hideTrigger
          onMatchesChange={setVndbMatches}
          onClose={() => setShowVndbSyncDialog(false)}
        />
      )}
      {showMigrationDialog && (
        <BulkGameMigrationDialog
          games={[gameInfo]}
          onClose={() => setShowMigrationDialog(false)}
        />
      )}
      <ContextMenu
        items={items}
        onOpenChange={setMenuOpen}
        disabled={isSelectingGames}
        className="gameCardMenu"
      >
        <div
          className={wrapperClasses}
          data-app-name={appName}
          data-tour={dataTour}
          aria-selected={isSelectingGames ? selected : undefined}
          onPointerDown={handleSelectionPointerDown}
          onPointerMove={handleSelectionPointerMove}
          onPointerUp={cancelSelectionHold}
          onPointerCancel={cancelSelectionHold}
          onPointerLeave={cancelSelectionHold}
          onClickCapture={handleSelectionClick}
        >
          {selected && (
            <span className="gameCardSelectionIndicator">
              <Icon glyph={Check} size="sm" />
            </span>
          )}
          {haveStatus && !notAvailable ? (
            <Badge
              variant="success"
              onOverlay
              className={classNames('gameCardStatus', {
                'gameCardStatus--pending': PENDING_STATUSES.includes(status!)
              })}
            >
              {label}
            </Badge>
          ) : gameInfo.storeStatus ? (
            <Badge
              variant="warning"
              onOverlay
              className="gameCardStatus gameCardStatus--store"
            >
              {gameInfo.storeStatus === 'removed'
                ? t('status.removed', 'Removed')
                : t('status.delisted', 'Delisted')}
            </Badge>
          ) : (
            gameInfo.shorekeeper && (
              <Badge
                variant={
                  gameInfo.shorekeeper.mode === 'remote' ? 'neutral' : 'accent'
                }
                onOverlay
                className="gameCardStatus"
              >
                {gameInfo.shorekeeper.mode === 'cached'
                  ? t('shorekeeper.badge.cached', 'Cached')
                  : gameInfo.shorekeeper.mode === 'nas-direct'
                    ? t('shorekeeper.badge.nas', 'NAS')
                    : t('shorekeeper.badge.remote', 'Shorekeeper')}
              </Badge>
            )
          )}
          <Link
            to={`/gamepage/${runner}/${appName}`}
            state={{ gameInfo }}
            onClick={(event) => {
              if (!itchioLocked) return
              event.preventDefault()
              openItchioLockedModal()
            }}
            style={
              { '--installing-effect': installingGrayscale } as CSSProperties
            }
          >
            <StoreBadge
              runner={runner}
              vndb={isVndbLinked}
              title={isVndbLinked ? 'VNDB' : undefined}
            />
            {gameInfo.isFamilyShare && (
              <Tooltip
                content={t('label.steam-family-share', 'Steam Family Sharing')}
                asChild
              >
                <span className="family-share-icon">
                  <Users />
                </span>
              </Tooltip>
            )}
            {justPlayed ? (
              <CachedImage
                src={art_cover || fallBackImage}
                className="justPlayedImg"
                alt={title}
              />
            ) : (
              <CachedImage
                src={
                  grid
                    ? steamCover || getImageFormatting(cover, runner)
                    : art_cover || getImageFormatting(cover, runner)
                }
                fallback={art_cover}
                displayWidth={grid ? coverWidth : undefined}
                className={imgClasses}
                alt={title}
                onError={handleCoverError}
                onFinalError={handleCoverGone}
              />
            )}
            {(justPlayed || runner !== 'nile') && logo && (
              <CachedImage
                alt=""
                src={`${logo}?h=400&resize=1&w=300`}
                className={logoClasses}
              />
            )}
            {haveStatus && (
              <span
                className={classNames('gameListInfo', {
                  active: haveStatus,
                  installed: isInstalled
                })}
              >
                {label}
              </span>
            )}
          </Link>
          <div className="gameCardCaption">
            <span
              className={classNames('gameTitle', {
                active: haveStatus,
                installed: isInstalled
              })}
            >
              <span>{title}</span>
            </span>
            {(itchioBundle || (showItchioStatus && itchioStatusLabel)) && (
              <div className="itchioTags">
                {itchioBundle && (
                  <Badge variant="neutral" className="itchioStatus">
                    {t('itchio.status.bundle', 'Bundle')}
                  </Badge>
                )}
                {showItchioStatus && itchioStatusLabel && (
                  <Badge
                    variant={itchioStatus === 'unowned' ? 'warning' : 'info'}
                    className="itchioStatus"
                  >
                    {itchioStatusLabel}
                  </Badge>
                )}
              </div>
            )}
            <span
              className={classNames('runner', {
                active: haveStatus,
                installed: isInstalled
              })}
            >
              {getStoreName(runner, t2('Other'))}
            </span>
          </div>
          <CloudSyncStatus gameInfo={gameInfo} className="cloud-sync-icon" />
          <>
            <span className="icons">
              {showUpdateButton && (
                <GameActionButton
                  action="update"
                  label={t('button.update')}
                  title={`${t('button.update')} (${title})`}
                  iconOnly
                  onClick={() => handleUpdate()}
                />
              )}
              {showVndbSync && (
                <VndbSyncButton
                  list={[gameInfoFromProps]}
                  variant="icon"
                  onOpenChange={setSyncOpen}
                  onMatchesChange={setVndbMatches}
                />
              )}
              <SvgButton
                title={`${t('submenu.settings')} (${title})`}
                className="settingsIcon"
                onClick={(event) =>
                  event.currentTarget.dispatchEvent(
                    new MouseEvent('contextmenu', {
                      bubbles: true,
                      clientX: event.clientX,
                      clientY: event.clientY
                    })
                  )
                }
              >
                <Icon glyph={MoreVertical} strokeWidth={2} />
              </SvgButton>
              {renderIcon()}
            </span>
          </>
        </div>
      </ContextMenu>
    </div>
  )

  async function handlePlay(runner: Runner) {
    if (!isInstalled && !isQueued && gameInfo.runner !== 'sideload') {
      return install({
        gameInfo,
        installPath: folder || 'default',
        isInstalling,
        previousProgress,
        progress,
        t,
        showDialogModal
      })
    }

    if (isPlaying || isUpdating) {
      return sendKill(appName, runner)
    }

    if (isQueued) {
      storage.removeItem(appName)
      return window.api.removeFromDMQueue(appName)
    }

    if (isInstalled) {
      setIsLaunching(true)
      const isOffline = connectivity.status !== 'online'
      const notPlayableOffline = isOffline && !gameInfo.canRunOffline
      await launch({
        appName,
        t,
        runner,
        hasUpdate,
        showDialogModal,
        notPlayableOffline
      })
      setIsLaunching(false)
    }
    return
  }
}

export default memo(GameCard)
