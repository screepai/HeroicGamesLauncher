// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type Store from 'electron-store'
import type { Step } from 'common/types/walkthrough'
import { stepId } from 'common/walkthroughProgress'
import {
  getWalkthroughProgress,
  resetWalkthroughProgress,
  setWalkthroughCurrentRoute,
  setWalkthroughProgressStore,
  setWalkthroughStepChecked,
  type WalkthroughProgressStore
} from '../progress'

const RealStore = jest.requireActual<typeof Store>('electron-store')

const URL_A = 'https://seiya-saiga.com/game/hook/happyweekend.html'
const URL_B = 'https://www.nookgaming.com/happy-weekend-walkthrough-guide/'

function makeStep(text: string, overrides: Partial<Step> = {}): Step {
  return {
    kind: 'choice',
    text,
    hint: '',
    image: '',
    spoiler: false,
    ...overrides
  }
}

describe('common/walkthroughProgress stepId', () => {
  it('is stable for identical inputs and matches route:step:hash format', () => {
    const step = makeStep('陽向に声をかける')
    const id1 = stepId(1, 4, step)
    const id2 = stepId(1, 4, makeStep('陽向に声をかける', { hint: 'save' }))

    expect(id1).toBe(id2)
    expect(id1).toMatch(/^1:4:[0-9a-f]{8}$/)
  })

  it('changes when step text, routeIndex, or stepIndex changes', () => {
    const base = stepId(0, 2, makeStep('Go to the roof'))
    const changedText = stepId(0, 2, makeStep('Go to the library'))
    const changedRoute = stepId(1, 2, makeStep('Go to the roof'))
    const changedStep = stepId(0, 3, makeStep('Go to the roof'))
    const changedJpText = stepId(0, 2, makeStep('雪を選ぶ'))
    const changedJpText2 = stepId(0, 2, makeStep('陽向を選ぶ'))

    expect(changedText).not.toBe(base)
    expect(changedRoute).not.toBe(base)
    expect(changedStep).not.toBe(base)
    expect(changedJpText).not.toBe(changedJpText2)
  })
})

describe('backend/walkthrough/progress', () => {
  let tempDir: string

  function openTempStore(): WalkthroughProgressStore {
    return new RealStore({
      cwd: tempDir,
      name: 'walkthrough-progress',
      clearInvalidConfig: true
    }) as WalkthroughProgressStore
  }

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), 'walkthrough-progress-test-'))
    setWalkthroughProgressStore(openTempStore())
  })

  afterEach(() => {
    setWalkthroughProgressStore(null)
    rmSync(tempDir, { recursive: true, force: true })
  })

  it('persists checked steps, currentRoute, and resets cleanly in a temp store', async () => {
    const appName = 'my.dotted.app'
    const runner = 'sideload' as const

    expect(await getWalkthroughProgress(appName, runner, URL_A)).toEqual({
      checked: [],
      updatedAt: ''
    })

    const s0 = stepId(1, 0, makeStep('陽向を選ぶ'))
    const s1 = stepId(1, 1, makeStep('一緒に帰る'))

    const afterCheck0 = setWalkthroughStepChecked(
      appName,
      runner,
      URL_A,
      s0,
      true
    )
    expect(afterCheck0.checked).toEqual([s0])
    expect(afterCheck0.currentRoute).toBeUndefined()
    expect(Date.parse(afterCheck0.updatedAt)).not.toBeNaN()

    // Duplicate check does not duplicate step id
    setWalkthroughStepChecked(appName, runner, URL_A, s0, true)
    const afterCheck1 = setWalkthroughStepChecked(
      appName,
      runner,
      URL_A,
      s1,
      true
    )
    expect(afterCheck1.checked).toEqual([s0, s1])

    // Set currentRoute while preserving checked steps
    const afterRoute = setWalkthroughCurrentRoute(appName, runner, URL_A, 1)
    expect(afterRoute.currentRoute).toBe(1)
    expect(afterRoute.checked).toEqual([s0, s1])

    // Uncheck one step while preserving currentRoute
    const afterUncheck = setWalkthroughStepChecked(
      appName,
      runner,
      URL_A,
      s0,
      false
    )
    expect(afterUncheck.checked).toEqual([s1])
    expect(afterUncheck.currentRoute).toBe(1)

    // Independent progress for another URL of the same game
    const otherStep = stepId(0, 0, makeStep('Talk to Yuki'))
    setWalkthroughStepChecked(appName, runner, URL_B, otherStep, true)
    setWalkthroughCurrentRoute(appName, runner, URL_B, 0)

    // Re-open fresh store instance from disk to verify true round-trip
    setWalkthroughProgressStore(openTempStore())
    const reloadedA = await getWalkthroughProgress(appName, runner, URL_A)
    expect(reloadedA.checked).toEqual([s1])
    expect(reloadedA.currentRoute).toBe(1)
    expect(Date.parse(reloadedA.updatedAt)).not.toBeNaN()

    // Verify plain JSON shape on disk with no dot-splitting corruption
    const rawJson = JSON.parse(
      readFileSync(join(tempDir, 'walkthrough-progress.json'), 'utf8')
    ) as {
      entries: Record<
        string,
        Record<
          string,
          { checked: string[]; currentRoute?: number; updatedAt: string }
        >
      >
    }
    expect(rawJson.entries[`${runner}:${appName}`][URL_A]).toEqual(reloadedA)
    expect(rawJson.entries[`${runner}:${appName}`][URL_B].checked).toEqual([
      otherStep
    ])

    // Clearing currentRoute with null removes currentRoute but keeps checked
    const clearedRoute = setWalkthroughCurrentRoute(
      appName,
      runner,
      URL_A,
      null
    )
    expect(clearedRoute.currentRoute).toBeUndefined()
    expect(clearedRoute.checked).toEqual([s1])

    // Resetting URL_A does not affect URL_B
    const afterReset = resetWalkthroughProgress(appName, runner, URL_A)
    expect(afterReset.checked).toEqual([])
    expect(afterReset.currentRoute).toBeUndefined()
    expect(await getWalkthroughProgress(appName, runner, URL_A)).toEqual({
      checked: [],
      updatedAt: ''
    })
    expect(
      (await getWalkthroughProgress(appName, runner, URL_B)).checked
    ).toEqual([otherStep])
  })
})
