import { spawn, type ChildProcess } from 'child_process'

export type TwoStageTarCommandOptions = {
  bin7z: string
  outerArgs: string[]
  innerArgs: string[]
  signal?: AbortSignal
  onOuterOutput?: (data: string) => void
  onInnerOutput?: (data: string) => void
}

export type TwoStageTarCommandResult = {
  code: number | null
  stdout: string
  stderr: string
}

function killIfAlive(child: ChildProcess): void {
  if (child.exitCode === null && child.signalCode === null && !child.killed) {
    try {
      child.kill()
    } catch {
      // Child already exited
    }
  }
}

function waitForChildExit(
  child: ChildProcess
): Promise<{ code: number | null; error?: Error }> {
  return new Promise((resolve) => {
    let settled = false
    let spawnError: Error | undefined
    const finish = (result: { code: number | null; error?: Error }) => {
      if (settled) {
        return
      }
      settled = true
      resolve(result)
    }

    child.once('error', (error) => {
      spawnError = error
      // On AbortError Node kills the spawned process and still emits 'close'.
      // Wait for 'close' so the child is fully gone before cleanup runs.
      if (error.name !== 'AbortError' || child.pid === undefined) {
        finish({ code: null, error })
      }
    })
    child.once('close', (code) => finish({ code, error: spawnError }))
  })
}

export async function runTwoStageTarCommand(
  options: TwoStageTarCommandOptions
): Promise<TwoStageTarCommandResult> {
  const { bin7z, outerArgs, innerArgs, signal, onOuterOutput, onInnerOutput } =
    options

  if (signal?.aborted) {
    throw Object.assign(new Error('The operation was aborted'), {
      name: 'AbortError'
    })
  }

  const outer = spawn(bin7z, outerArgs, {
    windowsHide: true,
    signal,
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const inner = spawn(bin7z, innerArgs, {
    windowsHide: true,
    signal,
    stdio: ['pipe', 'pipe', 'pipe']
  })

  let outerStderr = ''
  let innerStdout = ''
  let innerStderr = ''

  outer.stderr?.setEncoding('utf8')
  outer.stderr?.on('data', (data: string) => {
    outerStderr += data
    onOuterOutput?.(data)
  })

  inner.stdout?.setEncoding('utf8')
  inner.stdout?.on('data', (data: string) => {
    innerStdout += data
    onInnerOutput?.(data)
  })

  inner.stderr?.setEncoding('utf8')
  inner.stderr?.on('data', (data: string) => {
    innerStderr += data
    onInnerOutput?.(data)
  })

  // Prevent unhandled EPIPE if the inner tar stage exits before the outer stream finishes.
  outer.stdout?.on('error', () => {})
  inner.stdin?.on('error', () => {})
  outer.stdout?.pipe(inner.stdin)

  const handleAbort = () => {
    killIfAlive(outer)
    killIfAlive(inner)
  }
  signal?.addEventListener('abort', handleAbort, { once: true })

  const outerDone = waitForChildExit(outer).then((result) => {
    if (result.code !== 0 || result.error) {
      inner.stdin?.end()
    }
    return result
  })
  const innerDone = waitForChildExit(inner).then((result) => {
    outer.stdout?.unpipe(inner.stdin)
    if (result.code !== 0 || result.error) {
      killIfAlive(outer)
    }
    return result
  })

  try {
    const [outerResult, innerResult] = await Promise.all([outerDone, innerDone])

    if (signal?.aborted) {
      throw Object.assign(new Error('The operation was aborted'), {
        name: 'AbortError'
      })
    }

    if (outerResult.error) {
      throw outerResult.error
    }
    if (innerResult.error) {
      throw innerResult.error
    }

    const outerFailed = outerResult.code !== 0
    const innerFailed = innerResult.code !== 0
    const code = outerFailed
      ? outerResult.code
      : innerFailed
        ? innerResult.code
        : 0

    const stderr = outerFailed
      ? [outerStderr.trim(), innerStderr.trim()].filter(Boolean).join('\n')
      : [innerStderr.trim(), outerStderr.trim()].filter(Boolean).join('\n')

    return {
      code,
      stdout: innerStdout,
      stderr
    }
  } finally {
    signal?.removeEventListener('abort', handleAbort)
    killIfAlive(outer)
    killIfAlive(inner)
  }
}
