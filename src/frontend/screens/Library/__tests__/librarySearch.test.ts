import type { GameInfo } from 'common/types'
import type { VndbGameMatch } from 'common/types/vndb'
import { matchesLibrarySearch, normalizeTitle } from '../helpers/librarySearch'

const game = {
  app_name: 'a',
  runner: 'sideload',
  title: 'A Story!',
  isVisualNovel: true
} as GameInfo
const match: VndbGameMatch = {
  appName: 'a',
  runner: 'sideload',
  title: 'A Story!',
  vndbId: 'v1',
  syncedAt: '2026-12-16T00:00:00Z',
  vndbTitle: 'A Story!',
  aliases: ['The Long Road'],
  releases: [
    {
      id: 'r1',
      title: 'A Story: Deluxe',
      languages: ['en'],
      platforms: ['win'],
      vns: [],
      languageTitles: [{ lang: 'ja', latin: 'Monogatari' }]
    }
  ]
}
const matches = { 'sideload:a': match }

it('skips alias lookup for empty queries and direct title matches', () => {
  const lookup = jest.fn(() => match)
  const data = {
    get 'sideload:a'() {
      return lookup()
    }
  }
  expect(matchesLibrarySearch(game, '', data)).toBe(true)
  expect(matchesLibrarySearch(game, normalizeTitle('STORY!'), data)).toBe(true)
  expect(lookup).not.toHaveBeenCalled()
})

it('searches the override instead of a replaced title', () => {
  const renamed = { ...game, overrides: { title: 'New Name' } }
  expect(matchesLibrarySearch(renamed, 'new name')).toBe(true)
  expect(matchesLibrarySearch(renamed, 'story')).toBe(false)
})

it('uses VNDB aliases and release names only for eligible games', () => {
  expect(matchesLibrarySearch(game, 'road', matches)).toBe(true)
  expect(matchesLibrarySearch(game, 'monogatari', matches)).toBe(true)
  expect(matchesLibrarySearch(game, 'road')).toBe(false)
  expect(
    matchesLibrarySearch({ ...game, isVisualNovel: false }, 'road', matches)
  ).toBe(false)
  expect(
    matchesLibrarySearch({ ...game, runner: 'steam' }, 'road', matches)
  ).toBe(false)
})

it('reuses a snapshot across queries and replaces it after sync', () => {
  const readAliases = jest.fn(() => match.aliases)
  const data = {
    'sideload:a': {
      ...match,
      get aliases() {
        return readAliases()
      }
    }
  }
  expect(matchesLibrarySearch(game, 'long', data)).toBe(true)
  expect(matchesLibrarySearch(game, 'road', data)).toBe(true)
  expect(readAliases).toHaveBeenCalledTimes(1)
  const synced = { 'sideload:a': { ...match, aliases: ['Another title'] } }
  expect(matchesLibrarySearch(game, 'road', synced)).toBe(false)
  expect(matchesLibrarySearch(game, 'another', synced)).toBe(true)
})
