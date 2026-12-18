import { KeyboardEvent, RefObject, useId } from 'react'
import { useTranslation } from 'react-i18next'
import classNames from 'classnames'
import {
  Check,
  CornerDownRight,
  Pin,
  Radio,
  RotateCcw,
  Save
} from 'lucide-react'
import type { Route, Step } from 'common/types/walkthrough'
import { stepId } from 'common/walkthroughProgress'
import { Badge, Button, Chip, Icon, ProgressBar } from 'frontend/components/UI'
import { isCheckable } from './routeLogic'
import type { RouteProgress } from './routeLogic'

interface RouteChipsProps {
  routes: Route[]
  shown: number
  display: (text: string) => string
  onSelect: (routeIndex: number) => void
}

export function RouteChips({
  routes,
  shown,
  display,
  onSelect
}: RouteChipsProps) {
  const { t } = useTranslation('gamepage')
  return (
    <div
      className="walkthroughChips"
      role="group"
      aria-label={t('walkthrough.routes', 'Routes')}
    >
      {routes.map((route, index) => (
        <Chip
          key={index}
          className="walkthroughChips__chip"
          active={index === shown}
          onClick={() => onSelect(index)}
        >
          {display(route.name) ||
            t('walkthrough.unnamed-route', 'Untitled route')}
        </Chip>
      ))}
    </div>
  )
}

interface RouteMetaProps {
  title: string | null
  progress: RouteProgress
  loading: boolean
  /** The game is running and its window shows a known route. */
  gameRouteKnown: boolean
  pinned: boolean
  canReset: boolean
  onFollow: () => void
  onReset: () => void
  error: string | null
}

export function RouteMeta({
  title,
  progress,
  loading,
  gameRouteKnown,
  pinned,
  canReset,
  onFollow,
  onReset,
  error
}: RouteMetaProps) {
  const { t } = useTranslation('gamepage')
  const percent = progress.total
    ? Math.round((100 * progress.done) / progress.total)
    : 0

  return (
    <div className="walkthroughMeta">
      {title && <h4 className="walkthroughMeta__title">{title}</h4>}
      <div className="walkthroughMeta__row">
        <span className="walkthroughMeta__count" aria-busy={loading}>
          {loading
            ? t('walkthrough.step-count', {
                count: progress.total,
                defaultValue_one: '{{count}} step',
                defaultValue_other: '{{count}} steps'
              })
            : t('walkthrough.progress', '{{done}} / {{total}} done', {
                done: progress.done,
                total: progress.total
              })}
        </span>
        <span className="walkthroughMeta__status" role="status">
          {!pinned && gameRouteKnown && (
            <Badge variant="accent" glyph={Radio}>
              {t('walkthrough.following', 'Following the game')}
            </Badge>
          )}
          {pinned && gameRouteKnown && (
            <Button
              size="sm"
              variant="link"
              onClick={onFollow}
              title={t(
                'walkthrough.follow-game-hint',
                "You picked this route yourself. Go back to showing the route you're on in the game."
              )}
            >
              {t('walkthrough.follow-game-route', "Follow the game's route")}
            </Button>
          )}
          {pinned && !gameRouteKnown && (
            <span className="walkthroughMeta__pinned">
              <Icon glyph={Pin} size="xs" />
              {t('walkthrough.route-pinned', 'Route pinned')}
            </span>
          )}
        </span>
        <Button
          size="sm"
          variant="ghost"
          className="walkthroughMeta__reset"
          icon={<RotateCcw size={14} />}
          disabled={!canReset}
          onClick={onReset}
        >
          {t('walkthrough.reset', 'Reset progress')}
        </Button>
      </div>
      <ProgressBar
        value={loading ? 0 : percent}
        label={t('walkthrough.progress-label', 'Route progress')}
      />
      {error && (
        <p className="walkthroughMeta__error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

interface RouteStepsProps {
  route: Route
  routeIndex: number
  routeKey: string
  label: string
  checked: ReadonlySet<string>
  /** Checks are disabled while saved progress is still loading. */
  loading: boolean
  nextStepIndex: number | null
  nextRef: RefObject<HTMLLIElement>
  errorStepId: string | null
  revealed: Set<string>
  onReveal: (key: string) => void
  onToggle: (id: string, checked: boolean) => void
  display: (text: string) => string
}

export function RouteSteps({
  route,
  routeIndex,
  routeKey,
  label,
  checked,
  loading,
  nextStepIndex,
  nextRef,
  errorStepId,
  revealed,
  onReveal,
  onToggle,
  display
}: RouteStepsProps) {
  return (
    <ol className="walkthroughRoute__steps" aria-label={label}>
      {route.steps.map((step, stepIndex) => {
        const id = stepId(routeIndex, stepIndex, step)
        return (
          <StepItem
            key={`${routeKey}-${stepIndex}`}
            step={step}
            stepKey={`${routeKey}:${stepIndex}`}
            checked={checked.has(id)}
            isNext={stepIndex === nextStepIndex}
            itemRef={stepIndex === nextStepIndex ? nextRef : undefined}
            disabled={loading}
            failed={errorStepId === id}
            revealed={revealed}
            onReveal={onReveal}
            onToggle={(next) => onToggle(id, next)}
            display={display}
          />
        )
      })}
    </ol>
  )
}

interface StepItemProps {
  step: Step
  stepKey: string
  checked: boolean
  isNext: boolean
  itemRef?: RefObject<HTMLLIElement>
  disabled: boolean
  failed: boolean
  revealed: Set<string>
  onReveal: (key: string) => void
  onToggle: (checked: boolean) => void
  display: (text: string) => string
}

function StepItem({
  step,
  stepKey,
  checked,
  isNext,
  itemRef,
  disabled,
  failed,
  revealed,
  onReveal,
  onToggle,
  display
}: StepItemProps) {
  const { t } = useTranslation('gamepage')
  const textId = useId()
  const checkable = isCheckable(step)
  const hidden =
    (step.spoiler || step.kind === 'ending') && !revealed.has(stepKey)
  const text = display(step.text)
  const hint = step.hint ? display(step.hint) : ''

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onReveal(stepKey)
    }
  }

  const body = (
    <>
      <span className="walkthroughStep__text" id={textId}>
        {step.kind === 'ending' && (
          <Badge variant="accent">{t('walkthrough.ending', 'Ending')}</Badge>
        )}
        {step.kind === 'choice' && (
          <Icon
            glyph={CornerDownRight}
            size="xs"
            className="walkthroughStep__glyph"
          />
        )}
        {step.kind === 'save' && (
          <Icon glyph={Save} size="xs" className="walkthroughStep__glyph" />
        )}
        <span>{text}</span>
      </span>
      {hint && <span className="walkthroughStep__hint">{hint}</span>}
      {step.image && (
        <img
          className="walkthroughStep__image"
          src={step.image}
          alt=""
          loading="lazy"
          decoding="async"
        />
      )}
    </>
  )

  return (
    <li
      ref={itemRef}
      className={classNames(
        'walkthroughStep',
        `walkthroughStep--${step.kind}`,
        {
          'is-checkable': checkable,
          'is-done': checkable && checked,
          'is-next': isNext
        }
      )}
    >
      {checkable && (
        <button
          type="button"
          className="walkthroughStep__check"
          aria-pressed={checked}
          aria-label={t('walkthrough.mark-done', 'Mark as done')}
          aria-describedby={hidden ? undefined : textId}
          disabled={disabled}
          onClick={() => onToggle(!checked)}
        >
          <span className="walkthroughStep__checkMark" aria-hidden="true">
            {checked && <Icon glyph={Check} size="sm" strokeWidth={3} />}
          </span>
        </button>
      )}
      {hidden ? (
        <div
          className="walkthroughStep__content is-spoiler"
          role="button"
          tabIndex={0}
          aria-label={t('walkthrough.reveal-spoiler', 'Reveal spoiler')}
          title={t('walkthrough.reveal-spoiler-title', 'Click to reveal')}
          onClick={() => onReveal(stepKey)}
          onKeyDown={onKeyDown}
        >
          {body}
        </div>
      ) : (
        <div className="walkthroughStep__content">{body}</div>
      )}
      {isNext && (
        <span className="walkthroughStep__nextTag">
          {t('walkthrough.next', 'Next')}
        </span>
      )}
      {failed && (
        <p className="walkthroughStep__error" role="alert">
          {t(
            'walkthrough.save-failed',
            "Couldn't save that change. It was undone, try again."
          )}
        </p>
      )}
    </li>
  )
}
