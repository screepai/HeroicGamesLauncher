import { pollWhileGamepadConnected, type GamepadPollEnv } from '../gamepadPoll'

function makeEnv(initialPads: number) {
  let pads = initialPads
  let nextHandle = 1
  const frames = new Map<number, () => void>()
  const listeners = new Map<string, Set<() => void>>()
  const env: GamepadPollEnv = {
    getGamepads: () =>
      Array.from({ length: 4 }, (_, i) => (i < pads ? ({} as Gamepad) : null)),
    addEventListener: (type, listener) => {
      if (!listeners.has(type)) listeners.set(type, new Set())
      listeners.get(type)?.add(listener)
    },
    removeEventListener: (type, listener) => {
      listeners.get(type)?.delete(listener)
    },
    requestAnimationFrame: (callback) => {
      const handle = nextHandle++
      frames.set(handle, callback)
      return handle
    },
    cancelAnimationFrame: (handle) => {
      frames.delete(handle)
    }
  }
  return {
    env,
    pendingFrames: () => frames.size,
    listenerCount: () =>
      [...listeners.values()].reduce((sum, set) => sum + set.size, 0),
    runFrame: () => {
      const [[handle, callback]] = [...frames.entries()]
      frames.delete(handle)
      callback()
    },
    connect: () => {
      pads += 1
      listeners.get('gamepadconnected')?.forEach((fn) => fn())
    },
    disconnect: () => {
      pads -= 1
      listeners.get('gamepaddisconnected')?.forEach((fn) => fn())
    }
  }
}

describe('pollWhileGamepadConnected', () => {
  it('does not poll while no gamepad is connected', () => {
    const { env, pendingFrames } = makeEnv(0)
    const tick = jest.fn()
    pollWhileGamepadConnected(tick, env)
    expect(pendingFrames()).toBe(0)
    expect(tick).not.toHaveBeenCalled()
  })

  it('starts on gamepadconnected and keeps polling every frame', () => {
    const { env, pendingFrames, runFrame, connect } = makeEnv(0)
    const tick = jest.fn()
    pollWhileGamepadConnected(tick, env)
    connect()
    expect(pendingFrames()).toBe(1)
    runFrame()
    runFrame()
    expect(tick).toHaveBeenCalledTimes(2)
    expect(pendingFrames()).toBe(1)
  })

  it('polls immediately when a gamepad is already connected', () => {
    const { env, pendingFrames } = makeEnv(1)
    pollWhileGamepadConnected(jest.fn(), env)
    expect(pendingFrames()).toBe(1)
  })

  it('runs one final tick and stops when the last gamepad disconnects', () => {
    const { env, pendingFrames, runFrame, disconnect } = makeEnv(1)
    const tick = jest.fn()
    pollWhileGamepadConnected(tick, env)
    runFrame()
    tick.mockClear()
    disconnect()
    expect(tick).toHaveBeenCalledTimes(1)
    expect(pendingFrames()).toBe(0)
  })

  it('keeps polling while another gamepad remains', () => {
    const { env, pendingFrames, disconnect, connect } = makeEnv(1)
    pollWhileGamepadConnected(jest.fn(), env)
    connect()
    disconnect()
    expect(pendingFrames()).toBe(1)
  })

  it('stop() cancels the frame and removes the listeners', () => {
    const { env, pendingFrames, listenerCount } = makeEnv(1)
    const stop = pollWhileGamepadConnected(jest.fn(), env)
    expect(listenerCount()).toBe(2)
    stop()
    expect(pendingFrames()).toBe(0)
    expect(listenerCount()).toBe(0)
  })
})
