import { makeHandlerInvoker } from '../ipc'

export const shareImage = {
  coverDataUrl: makeHandlerInvoker('shareImage.coverDataUrl')
}
