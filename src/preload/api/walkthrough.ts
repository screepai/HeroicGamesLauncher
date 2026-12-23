import { frontendListenerSlot, makeHandlerInvoker } from '../ipc'

export const walkthrough = {
  findForGame: makeHandlerInvoker('walkthrough.findForGame'),
  search: makeHandlerInvoker('walkthrough.search'),
  load: makeHandlerInvoker('walkthrough.load'),
  select: makeHandlerInvoker('walkthrough.select'),
  translate: makeHandlerInvoker('walkthrough.translate'),
  matchRoute: makeHandlerInvoker('walkthrough.matchRoute'),
  getProgress: makeHandlerInvoker('walkthrough.getProgress'),
  watchProgress: makeHandlerInvoker('walkthrough.watchProgress'),
  setStepChecked: makeHandlerInvoker('walkthrough.setStepChecked'),
  setCurrentRoute: makeHandlerInvoker('walkthrough.setCurrentRoute'),
  resetProgress: makeHandlerInvoker('walkthrough.resetProgress'),
  getLiveRoute: makeHandlerInvoker('walkthrough.getLiveRoute'),
  onLiveRouteChanged: frontendListenerSlot('walkthrough.liveRouteChanged'),
  onProgressChanged: frontendListenerSlot('walkthrough.progressChanged')
}
