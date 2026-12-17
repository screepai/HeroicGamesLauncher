import { useContext } from 'react'
import { useTranslation } from 'react-i18next'
import { ToggleSwitch } from 'frontend/components/UI'
import useSetting from 'frontend/hooks/useSetting'
import SettingsContext from '../SettingsContext'

const PlaytimeSync = () => {
  const { t } = useTranslation()
  const { isDefault } = useContext(SettingsContext)
  const [disablePlaytimeSync, setDisablePlaytimeSync] = useSetting(
    'disablePlaytimeSync',
    false
  )
  const [autoPausePlaytimeOnUnfocus, setAutoPausePlaytimeOnUnfocus] =
    useSetting('autoPausePlaytimeOnUnfocus', true)

  if (!isDefault) {
    return <></>
  }

  return (
    <>
      <ToggleSwitch
        info={t(
          'help.disablePlaytimeSync',
          "Disables playtime synchronization with given store's servers"
        )}
        description={t(
          'setting.playtimeSync.description',
          'Keep your recorded playtime in sync with the store'
        )}
        htmlId="disablePlaytimeSync"
        value={disablePlaytimeSync}
        handleChange={() => setDisablePlaytimeSync(!disablePlaytimeSync)}
        title={t(
          'setting.disablePlaytimeSync',
          'Disable playtime synchronization'
        )}
      />
      <ToggleSwitch
        htmlId="autoPausePlaytimeOnUnfocus"
        value={autoPausePlaytimeOnUnfocus}
        handleChange={() =>
          setAutoPausePlaytimeOnUnfocus(!autoPausePlaytimeOnUnfocus)
        }
        title={t(
          'setting.autoPausePlaytimeOnUnfocus',
          'Pause playtime when the game window is not focused'
        )}
        description={t(
          'setting.autoPausePlaytimeOnUnfocus-description',
          'After the game window has been in the background for 10 seconds, playtime, reading log time and the Discord timer stop counting until you return.'
        )}
      />
    </>
  )
}

export default PlaytimeSync
