import type { ShorekeeperOffloadCandidate } from 'common/types/shorekeeper'
import {
  getDefaultOffloadSelection,
  getOffloadStepIndex,
  keepOffloadSelection,
  resultToStatus,
  sumSelectedBytes,
  summarizeOffload
} from '../offloadModel'

function candidate(
  appName: string,
  overrides: Partial<ShorekeeperOffloadCandidate> = {}
): ShorekeeperOffloadCandidate {
  return {
    appName,
    title: appName,
    sizeBytes: 1000,
    reason: 'finished-on-vndb',
    onNas: true,
    saveFolderLocation: 'outside-install',
    ...overrides
  }
}

describe('offload selection', () => {
  const list = [
    candidate('a', { sizeBytes: 5 }),
    candidate('b', { reason: 'not-played-recently', sizeBytes: 7 }),
    candidate('c', { sizeBytes: 11 })
  ]

  it('pre-ticks only finished VNs', () => {
    expect([...getDefaultOffloadSelection(list)]).toEqual(['a', 'c'])
  })

  it('keeps only ticks that are still listed and adds none', () => {
    expect([...keepOffloadSelection(new Set(['a', 'gone']), list)]).toEqual([
      'a'
    ])
  })

  it('sums the selected sizes and ignores non-finite sizes', () => {
    expect(sumSelectedBytes(list, new Set(['a', 'b']))).toBe(12)
    expect(
      sumSelectedBytes(
        [candidate('x', { sizeBytes: Number.NaN }), candidate('y')],
        new Set(['x', 'y'])
      )
    ).toBe(1000)
  })
})

describe('offload steps', () => {
  it('orders the visible stages and treats done as past the last one', () => {
    expect(getOffloadStepIndex('preflight')).toBe(-1)
    expect(getOffloadStepIndex('uploading')).toBe(0)
    expect(getOffloadStepIndex('removing-local')).toBe(4)
    expect(getOffloadStepIndex('done')).toBe(5)
  })
})

describe('offload summary', () => {
  it('counts freed bytes, failures and skipped games', () => {
    const summary = summarizeOffload([
      { state: 'done', freedBytes: 100 },
      { state: 'done', freedBytes: 50 },
      { state: 'error', step: 'verifying', error: 'boom' },
      { state: 'skipped' },
      { state: 'pending' }
    ])
    expect(summary).toEqual({ freedBytes: 150, failed: 1, skipped: 1, done: 2 })
  })

  it('maps backend results to item statuses', () => {
    expect(
      resultToStatus(
        { status: 'done', freedBytes: 9, mode: 'nas-direct' },
        String
      )
    ).toEqual({ state: 'done', freedBytes: 9 })
    expect(
      resultToStatus(
        { status: 'error', step: 'uploading', error: 'raw' },
        (raw) => `nice ${raw}`
      )
    ).toEqual({ state: 'error', step: 'uploading', error: 'nice raw' })
  })
})
