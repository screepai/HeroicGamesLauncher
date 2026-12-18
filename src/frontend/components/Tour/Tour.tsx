import React, { Suspense, lazy, useRef } from 'react'
import type { StepsProps } from 'intro.js-react'
import 'intro.js/introjs.css'
import './Tour.scss'
import { useTranslation } from 'react-i18next'
import { useTour } from '../../state/TourContext'

// intro.js is only needed once a tour starts, so it stays out of the main bundle.
const Steps = lazy(() =>
  import('intro.js-react').then((module) => ({ default: module.Steps }))
)

export interface TourStep {
  intro: string
  element?: string
  position?: 'top' | 'bottom' | 'left' | 'right' | 'auto' | 'center'
  title?: string
}

interface TourProps {
  tourId: string
  steps: TourStep[]
  enabled?: boolean
  onComplete?: () => void
  onExit?: () => void
  options?: StepsProps['options']
}

const Tour: React.FC<TourProps> = ({
  tourId,
  steps,
  enabled = false,
  onComplete,
  onExit,
  options
}) => {
  const { t } = useTranslation()
  const { isTourActive, endTour } = useTour()

  const isActive = enabled || isTourActive(tourId)
  const everActive = useRef(false)
  if (isActive) everActive.current = true

  const defaultOptions = {
    nextLabel: t('tour.next', 'Next'),
    prevLabel: t('tour.back', 'Back'),
    skipLabel: t('tour.skip', 'Skip'),
    doneLabel: t('tour.done', 'Done'),
    showStepNumbers: false,
    showBullets: false,
    showProgress: true,
    exitOnOverlayClick: true,
    disableInteraction: false,
    highlightClass: 'heroic-tour-highlight',
    tooltipClass: 'heroic-tour-tooltip',
    overlayOpacity: 0.7,
    scrollToElement: true,
    scrollPadding: 16
  }

  const handleComplete = () => {
    endTour(tourId, true)
    onComplete?.()
  }

  const handleExit = () => {
    endTour(tourId, false)
    onExit?.()
  }

  if (!everActive.current) return null

  return (
    <Suspense fallback={null}>
      <Steps
        enabled={isActive}
        steps={steps}
        initialStep={0}
        onExit={handleExit}
        onComplete={handleComplete}
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        options={{
          ...defaultOptions,
          ...options
        }}
      />
    </Suspense>
  )
}

export default Tour
