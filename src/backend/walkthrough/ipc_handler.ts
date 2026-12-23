// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import { addHandler } from 'backend/ipc'
import type { Runner } from 'common/types'
import type { WalkthroughLoadOptions } from 'common/types/walkthrough'
import {
  findRouteForGame,
  findWalkthroughForGame,
  getWalkthroughProgress,
  loadWalkthrough,
  resetWalkthroughProgress,
  searchWalkthroughs,
  selectWalkthrough,
  setWalkthroughCurrentRoute,
  setWalkthroughStepChecked,
  translateWalkthrough
} from '.'
import { watchWalkthroughProgress } from './progressWatch'

addHandler(
  'walkthrough.findForGame',
  async (
    _event,
    appName: string,
    runner: Runner,
    options?: WalkthroughLoadOptions
  ) => findWalkthroughForGame(appName, runner, options)
)

addHandler('walkthrough.search', async (_event, query: string) =>
  searchWalkthroughs(query)
)

addHandler(
  'walkthrough.load',
  async (_event, url: string, options?: WalkthroughLoadOptions) =>
    loadWalkthrough(url, options)
)

addHandler(
  'walkthrough.select',
  async (_event, appName: string, runner: Runner, url: string | null) =>
    selectWalkthrough(appName, runner, url)
)

addHandler('walkthrough.translate', async (_event, url: string) =>
  translateWalkthrough(url)
)

addHandler(
  'walkthrough.matchRoute',
  (_event, appName: string, runner: Runner, routeText: string) =>
    findRouteForGame(appName, runner, routeText)
)

addHandler(
  'walkthrough.getProgress',
  (_event, appName: string, runner: Runner, url: string) =>
    getWalkthroughProgress(appName, runner, url)
)

addHandler(
  'walkthrough.watchProgress',
  (event, appName: string, runner: Runner, url: string | null) =>
    watchWalkthroughProgress(event.sender, appName, runner, url)
)

addHandler(
  'walkthrough.setStepChecked',
  (
    _event,
    appName: string,
    runner: Runner,
    url: string,
    stepId: string,
    checked: boolean
  ) => setWalkthroughStepChecked(appName, runner, url, stepId, checked)
)

addHandler(
  'walkthrough.setCurrentRoute',
  (
    _event,
    appName: string,
    runner: Runner,
    url: string,
    routeIndex: number | null
  ) => setWalkthroughCurrentRoute(appName, runner, url, routeIndex)
)

addHandler(
  'walkthrough.resetProgress',
  (_event, appName: string, runner: Runner, url: string) =>
    resetWalkthroughProgress(appName, runner, url)
)
