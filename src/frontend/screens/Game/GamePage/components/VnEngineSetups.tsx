import { useId, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type {
  VnCompatibilityEntry,
  VnCompatibilityPrefixSetup,
  VnCompatibilityResult
} from 'common/types/vnCompatibility'
import { Button, Icon, SettingsCard } from 'frontend/components/UI'
import {
  CompatibilityBadge,
  type CodecActionState
} from './VnCompatibilityEntry'

const VISIBLE_SETUPS = 3

type SetupGroup = {
  key: string
  name: string
  entries: VnCompatibilityEntry[]
  setup: VnCompatibilityPrefixSetup | undefined
}

function groupByRecipe(result: VnCompatibilityResult): SetupGroup[] {
  const groups = new Map<string, SetupGroup>()

  for (const entry of result.entries) {
    const name = entry.winePrefix.trim()
    const key = name.toLowerCase()
    const group = groups.get(key) ?? {
      key,
      name,
      entries: [],
      setup: undefined
    }
    group.entries.push(entry)
    group.setup ??= result.prefixSetups[entry.winePrefix]
    groups.set(key, group)
  }

  return [...groups.values()]
    .map((group) => ({
      ...group,
      entries: [...group.entries].sort((left, right) =>
        left.title.localeCompare(right.title)
      )
    }))
    .sort(
      (left, right) =>
        right.entries.length - left.entries.length ||
        left.name.localeCompare(right.name)
    )
}

export function CodecInstallButton({
  codecAction,
  codecs,
  label,
  onInstallCodecs
}: {
  codecAction: CodecActionState
  codecs: string[]
  label: string
  onInstallCodecs: (codecs: string[]) => void
}) {
  const { t } = useTranslation('gamepage')

  if (codecAction === 'hidden' || !codecs.length) return null

  let title: string | undefined
  if (codecAction === 'shared-prefix') {
    title = t(
      'compatibility.install-codecs-shared-prefix',
      'Create a separate prefix for this game first.'
    )
  } else if (codecAction === 'busy') {
    title = t(
      'compatibility.install-codecs-busy',
      'Close the game and wait for current operations to finish first.'
    )
  }

  return (
    <Button
      variant="primary"
      size="sm"
      onClick={() => onInstallCodecs(codecs)}
      disabled={codecAction !== 'ready'}
      title={title}
    >
      {label}
    </Button>
  )
}

function SetupRow({
  group,
  codecAction,
  onInstallCodecs
}: {
  group: SetupGroup
  codecAction: CodecActionState
  onInstallCodecs: (codecs: string[]) => void
}) {
  const { t } = useTranslation('gamepage')
  const [expanded, setExpanded] = useState(false)
  const gamesId = useId()
  const codecs = group.setup?.specialCodecs ?? []
  const winetricks = group.setup?.winetricks ?? []
  const components = [
    codecs.length > 0
      ? `${t('compatibility.special-codecs', 'Special Codecs')}: ${codecs.join(', ')}`
      : '',
    winetricks.length > 0
      ? `${t('compatibility.winetricks', 'Winetricks components')}: ${winetricks.join(', ')}`
      : ''
  ].filter(Boolean)

  return (
    <li className="vnSetupRow">
      <div className="vnSetupRowHead">
        <button
          type="button"
          className="vnSetupToggle"
          aria-expanded={expanded}
          aria-controls={gamesId}
          onClick={() => setExpanded((current) => !current)}
        >
          <Icon glyph={expanded ? ChevronDown : ChevronRight} size="sm" />
          <span className="vnSetupName">
            {group.name ||
              t('compatibility.recipe-unspecified', 'Not specified')}
          </span>
          <span className="vnSetupCount">
            {t('compatibility.used-by', 'Used by {{count}} games', {
              count: group.entries.length
            })}
          </span>
        </button>
        <CodecInstallButton
          codecAction={codecAction}
          codecs={codecs}
          label={t('compatibility.install-recipe-codecs', 'Install codecs')}
          onInstallCodecs={onInstallCodecs}
        />
      </div>
      <p className="vnSetupComponents">
        {components.length > 0
          ? components.join(' · ')
          : t(
              'compatibility.no-extra-components',
              'No extra codecs or winetricks components'
            )}
      </p>
      {expanded && (
        <ul id={gamesId} className="vnSetupGames">
          {group.entries.map((entry) => (
            <li key={`${entry.title}:${entry.wineVersion}`}>
              <div className="vnSetupGameHead">
                <span className="vnSetupGameTitle">{entry.title}</span>
                <CompatibilityBadge value={entry.linux} />
                {entry.wineVersion && (
                  <span className="vnSetupGameWine">{entry.wineVersion}</span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </li>
  )
}

export default function VnEngineSetups({
  result,
  engine,
  codecAction,
  onInstallCodecs
}: {
  result: VnCompatibilityResult
  engine: string | undefined
  codecAction: CodecActionState
  onInstallCodecs: (codecs: string[]) => void
}) {
  const { t } = useTranslation('gamepage')
  const groups = useMemo(() => groupByRecipe(result), [result])
  const [showAll, setShowAll] = useState(false)
  const visible = showAll ? groups : groups.slice(0, VISIBLE_SETUPS)

  return (
    <SettingsCard
      className="vnEngineSetups"
      title={t(
        'compatibility.other-games-title',
        'What other {{engine}} games use',
        { engine }
      )}
    >
      <ul className="vnSetupList">
        {visible.map((group) => (
          <SetupRow
            key={group.key}
            group={group}
            codecAction={codecAction}
            onInstallCodecs={onInstallCodecs}
          />
        ))}
      </ul>
      {groups.length > VISIBLE_SETUPS && (
        <Button
          variant="link"
          size="sm"
          className="vnSetupShowAll"
          aria-expanded={showAll}
          onClick={() => setShowAll((current) => !current)}
        >
          {showAll
            ? t('compatibility.show-fewer-setups', 'Show fewer setups')
            : t('compatibility.show-all-setups', 'Show all {{count}} setups', {
                count: groups.length
              })}
        </Button>
      )}
    </SettingsCard>
  )
}
