import { makeHandlerInvoker } from '../ipc'

export const vnEngine = {
  detectForGame: makeHandlerInvoker('vnEngine.detectForGame'),
  detectForPath: makeHandlerInvoker('vnEngine.detectForPath')
}
