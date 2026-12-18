import { t } from 'i18next'
import { powerSaveBlocker } from 'electron'
import type { RpcClient, Runner } from 'common/types'
import { showDialogBoxModalAuto } from './dialog/dialog'
import { getGameOperation } from './gameRuntime'
import { logError, logInfo, LogPrefix } from './logger'
import { sendGameStatusUpdate } from './utils'

export interface LaunchSessionResult {
  status: 'done' | 'error' | 'abort'
  error?: string
}

export interface LaunchSessionLogWriter {
  close(): Promise<void> | void
}

export interface LaunchSessionDeps {
  sendGameStatusUpdate?: typeof sendGameStatusUpdate
  stopPowerSaveBlocker?: (id: number) => void
  showErrorDialog?: (title: string, message: string) => void
  getOperation?: (
    appName: string,
    aliasIds?: string | readonly (string | undefined | null)[]
  ) => string | null
}

export interface LaunchSessionOptions {
  appName: string
  runner: Runner
  title: string
  aliasIds?: string | readonly (string | undefined | null)[]
  deps?: LaunchSessionDeps
}

export interface LaunchSessionHandle {
  readonly appName: string
  readonly runner: Runner
  setPowerSaveBlocker(id: number): void
  stopPowerSaveBlocker(): void
  registerHotkeyCleanup(cleanup: () => void): void
  unregisterHotkey(): void
  registerLogWriter(writer: LaunchSessionLogWriter): void
  closeLogWriter(): Promise<void>
  registerRpcClient(rpcClient: RpcClient | undefined): void
  stopRpcClients(): void
  registerReadingSessionFinisher<T>(finisher: () => T): void
  finishReadingSession<T = unknown>(): T | undefined
  registerCleanup(cleanup: () => Promise<void> | void): void
  sendDone(): void
}

const activeSessionRpcSets = new Map<string, Set<Set<RpcClient>>>()

export function registerLaunchRpcClient(
  appName: string,
  rpcClient: RpcClient | undefined
): void {
  if (!rpcClient) {
    return
  }
  const sets = activeSessionRpcSets.get(appName)
  if (!sets) {
    return
  }
  for (const rpcSet of sets) {
    rpcSet.add(rpcClient)
  }
}

export async function runLaunchSession(
  options: LaunchSessionOptions,
  body: (session: LaunchSessionHandle) => Promise<LaunchSessionResult>
): Promise<LaunchSessionResult> {
  const { appName, runner, title, aliasIds, deps } = options
  const emitStatus = deps?.sendGameStatusUpdate ?? sendGameStatusUpdate
  const stopBlocker =
    deps?.stopPowerSaveBlocker ?? ((id: number) => powerSaveBlocker.stop(id))
  const showError =
    deps?.showErrorDialog ??
    ((dialogTitle: string, message: string) => {
      showDialogBoxModalAuto({
        title: dialogTitle,
        message,
        type: 'ERROR'
      })
    })
  const getOperation = deps?.getOperation ?? getGameOperation

  let doneSent = false
  const sendDone = () => {
    if (doneSent) {
      return
    }
    doneSent = true
    emitStatus({
      appName,
      runner,
      status: 'done'
    })
  }

  const activeOperation = getOperation(appName, aliasIds)
  if (activeOperation) {
    const message = `Cannot launch ${title || appName}: ${activeOperation} is already in progress`
    logError(message, LogPrefix.Backend)
    showError(t('box.error.launchAborted', 'Launch aborted'), message)
    sendDone()
    return { status: 'error', error: message }
  }

  let powerDisplayId: number | null = null
  let hotkeyCleanup: (() => void) | null = null
  let logWriter: LaunchSessionLogWriter | null = null
  let logWriterClosed = false
  let readingSessionFinisher: (() => unknown) | null = null
  let readingSessionFinished = false
  let readingSessionResult: unknown = undefined
  const rpcClients = new Set<RpcClient>()
  const stoppedRpcClients = new WeakSet<RpcClient>()
  const extraCleanups: Array<() => Promise<void> | void> = []

  let setsForApp = activeSessionRpcSets.get(appName)
  if (!setsForApp) {
    setsForApp = new Set()
    activeSessionRpcSets.set(appName, setsForApp)
  }
  setsForApp.add(rpcClients)

  const stopPowerSaveBlocker = () => {
    if (powerDisplayId === null) {
      return
    }
    const id = powerDisplayId
    powerDisplayId = null
    logInfo('Stopping Display Power Saver Blocker', LogPrefix.Backend)
    stopBlocker(id)
  }

  const unregisterHotkey = () => {
    if (!hotkeyCleanup) {
      return
    }
    const fn = hotkeyCleanup
    hotkeyCleanup = null
    fn()
  }

  const closeLogWriter = async () => {
    if (!logWriter || logWriterClosed) {
      return
    }
    logWriterClosed = true
    await logWriter.close()
  }

  const stopRpcClients = () => {
    for (const client of rpcClients) {
      if (stoppedRpcClients.has(client)) {
        continue
      }
      stoppedRpcClients.add(client)
      try {
        client.destroy()
      } catch (error) {
        logError(
          ['Error stopping Discord Rich Presence:', error],
          LogPrefix.Backend
        )
      }
    }
    rpcClients.clear()
  }

  const finishReadingSession = <T = unknown>(): T | undefined => {
    if (!readingSessionFinisher || readingSessionFinished) {
      return readingSessionResult as T | undefined
    }
    readingSessionFinished = true
    readingSessionResult = readingSessionFinisher()
    return readingSessionResult as T
  }

  const handle: LaunchSessionHandle = {
    appName,
    runner,
    setPowerSaveBlocker(id: number) {
      if (powerDisplayId !== null && powerDisplayId !== id) {
        stopPowerSaveBlocker()
      }
      powerDisplayId = id
    },
    stopPowerSaveBlocker,
    registerHotkeyCleanup(cleanup: () => void) {
      hotkeyCleanup = cleanup
    },
    unregisterHotkey,
    registerLogWriter(writer: LaunchSessionLogWriter) {
      logWriter = writer
      logWriterClosed = false
    },
    closeLogWriter,
    registerRpcClient(rpcClient: RpcClient | undefined) {
      if (rpcClient) {
        rpcClients.add(rpcClient)
      }
    },
    stopRpcClients,
    registerReadingSessionFinisher<T>(finisher: () => T) {
      readingSessionFinisher = finisher
      readingSessionFinished = false
      readingSessionResult = undefined
    },
    finishReadingSession,
    registerCleanup(cleanup: () => Promise<void> | void) {
      extraCleanups.push(cleanup)
    },
    sendDone
  }

  try {
    return await body(handle)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logError(error, LogPrefix.Backend)
    showError(t('box.error.launchAborted', 'Launch aborted'), message)
    return { status: 'error', error: message }
  } finally {
    setsForApp.delete(rpcClients)
    if (setsForApp.size === 0) {
      activeSessionRpcSets.delete(appName)
    }

    try {
      unregisterHotkey()
    } catch (error) {
      logError(
        ['Error unregistering screenshot hotkey:', error],
        LogPrefix.Backend
      )
    }

    try {
      stopPowerSaveBlocker()
    } catch (error) {
      logError(
        ['Error stopping display power save blocker:', error],
        LogPrefix.Backend
      )
    }

    stopRpcClients()

    try {
      finishReadingSession()
    } catch (error) {
      logError(
        ['Error finishing reading session and saving playtime:', error],
        LogPrefix.Backend
      )
    }

    for (let i = extraCleanups.length - 1; i >= 0; i -= 1) {
      try {
        await extraCleanups[i]()
      } catch (error) {
        logError(['Error during launch cleanup:', error], LogPrefix.Backend)
      }
    }

    try {
      await closeLogWriter()
    } catch (error) {
      logError(['Error closing game log writer:', error], LogPrefix.Backend)
    }

    sendDone()
  }
}
