import type { GameInfo } from 'common/types'
import {
  recallGameInfo,
  rememberGameInfo
} from '../components/GameCard/gameInfoCache'
import { coverRequestWidth } from '../components/GameCard/coverWidth'

const game = (title: string) => ({ title }) as unknown as GameInfo

describe('gameInfoCache', () => {
  it('returns the fetched details for the same library entry and status', () => {
    const entry = game('entry')
    const fetched = game('fetched')
    expect(recallGameInfo(entry, 'installed')).toBeUndefined()
    rememberGameInfo(entry, 'installed', fetched)
    expect(recallGameInfo(entry, 'installed')).toBe(fetched)
  })

  it('refetches when the status changed since the details were read', () => {
    const entry = game('entry')
    rememberGameInfo(entry, 'installing', game('fetched'))
    expect(recallGameInfo(entry, 'installed')).toBeUndefined()
  })

  it('refetches for a new library entry object (library rebuilt)', () => {
    rememberGameInfo(game('entry'), 'installed', game('fetched'))
    expect(recallGameInfo(game('entry'), 'installed')).toBeUndefined()
  })
})

describe('coverRequestWidth', () => {
  it('rounds the device pixel width up to the next 160 step', () => {
    expect(coverRequestWidth(190, 1)).toBe(320)
    expect(coverRequestWidth(160, 1)).toBe(160)
    expect(coverRequestWidth(190, 2)).toBe(480)
    expect(coverRequestWidth(300, 2)).toBe(640)
  })

  it('keeps the original image when the card is not measured', () => {
    expect(coverRequestWidth(0, 1)).toBeUndefined()
    expect(coverRequestWidth(NaN, 1)).toBeUndefined()
  })

  it('falls back to a pixel ratio of 1', () => {
    expect(coverRequestWidth(190, 0)).toBe(320)
  })
})
