import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowDown, ArrowUp, X } from 'lucide-react'

import { Button, Icon, TextInputField } from 'frontend/components/UI'
import { DEFAULT_ARCHIVE_PASSWORDS } from 'common/local_library_archive'
import useSetting from 'frontend/hooks/useSetting'
import {
  addPassword,
  movePassword,
  removePassword
} from './ArchivePasswords/logic'

import './ArchivePasswords/index.css'

const DEFAULT_LIST = [...DEFAULT_ARCHIVE_PASSWORDS]

/** Passwords Heroic tries on its own, in order, before asking. */
const ArchivePasswords = () => {
  const { t } = useTranslation()
  const [passwords, setPasswords] = useSetting('archivePasswords', DEFAULT_LIST)
  const [newPassword, setNewPassword] = useState('')

  const add = () => {
    const next = addPassword(passwords, newPassword)
    if (next.length !== passwords.length) {
      setPasswords(next)
    }
    setNewPassword('')
  }

  return (
    <section
      className="archivePasswords"
      aria-labelledby="archive-passwords-label"
    >
      <div className="archivePasswordsHeader">
        <strong id="archive-passwords-label">
          {t('setting.archive-passwords', 'Archive passwords')}
        </strong>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setPasswords([...DEFAULT_LIST])}
        >
          {t('setting.archive-passwords-restore', 'Restore default')}
        </Button>
      </div>
      <span className="smallMessage">
        {t(
          'setting.archive-passwords-help',
          'Tried automatically, in order, before Heroic asks you.'
        )}
      </span>

      {passwords.length === 0 ? (
        <p className="archivePasswordsEmpty">
          {t(
            'setting.archive-passwords-empty',
            'No saved passwords. Heroic will always ask.'
          )}
        </p>
      ) : (
        <ul className="archivePasswordsList">
          {passwords.map((password, index) => (
            <li className="archivePasswordsRow" key={password}>
              <code className="archivePasswordsValue">{password}</code>
              <Button
                variant="ghost"
                size="sm"
                icon={<Icon glyph={ArrowUp} size="md" />}
                aria-label={t('setting.archive-passwords-up', 'Move up')}
                title={t('setting.archive-passwords-up', 'Move up')}
                disabled={index === 0}
                onClick={() => setPasswords(movePassword(passwords, index, -1))}
              />
              <Button
                variant="ghost"
                size="sm"
                icon={<Icon glyph={ArrowDown} size="md" />}
                aria-label={t('setting.archive-passwords-down', 'Move down')}
                title={t('setting.archive-passwords-down', 'Move down')}
                disabled={index === passwords.length - 1}
                onClick={() => setPasswords(movePassword(passwords, index, 1))}
              />
              <Button
                variant="ghost"
                size="sm"
                icon={<Icon glyph={X} size="md" />}
                aria-label={t(
                  'setting.archive-passwords-remove',
                  'Remove {{password}}',
                  { password }
                )}
                title={t('setting.archive-passwords-remove-short', 'Remove')}
                onClick={() => setPasswords(removePassword(passwords, index))}
              />
            </li>
          ))}
        </ul>
      )}

      <TextInputField
        htmlId="archive_passwords_add"
        extraClass="withRightButton"
        label={t('setting.archive-passwords-add', 'Add a password')}
        value={newPassword}
        onChange={setNewPassword}
        autoComplete="off"
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault()
            add()
          }
        }}
        afterInput={
          <Button
            variant="secondary"
            className="rightButton"
            disabled={!newPassword.trim()}
            onClick={add}
          >
            {t('box.add', 'Add')}
          </Button>
        }
      />
    </section>
  )
}

export default ArchivePasswords
