import './DiscordRpcBuilder.css'

import { useMemo, useState } from 'react'
import { MenuItem } from '@mui/material'
import { useTranslation } from 'react-i18next'
import {
  DEFAULT_DISCORD_RPC_CONFIG,
  type DiscordRpcConfig,
  type DiscordRpcTitleSource
} from 'common/types/discordRpc'
import {
  buildDiscordActivity,
  DISCORD_RPC_PLACEHOLDER_IMAGE,
  mergeDiscordRpcConfig
} from 'common/discordRpc'
import type { VndbGameMatch } from 'common/types/vndb'
import {
  Button,
  SelectField,
  TextInputField,
  ToggleSwitch
} from 'frontend/components/UI'
import useSetting from 'frontend/hooks/useSetting'
import useAppSetting from 'frontend/hooks/useAppSetting'

type TemplateFieldKey =
  | 'detailsTemplate'
  | 'stateTemplate'
  | 'largeImageTextTemplate'

const TOKENS = [
  '{title}',
  '{route}',
  '{routeOrDeveloper}',
  '{developer}',
  '{playtimeSummary}',
  '{totalPlayed}',
  '{sessionPlayed}',
  '{progress}',
  '{rating}',
  '{length}'
] as const

const PRESETS: Array<{
  id: string
  label: string
  config: Partial<DiscordRpcConfig>
}> = [
  {
    id: 'default',
    label: 'Default',
    config: DEFAULT_DISCORD_RPC_CONFIG
  },
  {
    id: 'shiori',
    label: 'Shiori Detailed',
    config: {
      detailsTemplate: '{routeOrDeveloper}',
      stateTemplate: '{totalPlayed} read • {progress} of {length}',
      largeImageTextTemplate: '{title} ({rating})'
    }
  },
  {
    id: 'route-focus',
    label: 'Route Focus',
    config: {
      detailsTemplate: '{route}',
      stateTemplate: '{developer} • {totalPlayed}',
      largeImageTextTemplate: '{title}'
    }
  },
  {
    id: 'minimal',
    label: 'Minimal',
    config: {
      detailsTemplate: '',
      stateTemplate: '{totalPlayed} read',
      largeImageTextTemplate: '{title}'
    }
  }
]

const SAMPLE_MATCH: VndbGameMatch = {
  appName: 'sample-vn',
  runner: 'sideload',
  title: 'White Album 2',
  vndbId: 'v7771',
  vndbTitle: 'White Album 2',
  originalTitle: 'WHITE ALBUM2',
  imageUrl: 'https://t.vndb.org/cv/sample.jpg',
  imageSexual: 0,
  imageViolence: 0,
  rating: 90.4,
  length: 5,
  lengthMinutes: 3600,
  developers: ['Leaf'],
  syncedAt: '2026-01-01T00:00:00.000Z'
}

export default function DiscordRpcBuilder() {
  const { t } = useTranslation()
  const discordRPC = useAppSetting('discordRPC', false)
  const [enableVndbIntegration] = useSetting('enableVndbIntegration', true)
  const [useVndbDiscordRichPresence] = useSetting(
    'useVndbDiscordRichPresence',
    true
  )
  const [storedConfig, setStoredConfig] = useSetting(
    'discordRpcConfig',
    DEFAULT_DISCORD_RPC_CONFIG
  )

  const [focusedField, setFocusedField] =
    useState<TemplateFieldKey>('detailsTemplate')
  const [previewWithRoute, setPreviewWithRoute] = useState(true)
  const [previewNsfwCover, setPreviewNsfwCover] = useState(false)

  const config = useMemo(
    () => mergeDiscordRpcConfig(storedConfig),
    [storedConfig]
  )
  const disabled = !discordRPC

  const fieldLabels: Record<TemplateFieldKey, string> = {
    detailsTemplate: t(
      'setting.discordRpcBuilder.detailsTemplate',
      'Line 1 (Details)'
    ),
    stateTemplate: t(
      'setting.discordRpcBuilder.stateTemplate',
      'Line 2 (State)'
    ),
    largeImageTextTemplate: t(
      'setting.discordRpcBuilder.imageTextTemplate',
      'Cover hover tooltip'
    )
  }

  const presetLabels: Record<string, string> = {
    default: t('setting.discordRpcBuilder.preset.default', 'Default'),
    shiori: t('setting.discordRpcBuilder.preset.shiori', 'Shiori Detailed'),
    'route-focus': t(
      'setting.discordRpcBuilder.preset.route-focus',
      'Route Focus'
    ),
    minimal: t('setting.discordRpcBuilder.preset.minimal', 'Minimal')
  }

  const updateConfig = (patch: Partial<DiscordRpcConfig>) => {
    setStoredConfig({ ...config, ...patch })
  }

  const insertToken = (token: string) => {
    const currentValue = config[focusedField] ?? ''
    const separator =
      currentValue.trim().length > 0 && !currentValue.endsWith(' ') ? ' ' : ''
    updateConfig({ [focusedField]: `${currentValue}${separator}${token}` })
  }

  const previewActivity = useMemo(() => {
    const match: VndbGameMatch | null =
      enableVndbIntegration && useVndbDiscordRichPresence
        ? {
            ...SAMPLE_MATCH,
            imageSexual: previewNsfwCover ? 2 : 0
          }
        : null

    return buildDiscordActivity({
      gameInfo: {
        title: 'White Album 2 (Local)',
        art_square: 'https://t.vndb.org/cv/sample.jpg',
        isVisualNovel: true,
        install: { installed_at: '2026-10-12T00:00:00.000Z' }
      },
      vndbMatch: match,
      config,
      route: previewWithRoute ? 'Closing Chapter — Kazusa True' : null,
      startedAt: Date.now() - 42 * 60 * 1000,
      totalPlayedMinutes: 1520,
      sessionPlayedMinutes: 42
    })
  }, [
    config,
    enableVndbIntegration,
    previewNsfwCover,
    previewWithRoute,
    useVndbDiscordRichPresence
  ])

  const showingPlaceholderCover =
    previewActivity?.largeImageKey === DISCORD_RPC_PLACEHOLDER_IMAGE

  return (
    <div id="discordRpcBuilder" className="discordRpcBuilder">
      <div className="discordRpcBuilder__header">
        <h4 className="discordRpcBuilder__title">
          {t(
            'setting.discordRpcBuilder.title',
            'Discord Rich Presence builder'
          )}
        </h4>
        <div className="discordRpcBuilder__presets">
          {PRESETS.map((preset) => (
            <Button
              key={preset.id}
              size="sm"
              variant="secondary"
              disabled={disabled}
              onClick={() => updateConfig(preset.config)}
            >
              {presetLabels[preset.id] ?? preset.label}
            </Button>
          ))}
        </div>
      </div>

      {previewActivity && (
        <div
          className="discordRpcBuilder__previewCard"
          role="group"
          aria-label={t(
            'setting.discordRpcBuilder.previewLabel',
            'Discord Rich Presence live preview'
          )}
        >
          <div className="discordRpcBuilder__previewHeader">
            <span>
              {t('setting.discordRpcBuilder.playingHeader', 'Playing a game')}
            </span>
            <div className="discordRpcBuilder__previewToggles">
              <label className="discordRpcBuilder__previewToggle">
                <input
                  type="checkbox"
                  checked={previewWithRoute}
                  onChange={(e) => setPreviewWithRoute(e.target.checked)}
                />
                {t('setting.discordRpcBuilder.simulateRoute', 'Simulate route')}
              </label>
              <label className="discordRpcBuilder__previewToggle">
                <input
                  type="checkbox"
                  checked={previewNsfwCover}
                  onChange={(e) => setPreviewNsfwCover(e.target.checked)}
                />
                {t(
                  'setting.discordRpcBuilder.simulateNsfw',
                  'Simulate NSFW cover'
                )}
              </label>
            </div>
          </div>

          <div className="discordRpcBuilder__previewBody">
            <div
              className="discordRpcBuilder__previewCover discordRpcBuilder__previewCover--placeholder"
              title={previewActivity.largeImageText}
            >
              {showingPlaceholderCover
                ? t('setting.discordRpcBuilder.coverHidden', 'Hidden cover')
                : t('setting.discordRpcBuilder.coverArt', 'VN Cover')}
            </div>

            <div className="discordRpcBuilder__previewMeta">
              <div className="discordRpcBuilder__previewName">
                {previewActivity.name}
              </div>
              {previewActivity.details && (
                <div className="discordRpcBuilder__previewLine">
                  {previewActivity.details}
                </div>
              )}
              {previewActivity.state && (
                <div className="discordRpcBuilder__previewLine">
                  {previewActivity.state}
                </div>
              )}
              {previewActivity.startTimestamp !== undefined && (
                <div className="discordRpcBuilder__previewTimer">
                  {t(
                    'setting.discordRpcBuilder.sampleElapsed',
                    '00:42:15 elapsed'
                  )}
                </div>
              )}
              {previewActivity.buttons?.map((button) => (
                <span
                  key={button.label}
                  className="discordRpcBuilder__previewButton"
                >
                  {button.label}
                </span>
              ))}
            </div>
          </div>
        </div>
      )}

      <div className="discordRpcBuilder__fields">
        <SelectField
          htmlId="discordRpcTitleSource"
          label={t(
            'setting.discordRpcBuilder.titleSourceLabel',
            'Title source'
          )}
          value={config.titleSource}
          disabled={disabled}
          onChange={(event) =>
            updateConfig({
              titleSource: event.target.value as DiscordRpcTitleSource
            })
          }
        >
          <MenuItem value="vndb">
            {t(
              'setting.discordRpcBuilder.titleSource.vndb',
              'VNDB romanized title'
            )}
          </MenuItem>
          <MenuItem value="original">
            {t(
              'setting.discordRpcBuilder.titleSource.original',
              'Original / Japanese title (VNDB)'
            )}
          </MenuItem>
          <MenuItem value="game">
            {t(
              'setting.discordRpcBuilder.titleSource.game',
              'Heroic library title'
            )}
          </MenuItem>
        </SelectField>

        <div onFocus={() => setFocusedField('detailsTemplate')}>
          <TextInputField
            htmlId="discordRpcDetailsTemplate"
            label={t(
              'setting.discordRpcBuilder.detailsTemplate',
              'Line 1 (Details)'
            )}
            value={config.detailsTemplate}
            disabled={disabled}
            placeholder="{routeOrDeveloper}"
            onChange={(value) => updateConfig({ detailsTemplate: value })}
          />
        </div>

        <div onFocus={() => setFocusedField('stateTemplate')}>
          <TextInputField
            htmlId="discordRpcStateTemplate"
            label={t(
              'setting.discordRpcBuilder.stateTemplate',
              'Line 2 (State)'
            )}
            value={config.stateTemplate}
            disabled={disabled}
            placeholder="{playtimeSummary}"
            onChange={(value) => updateConfig({ stateTemplate: value })}
          />
        </div>

        <div onFocus={() => setFocusedField('largeImageTextTemplate')}>
          <TextInputField
            htmlId="discordRpcImageTextTemplate"
            label={t(
              'setting.discordRpcBuilder.imageTextTemplate',
              'Cover hover tooltip'
            )}
            value={config.largeImageTextTemplate}
            disabled={disabled}
            placeholder="{title}"
            onChange={(value) =>
              updateConfig({ largeImageTextTemplate: value })
            }
          />
        </div>

        <div className="discordRpcBuilder__tokens">
          <span className="discordRpcBuilder__tokensLabel">
            {t(
              'setting.discordRpcBuilder.insertTokenInto',
              'Insert variable into {{field}}:',
              { field: fieldLabels[focusedField] }
            )}
          </span>
          {TOKENS.map((token) => (
            <button
              key={token}
              type="button"
              className="discordRpcBuilder__tokenChip"
              disabled={disabled}
              onClick={() => insertToken(token)}
            >
              {token}
            </button>
          ))}
        </div>
      </div>

      <ToggleSwitch
        htmlId="discordRpcWindowTitleParsing"
        value={config.enableWindowTitleParsing}
        disabled={disabled}
        handleChange={() =>
          updateConfig({
            enableWindowTitleParsing: !config.enableWindowTitleParsing
          })
        }
        title={t(
          'setting.discordRpcBuilder.windowTitleParsing',
          'Detect route / chapter from active game window'
        )}
        description={t(
          'setting.discordRpcBuilder.windowTitleParsingDescription',
          'Reads the running visual novel window title to populate {route} and {routeOrDeveloper} automatically.'
        )}
      />

      <ToggleSwitch
        htmlId="discordRpcHideNsfwCovers"
        value={config.hideNsfwCovers}
        disabled={disabled}
        handleChange={() =>
          updateConfig({ hideNsfwCovers: !config.hideNsfwCovers })
        }
        title={t(
          'setting.discordRpcBuilder.hideNsfwCovers',
          'Hide NSFW covers on Discord'
        )}
        description={t(
          'setting.discordRpcBuilder.hideNsfwCoversDescription',
          'Replace cover art flagged as suggestive/explicit on VNDB with a safe placeholder image.'
        )}
      />

      <ToggleSwitch
        htmlId="discordRpcShowVndbButton"
        value={config.showVndbButton}
        disabled={disabled}
        handleChange={() =>
          updateConfig({ showVndbButton: !config.showVndbButton })
        }
        title={t(
          'setting.discordRpcBuilder.showVndbButton',
          'Show "View on VNDB" button'
        )}
      />

      <ToggleSwitch
        htmlId="discordRpcShowElapsedTimer"
        value={config.showElapsedTimer}
        disabled={disabled}
        handleChange={() =>
          updateConfig({ showElapsedTimer: !config.showElapsedTimer })
        }
        title={t(
          'setting.discordRpcBuilder.showElapsedTimer',
          'Show elapsed session timer'
        )}
      />
    </div>
  )
}
