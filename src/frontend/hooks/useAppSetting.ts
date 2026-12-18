import type { AppSettings } from 'common/types'
import { useEffect, useState } from 'react'
import { createRemoteCache } from 'frontend/state/remoteCache'

export const APP_SETTING_CHANGED_EVENT = 'app-setting-changed'

// Every Library card mounts a hook that reads a setting, so a scroll used to
// send one requestAppSettings per card. Mounts within a second share a read.
const appSettingsCache = createRemoteCache<AppSettings>({
  fetch: () => window.api.requestAppSettings(),
  ttlMs: 1000,
  subscribe: ({ invalidate }) =>
    window.addEventListener(APP_SETTING_CHANGED_EVENT, invalidate)
})

type AppSettingChangedDetail = {
  key: keyof AppSettings
  value: AppSettings[keyof AppSettings]
}

export default function useAppSetting<T extends keyof AppSettings>(
  key: T,
  fallback: NonNullable<AppSettings[T]>
): NonNullable<AppSettings[T]> {
  const [value, setValue] = useState<NonNullable<AppSettings[T]>>(fallback)

  useEffect(() => {
    let isMounted = true

    if (typeof window.api?.requestAppSettings === 'function') {
      void appSettingsCache.get().then((settings) => {
        if (isMounted) {
          setValue(settings[key] ?? fallback)
        }
      })
    }

    const handleSettingChanged = (event: Event) => {
      const { detail } = event as CustomEvent<AppSettingChangedDetail>
      if (detail.key === key) {
        setValue(detail.value as NonNullable<AppSettings[T]>)
      }
    }
    window.addEventListener(APP_SETTING_CHANGED_EVENT, handleSettingChanged)

    return () => {
      isMounted = false
      window.removeEventListener(
        APP_SETTING_CHANGED_EVENT,
        handleSettingChanged
      )
    }
  }, [fallback, key])

  return value
}
