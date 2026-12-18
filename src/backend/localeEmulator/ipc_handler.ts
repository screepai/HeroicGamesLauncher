import { addHandler } from 'backend/ipc'
import { ensureLocaleEmulator, getLocaleEmulatorStatus } from './provision'

const registerHandler = addHandler as (
  channel: string,
  handler: (...args: never[]) => unknown
) => void

registerHandler('localeEmulator.ensure', async () =>
  ensureLocaleEmulator({ interactive: true })
)

registerHandler('localeEmulator.status', async () => getLocaleEmulatorStatus())
