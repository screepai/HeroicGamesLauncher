import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Runner } from 'common/types'
import type { Walkthrough } from 'common/types/walkthrough'
import { Button, Skeleton } from 'frontend/components/UI'
import {
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader
} from 'frontend/components/UI/Modal'
import { RouteChips, RouteMeta, RouteSteps } from './RouteView'
import { getRouteProgress, resolveShownRoute } from './routeLogic'
import { useLiveRoute } from './useLiveRoute'
import { useWalkthroughProgress } from './useWalkthroughProgress'

interface Props {
  appName: string
  runner: Runner
  walkthrough: Walkthrough
  revealed: Set<string>
  onReveal: (key: string) => void
  display: (text: string) => string
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** The route chips, progress header and checkable steps for one guide. */
export default function WalkthroughRoutes({
  appName,
  runner,
  walkthrough,
  revealed,
  onReveal,
  display
}: Props) {
  const { t } = useTranslation('gamepage')
  const { routes } = walkthrough
  const {
    progress,
    loadFailed,
    actionError,
    tickCount,
    toggleStep,
    setCurrentRoute,
    reset
  } = useWalkthroughProgress(appName, runner, walkthrough.url)
  const live = useLiveRoute(appName, runner)
  const [lastRoute, setLastRoute] = useState(0)
  const [confirmReset, setConfirmReset] = useState(false)
  const [resetting, setResetting] = useState(false)
  const nextRef = useRef<HTMLLIElement>(null)

  const loading = progress === null
  const liveIndex =
    live && typeof live.routeIndex === 'number' ? live.routeIndex : null
  const pinned = progress?.currentRoute
  const shown = resolveShownRoute({
    routeCount: routes.length,
    pinned,
    live: liveIndex,
    fallback: lastRoute
  })
  const route = routes[shown]
  const isPinned = typeof pinned === 'number'

  // Remember the last route on screen so it stays put if the pin or the game goes away.
  useEffect(() => setLastRoute(shown), [shown])

  const checked = useMemo(
    () => new Set(progress?.checked ?? []),
    [progress?.checked]
  )
  const routeProgress = useMemo(
    () => getRouteProgress(shown, route, checked),
    [shown, route, checked]
  )

  // Bring "Next" into view on first load, on route change and after the user's
  // own tick. Never on other updates, so the list does not jump underneath them.
  const hasProgressRef = useRef(false)
  hasProgressRef.current = routeProgress.done > 0
  useEffect(() => {
    if (loading || !hasProgressRef.current) return
    nextRef.current?.scrollIntoView({
      block: 'center',
      behavior: prefersReducedMotion() ? 'auto' : 'smooth'
    })
  }, [loading, shown, tickCount])

  const selectRoute = (index: number) => {
    if (loading) return
    if (!isPinned || index !== shown) setCurrentRoute(index)
  }

  const doReset = async () => {
    setResetting(true)
    const ok = await reset()
    setResetting(false)
    if (ok) setConfirmReset(false)
  }

  if (!route) {
    return (
      <p className="walkthrough__empty">
        {t('walkthrough.no-routes', 'This guide has no routes to show.')}
      </p>
    )
  }

  const routeName =
    display(route.name) || t('walkthrough.unnamed-route', 'Untitled route')
  const errorMessage = loadFailed
    ? t(
        'walkthrough.progress-load-failed',
        "Couldn't load your saved progress. Ticks may not be saved."
      )
    : actionError?.kind === 'route'
      ? t(
          'walkthrough.route-save-failed',
          "Couldn't change the route. It was undone, try again."
        )
      : actionError?.kind === 'reset'
        ? t(
            'walkthrough.reset-failed',
            "Couldn't reset your progress. Nothing was changed."
          )
        : null

  return (
    <div className="walkthroughRoutes">
      {routes.length > 1 && (
        <RouteChips
          routes={routes}
          shown={shown}
          display={display}
          onSelect={selectRoute}
        />
      )}
      <section className="walkthroughRoute" aria-busy={loading}>
        <RouteMeta
          title={routes.length === 1 ? routeName : null}
          progress={routeProgress}
          loading={loading}
          gameRouteKnown={liveIndex !== null}
          pinned={isPinned}
          canReset={!loading && (progress?.checked.length ?? 0) > 0}
          onFollow={() => setCurrentRoute(null)}
          onReset={() => setConfirmReset(true)}
          error={errorMessage}
        />
        {loading && routeProgress.total > 0 ? (
          <div className="walkthroughRoute__skeleton" aria-hidden="true">
            {[0, 1, 2, 3].map((row) => (
              <Skeleton key={row} height="44px" radius="var(--radius-sm)" />
            ))}
          </div>
        ) : (
          <RouteSteps
            route={route}
            routeIndex={shown}
            routeKey={`route-${shown}`}
            label={routeName}
            checked={checked}
            loading={loading}
            nextStepIndex={routeProgress.nextStepIndex}
            nextRef={nextRef}
            errorStepId={
              actionError?.kind === 'step' ? actionError.stepId : null
            }
            revealed={revealed}
            onReveal={onReveal}
            onToggle={toggleStep}
            display={display}
          />
        )}
      </section>
      {confirmReset && (
        <Modal
          size="sm"
          tone="destructive"
          showCloseButton
          disableBackdropClose={resetting}
          onClose={() => setConfirmReset(false)}
        >
          <ModalHeader>
            {t('walkthrough.reset-title', 'Reset progress?')}
          </ModalHeader>
          <ModalContent>
            <p className="walkthroughRoutes__confirm">
              {t(
                'walkthrough.reset-body',
                'This clears every ticked step in this guide, on all routes and on your phone. It cannot be undone.'
              )}
            </p>
          </ModalContent>
          <ModalFooter>
            <Button
              variant="danger"
              disabled={resetting}
              onClick={() => void doReset()}
            >
              {t('walkthrough.reset-confirm', 'Reset progress')}
            </Button>
            <Button
              variant="secondary"
              disabled={resetting}
              onClick={() => setConfirmReset(false)}
            >
              {t('walkthrough.reset-cancel', 'Cancel')}
            </Button>
          </ModalFooter>
        </Modal>
      )}
    </div>
  )
}
