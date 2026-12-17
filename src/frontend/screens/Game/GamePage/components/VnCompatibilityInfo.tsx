import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { GameInfo } from 'common/types'
import type { VnCompatibilityResult } from 'common/types/vnCompatibility'
import type { VndbGameMatch } from 'common/types/vndb'
import { getSelectedVndbReleases } from 'frontend/helpers/vndb'
import { Button, SectionHeader } from 'frontend/components/UI'
import VnCompatibilityActions from './VnCompatibilityActions'

interface Props {
  gameInfo: GameInfo
  vndbMatch: VndbGameMatch | null
}

type CompatibilityState =
  | { status: 'loading' }
  | { status: 'ready'; result: VnCompatibilityResult | null }
  | { status: 'error' }

const vnWikiCompatibilityUrl =
  'https://www.vnwiki.xyz/visual-novel-compatibility-list.html'

function getTitles(gameInfo: GameInfo, match: VndbGameMatch | null): string[] {
  const selectedReleases = match ? getSelectedVndbReleases(match) : []

  return [
    gameInfo.title,
    gameInfo.overrides?.title,
    match?.vndbTitle,
    ...(match?.aliases ?? []),
    ...selectedReleases.flatMap((release) => [
      release.title,
      ...(release.languageTitles?.flatMap((title) => [
        title.title ?? '',
        title.latin ?? ''
      ]) ?? [])
    ])
  ].filter((title): title is string => Boolean(title?.trim()))
}

function getEngine(match: VndbGameMatch | null): string | undefined {
  if (!match) return undefined

  return getSelectedVndbReleases(match)
    .map((release) => release.engine)
    .find((engine): engine is string => Boolean(engine))
}

const VnCompatibilityInfo = ({ gameInfo, vndbMatch }: Props) => {
  const { t } = useTranslation('gamepage')
  const titles = useMemo(
    () => getTitles(gameInfo, vndbMatch),
    [gameInfo, vndbMatch]
  )
  const vndbEngine = useMemo(() => getEngine(vndbMatch), [vndbMatch])
  // VNDB often has no engine for a release; fall back to the engine detected
  // from the game's files so the same-engine fixes can still be suggested.
  const [detectedEngine, setDetectedEngine] = useState<
    string | null | undefined
  >(undefined)
  useEffect(() => {
    if (vndbEngine) return
    let isMounted = true
    setDetectedEngine(undefined)
    window.api.vnEngine
      .detectForGame(gameInfo.app_name, gameInfo.runner)
      .then((result) => {
        if (isMounted) setDetectedEngine(result.engine)
      })
      .catch(() => {
        if (isMounted) setDetectedEngine(null)
      })
    return () => {
      isMounted = false
    }
  }, [vndbEngine, gameInfo.app_name, gameInfo.runner])
  const engineReady = Boolean(vndbEngine) || detectedEngine !== undefined
  const engine = vndbEngine ?? detectedEngine ?? undefined
  const engineSource = vndbEngine ? 'vndb' : 'detected'
  const [state, setState] = useState<CompatibilityState>({
    status: 'loading'
  })
  useEffect(() => {
    if (!engineReady) return
    let isMounted = true
    setState({ status: 'loading' })

    window.api.vnCompatibility
      .get({ titles, engine })
      .then((result) => {
        if (isMounted) setState({ status: 'ready', result })
      })
      .catch((error) => {
        console.error(error)
        if (isMounted) setState({ status: 'error' })
      })

    return () => {
      isMounted = false
    }
  }, [engine, engineReady, titles])

  if (state.status === 'loading') {
    return <p>{t('compatibility.loading', 'Checking VNWiki compatibility…')}</p>
  }

  if (state.status === 'error') {
    return (
      <p>
        {t(
          'compatibility.unavailable',
          'Compatibility information is currently unavailable.'
        )}
      </p>
    )
  }

  const result = state.result
  const shownEngine = result?.engine ?? engine
  let subtitle: string
  if (!result) {
    subtitle = t(
      'compatibility.not-listed-subtitle',
      "This game isn't on VNWiki yet."
    )
  } else if (result.match === 'engine') {
    subtitle = t(
      'compatibility.engine-subtitle',
      'No exact VNWiki entry. Showing what works for other {{engine}} games.',
      { engine: shownEngine }
    )
  } else {
    subtitle = t(
      'compatibility.exact-subtitle',
      'VNWiki has an entry for this game.'
    )
  }

  return (
    <div className="vnCompatibilityInfo">
      <SectionHeader
        title={t('compatibility.heading', 'Linux compatibility')}
        subtitle={
          <>
            {subtitle}
            {shownEngine && (
              <span className="vnCompatibilityEngineLine">
                {engineSource === 'vndb'
                  ? t(
                      'compatibility.engine-from-vndb',
                      'Engine: {{engine}} · from VNDB',
                      { engine: shownEngine }
                    )
                  : t(
                      'compatibility.engine-detected',
                      'Engine: {{engine}} · detected from game files',
                      { engine: shownEngine }
                    )}
              </span>
            )}
          </>
        }
        actions={
          <Button
            variant="link"
            size="sm"
            onClick={() => window.api.openExternalUrl(vnWikiCompatibilityUrl)}
          >
            {t('compatibility.source', 'Source: VNWiki')}
          </Button>
        }
      />
      <VnCompatibilityActions
        gameInfo={gameInfo}
        result={result}
        engine={shownEngine}
      />
    </div>
  )
}

export default VnCompatibilityInfo
