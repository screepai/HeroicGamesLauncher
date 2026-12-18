import { frontendListenerSlot, makeHandlerInvoker } from '../ipc'

export const gameRuntime = {
  get: makeHandlerInvoker('gameRuntime.get'),
  onChanged: frontendListenerSlot('gameRuntime.changed')
}
