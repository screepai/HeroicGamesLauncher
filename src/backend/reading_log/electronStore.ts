import { join } from 'node:path'
import { TypeCheckedStoreBackend } from '../electron_store'
import { userDataPath } from 'backend/constants/paths'

export const readingLogStore = new TypeCheckedStoreBackend('readingLogStore', {
  cwd: join(userDataPath, 'store'),
  name: 'reading-log',
  clearInvalidConfig: true
})
