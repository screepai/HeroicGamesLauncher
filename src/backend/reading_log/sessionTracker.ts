import type { Runner } from 'common/types'
import type {
  ActiveReadingSessionState,
  ReadingTimerPauseReason
} from 'common/types/readingLog'
import { GlobalConfig } from 'backend/config'
import { isGameWindowFocused } from 'backend/discord_rpc/windowTitle'
import { sendFrontendMessage } from 'backend/ipc'

const FOCUS_POLL_INTERVAL_MS = 4_000
const STARTUP_GRACE_MS = 12_000
const UNFOCUS_DEBOUNCE_MS = 10_000
const MANUAL_RESUME_GRACE_MS = 10_000

interface InternalActiveSession {
  appName: string
  runner: Runner
  title: string
  artSquare?: string
  installDir: string | null
  knownTitles: string[]
  startedAt: number
  accumulatedActiveMs: number
  lastResumedAt: number | null
  storedTotalMinutes: number
  paused: boolean
  pauseReason: ReadingTimerPauseReason | null
  pausedAt: number | null
  unfocusedSince: number | null
  unknownSince: number | null
  ignoreUnfocusUntil: number
}

export interface StartActiveSessionInput {
  appName: string
  runner: Runner
  title: string
  artSquare?: string
  installDir?: string | null
  knownTitles?: Array<string | null | undefined>
  storedTotalMinutes: number
  startedAt?: number
}

export interface EndedActiveSession {
  activeMs: number
  startedAt: Date
  endedAt: Date
}

type SessionListener = (state: ActiveReadingSessionState | null) => void

let activeSession: InternalActiveSession | null = null
let focusPollTimer: ReturnType<typeof setInterval> | null = null
let focusPollInFlight = false
const listeners = new Set<SessionListener>()

function isAutoPauseEnabled(): boolean {
  try {
    return GlobalConfig.get().getSettings().autoPausePlaytimeOnUnfocus !== false
  } catch {
    return true
  }
}

function toPublicState(
  session: InternalActiveSession | null
): ActiveReadingSessionState | null {
  if (!session) {
    return null
  }
  return {
    appName: session.appName,
    runner: session.runner,
    title: session.title,
    ...(session.artSquare ? { artSquare: session.artSquare } : {}),
    startedAt: session.startedAt,
    accumulatedActiveMs: session.accumulatedActiveMs,
    lastResumedAt: session.lastResumedAt,
    storedTotalMinutes: session.storedTotalMinutes,
    paused: session.paused,
    pauseReason: session.pauseReason,
    pausedAt: session.pausedAt,
    autoPauseOnUnfocus: isAutoPauseEnabled()
  }
}

function emitSessionChange(): void {
  const snapshot = toPublicState(activeSession)
  sendFrontendMessage('activeReadingSessionChanged', snapshot)
  for (const listener of listeners) {
    try {
      listener(snapshot)
    } catch {
      // isolate subscriber errors
    }
  }
}

function stopFocusPolling(): void {
  if (focusPollTimer) {
    clearInterval(focusPollTimer)
    focusPollTimer = null
  }
  focusPollInFlight = false
}

export function computeActiveElapsedMs(
  session: Pick<
    ActiveReadingSessionState,
    'accumulatedActiveMs' | 'lastResumedAt' | 'paused'
  >,
  now = Date.now()
): number {
  if (session.paused || session.lastResumedAt === null) {
    return Math.max(0, session.accumulatedActiveMs)
  }
  return Math.max(
    0,
    session.accumulatedActiveMs + (now - session.lastResumedAt)
  )
}

export function getActiveSessionState(): ActiveReadingSessionState | null {
  return toPublicState(activeSession)
}

export function getActiveElapsedMs(appName?: string, now = Date.now()): number {
  if (!activeSession) {
    return 0
  }
  if (appName && activeSession.appName !== appName) {
    return 0
  }
  return computeActiveElapsedMs(activeSession, now)
}

export function onActiveSessionChange(listener: SessionListener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function setSessionPaused(
  paused: boolean,
  reason: ReadingTimerPauseReason = 'manual',
  now = Date.now()
): ActiveReadingSessionState | null {
  if (!activeSession) {
    return null
  }

  if (paused) {
    if (activeSession.paused) {
      // Allow escalating an unfocused auto-pause into a sticky manual pause
      if (reason === 'manual' && activeSession.pauseReason !== 'manual') {
        activeSession.pauseReason = 'manual'
        emitSessionChange()
      }
      return toPublicState(activeSession)
    }

    if (activeSession.lastResumedAt !== null) {
      activeSession.accumulatedActiveMs += Math.max(
        0,
        now - activeSession.lastResumedAt
      )
    }
    activeSession.lastResumedAt = null
    activeSession.paused = true
    activeSession.pauseReason = reason
    activeSession.pausedAt = now
    emitSessionChange()
    return toPublicState(activeSession)
  }

  if (!activeSession.paused) {
    return toPublicState(activeSession)
  }

  activeSession.paused = false
  activeSession.pauseReason = null
  activeSession.pausedAt = null
  activeSession.lastResumedAt = now
  activeSession.unfocusedSince = null
  activeSession.unknownSince = null
  if (reason === 'manual') {
    // Give the user time to switch from Heroic back into the VN window
    activeSession.ignoreUnfocusUntil = now + MANUAL_RESUME_GRACE_MS
  }
  emitSessionChange()
  return toPublicState(activeSession)
}

export function toggleSessionPaused(
  now = Date.now()
): ActiveReadingSessionState | null {
  if (!activeSession) {
    return null
  }
  return setSessionPaused(!activeSession.paused, 'manual', now)
}

export async function checkActiveSessionFocus(
  now = Date.now(),
  focusChecker = isGameWindowFocused
): Promise<void> {
  const session = activeSession
  if (!session) {
    return
  }

  const autoPause = isAutoPauseEnabled()
  if (!autoPause) {
    session.unfocusedSince = null
    if (session.paused && session.pauseReason === 'unfocused') {
      setSessionPaused(false, 'unfocused', now)
    }
    return
  }

  // Never override an explicit manual pause
  if (session.paused && session.pauseReason === 'manual') {
    session.unfocusedSince = null
    return
  }

  if (now < session.ignoreUnfocusUntil) {
    session.unfocusedSince = null
    return
  }

  const focused = await focusChecker({
    appName: session.appName,
    installDir: session.installDir,
    knownTitles: session.knownTitles
  })

  // Session may have ended or switched while awaiting the OS probe
  if (activeSession !== session) {
    return
  }

  if (focused === null) {
    // Unsupported compositor / transient probe error — do not falsely pause
    session.unfocusedSince = null
    // ...and don't stay auto-paused once the game can't be told apart anymore
    if (session.paused) {
      session.unknownSince ??= now
      if (now - session.unknownSince >= UNFOCUS_DEBOUNCE_MS) {
        setSessionPaused(false, 'unfocused', now)
      }
    }
    return
  }
  session.unknownSince = null

  if (focused) {
    session.unfocusedSince = null
    if (session.paused && session.pauseReason === 'unfocused') {
      setSessionPaused(false, 'unfocused', now)
    }
    return
  }

  // Game window is positively unfocused
  if (session.paused) {
    return
  }
  if (session.unfocusedSince === null) {
    session.unfocusedSince = now
    return
  }
  if (now - session.unfocusedSince >= UNFOCUS_DEBOUNCE_MS) {
    // Backdate the pause to when focus was first lost? Keep exact pause time at
    // debounce threshold so brief Alt-Tabs aren't penalized, and freeze from now.
    setSessionPaused(true, 'unfocused', now)
  }
}

export function startActiveSession(
  input: StartActiveSessionInput
): ActiveReadingSessionState {
  stopFocusPolling()

  const now = input.startedAt ?? Date.now()
  const knownTitles = Array.from(
    new Set(
      [input.title, ...(input.knownTitles ?? [])]
        .map((t) => t?.trim())
        .filter((t): t is string => Boolean(t))
    )
  )

  activeSession = {
    appName: input.appName,
    runner: input.runner,
    title: input.title,
    artSquare: input.artSquare,
    installDir: input.installDir?.trim() || null,
    knownTitles,
    startedAt: now,
    accumulatedActiveMs: 0,
    lastResumedAt: now,
    storedTotalMinutes: Math.max(0, Math.floor(input.storedTotalMinutes || 0)),
    paused: false,
    pauseReason: null,
    pausedAt: null,
    unfocusedSince: null,
    unknownSince: null,
    ignoreUnfocusUntil: now + STARTUP_GRACE_MS
  }

  focusPollTimer = setInterval(() => {
    if (focusPollInFlight || !activeSession) {
      return
    }
    focusPollInFlight = true
    void checkActiveSessionFocus().finally(() => {
      focusPollInFlight = false
    })
  }, FOCUS_POLL_INTERVAL_MS)
  focusPollTimer.unref?.()

  emitSessionChange()
  return toPublicState(activeSession)!
}

export function endActiveSession(
  appName?: string,
  now = Date.now()
): EndedActiveSession | null {
  if (!activeSession) {
    return null
  }
  if (appName && activeSession.appName !== appName) {
    return null
  }

  stopFocusPolling()
  const session = activeSession
  const activeMs = computeActiveElapsedMs(session, now)
  activeSession = null
  emitSessionChange()

  return {
    activeMs,
    startedAt: new Date(session.startedAt),
    endedAt: new Date(now)
  }
}
