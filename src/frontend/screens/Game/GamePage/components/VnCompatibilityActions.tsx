import './VnCompatibilityActions.css'

import { useCallback, useContext, useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GameInfo } from 'common/types'
import { isGameOperation } from 'common/gameStatus'
import type {
  VnCompatibilityEntry as CompatibilityEntry,
  VnCompatibilityResult
} from 'common/types/vnCompatibility'
import { getRecommendedCodecs } from 'common/vnEngineNames'
import { isWindowsPlatform } from 'common/utils'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { Alert, Button, Icon, SettingsCard } from 'frontend/components/UI'
import useAppSetting from 'frontend/hooks/useAppSetting'
import { isDefaultWinePrefix } from 'frontend/helpers/winePrefix'
import useGlobalState from 'frontend/state/GlobalStateV2'
import GameContext from '../../GameContext'
import SpecialCodecSetupDialog from './SpecialCodecSetupDialog'
import VnCodecCard from './VnCodecCard'
import VnCompatibilityEntry, {
  type CodecActionState
} from './VnCompatibilityEntry'
import VnEngineSetups from './VnEngineSetups'
import VnFontsCard from './VnFontsCard'

type CodecSetup = {
  codecs: string[]
  fonts?: boolean
}

type Props = {
  gameInfo: GameInfo
  result: VnCompatibilityResult | null
  engine: string | undefined
}

const vnWikiIssuesUrl = 'https://github.com/VNWiki/visual-novel-wiki/issues'

function getCompiledEngineNotes(entries: CompatibilityEntry[]) {
  const notes = new Map<string, Set<string>>()

  for (const entry of entries) {
    for (const note of entry.notes) {
      const sourceGames = notes.get(note) ?? new Set<string>()
      sourceGames.add(entry.title)
      notes.set(note, sourceGames)
    }
  }

  return [...notes]
    .map(([note, sourceGames]) => ({
      note,
      sourceGames: [...sourceGames].sort((left, right) =>
        left.localeCompare(right)
      )
    }))
    .sort(
      (left, right) =>
        right.sourceGames.length - left.sourceGames.length ||
        left.note.localeCompare(right.note)
    )
}

const VISIBLE_NOTES = 5
const VISIBLE_SOURCE_GAMES = 3

function EngineNotes({
  notes
}: {
  notes: ReturnType<typeof getCompiledEngineNotes>
}) {
  const { t } = useTranslation('gamepage')
  const [showAll, setShowAll] = useState(false)
  const listId = useId()
  const visible = showAll ? notes : notes.slice(0, VISIBLE_NOTES)

  return (
    <SettingsCard
      className="vnCompatibilityEngineNotes"
      title={t('compatibility.engine-notes', 'Documented notes')}
    >
      <ul id={listId}>
        {visible.map(({ note, sourceGames }) => (
          <li key={note}>
            <span>{note}</span>
            <small title={sourceGames.join(', ')}>
              {sourceGames.length > VISIBLE_SOURCE_GAMES
                ? t(
                    'compatibility.note-source-games-more',
                    'Reported for: {{games}} and {{count}} more',
                    {
                      games: sourceGames
                        .slice(0, VISIBLE_SOURCE_GAMES)
                        .join(', '),
                      count: sourceGames.length - VISIBLE_SOURCE_GAMES
                    }
                  )
                : t(
                    'compatibility.note-source-games',
                    'Reported for: {{games}}',
                    { games: sourceGames.join(', ') }
                  )}
            </small>
          </li>
        ))}
      </ul>
      {notes.length > VISIBLE_NOTES && (
        <Button
          variant="link"
          size="sm"
          className="vnNotesShowAll"
          aria-expanded={showAll}
          aria-controls={listId}
          onClick={() => setShowAll((current) => !current)}
        >
          {showAll
            ? t('compatibility.show-fewer-notes', 'Show fewer notes')
            : t('compatibility.show-all-notes', 'Show all {{count}} notes', {
                count: notes.length
              })}
        </Button>
      )}
    </SettingsCard>
  )
}

function Basics() {
  const { t } = useTranslation('gamepage')
  const [open, setOpen] = useState(false)
  const bodyId = useId()

  return (
    <section className="vnCompatibilityBasics">
      <button
        type="button"
        className="vnBasicsToggle"
        aria-expanded={open}
        aria-controls={bodyId}
        onClick={() => setOpen((current) => !current)}
      >
        <Icon glyph={open ? ChevronDown : ChevronRight} size="sm" />
        {t('compatibility.basics-title', 'Before you begin')}
      </button>
      {open && (
        <ul id={bodyId}>
          <li>
            {t(
              'compatibility.basics-locale',
              'Enable JP locale for this game. If text is missing or broken, add Japanese fonts to the Wine prefix.'
            )}
          </li>
          <li>
            {t(
              'compatibility.basics-prefix',
              'Use a separate prefix for each game. Recreate it if you change Wine versions after installing components.'
            )}
          </li>
        </ul>
      )}
    </section>
  )
}

function getCodecActionState({
  hasPrefix,
  isWindowsGame,
  usesSharedPrefix,
  busy
}: {
  hasPrefix: boolean
  isWindowsGame: boolean
  usesSharedPrefix: boolean
  busy: boolean
}): CodecActionState {
  if (!hasPrefix || !isWindowsGame) return 'hidden'
  if (usesSharedPrefix) return 'shared-prefix'
  if (busy) return 'busy'
  return 'ready'
}

export default function VnCompatibilityActions({
  gameInfo,
  result,
  engine
}: Props) {
  const { t } = useTranslation('gamepage')
  const { gameSettings, status } = useContext(GameContext)
  const sharedWinePrefix = useAppSetting('sharedWinePrefix', '')
  const defaultWinePrefix = useAppSetting('winePrefix', '')
  const { openGameSettingsModal } = useGlobalState.keys('openGameSettingsModal')
  const [codecSetup, setCodecSetup] = useState<CodecSetup | null>(null)
  const currentPrefix = gameInfo.is_installed
    ? gameSettings?.winePrefix.trim()
    : ''
  const usesSharedPrefix = Boolean(
    currentPrefix &&
    isDefaultWinePrefix(currentPrefix, [sharedWinePrefix, defaultWinePrefix])
  )
  const [installedCodecs, setInstalledCodecs] = useState<string[]>([])
  const [hasFonts, setHasFonts] = useState(false)
  const operationBusy = Boolean(status && isGameOperation(status))
  const codecAction = getCodecActionState({
    hasPrefix: Boolean(currentPrefix),
    isWindowsGame: isWindowsPlatform(gameInfo.install.platform),
    usesSharedPrefix,
    busy: operationBusy || Boolean(codecSetup)
  })

  const refreshInstalledCodecs = useCallback(() => {
    if (!currentPrefix) {
      setInstalledCodecs([])
      setHasFonts(false)
      return Promise.resolve()
    }
    return Promise.all([
      window.api.vnCompatibility
        .getInstalledCodecs(currentPrefix)
        .then(setInstalledCodecs)
        .catch(() => setInstalledCodecs([])),
      window.api.vnCompatibility
        .hasJapaneseFonts(currentPrefix)
        .then(setHasFonts)
        .catch(() => setHasFonts(false))
    ])
  }, [currentPrefix])
  useEffect(() => {
    void refreshInstalledCodecs()
  }, [refreshInstalledCodecs])

  function openWineSettings() {
    localStorage.setItem(`${gameInfo.app_name}-setting_tab`, 'wine')
    openGameSettingsModal(gameInfo)
  }

  function openCodecSetup(codecs: string[]) {
    setCodecSetup((current) => current ?? { codecs })
  }

  function openFontsSetup() {
    setCodecSetup((current) => current ?? { codecs: [], fonts: true })
  }

  function closeCodecSetup() {
    setCodecSetup(null)
    void refreshInstalledCodecs()
  }

  const isEngineMatch = result?.match === 'engine'
  const recommendedCodecs = getRecommendedCodecs(engine)
  const engineNotes = isEngineMatch
    ? getCompiledEngineNotes(result.entries)
    : []

  return (
    <>
      {result && !isEngineMatch && (
        <div className="vnCompatibilityEntries">
          {result.entries.map((entry) => (
            <VnCompatibilityEntry
              key={`${entry.title}:${entry.winePrefix}:${entry.wineVersion}`}
              entry={entry}
              prefixSetup={result.prefixSetups[entry.winePrefix]}
              codecAction={codecAction}
              onInstallCodecs={openCodecSetup}
            />
          ))}
        </div>
      )}
      <VnCodecCard
        key={engine ?? ''}
        engine={engine}
        recommendedCodecs={recommendedCodecs}
        installedCodecs={installedCodecs}
        hasPrefix={Boolean(currentPrefix)}
        codecAction={codecAction}
        onInstallCodecs={openCodecSetup}
        onCreatePrefix={openWineSettings}
      />
      <VnFontsCard
        installed={hasFonts}
        codecAction={codecAction}
        onInstallFonts={openFontsSetup}
        onCreatePrefix={openWineSettings}
      />
      {result && isEngineMatch && (
        <VnEngineSetups
          result={result}
          engine={engine}
          codecAction={codecAction}
          onInstallCodecs={openCodecSetup}
        />
      )}
      {engineNotes.length > 0 && <EngineNotes notes={engineNotes} />}
      {currentPrefix && (
        <SettingsCard
          className="vnCompatibilityCurrentPrefix"
          title={t(
            'compatibility.heroic-prefix-title',
            'Current Heroic Wine prefix'
          )}
          description={t(
            'compatibility.heroic-prefix-description',
            "Codecs and fonts are installed into this game's own prefix."
          )}
        >
          <code title={currentPrefix}>{currentPrefix}</code>
          {usesSharedPrefix && (
            <Alert variant="warning">
              {t(
                'compatibility.shared-prefix-warning',
                'This is Heroic’s shared prefix. Choose a dedicated prefix for this game before installing codecs so other games are not modified.'
              )}
            </Alert>
          )}
          <div className="vnCompatibilityPrefixActions">
            {usesSharedPrefix && (
              <Button
                variant="primary"
                size="sm"
                onClick={openWineSettings}
                disabled={operationBusy}
              >
                {t(
                  'compatibility.create-separate-prefix-settings',
                  'Create separate prefix in settings'
                )}
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => window.api.showItemInFolder(currentPrefix)}
            >
              {t('compatibility.open-prefix-folder', 'Open prefix folder')}
            </Button>
            {!usesSharedPrefix && (
              <Button variant="secondary" size="sm" onClick={openWineSettings}>
                {t('compatibility.change-prefix', 'Change in game settings')}
              </Button>
            )}
          </div>
        </SettingsCard>
      )}
      <Basics />
      {!result && (
        <Button
          variant="link"
          size="sm"
          className="vnCompatibilitySuggest"
          onClick={() => window.api.openExternalUrl(vnWikiIssuesUrl)}
        >
          {t('compatibility.suggest', 'Missing from VNWiki? Suggest it')}
        </Button>
      )}
      {codecSetup && currentPrefix && (
        <SpecialCodecSetupDialog
          codecs={codecSetup.codecs}
          fonts={codecSetup.fonts}
          currentPrefix={currentPrefix}
          gameInfo={gameInfo}
          onClose={closeCodecSetup}
        />
      )}
    </>
  )
}
