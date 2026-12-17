import { frontendListenerSlot, makeHandlerInvoker } from '../ipc'

export const vnCompatibility = {
  get: makeHandlerInvoker('vnCompatibility.get'),
  installCodecs: makeHandlerInvoker('vnCompatibility.installCodecs'),
  getInstalledCodecs: makeHandlerInvoker('vnCompatibility.getInstalledCodecs'),
  installJapaneseFonts: makeHandlerInvoker('vnCompatibility.installJapaneseFonts'),
  hasJapaneseFonts: makeHandlerInvoker('vnCompatibility.hasJapaneseFonts'),
  createDedicatedPrefix: makeHandlerInvoker('vnCompatibility.createDedicatedPrefix'),
  onCodecProgress: frontendListenerSlot('vnCompatibility.codecProgress')
}
