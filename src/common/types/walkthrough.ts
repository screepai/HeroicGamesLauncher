// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import type { Runner } from '../types'

export type WalkthroughSource = 'seiya-saiga' | 'nookgaming'

export interface Entry {
  source: WalkthroughSource
  title: string
  url: string
}

export type StepKind = 'choice' | 'save' | 'ending' | 'heading' | 'note'

export interface Step {
  kind: StepKind
  text: string
  hint: string
  image: string
  spoiler: boolean
}

export interface Route {
  name: string
  steps: Step[]
  image: string
}

export interface Walkthrough {
  source: WalkthroughSource
  title: string
  url: string
  routes: Route[]
  translated?: boolean
  english?: Record<string, string>
}

export interface WalkthroughLoadOptions {
  refresh?: boolean
}

export type WalkthroughResult =
  | { ok: true; walkthrough: Walkthrough }
  | { ok: false; error: string; walkthrough?: Walkthrough }

export type WalkthroughFindResult =
  | {
      ok: true
      entries: Entry[]
      selected?: Entry
      walkthrough?: Walkthrough
    }
  | {
      ok: false
      error: string
      entries: Entry[]
      selected?: Entry
      walkthrough?: Walkthrough
    }

export type WalkthroughSearchResult =
  | { ok: true; entries: Entry[] }
  | { ok: false; error: string; entries: Entry[] }

export type WalkthroughSelectResult =
  | { ok: true; selected: Entry | null; walkthrough?: Walkthrough }
  | { ok: false; error: string; selected?: Entry | null }

export interface WalkthroughGameRef {
  appName: string
  runner: Runner
}

/** The route the running game's window currently shows (read from its title). */
export interface WalkthroughLiveRoute {
  appName: string
  runner: Runner
  routeText: string | null
  /** Index into the selected walkthrough's routes, or null when no route matches. */
  routeIndex: number | null
}
