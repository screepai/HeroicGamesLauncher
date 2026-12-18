import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { QRCodeSVG } from 'qrcode.react'
import { Check, Copy } from 'lucide-react'
import { Button, Icon } from 'frontend/components/UI'
import {
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader
} from 'frontend/components/UI/Modal'

interface Props {
  url: string
  onClose: () => void
}

const QR_SIZE = 200

/** Shows a QR code for the Shorekeeper phone page. The URL is never logged. */
export default function PhoneLinkDialog({ url, onClose }: Props) {
  const { t } = useTranslation('gamepage')
  const { t: tc } = useTranslation()
  const [copied, setCopied] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const fieldRef = useRef<HTMLInputElement>(null)
  const resetTimer = useRef<number>()

  useEffect(() => () => window.clearTimeout(resetTimer.current), [])

  const copy = async () => {
    setCopyFailed(false)
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.clearTimeout(resetTimer.current)
      resetTimer.current = window.setTimeout(() => setCopied(false), 2000)
    } catch {
      // Clipboard access can be denied; select the text so Ctrl+C works.
      setCopyFailed(true)
      fieldRef.current?.select()
    }
  }

  return (
    <Modal onClose={onClose} size="sm" showCloseButton>
      <ModalHeader>
        {t('walkthrough.phone.title', 'Open on your phone')}
      </ModalHeader>
      <ModalContent className="walkthroughPhone">
        <div className="walkthroughPhone__qr">
          <QRCodeSVG
            value={url}
            size={QR_SIZE}
            level="M"
            marginSize={4}
            bgColor="#ffffff"
            fgColor="#000000"
            title={t(
              'walkthrough.phone.qr-title',
              'QR code for the Shorekeeper phone page'
            )}
          />
        </div>
        <div className="walkthroughPhone__field">
          <label
            className="walkthroughPhone__label"
            htmlFor="walkthrough-phone-url"
          >
            {t('walkthrough.phone.link-label', 'Link')}
          </label>
          <div className="walkthroughPhone__row">
            <input
              id="walkthrough-phone-url"
              ref={fieldRef}
              className="walkthroughPhone__input"
              type="text"
              readOnly
              value={url}
              onFocus={(event) => event.currentTarget.select()}
              spellCheck={false}
              autoComplete="off"
            />
            <Button
              size="sm"
              variant="secondary"
              icon={<Icon glyph={copied ? Check : Copy} size="xs" />}
              onClick={() => void copy()}
            >
              {copied
                ? t('walkthrough.phone.copied', 'Copied')
                : t('walkthrough.phone.copy', 'Copy')}
            </Button>
          </div>
          {copyFailed && (
            <p className="walkthroughPhone__note" role="alert">
              {t(
                'walkthrough.phone.copy-failed',
                'Could not copy automatically. The link is selected, press Ctrl+C.'
              )}
            </p>
          )}
        </div>
        <p className="walkthroughPhone__note">
          {t(
            'walkthrough.phone.hint',
            'Your phone must reach Shorekeeper (same Wi-Fi or Tailscale).'
          )}
        </p>
      </ModalContent>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>
          {tc('button.close', 'Close')}
        </Button>
      </ModalFooter>
    </Modal>
  )
}
