import { addHandler } from 'backend/ipc'
import { getVndbListOnShorekeeper } from './vndbAvailability'

addHandler('shorekeeper.getVndbListAvailability', async () =>
  getVndbListOnShorekeeper()
)
