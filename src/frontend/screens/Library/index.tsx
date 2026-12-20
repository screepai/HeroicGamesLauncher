import './index.css'

import React, {
  Suspense,
  lazy,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useLayoutEffect
} from 'react'

import ArrowDropUp from '@mui/icons-material/ArrowDropUpOutlined'
import { SectionHeader, Tooltip, UpdateComponent } from 'frontend/components/UI'
import { useTranslation } from 'react-i18next'

import { sortLibrary } from './helpers/sortLibrary'
import { useAvailabilityFilter } from './helpers/useAvailabilityFilter'
import ContextProvider from 'frontend/state/ContextProvider'

import GamesList from './components/GamesList'
import { FavouriteGame, GameInfo, HiddenGame, Runner } from 'common/types'
import type { VndbGameMatch } from 'common/types/vndb'
import ErrorComponent from 'frontend/components/UI/ErrorComponent'
import LibraryHeader from './components/LibraryHeader'
import LibraryManualActions from './components/LibraryHeader/LibraryManualActions'
import {
  amazonCategories,
  epicCategories,
  gogCategories,
  sideloadedCategories,
  zoomCategories,
  humbleBundleCategories,
  itchioCategories,
  steamCategories,
  countGames
} from 'frontend/helpers/library'
import { createHiddenGameFilter } from 'frontend/helpers/hiddenGames'
import RecentlyPlayed from './components/RecentlyPlayed'
import LibraryContext from './LibraryContext'
import { matchesItchioFilters } from './itchioFilters'
import { Category, PlatformsFilters, StoresFilters } from 'frontend/types'
import { hasHelp } from 'frontend/hooks/hasHelp'
import EmptyLibraryMessage from './components/EmptyLibrary'
import LibraryTour from './components/LibraryTour'

// Drag and drop is only needed once the categories dialog opens.
const CategoriesManager = lazy(() => import('./components/CategoriesManager'))
import AlphabetFilter from './components/AlphabetFilter'
import { openInstallGameModal } from 'frontend/state/InstallGameModal'
import { vndbMatchesCache } from 'frontend/state/rendererCaches'
import useAppSetting from 'frontend/hooks/useAppSetting'
import { matchesLibrarySearch, normalizeTitle } from './helpers/librarySearch'
import { groupGamesByCategory } from './helpers/categorySections'
import { normalizeStoresFilters } from 'frontend/helpers/storesFilters'

const storage = window.localStorage

function getStoredBoolean(key: string, fallback: boolean): boolean {
  const value = storage.getItem(key)
  if (value === 'true') {
    return true
  }
  if (value === 'false') {
    return false
  }
  return fallback
}

function handleModal(
  appName: string,
  runner: Runner,
  gameInfo: GameInfo | null
) {
  void openInstallGameModal({ appName, runner, gameInfo })
}

function isEditableElement(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) {
    return false
  }

  return Boolean(
    target.closest('input, textarea, select, [contenteditable="true"]')
  )
}

export default React.memo(function Library(): JSX.Element {
  const enableVndbIntegration = useAppSetting('enableVndbIntegration', true)
  const showVndbActionsOnGameCards = useAppSetting(
    'showVndbActionsOnGameCards',
    true
  )
  const { t } = useTranslation()

  const {
    libraryStatus,
    refreshing,
    refreshingInTheBackground,
    epic,
    gog,
    amazon,
    zoom,
    itchio,
    steam,
    humbleBundle,
    sideloadedLibrary,
    favouriteGames,
    libraryTopSection,
    platform,
    currentCustomCategories,
    customCategories,
    hiddenGames,
    gameUpdates
  } = useContext(ContextProvider)

  hasHelp(
    'library',
    t('help.title.library', 'Library'),
    <p>{t('help.content.library', 'Shows all owned games.')}</p>
  )

  const [layout, setLayout] = useState(
    () => storage.getItem('layout') || 'grid'
  )
  const handleLayout = (layout: string) => {
    storage.setItem('layout', layout)
    setLayout(layout)
  }

  const [storesFilters, setStoresFilters_] = useState<StoresFilters>(() => {
    const storesFiltersString = storage.getItem('storesFilters')
    if (storesFiltersString) {
      // If we have something stored, use that
      return normalizeStoresFilters(
        JSON.parse(storesFiltersString) as Partial<StoresFilters>
      )
    }
    // Else, use the old `category` filter
    // TODO: we can remove this eventually after a few releases and just use the code of the if
    const storedCategory = (storage.getItem('category') as Category) || 'all'
    return {
      legendary: epicCategories.includes(storedCategory),
      gog: gogCategories.includes(storedCategory),
      nile: amazonCategories.includes(storedCategory),
      sideload: sideloadedCategories.includes(storedCategory),
      zoom: zoomCategories.includes(storedCategory),
      itchio: itchioCategories.includes(storedCategory),
      steam: steamCategories.includes(storedCategory),
      'humble-bundle': humbleBundleCategories.includes(storedCategory)
    }
  })

  const setStoresFilters = (newFilters: StoresFilters) => {
    storage.setItem('storesFilters', JSON.stringify(newFilters))
    setStoresFilters_(newFilters)
  }

  const [platformsFilters, setPlatformsFilters_] = useState<PlatformsFilters>(
    () => {
      const platformsFiltersString = storage.getItem('platformsFilters')
      if (platformsFiltersString) {
        // If we have something stored, use that
        return JSON.parse(platformsFiltersString) as PlatformsFilters
      }
      // Else, use the old `category` filter
      // TODO: we can remove this eventually after a few releases and just use the code of the if
      const storedCategory = storage.getItem('filterPlatform') || 'all'
      return {
        win: ['all', 'win'].includes(storedCategory),
        linux: ['all', 'linux'].includes(storedCategory),
        mac: ['all', 'mac'].includes(storedCategory),
        browser: ['all', 'browser'].includes(storedCategory)
      }
    }
  )

  const setPlatformsFilters = (newFilters: PlatformsFilters) => {
    storage.setItem('platformsFilters', JSON.stringify(newFilters))
    setPlatformsFilters_(newFilters)
  }

  const [filterText, setFilterText] = useState('')
  const [vndbMatches, setVndbMatches] = useState<Record<string, VndbGameMatch>>(
    {}
  )

  const [showHidden, setShowHidden] = useState(() =>
    getStoredBoolean('show_hidden', false)
  )
  const handleShowHidden = (value: boolean) => {
    storage.setItem('show_hidden', JSON.stringify(value))
    setShowHidden(value)
  }

  const [showFavouritesLibrary, setShowFavourites] = useState(() =>
    getStoredBoolean('show_favorites', false)
  )
  const handleShowFavourites = (value: boolean) => {
    storage.setItem('show_favorites', JSON.stringify(value))
    setShowFavourites(value)
  }

  const [showInstalledOnly, setShowInstalledOnly] = useState(() =>
    getStoredBoolean('show_installed_only', false)
  )
  const handleShowInstalledOnly = (value: boolean) => {
    storage.setItem('show_installed_only', JSON.stringify(value))
    setShowInstalledOnly(value)
  }

  const [showNonAvailable, setShowNonAvailable] = useState(() =>
    getStoredBoolean('show_non_available', true)
  )
  const handleShowNonAvailable = (value: boolean) => {
    storage.setItem('show_non_available', JSON.stringify(value))
    setShowNonAvailable(value)
  }

  const [showSupportOfflineOnly, setSupportOfflineOnly] = useState(() =>
    getStoredBoolean('show_support_offline_only', false)
  )
  const handleShowSupportOfflineOnly = (value: boolean) => {
    storage.setItem('show_support_offline_only', JSON.stringify(value))
    setSupportOfflineOnly(value)
  }

  const [showThirdPartyManagedOnly, setShowThirdPartyManagedOnly] = useState(
    () => getStoredBoolean('show_third_party_managed_only', false)
  )
  const handleShowThirdPartyOnly = (value: boolean) => {
    storage.setItem('show_third_party_managed_only', JSON.stringify(value))
    setShowThirdPartyManagedOnly(value)
  }

  const [showUpdatesOnly, setShowUpdatesOnly] = useState(() =>
    getStoredBoolean('show_updates_only', false)
  )
  const handleShowUpdatesOnly = (value: boolean) => {
    storage.setItem('show_updates_only', JSON.stringify(value))
    setShowUpdatesOnly(value)
  }

  const [showSteamOwnedOnly, setShowSteamOwnedOnly] = useState(() =>
    getStoredBoolean('show_steam_owned_only', false)
  )
  const handleShowSteamOwnedOnly = (value: boolean) => {
    storage.setItem('show_steam_owned_only', JSON.stringify(value))
    setShowSteamOwnedOnly(value)
  }

  // Provenance of itch.io games: free, bundle and software games are owned
  // like any other, so these narrow the list instead of adding a store.
  // Bundle and software games are hidden unless their filter is on, so
  // libraries with large bundles are not flooded by them.
  const [showFreeOnly, setShowFreeOnly] = useState(() =>
    getStoredBoolean('show_free_only', false)
  )
  const handleShowFreeOnly = (value: boolean) => {
    storage.setItem('show_free_only', JSON.stringify(value))
    setShowFreeOnly(value)
  }

  const [showBundlesOnly, setShowBundlesOnly] = useState(() =>
    getStoredBoolean('show_bundles_only', false)
  )
  const handleShowBundlesOnly = (value: boolean) => {
    storage.setItem('show_bundles_only', JSON.stringify(value))
    setShowBundlesOnly(value)
  }

  const [showItchioSoftwareOnly, setShowItchioSoftwareOnly] = useState(() =>
    getStoredBoolean('show_itchio_software_only', false)
  )
  const handleShowItchioSoftwareOnly = (value: boolean) => {
    storage.setItem('show_itchio_software_only', JSON.stringify(value))
    setShowItchioSoftwareOnly(value)
  }

  const [showCategories, setShowCategories] = useState(false)
  const [bulkCategoryGames, setBulkCategoryGames] = useState<GameInfo[] | null>(
    null
  )
  const [selectedGamesByKey, setSelectedGamesByKey] = useState<
    Record<string, GameInfo>
  >({})
  const selectedGames = useMemo(
    () => Object.values(selectedGamesByKey),
    [selectedGamesByKey]
  )
  const isSelectingGames = selectedGames.length > 0

  const getSelectionKey = (game: GameInfo) => `${game.runner}:${game.app_name}`

  const isGameSelected = (game: GameInfo) =>
    getSelectionKey(game) in selectedGamesByKey

  const startGameSelection = (game: GameInfo) => {
    setSelectedGamesByKey({ [getSelectionKey(game)]: game })
  }

  const toggleGameSelection = (game: GameInfo) => {
    setSelectedGamesByKey((current) => {
      const key = getSelectionKey(game)
      const next = { ...current }

      if (next[key]) {
        delete next[key]
      } else {
        next[key] = game
      }

      return next
    })
  }

  const selectAllGames = (games: GameInfo[]) => {
    setSelectedGamesByKey(
      Object.fromEntries(
        games.map((game) => [getSelectionKey(game), game] as const)
      )
    )
  }

  const clearGameSelection = () => setSelectedGamesByKey({})

  const openSelectedGamesCategories = () => {
    setBulkCategoryGames(selectedGames)
    setShowCategories(true)
  }

  const closeCategories = () => {
    setShowCategories(false)
    setBulkCategoryGames(null)
  }

  const [showAlphabetFilter, setShowAlphabetFilter] = useState(() =>
    getStoredBoolean('showAlphabetFilter', true)
  )
  const handleToggleAlphabetFilter = () => {
    const newValue = !showAlphabetFilter
    storage.setItem('showAlphabetFilter', JSON.stringify(newValue))
    setShowAlphabetFilter(newValue)
  }
  const [alphabetFilterLetter, setAlphabetFilterLetter] = useState<
    string | null
  >(null)

  const [sortDescending, setSortDescending] = useState(() =>
    getStoredBoolean('sortDescending', false)
  )
  function handleSortDescending(value: boolean) {
    storage.setItem('sortDescending', JSON.stringify(value))
    setSortDescending(value)
  }

  const [sortInstalled, setSortInstalled] = useState(() =>
    getStoredBoolean('sortInstalled', true)
  )
  function handleSortInstalled(value: boolean) {
    storage.setItem('sortInstalled', JSON.stringify(value))
    setSortInstalled(value)
  }

  const [showCategorySections, setShowCategorySections] = useState(() =>
    getStoredBoolean('showCategorySections', false)
  )
  function handleShowCategorySections(value: boolean) {
    storage.setItem('showCategorySections', JSON.stringify(value))
    setShowCategorySections(value)
  }

  const backToTopElement = useRef(null)

  //Remember scroll position
  useLayoutEffect(() => {
    const scrollPosition = parseInt(storage?.getItem('scrollPosition') || '0')

    // Avoid synchronous storage writes on every frame of a wheel gesture.
    let pending = 0
    const flushScrollPosition = () => {
      if (!pending) return
      window.clearTimeout(pending)
      pending = 0
      storage?.setItem('scrollPosition', String(document.body.scrollTop))
    }
    const storeScrollPosition = () => {
      window.clearTimeout(pending)
      pending = window.setTimeout(flushScrollPosition, 150)
    }

    document.body.addEventListener('scroll', storeScrollPosition)
    window.addEventListener('pagehide', flushScrollPosition)
    // Wait for the responsive grids to reserve their off-screen rows.
    const restore = requestAnimationFrame(() => {
      document.body.scrollTo(0, scrollPosition || 0)
    })

    return () => {
      cancelAnimationFrame(restore)
      flushScrollPosition()
      window.removeEventListener('pagehide', flushScrollPosition)
      document.body.removeEventListener('scroll', storeScrollPosition)
    }
  }, [])

  // bind back to top button
  useEffect(() => {
    const btn = document.getElementById('backToTopBtn')
    const topSpan = document.getElementById('top')

    // Reading scrollTop forces layout, so check once per frame and only write
    // the style when the button actually has to change.
    let frame = 0
    let shown: boolean | undefined
    const update = () => {
      frame = 0
      if (!btn || !topSpan) return
      const show = document.body.scrollTop > 450
      if (show === shown) return
      shown = show
      btn.style.visibility = show ? 'visible' : 'hidden'
    }
    const scrollCallback = () => {
      if (!frame) frame = requestAnimationFrame(update)
    }

    document.body.addEventListener('scroll', scrollCallback)
    return () => {
      cancelAnimationFrame(frame)
      document.body.removeEventListener('scroll', scrollCallback)
    }
  }, [])

  const backToTop = () => {
    const anchor = document.getElementById('top')
    if (anchor) {
      anchor.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }

  useEffect(() => {
    if (!enableVndbIntegration) {
      setVndbMatches({})
      return
    }

    let isMounted = true

    vndbMatchesCache
      .get()
      .then((matches) => {
        if (isMounted) {
          setVndbMatches(matches)
        }
      })
      .catch((error) => {
        console.error(error)
      })

    const removeHandleVndbMatchesChanged = window.api.vndb.onMatchesChanged(
      (_, matches) => {
        if (isMounted) {
          setVndbMatches(matches)
        }
      }
    )

    return () => {
      isMounted = false
      removeHandleVndbMatchesChanged()
    }
  }, [enableVndbIntegration])

  useEffect(() => {
    const focusSearchInput = () => {
      document.getElementById('search')?.focus()
    }

    const handleDocumentKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        isEditableElement(event.target)
      ) {
        return
      }

      if (event.key === 'Escape' && isSelectingGames) {
        event.preventDefault()
        clearGameSelection()
        return
      }

      if (event.key === 'Escape' && filterText) {
        event.preventDefault()
        setFilterText('')
        focusSearchInput()
        return
      }

      if (event.key === 'Backspace' && filterText) {
        event.preventDefault()
        setFilterText((current) => current.slice(0, -1))
        focusSearchInput()
        return
      }

      if (event.key.length !== 1 || (event.key === ' ' && !filterText)) {
        return
      }

      event.preventDefault()
      setFilterText((current) => `${current}${event.key}`)
      focusSearchInput()
    }

    document.addEventListener('keydown', handleDocumentKeyDown)
    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown)
    }
  }, [filterText, isSelectingGames])

  const installing = useMemo(
    () =>
      sortInstalled
        ? new Set(
            libraryStatus
              .filter((st) => st.status === 'installing')
              .map((st) => st.appName)
          )
        : undefined,
    [libraryStatus, sortInstalled]
  )

  // top section
  const showRecentGames = libraryTopSection.startsWith('recently_played')

  const favouriteGamesList = useMemo(() => {
    if (showHidden) {
      return favouriteGames.list
    }

    const hiddenAppNames = new Set(
      hiddenGames.list.map((hidden: HiddenGame) => hidden.appName)
    )

    return favouriteGames.list.filter(
      (game) => !hiddenAppNames.has(game.appName)
    )
  }, [favouriteGames, showHidden, hiddenGames])

  const showFavourites =
    libraryTopSection === 'favourites' && !!favouriteGamesList.length

  const favourites = useMemo(() => {
    const tempArray: GameInfo[] = []
    if (showFavourites || showFavouritesLibrary) {
      const favouriteAppNames = new Set(
        favouriteGamesList.map((favourite: FavouriteGame) => favourite.appName)
      )
      for (const games of [
        epic.library,
        gog.library,
        sideloadedLibrary,
        amazon.library,
        zoom.library,
        itchio.library,
        steam.library,
        humbleBundle.library
      ]) {
        for (const game of games) {
          if (favouriteAppNames.has(game.app_name)) tempArray.push(game)
        }
      }
    }
    return sortLibrary(tempArray)
  }, [
    showFavourites,
    showFavouritesLibrary,
    favouriteGamesList,
    epic,
    gog,
    amazon,
    sideloadedLibrary,
    zoom,
    itchio,
    steam,
    humbleBundle
  ])

  const favouritesIds = useMemo(() => {
    return new Set(favourites.map((game) => `${game.app_name}_${game.runner}`))
  }, [favourites])

  const searchableGames = useMemo(() => {
    const filterByPlatform = (library: GameInfo[]) => {
      if (!library) {
        return []
      }

      // check which platforms are turned on if valid for current platform
      let displayedPlatforms: string[] = []
      if (platformsFilters['win']) {
        displayedPlatforms.push('win')
      }
      if (platformsFilters['mac'] && platform === 'darwin') {
        displayedPlatforms.push('mac')
      }
      if (platformsFilters['linux'] && platform === 'linux') {
        displayedPlatforms.push('linux')
      }
      if (platformsFilters['browser']) {
        displayedPlatforms.push('browser')
      }

      // if all are turned off, display all instead
      if (!displayedPlatforms.length) {
        displayedPlatforms = Object.keys(platformsFilters)
      }

      // add platform variants to check with game info
      if (displayedPlatforms.includes('win')) {
        displayedPlatforms.push('windows')
      }
      if (displayedPlatforms.includes('mac')) {
        displayedPlatforms.push('osx', 'Mac')
      }

      const windows = displayedPlatforms.includes('windows')
      const linux = platform === 'linux' && displayedPlatforms.includes('linux')
      const mac = platform === 'darwin' && displayedPlatforms.includes('mac')
      return library.filter((game) => {
        if (game.is_installed) {
          return displayedPlatforms.includes(
            game.install?.platform?.toLowerCase() || 'windows'
          )
        }
        return (
          windows ||
          (linux && game.is_linux_native) ||
          (mac && game.is_mac_native)
        )
      })
    }

    let displayedStores: string[] = []
    if (storesFilters['gog'] && gog.username) {
      displayedStores.push('gog')
    }
    if (storesFilters['legendary'] && epic.username) {
      displayedStores.push('legendary')
    }
    if (storesFilters['nile'] && (amazon.user_id || amazon.username)) {
      displayedStores.push('nile')
    }
    if (storesFilters['humble-bundle'] && humbleBundle.email) {
      displayedStores.push('humble-bundle')
    }
    if (storesFilters['sideload']) {
      displayedStores.push('sideload')
    }
    if (storesFilters['zoom'] && zoom.username) {
      displayedStores.push('zoom')
    }
    if (storesFilters['itchio'] && itchio.username) {
      displayedStores.push('itchio')
    }
    if (storesFilters['steam'] && steam.enabled) {
      displayedStores.push('steam')
    }

    if (!displayedStores.length) {
      displayedStores = Object.keys(storesFilters)
    }

    const showEpic = epic.username && displayedStores.includes('legendary')
    const showGog = gog.username && displayedStores.includes('gog')
    const showAmazon =
      (amazon.user_id || amazon.username) && displayedStores.includes('nile')
    const showHumbleBundle =
      humbleBundle.email && displayedStores.includes('humble-bundle')
    const showSideloaded = displayedStores.includes('sideload')
    const showZoom = zoom.username && displayedStores.includes('zoom')
    const showItchio = itchio.username && displayedStores.includes('itchio')
    const showSteam = steam.enabled && displayedStores.includes('steam')

    const epicLibrary = showEpic ? epic.library : []
    const gogLibrary = showGog ? gog.library : []
    const sideloadedApps = showSideloaded ? sideloadedLibrary : []
    const amazonLibrary = showAmazon ? amazon.library : []
    const zoomLibrary = showZoom ? zoom.library : []
    const itchioLibrary = showItchio ? itchio.library : []
    const steamLibrary = showSteam ? steam.library : []
    const humbleBundleLibrary = showHumbleBundle ? humbleBundle.library : []

    let library: GameInfo[] = [
      ...sideloadedApps,
      ...epicLibrary,
      ...gogLibrary,
      ...amazonLibrary,
      ...zoomLibrary,
      ...itchioLibrary,
      ...steamLibrary,
      ...humbleBundleLibrary
    ]

    if (showFavouritesLibrary) {
      library = library.filter((game) =>
        favouritesIds.has(`${game.app_name}_${game.runner}`)
      )
    } else {
      library = library.filter((game) => !game.install.is_dlc)

      if (currentCustomCategories && currentCustomCategories.length > 0) {
        const gamesInSelectedCategories = new Set<string>()

        // loop through selected categories and add all games in all those categories
        currentCustomCategories.forEach((category) => {
          if (category === 'preset_uncategorized') {
            // in the case of the special "uncategorized" category, we read all
            // the categorized games and add the others to the list to show
            const categorizedGames = new Set(
              Object.values(customCategories.list).flat()
            )
            library.forEach((game) => {
              const gameId = `${game.app_name}_${game.runner}`
              if (!categorizedGames.has(gameId)) {
                gamesInSelectedCategories.add(gameId)
              }
            })
          } else {
            const gamesInCustomCategory = customCategories.list[category]

            if (gamesInCustomCategory) {
              gamesInCustomCategory.forEach((game) => {
                gamesInSelectedCategories.add(game)
              })
            }
          }
        })

        library = library.filter((game) =>
          gamesInSelectedCategories.has(`${game.app_name}_${game.runner}`)
        )
      }

      if (showSupportOfflineOnly) {
        library = library.filter((game) => game.canRunOffline)
      }

      if (showThirdPartyManagedOnly) {
        library = library.filter((game) => !!game.thirdPartyManagedApp)
      }

      if (showUpdatesOnly) {
        const updates = new Set(gameUpdates)
        library = library.filter((game) => updates.has(game.app_name))
      }

      if (showSteamOwnedOnly) {
        // Only hides Steam family-shared games; games from other stores (and
        // owned Steam games) are left untouched.
        library = library.filter((game) => !game.isFamilyShare)
      }

      if (showFreeOnly && itchio.username) {
        library = library.filter((game) => game.itchio_status === 'free')
      }

      if (itchio.username) {
        library = library.filter((game) =>
          matchesItchioFilters(game, showBundlesOnly, showItchioSoftwareOnly)
        )
      }

      if (showInstalledOnly) {
        library = library.filter((game) => game.is_installed)
      }
    }

    library = filterByPlatform(library)
    if (!showHidden) {
      const isHidden = createHiddenGameFilter(hiddenGames)
      library = library.filter((game) => !!game && !isHidden(game))
    }
    return library
  }, [
    storesFilters,
    platformsFilters,
    epic.library,
    epic.username,
    gog.library,
    gog.username,
    amazon.library,
    amazon.username,
    amazon.user_id,
    zoom.library,
    zoom.username,
    itchio.library,
    itchio.username,
    steam.library,
    steam.enabled,
    humbleBundle.library,
    humbleBundle.email,
    sideloadedLibrary,
    platform,
    showHidden,
    hiddenGames,
    showFavouritesLibrary,
    favouritesIds,
    currentCustomCategories,
    customCategories,
    showInstalledOnly,
    showSupportOfflineOnly,
    showThirdPartyManagedOnly,
    showUpdatesOnly,
    showSteamOwnedOnly,
    showFreeOnly,
    showBundlesOnly,
    showItchioSoftwareOnly,
    gameUpdates
  ])

  // Typing only changes the title query. Store and category filters stay intact.
  const filteredGames = useMemo(() => {
    const query = normalizeTitle(filterText)
    if (!query) return searchableGames
    const matches = enableVndbIntegration ? vndbMatches : undefined
    try {
      return searchableGames.filter((game) =>
        matchesLibrarySearch(game, query, matches)
      )
    } catch (error) {
      console.log(error)
      return searchableGames
    }
  }, [searchableGames, filterText, enableVndbIntegration, vndbMatches])

  const gamesForAlphabetFilter = useAvailabilityFilter(
    filteredGames,
    libraryStatus,
    !showNonAvailable && !showFavouritesLibrary
  )

  // select library
  const libraryToShow = useMemo(() => {
    let library = gamesForAlphabetFilter

    // Alphabetical filter
    if (alphabetFilterLetter) {
      library = library.filter((game) => {
        const title = game.overrides?.title || game.title
        if (!title) return false

        const processedTitle = title.replace(/^the\s/i, '')
        const firstCharMatch = processedTitle.match(/[a-zA-Z0-9]/)
        if (!firstCharMatch) return false
        const firstChar = firstCharMatch[0].toUpperCase()

        if (alphabetFilterLetter === '#') {
          return /[0-9]/.test(firstChar)
        } else {
          return firstChar === alphabetFilterLetter
        }
      })
    }

    return sortLibrary(library, sortDescending, installing)
  }, [gamesForAlphabetFilter, alphabetFilterLetter, sortDescending, installing])

  const categorySections = useMemo(() => {
    if (!showCategorySections) {
      return []
    }

    return groupGamesByCategory(
      libraryToShow,
      customCategories.listCategories(),
      customCategories.list,
      t('uncategorized', 'Uncategorized')
    )
  }, [showCategorySections, customCategories, libraryToShow, t])

  if (!epic && !gog && !amazon && !zoom) {
    return (
      <ErrorComponent
        message={t(
          'generic.error.component',
          'No Games found - Try to logout and login again or one of the options bellow'
        )}
      />
    )
  }

  return (
    <LibraryContext.Provider
      value={{
        storesFilters,
        platformsFilters,
        layout,
        showHidden,
        showFavourites: showFavouritesLibrary,
        showInstalledOnly,
        showNonAvailable,
        filterText,
        enableVndbIntegration,
        showVndbActionsOnGameCards,
        vndbMatches,
        setVndbMatches,
        setStoresFilters,
        handleLayout: handleLayout,
        setPlatformsFilters,
        handleSearch: setFilterText,
        setShowHidden: handleShowHidden,
        setShowFavourites: handleShowFavourites,
        setShowInstalledOnly: handleShowInstalledOnly,
        setShowNonAvailable: handleShowNonAvailable,
        setSortDescending: handleSortDescending,
        setSortInstalled: handleSortInstalled,
        showCategorySections,
        setShowCategorySections: handleShowCategorySections,
        showSupportOfflineOnly,
        setShowSupportOfflineOnly: handleShowSupportOfflineOnly,
        showThirdPartyManagedOnly,
        setShowThirdPartyManagedOnly: handleShowThirdPartyOnly,
        showUpdatesOnly,
        setShowUpdatesOnly: handleShowUpdatesOnly,
        showSteamOwnedOnly,
        setShowSteamOwnedOnly: handleShowSteamOwnedOnly,
        showFreeOnly,
        setShowFreeOnly: handleShowFreeOnly,
        showBundlesOnly,
        setShowBundlesOnly: handleShowBundlesOnly,
        showItchioSoftwareOnly,
        setShowItchioSoftwareOnly: handleShowItchioSoftwareOnly,
        sortDescending,
        sortInstalled,
        handleAddGameButtonClick: () => handleModal('', 'sideload', null),
        setShowCategories,
        showAlphabetFilter: showAlphabetFilter,
        onToggleAlphabetFilter: handleToggleAlphabetFilter,
        gamesForAlphabetFilter,
        alphabetFilterLetter,
        setAlphabetFilterLetter,
        selectedGames,
        isSelectingGames,
        isGameSelected,
        startGameSelection,
        toggleGameSelection,
        selectAllGames,
        clearGameSelection,
        openSelectedGamesCategories
      }}
    >
      <LibraryTour />

      <div className="listing">
        <span id="top" />
        <div className="libraryStickyTop">
          <LibraryHeader
            list={libraryToShow}
            onVndbMatchesChange={setVndbMatches}
          />

          {showAlphabetFilter && <AlphabetFilter />}
        </div>

        {showRecentGames && (
          <RecentlyPlayed
            handleModal={handleModal}
            onlyInstalled={libraryTopSection.endsWith('installed')}
            showHidden={showHidden}
          />
        )}

        {showFavourites && !showFavouritesLibrary && (
          <>
            <SectionHeader
              className="librarySectionHeader"
              title={t('favourites', 'Favourites')}
              subtitle={t('library.gamesCount', {
                count: countGames(favourites),
                defaultValue_one: '{{count}} game',
                defaultValue_other: '{{count}} games'
              })}
            />
            <GamesList
              library={favourites}
              handleGameCardClick={handleModal}
              isFavourite
              isFirstLane
            />
          </>
        )}

        {refreshing && !refreshingInTheBackground && <UpdateComponent />}

        {(!refreshing || refreshingInTheBackground) && (
          <SectionHeader
            className="librarySectionHeader"
            title={
              showFavourites
                ? t('favourites', 'Favourites')
                : t('title.allGames', 'All games')
            }
            subtitle={t('library.gamesCount', {
              count: countGames(libraryToShow),
              defaultValue_one: '{{count}} game',
              defaultValue_other: '{{count}} games'
            })}
            actions={
              <LibraryManualActions
                list={libraryToShow}
                onVndbMatchesChange={setVndbMatches}
              />
            }
          />
        )}

        {libraryToShow.length === 0 &&
          (!refreshing || refreshingInTheBackground) && <EmptyLibraryMessage />}

        {libraryToShow.length > 0 &&
          (!refreshing || refreshingInTheBackground) &&
          !showCategorySections && (
            <GamesList
              library={libraryToShow}
              layout={layout}
              handleGameCardClick={handleModal}
            />
          )}

        {libraryToShow.length > 0 &&
          (!refreshing || refreshingInTheBackground) &&
          showCategorySections &&
          categorySections.map((section) => (
            <section className="libraryCategorySection" key={section.name}>
              <SectionHeader
                className="librarySectionHeader"
                title={section.name}
                subtitle={t('library.gamesCount', {
                  count: countGames(section.games),
                  defaultValue_one: '{{count}} game',
                  defaultValue_other: '{{count}} games'
                })}
              />
              <GamesList
                library={section.games}
                layout={layout}
                handleGameCardClick={handleModal}
              />
            </section>
          ))}
      </div>

      <Tooltip content={t('library.backToTop', 'Back to top')} asChild>
        <button
          id="backToTopBtn"
          type="button"
          aria-label={t('library.backToTop', 'Back to top')}
          onClick={backToTop}
          ref={backToTopElement}
        >
          <ArrowDropUp id="backToTopArrow" className="material-icons" />
        </button>
      </Tooltip>

      {showCategories && (
        <Suspense fallback={null}>
          <CategoriesManager
            games={bulkCategoryGames ?? undefined}
            onClose={closeCategories}
          />
        </Suspense>
      )}
    </LibraryContext.Provider>
  )
})
