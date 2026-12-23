// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import { join } from 'node:path'
import Store from 'electron-store'
import { userDataPath } from 'backend/constants/paths'
import {
  compareHubTimestamps,
  fetchProgressFromHub,
  pushProgressToHub
} from 'backend/shorekeeper/walkthroughHub'
import type { Runner } from 'common/types'
import { getVndbMatchKey } from 'common/vndb'
import type { WalkthroughProgress } from 'common/walkthroughProgress'

export { stepId, type WalkthroughProgress } from 'common/walkthroughProgress'

type ProgressEntries = Record<string, Record<string, WalkthroughProgress>>

interface WalkthroughProgressStoreSchema {
  entries: ProgressEntries
}

export type WalkthroughProgressStore = Store<WalkthroughProgressStoreSchema>

let progressStore: WalkthroughProgressStore | null = null

export function createWalkthroughProgressStore(
  cwd: string = join(userDataPath, 'store')
): WalkthroughProgressStore {
  return new Store<WalkthroughProgressStoreSchema>({
    cwd,
    name: 'walkthrough-progress',
    clearInvalidConfig: true
  })
}

function getProgressStore(): WalkthroughProgressStore {
  if (!progressStore) {
    progressStore = createWalkthroughProgressStore()
  }
  return progressStore
}

/** Overrides the backing store instance (useful in tests with a temp store). */
export function setWalkthroughProgressStore(
  store: WalkthroughProgressStore | null
): void {
  progressStore = store
}

function emptyProgress(updatedAt = ''): WalkthroughProgress {
  return {
    checked: [],
    updatedAt
  }
}

function cloneProgress(raw?: WalkthroughProgress): WalkthroughProgress {
  if (!raw) {
    return emptyProgress()
  }
  const checked = Array.isArray(raw.checked)
    ? raw.checked.filter((id): id is string => typeof id === 'string')
    : []
  const currentRoute =
    typeof raw.currentRoute === 'number' &&
    Number.isInteger(raw.currentRoute) &&
    raw.currentRoute >= 0
      ? raw.currentRoute
      : undefined
  const updatedAt = typeof raw.updatedAt === 'string' ? raw.updatedAt : ''

  return {
    checked: [...checked],
    ...(currentRoute !== undefined ? { currentRoute } : {}),
    updatedAt
  }
}

function readAllEntries(): ProgressEntries {
  const raw = getProgressStore().get('entries', {})
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {}
  }
  return raw
}

function writeAllEntries(entries: ProgressEntries): void {
  getProgressStore().set('entries', entries)
}

function readLocalWalkthroughProgress(
  appName: string,
  runner: Runner,
  url: string
): WalkthroughProgress {
  const trimmedUrl = url.trim()
  if (!trimmedUrl) {
    return emptyProgress()
  }
  const gameKey = getVndbMatchKey({ appName, runner })
  const entries = readAllEntries()
  return cloneProgress(entries[gameKey]?.[trimmedUrl])
}

function writeLocalWalkthroughProgress(
  appName: string,
  runner: Runner,
  trimmedUrl: string,
  progress: WalkthroughProgress
): void {
  const gameKey = getVndbMatchKey({ appName, runner })
  const entries = readAllEntries()
  const gameEntries = { ...(entries[gameKey] ?? {}) }
  gameEntries[trimmedUrl] = cloneProgress(progress)
  writeAllEntries({ ...entries, [gameKey]: gameEntries })
}

export async function getWalkthroughProgress(
  appName: string,
  runner: Runner,
  url: string
): Promise<WalkthroughProgress> {
  const trimmedUrl = url.trim()
  if (!trimmedUrl) {
    return emptyProgress()
  }

  const remoteResult = await fetchProgressFromHub(appName, runner)
  // Read last, so a tick made during the request is not lost.
  const local = readLocalWalkthroughProgress(appName, runner, trimmedUrl)

  if (remoteResult.status === 'unavailable') {
    return local
  }

  if (remoteResult.status === 'not_found') {
    if (local.updatedAt) {
      void pushProgressToHub(appName, runner, trimmedUrl, local)
    }
    return local
  }

  const remote = remoteResult.progress
  if (remote.url === trimmedUrl) {
    const cmp = compareHubTimestamps(remote.updatedAt, local.updatedAt)
    if (cmp > 0) {
      const merged = cloneProgress(remote)
      writeLocalWalkthroughProgress(appName, runner, trimmedUrl, merged)
      return cloneProgress(merged)
    }
    if (cmp < 0) {
      void pushProgressToHub(appName, runner, trimmedUrl, local)
    }
    return local
  }

  if (
    local.updatedAt &&
    compareHubTimestamps(local.updatedAt, remote.updatedAt) > 0
  ) {
    void pushProgressToHub(appName, runner, trimmedUrl, local)
  }
  return local
}

export function setWalkthroughStepChecked(
  appName: string,
  runner: Runner,
  url: string,
  id: string,
  checked: boolean
): WalkthroughProgress {
  const trimmedUrl = url.trim()
  const trimmedId = id.trim()
  if (!trimmedUrl || !trimmedId) {
    return readLocalWalkthroughProgress(appName, runner, url)
  }

  const gameKey = getVndbMatchKey({ appName, runner })
  const entries = readAllEntries()
  const gameEntries = { ...(entries[gameKey] ?? {}) }
  const current = cloneProgress(gameEntries[trimmedUrl])

  const nextChecked = current.checked.filter((item) => item !== trimmedId)
  if (checked) {
    nextChecked.push(trimmedId)
  }

  const updated: WalkthroughProgress = {
    checked: nextChecked,
    ...(current.currentRoute !== undefined
      ? { currentRoute: current.currentRoute }
      : {}),
    updatedAt: new Date().toISOString()
  }

  gameEntries[trimmedUrl] = updated
  writeAllEntries({ ...entries, [gameKey]: gameEntries })
  void pushProgressToHub(appName, runner, trimmedUrl, updated)
  return cloneProgress(updated)
}

export function setWalkthroughCurrentRoute(
  appName: string,
  runner: Runner,
  url: string,
  routeIndex: number | null
): WalkthroughProgress {
  const trimmedUrl = url.trim()
  if (!trimmedUrl) {
    return emptyProgress()
  }

  const gameKey = getVndbMatchKey({ appName, runner })
  const entries = readAllEntries()
  const gameEntries = { ...(entries[gameKey] ?? {}) }
  const current = cloneProgress(gameEntries[trimmedUrl])

  const validRoute =
    typeof routeIndex === 'number' &&
    Number.isInteger(routeIndex) &&
    routeIndex >= 0
      ? routeIndex
      : undefined

  const updated: WalkthroughProgress = {
    checked: current.checked,
    ...(validRoute !== undefined ? { currentRoute: validRoute } : {}),
    updatedAt: new Date().toISOString()
  }

  gameEntries[trimmedUrl] = updated
  writeAllEntries({ ...entries, [gameKey]: gameEntries })
  void pushProgressToHub(appName, runner, trimmedUrl, updated)
  return cloneProgress(updated)
}

export function resetWalkthroughProgress(
  appName: string,
  runner: Runner,
  url: string
): WalkthroughProgress {
  const trimmedUrl = url.trim()
  if (!trimmedUrl) {
    return emptyProgress()
  }

  const gameKey = getVndbMatchKey({ appName, runner })
  const entries = readAllEntries()
  const existingGameEntries = entries[gameKey]
  if (existingGameEntries && trimmedUrl in existingGameEntries) {
    const nextGameEntries = { ...existingGameEntries }
    delete nextGameEntries[trimmedUrl]
    const nextEntries = { ...entries }
    if (Object.keys(nextGameEntries).length === 0) {
      delete nextEntries[gameKey]
    } else {
      nextEntries[gameKey] = nextGameEntries
    }
    writeAllEntries(nextEntries)
  }

  const cleared = emptyProgress(new Date().toISOString())
  void pushProgressToHub(appName, runner, trimmedUrl, cleared)
  return cleared
}
