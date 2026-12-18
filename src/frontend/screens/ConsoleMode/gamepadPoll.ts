/**
 * Gamepad state is only available by polling, but polling every animation
 * frame when no controller is plugged in keeps the renderer awake for nothing.
 * Chromium reports a pad through `gamepadconnected` (after its first input)
 * and `gamepaddisconnected`, so the frame loop only runs between the two.
 */
export interface GamepadPollEnv {
  getGamepads: () => ArrayLike<Gamepad | null>
  addEventListener: (type: string, listener: () => void) => void
  removeEventListener: (type: string, listener: () => void) => void
  requestAnimationFrame: (callback: () => void) => number
  cancelAnimationFrame: (handle: number) => void
}

function browserEnv(): GamepadPollEnv {
  return {
    getGamepads: () => navigator.getGamepads(),
    addEventListener: (type, listener) =>
      window.addEventListener(type, listener),
    removeEventListener: (type, listener) =>
      window.removeEventListener(type, listener),
    requestAnimationFrame: (callback) => window.requestAnimationFrame(callback),
    cancelAnimationFrame: (handle) => window.cancelAnimationFrame(handle)
  }
}

/**
 * Calls `tick` every animation frame while at least one gamepad is connected.
 * When the last pad goes away `tick` runs once more, so callers can report
 * their "released" state, and then the loop stops. Returns a stop function.
 */
export function pollWhileGamepadConnected(
  tick: () => void,
  env: GamepadPollEnv = browserEnv()
): () => void {
  let frame = 0
  let running = false

  const hasGamepad = () => Array.from(env.getGamepads()).some((gp) => !!gp)

  const loop = () => {
    tick()
    // `tick` may have stopped the poll (unmount) while it ran.
    if (running) frame = env.requestAnimationFrame(loop)
  }

  const sync = () => {
    const connected = hasGamepad()
    if (connected && !running) {
      running = true
      frame = env.requestAnimationFrame(loop)
    } else if (!connected && running) {
      running = false
      env.cancelAnimationFrame(frame)
      tick()
    }
  }

  env.addEventListener('gamepadconnected', sync)
  env.addEventListener('gamepaddisconnected', sync)
  sync()

  return () => {
    env.removeEventListener('gamepadconnected', sync)
    env.removeEventListener('gamepaddisconnected', sync)
    if (running) env.cancelAnimationFrame(frame)
    running = false
  }
}
