import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { Badge, Button, SettingsCard } from 'frontend/components/UI'
import Checkbox from 'frontend/components/UI/Checkbox'
import type { CodecActionState } from './VnCompatibilityEntry'

const CODEC_IDS = [
  'wmp11',
  'lavfilters',
  'xaudio29',
  'quartz2',
  'mf',
  'mciqtz32',
  'quartz_dx'
] as const

export function getCodecActionReason(
  t: TFunction<'gamepage'>,
  codecAction: CodecActionState
): string | null {
  if (codecAction === 'hidden') {
    return t(
      'compatibility.install-codecs-unavailable',
      'Codecs can only be installed into the Wine prefix of an installed Windows game on Linux.'
    )
  }
  if (codecAction === 'shared-prefix') {
    return t(
      'compatibility.install-codecs-shared-prefix',
      'Create a separate prefix for this game first.'
    )
  }
  if (codecAction === 'busy') {
    return t(
      'compatibility.install-codecs-busy',
      'Close the game and wait for current operations to finish first.'
    )
  }
  return null
}

type Props = {
  engine: string | undefined
  recommendedCodecs: string[]
  installedCodecs: string[]
  hasPrefix: boolean
  codecAction: CodecActionState
  onInstallCodecs: (codecs: string[]) => void
  onCreatePrefix: () => void
}

export default function VnCodecCard({
  engine,
  recommendedCodecs,
  installedCodecs,
  hasPrefix,
  codecAction,
  onInstallCodecs,
  onCreatePrefix
}: Props) {
  const { t } = useTranslation('gamepage')
  const [selected, setSelected] = useState(() => new Set(recommendedCodecs))
  const descriptions: Record<(typeof CODEC_IDS)[number], string> = {
    wmp11: t('compatibility.codec-wmp11', 'Windows Media Player 11'),
    lavfilters: t('compatibility.codec-lavfilters', 'LAV Filters'),
    xaudio29: t('compatibility.codec-xaudio29', 'XAudio 2.9'),
    quartz2: t('compatibility.codec-quartz2', 'DirectShow Quartz'),
    mf: t('compatibility.codec-mf', 'Media Foundation'),
    mciqtz32: t('compatibility.codec-mciqtz32', 'MCI QuickTime'),
    quartz_dx: t('compatibility.codec-quartz-dx', 'DirectShow Quartz DirectX')
  }
  const toInstall = CODEC_IDS.filter(
    (id) => selected.has(id) && !installedCodecs.includes(id)
  )

  function toggle(id: string, checked: boolean) {
    setSelected((current) => {
      const next = new Set(current)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const reason = getCodecActionReason(t, codecAction)

  return (
    <SettingsCard
      className="vnCodecCard"
      title={t(
        'compatibility.codec-card-title',
        'Cutscenes black, glitching or crashing?'
      )}
      description={t(
        'compatibility.codec-card-description',
        "Visual novels often play video through Windows codecs that Wine doesn't include. vn_winestuff installs them into this game's own prefix."
      )}
    >
      {engine && recommendedCodecs.length > 0 && (
        <p className="vnCodecRecommended">
          {t(
            'compatibility.recommended-line',
            'Recommended for {{engine}} games: {{codecs}}',
            { engine, codecs: recommendedCodecs.join(', ') }
          )}
        </p>
      )}
      {hasPrefix && (
        <p className="vnCodecInstalled">
          {installedCodecs.length > 0
            ? t(
                'compatibility.codecs-installed-list',
                'Installed in this prefix: {{codecs}}',
                { codecs: installedCodecs.join(', ') }
              )
            : t(
                'compatibility.codecs-installed-none',
                'No codecs installed by Heroic yet'
              )}
        </p>
      )}
      <ul className="vnCodecList">
        {CODEC_IDS.map((id) => {
          const installed = installedCodecs.includes(id)
          const recommended = recommendedCodecs.includes(id)
          return (
            <li key={id}>
              <label className="vnCodecOption">
                <Checkbox
                  checked={installed || selected.has(id)}
                  disabled={installed}
                  onChange={(_event, checked) => toggle(id, checked)}
                />
                <span className="vnCodecText">
                  <code>{id}</code>
                  <span>{descriptions[id]}</span>
                </span>
                {recommended && (
                  <Badge variant="accent">
                    {t('compatibility.codec-recommended', 'Recommended')}
                  </Badge>
                )}
                {installed && (
                  <Badge variant="success">
                    {t('compatibility.codec-installed', 'Installed')}
                  </Badge>
                )}
              </label>
            </li>
          )
        })}
      </ul>
      <div className="vnCodecActions">
        {codecAction === 'ready' || codecAction === 'busy' ? (
          <Button
            variant="primary"
            size="sm"
            disabled={codecAction !== 'ready' || toInstall.length === 0}
            onClick={() => onInstallCodecs([...toInstall])}
          >
            {t('compatibility.install-selected', 'Install selected codecs')}
          </Button>
        ) : null}
        {codecAction === 'shared-prefix' && (
          <Button variant="primary" size="sm" onClick={onCreatePrefix}>
            {t(
              'compatibility.create-separate-prefix-settings',
              'Create separate prefix in settings'
            )}
          </Button>
        )}
        {reason && <p className="vnCodecReason">{reason}</p>}
      </div>
    </SettingsCard>
  )
}
