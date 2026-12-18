import { invalidateVndbUserLists } from 'backend/vndb/userLists'
import { addHandler } from 'backend/ipc'
import { getVndbListOnShorekeeper } from './vndbAvailability'

addHandler(
  'shorekeeper.getVndbListAvailability',
  async (_event, forceRefresh?: boolean) => {
    // Refresh button: skip the 30-minute VNDB list cache.
    if (forceRefresh) invalidateVndbUserLists()
    return getVndbListOnShorekeeper()
  }
)
