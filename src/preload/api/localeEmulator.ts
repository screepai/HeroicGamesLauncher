import { frontendListenerSlot, makeHandlerInvoker } from '../ipc'

export const localeEmulator = {
  ensure: makeHandlerInvoker('localeEmulator.ensure'),
  status: makeHandlerInvoker('localeEmulator.status'),
  onProgress: frontendListenerSlot('localeEmulator.progress')
}
