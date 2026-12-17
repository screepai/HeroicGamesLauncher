import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GameInfo } from 'common/types'
import { Alert, Button, DetailList, LogPanel } from 'frontend/components/UI'
import {
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader
} from 'frontend/components/UI/Modal'

const specialCodecsSourceUrl = 'https://github.com/b-fission/vn_winestuff'

type Props = {
  codecs: string[]
  /** Install the Japanese fonts (winetricks cjkfonts) instead of codecs. */
  fonts?: boolean
  currentPrefix: string
  gameInfo: GameInfo
  onClose: () => void
}

type InstallState = 'confirming' | 'installing' | 'done' | 'error'

export default function SpecialCodecSetupDialog({
  codecs,
  fonts = false,
  currentPrefix,
  gameInfo,
  onClose
}: Props) {
  const { t } = useTranslation('gamepage')
  const [installState, setInstallState] = useState<InstallState>('confirming')
  const [messages, setMessages] = useState<string[]>([])
  const installRequested = useRef(false)
  const isInstalling = installState === 'installing'

  useEffect(() => {
    return window.api.vnCompatibility.onCodecProgress((_event, progress) => {
      if (
        progress.appName !== gameInfo.app_name ||
        progress.runner !== gameInfo.runner
      ) {
        return
      }
      setMessages((current) => [...current, ...progress.messages].slice(-250))
    })
  }, [gameInfo.app_name, gameInfo.runner])

  async function installCodecs() {
    if (installRequested.current) return

    installRequested.current = true
    setInstallState('installing')
    setMessages([])
    try {
      const result = fonts
        ? await window.api.vnCompatibility.installJapaneseFonts({
            appName: gameInfo.app_name,
            runner: gameInfo.runner
          })
        : await window.api.vnCompatibility.installCodecs({
            appName: gameInfo.app_name,
            runner: gameInfo.runner,
            codecs
          })
      if (result.status === 'done') {
        setInstallState('done')
        setMessages((current) => [
          ...current,
          fonts
            ? t(
                'compatibility.fonts-install-complete',
                'Japanese fonts installation completed.'
              )
            : t(
                'compatibility.codecs-install-complete',
                'Special Codecs installation completed.'
              )
        ])
        return
      }
      setInstallState('error')
      setMessages((current) => [...current, `ERROR: ${result.error}`])
    } catch (error) {
      setInstallState('error')
      setMessages((current) => [...current, `ERROR: ${String(error)}`])
    }
  }

  return (
    <Modal
      className="SpecialCodecSetupDialog"
      size="md"
      onClose={onClose}
      disableBackdropClose={isInstalling}
      disableEscapeKeyDown={isInstalling}
      showCloseButton={!isInstalling}
    >
      <ModalHeader>
        {fonts
          ? t('compatibility.install-fonts', 'Install Japanese fonts')
          : t(
              'compatibility.install-codecs-title',
              'Set up codecs with vn_winestuff'
            )}
      </ModalHeader>
      <ModalContent className="specialCodecSetupContent">
        <p>
          {fonts
            ? t(
                'compatibility.install-fonts-description',
                'Run winetricks to install cjkfonts into this game’s Wine prefix.'
              )
            : t(
                'compatibility.install-codecs-description',
                'Run vn_winestuff to install {{codecs}} into this game’s Wine prefix.',
                { codecs: codecs.join(', ') }
              )}
        </p>
        <DetailList
          items={[
            {
              label: t('compatibility.heroic-prefix', 'Heroic Wine prefix'),
              value: currentPrefix,
              title: currentPrefix
            },
            {
              label: fonts
                ? t('compatibility.winetricks', 'Winetricks components')
                : t('compatibility.special-codecs', 'Special Codecs'),
              value: fonts ? 'cjkfonts' : codecs.join(', ')
            }
          ]}
        />
        {installState === 'confirming' && (
          <Alert variant="warning">
            {t(
              'compatibility.install-codecs-warning',
              'This modifies the Wine prefix and downloads third-party Windows components. Heroic uses a commit-pinned, integrity-checked VNWiki helper, but you should still back up saves stored inside this prefix first.'
            )}
          </Alert>
        )}
        {installState !== 'confirming' && (
          <div aria-live="polite">
            <LogPanel
              className="specialCodecSetupLog"
              content={
                messages.join('\n') ||
                t('compatibility.codecs-preparing', 'Preparing installation…')
              }
            />
          </div>
        )}
        {!fonts && (
          <Button
            variant="link"
            size="sm"
            onClick={() => window.api.openExternalUrl(specialCodecsSourceUrl)}
            disabled={isInstalling}
          >
            {t('compatibility.open-codecs-source', 'Review helper source')}
          </Button>
        )}
      </ModalContent>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose} disabled={isInstalling}>
          {installState === 'confirming'
            ? t('compatibility.cancel', 'Cancel')
            : t('translation:button.close', 'Close')}
        </Button>
        {installState === 'confirming' && (
          <Button variant="dangerSubtle" onClick={() => void installCodecs()}>
            {fonts
              ? t('compatibility.run-winetricks', 'Run winetricks')
              : t('compatibility.install-codecs', 'Run vn_winestuff')}
          </Button>
        )}
      </ModalFooter>
    </Modal>
  )
}
