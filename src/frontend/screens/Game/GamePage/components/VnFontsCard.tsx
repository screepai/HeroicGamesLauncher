import { useTranslation } from 'react-i18next'
import { Badge, Button, SettingsCard } from 'frontend/components/UI'
import { getCodecActionReason } from './VnCodecCard'
import type { CodecActionState } from './VnCompatibilityEntry'

type Props = {
  installed: boolean
  codecAction: CodecActionState
  onInstallFonts: () => void
  onCreatePrefix: () => void
}

export default function VnFontsCard({
  installed,
  codecAction,
  onInstallFonts,
  onCreatePrefix
}: Props) {
  const { t } = useTranslation('gamepage')
  const reason = getCodecActionReason(t, codecAction)

  return (
    <SettingsCard
      className="vnFontsCard"
      title={t('compatibility.fonts-title', 'Text shows as boxes or garbled?')}
      description={t(
        'compatibility.fonts-description',
        "Installs Japanese fonts (winetricks cjkfonts) into this game's prefix."
      )}
      meta={
        installed ? (
          <Badge variant="success">
            {t('compatibility.codec-installed', 'Installed')}
          </Badge>
        ) : undefined
      }
    >
      {!installed && (
        <div className="vnCodecActions">
          {(codecAction === 'ready' || codecAction === 'busy') && (
            <Button
              variant="primary"
              size="sm"
              disabled={codecAction !== 'ready'}
              onClick={onInstallFonts}
            >
              {t('compatibility.install-fonts', 'Install Japanese fonts')}
            </Button>
          )}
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
      )}
    </SettingsCard>
  )
}
