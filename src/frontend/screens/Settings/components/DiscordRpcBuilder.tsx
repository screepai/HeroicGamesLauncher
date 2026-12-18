import './DiscordRpcBuilder.css'

import { useMemo, useState } from 'react'
import { MenuItem } from '@mui/material'
import { useTranslation } from 'react-i18next'
import { AlertTriangle, Plus, X } from 'lucide-react'
import {
  DEFAULT_DISCORD_RPC_CONFIG,
  type DiscordRpcConfig,
  type DiscordRpcCustomButton,
  type DiscordRpcTimerMode,
  type DiscordRpcTitleSource
} from 'common/types/discordRpc'
import {
  buildDiscordActivity,
  DISCORD_RPC_PLACEHOLDER_IMAGE,
  DISCORD_RPC_TOKENS,
  mergeDiscordRpcConfig,
  resolveDiscordTimerMode
} from 'common/discordRpc'
import type { VndbGameMatch } from 'common/types/vndb'
import HeroicIcon from 'frontend/assets/heroic-icon.svg?react'
import {
  Button,
  Icon,
  SelectField,
  TextInputField,
  ToggleSwitch
} from 'frontend/components/UI'
import useSetting from 'frontend/hooks/useSetting'
import useAppSetting from 'frontend/hooks/useAppSetting'

type TemplateFieldKey =
  | 'nameTemplate'
  | 'detailsTemplate'
  | 'stateTemplate'
  | 'largeImageTextTemplate'
  | 'smallTextTemplate'

type FocusTarget =
  | { kind: 'config'; key: TemplateFieldKey }
  | { kind: 'button'; index: number; part: keyof DiscordRpcCustomButton }

type SmallIconMode = 'none' | 'app' | 'custom'

const MAX_CUSTOM_BUTTONS = 2

const PRESETS: Array<{
  id: string
  label: string
  config: Partial<DiscordRpcConfig>
}> = [
  {
    id: 'default',
    label: 'Default',
    config: { ...DEFAULT_DISCORD_RPC_CONFIG, timerMode: 'session' }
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
  released: '2010-03-26',
  length: 5,
  lengthMinutes: 3600,
  developers: ['Leaf'],
  syncedAt: '2026-01-01T00:00:00.000Z'
}

const SAMPLE_SESSION_SECONDS = 42 * 60 + 15
const SAMPLE_TOTAL_MINUTES = 1520

function buildSampleActivity(
  config: Partial<DiscordRpcConfig>,
  options: { withVndb: boolean; route: boolean; nsfwCover: boolean }
) {
  const now = Date.now()
  return buildDiscordActivity({
    gameInfo: {
      title: 'White Album 2 (Local)',
      art_square: 'https://t.vndb.org/cv/sample.jpg',
      isVisualNovel: true,
      install: { installed_at: '2026-10-12T00:00:00.000Z' }
    },
    vndbMatch: options.withVndb
      ? { ...SAMPLE_MATCH, imageSexual: options.nsfwCover ? 2 : 0 }
      : null,
    config,
    route: options.route ? 'Closing Chapter — Kazusa True' : null,
    now,
    startedAt: now - SAMPLE_SESSION_SECONDS * 1000,
    totalPlayedMinutes: SAMPLE_TOTAL_MINUTES,
    sessionPlayedMinutes: 42,
    todayPlayedMinutes: 80,
    status: 'playing',
    engine: 'KiriKiri'
  })
}

function formatClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds))
  const h = Math.floor(safe / 3600)
  const m = Math.floor((safe % 3600) / 60)
  const sec = safe % 60
  return [h, m, sec].map((part) => String(part).padStart(2, '0')).join(':')
}

type ButtonProblem = 'label' | 'url' | null

// Reuses the real activity builder so the warning matches what Discord gets.
function getButtonProblem(button: DiscordRpcCustomButton): ButtonProblem {
  const renders = (candidate: DiscordRpcCustomButton) =>
    Boolean(
      buildSampleActivity(
        { buttons: [candidate], showVndbButton: false },
        { withVndb: true, route: true, nsfwCover: false }
      )?.buttons?.length
    )

  if (renders(button)) return null
  return renders({ ...button, url: 'https://example.com' }) ? 'url' : 'label'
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

  const [focusTarget, setFocusTarget] = useState<FocusTarget>({
    kind: 'config',
    key: 'detailsTemplate'
  })
  const [previewWithRoute, setPreviewWithRoute] = useState(true)
  const [previewNsfwCover, setPreviewNsfwCover] = useState(false)
  const [customIconPicked, setCustomIconPicked] = useState(false)

  const config = useMemo(
    () => mergeDiscordRpcConfig(storedConfig),
    [storedConfig]
  )
  const disabled = !discordRPC
  const buttons = config.buttons ?? []
  const timerMode = resolveDiscordTimerMode(config)
  const smallIconMode: SmallIconMode =
    config.smallIcon === 'app'
      ? 'app'
      : config.smallIcon || customIconPicked
        ? 'custom'
        : 'none'
  const customIconUrl = smallIconMode === 'custom' ? config.smallIcon : ''
  const customIconInvalid =
    smallIconMode === 'custom' && !/^https?:\/\/\S+$/i.test(customIconUrl)

  const fieldLabels: Record<TemplateFieldKey, string> = {
    nameTemplate: t('setting.discordRpcBuilder.nameTemplate', 'Activity name'),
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
    ),
    smallTextTemplate: t(
      'setting.discordRpcBuilder.smallTextTemplate',
      'Small icon text'
    )
  }

  const focusedLabel =
    focusTarget.kind === 'config'
      ? fieldLabels[focusTarget.key]
      : focusTarget.part === 'label'
        ? t(
            'setting.discordRpcBuilder.buttonLabelField',
            'Button {{number}} label',
            { number: focusTarget.index + 1 }
          )
        : t(
            'setting.discordRpcBuilder.buttonUrlField',
            'Button {{number}} URL',
            { number: focusTarget.index + 1 }
          )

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

  const updateButton = (
    index: number,
    patch: Partial<DiscordRpcCustomButton>
  ) => {
    updateConfig({
      buttons: buttons.map((button, i) =>
        i === index ? { ...button, ...patch } : button
      )
    })
  }

  const insertToken = (token: string) => {
    const insertion = `{${token}}`
    if (focusTarget.kind === 'config') {
      const currentValue = config[focusTarget.key] ?? ''
      const separator =
        currentValue.trim().length > 0 && !currentValue.endsWith(' ') ? ' ' : ''
      updateConfig({
        [focusTarget.key]: `${currentValue}${separator}${insertion}`
      })
      return
    }

    const { index, part } = focusTarget
    const button = buttons[index]
    if (!button) return
    // URLs can't contain spaces, so tokens are appended directly there.
    const separator =
      part === 'label' &&
      button.label.trim().length > 0 &&
      !button.label.endsWith(' ')
        ? ' '
        : ''
    updateButton(index, { [part]: `${button[part]}${separator}${insertion}` })
  }

  const setTimerMode = (mode: DiscordRpcTimerMode) => {
    updateConfig({ timerMode: mode, showElapsedTimer: mode !== 'off' })
  }

  const setSmallIconMode = (mode: SmallIconMode) => {
    setCustomIconPicked(mode === 'custom')
    if (mode === 'none') updateConfig({ smallIcon: '' })
    else if (mode === 'app') updateConfig({ smallIcon: 'app' })
    else updateConfig({ smallIcon: customIconUrl })
  }

  const previewActivity = useMemo(
    () =>
      buildSampleActivity(config, {
        withVndb: enableVndbIntegration && useVndbDiscordRichPresence,
        route: previewWithRoute,
        nsfwCover: previewNsfwCover
      }),
    [
      config,
      enableVndbIntegration,
      previewNsfwCover,
      previewWithRoute,
      useVndbDiscordRichPresence
    ]
  )

  const showingPlaceholderCover =
    previewActivity?.largeImageKey === DISCORD_RPC_PLACEHOLDER_IMAGE
  const smallImageKey = previewActivity?.smallImageKey
  const timerSeconds =
    previewActivity?.startTimestamp !== undefined
      ? Math.round((Date.now() - previewActivity.startTimestamp) / 1000)
      : null

  const focusConfigField = (key: TemplateFieldKey) => () =>
    setFocusTarget({ kind: 'config', key })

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
            <div className="discordRpcBuilder__previewCoverWrap">
              <div
                className="discordRpcBuilder__previewCover discordRpcBuilder__previewCover--placeholder"
                title={previewActivity.largeImageText}
              >
                {showingPlaceholderCover
                  ? t('setting.discordRpcBuilder.coverHidden', 'Hidden cover')
                  : t('setting.discordRpcBuilder.coverArt', 'VN Cover')}
              </div>
              {smallImageKey && (
                <span
                  className="discordRpcBuilder__previewSmallIcon"
                  title={previewActivity.smallImageText}
                >
                  {smallImageKey === DISCORD_RPC_PLACEHOLDER_IMAGE ? (
                    <HeroicIcon aria-hidden="true" />
                  ) : (
                    <img src={smallImageKey} alt="" />
                  )}
                </span>
              )}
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
              {timerSeconds !== null && (
                <div
                  className={`discordRpcBuilder__previewTimer discordRpcBuilder__previewTimer--${timerMode}`}
                >
                  {t(
                    'setting.discordRpcBuilder.timerElapsed',
                    '{{time}} elapsed',
                    { time: formatClock(timerSeconds) }
                  )}
                </div>
              )}
              {previewActivity.buttons && (
                <div className="discordRpcBuilder__previewButtons">
                  {previewActivity.buttons.map((button, index) => (
                    <span
                      key={`${index}:${button.label}`}
                      className="discordRpcBuilder__previewButton"
                    >
                      {button.label}
                    </span>
                  ))}
                </div>
              )}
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

        <div onFocus={focusConfigField('nameTemplate')}>
          <TextInputField
            htmlId="discordRpcNameTemplate"
            label={fieldLabels.nameTemplate}
            value={config.nameTemplate}
            disabled={disabled}
            placeholder="{title}"
            onChange={(value) => updateConfig({ nameTemplate: value })}
          />
        </div>

        <div onFocus={focusConfigField('detailsTemplate')}>
          <TextInputField
            htmlId="discordRpcDetailsTemplate"
            label={fieldLabels.detailsTemplate}
            value={config.detailsTemplate}
            disabled={disabled}
            placeholder="{routeOrDeveloper}"
            onChange={(value) => updateConfig({ detailsTemplate: value })}
          />
        </div>

        <div onFocus={focusConfigField('stateTemplate')}>
          <TextInputField
            htmlId="discordRpcStateTemplate"
            label={fieldLabels.stateTemplate}
            value={config.stateTemplate}
            disabled={disabled}
            placeholder="{playtimeSummary}"
            onChange={(value) => updateConfig({ stateTemplate: value })}
          />
        </div>

        <div onFocus={focusConfigField('largeImageTextTemplate')}>
          <TextInputField
            htmlId="discordRpcImageTextTemplate"
            label={fieldLabels.largeImageTextTemplate}
            value={config.largeImageTextTemplate}
            disabled={disabled}
            placeholder="{title}"
            onChange={(value) =>
              updateConfig({ largeImageTextTemplate: value })
            }
          />
        </div>

        <div
          className="discordRpcBuilder__tokens"
          role="group"
          aria-label={t(
            'setting.discordRpcBuilder.tokensLabel',
            'Template variables'
          )}
        >
          <span className="discordRpcBuilder__tokensLabel">
            {t(
              'setting.discordRpcBuilder.insertTokenInto',
              'Insert variable into {{field}}:',
              { field: focusedLabel }
            )}
          </span>
          {DISCORD_RPC_TOKENS.map(({ token, description, sample }) => (
            <button
              key={token}
              type="button"
              className="discordRpcBuilder__tokenChip"
              disabled={disabled}
              title={`${description} (e.g. ${sample})`}
              onClick={() => insertToken(token)}
            >
              {`{${token}}`}
            </button>
          ))}
        </div>
      </div>

      <fieldset className="discordRpcBuilder__group" disabled={disabled}>
        <legend className="discordRpcBuilder__groupTitle">
          {t('setting.discordRpcBuilder.smallIconTitle', 'Small icon')}
        </legend>
        <SelectField
          htmlId="discordRpcSmallIcon"
          label={t('setting.discordRpcBuilder.smallIconLabel', 'Icon')}
          value={smallIconMode}
          disabled={disabled}
          onChange={(event) =>
            setSmallIconMode(event.target.value as SmallIconMode)
          }
        >
          <MenuItem value="none">
            {t('setting.discordRpcBuilder.smallIcon.none', 'None')}
          </MenuItem>
          <MenuItem value="app">
            {t('setting.discordRpcBuilder.smallIcon.app', 'Heroic icon')}
          </MenuItem>
          <MenuItem value="custom">
            {t(
              'setting.discordRpcBuilder.smallIcon.custom',
              'Custom image URL'
            )}
          </MenuItem>
        </SelectField>
        {smallIconMode === 'custom' && (
          <div>
            <TextInputField
              htmlId="discordRpcSmallIconUrl"
              label={t(
                'setting.discordRpcBuilder.smallIconUrl',
                'Image URL (https)'
              )}
              value={customIconUrl}
              disabled={disabled}
              placeholder="https://example.com/icon.png"
              onChange={(value) => updateConfig({ smallIcon: value })}
            />
            {customIconInvalid && (
              <p className="discordRpcBuilder__problem" role="status">
                <Icon glyph={AlertTriangle} size="sm" />
                {t(
                  'setting.discordRpcBuilder.smallIconInvalid',
                  "This icon won't show: the image URL must start with http:// or https://."
                )}
              </p>
            )}
          </div>
        )}
        <div onFocus={focusConfigField('smallTextTemplate')}>
          <TextInputField
            htmlId="discordRpcSmallTextTemplate"
            label={fieldLabels.smallTextTemplate}
            value={config.smallTextTemplate}
            disabled={disabled || smallIconMode === 'none'}
            placeholder="{status}"
            onChange={(value) => updateConfig({ smallTextTemplate: value })}
          />
        </div>
      </fieldset>

      <fieldset className="discordRpcBuilder__group" disabled={disabled}>
        <legend className="discordRpcBuilder__groupTitle">
          {t('setting.discordRpcBuilder.buttonsTitle', 'Buttons')}
        </legend>
        {buttons.map((button, index) => {
          const problem = getButtonProblem(button)
          return (
            <div key={index} className="discordRpcBuilder__buttonRow">
              <div className="discordRpcBuilder__buttonInputs">
                <div
                  onFocus={() =>
                    setFocusTarget({ kind: 'button', index, part: 'label' })
                  }
                >
                  <TextInputField
                    htmlId={`discordRpcButtonLabel${index}`}
                    label={t(
                      'setting.discordRpcBuilder.buttonLabelField',
                      'Button {{number}} label',
                      { number: index + 1 }
                    )}
                    value={button.label}
                    disabled={disabled}
                    maxLength={64}
                    placeholder="Button text"
                    onChange={(value) => updateButton(index, { label: value })}
                  />
                </div>
                <div
                  onFocus={() =>
                    setFocusTarget({ kind: 'button', index, part: 'url' })
                  }
                >
                  <TextInputField
                    htmlId={`discordRpcButtonUrl${index}`}
                    label={t(
                      'setting.discordRpcBuilder.buttonUrlField',
                      'Button {{number}} URL',
                      { number: index + 1 }
                    )}
                    value={button.url}
                    disabled={disabled}
                    placeholder="https://…"
                    onChange={(value) => updateButton(index, { url: value })}
                  />
                </div>
              </div>
              <Button
                size="sm"
                variant="ghost"
                className="discordRpcBuilder__buttonRemove"
                disabled={disabled}
                aria-label={t(
                  'setting.discordRpcBuilder.removeButton',
                  'Remove button {{number}}',
                  { number: index + 1 }
                )}
                icon={<Icon glyph={X} size="sm" />}
                onClick={() =>
                  updateConfig({
                    buttons: buttons.filter((_, i) => i !== index)
                  })
                }
              />
              {problem && (
                <p className="discordRpcBuilder__problem" role="status">
                  <Icon glyph={AlertTriangle} size="sm" />
                  {problem === 'label'
                    ? t(
                        'setting.discordRpcBuilder.buttonProblemLabel',
                        "This button won't show: the label is empty."
                      )
                    : t(
                        'setting.discordRpcBuilder.buttonProblemUrl',
                        "This button won't show: the URL must start with http:// or https:// once variables are filled in."
                      )}
                </p>
              )}
            </div>
          )
        })}
        <div className="discordRpcBuilder__buttonsFooter">
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled || buttons.length >= MAX_CUSTOM_BUTTONS}
            icon={<Icon glyph={Plus} size="sm" />}
            onClick={() =>
              updateConfig({ buttons: [...buttons, { label: '', url: '' }] })
            }
          >
            {t('setting.discordRpcBuilder.addButton', 'Add button')}
          </Button>
          <span className="discordRpcBuilder__hint">
            {t(
              'setting.discordRpcBuilder.buttonsNote',
              'Custom buttons replace the View on VNDB button.'
            )}
          </span>
        </div>
      </fieldset>

      <SelectField
        htmlId="discordRpcTimerMode"
        label={t('setting.discordRpcBuilder.timerLabel', 'Timer')}
        value={timerMode}
        disabled={disabled}
        onChange={(event) =>
          setTimerMode(event.target.value as DiscordRpcTimerMode)
        }
      >
        <MenuItem value="session">
          {t('setting.discordRpcBuilder.timer.session', 'This session')}
        </MenuItem>
        <MenuItem value="total">
          {t('setting.discordRpcBuilder.timer.total', 'Total playtime')}
        </MenuItem>
        <MenuItem value="off">
          {t('setting.discordRpcBuilder.timer.off', 'Off')}
        </MenuItem>
      </SelectField>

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
    </div>
  )
}
