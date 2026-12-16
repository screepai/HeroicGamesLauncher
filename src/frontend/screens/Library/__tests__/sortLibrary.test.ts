import type { GameInfo } from 'common/types'
import { sortLibrary } from '../helpers/sortLibrary'

const game = (app_name: string, title: string, is_installed = false) =>
  ({ app_name, title, is_installed }) as GameInfo

const games = [
  game('a', 'The Book'),
  game('z', '', true),
  game('c', 'BOOK'),
  game('d', 'Story', true),
  { ...game('e', 'Zen'), overrides: { title: 'Ant' } }
]

it('uses title overrides and missing-title fallbacks, preserving ties and input order', () => {
  expect(sortLibrary(games).map((g) => g.app_name)).toEqual([
    'e',
    'a',
    'c',
    'd',
    'z'
  ])
  expect(sortLibrary(games, true).map((g) => g.app_name)).toEqual([
    'z',
    'd',
    'a',
    'c',
    'e'
  ])
  expect(games.map((g) => g.app_name)).toEqual(['a', 'z', 'c', 'd', 'e'])
})

it('keeps installed and installing games first even for descending titles', () => {
  const installing = new Set(['e', 'd'])
  expect(sortLibrary(games, true, installing).map((g) => g.app_name)).toEqual([
    'z',
    'd',
    'e',
    'a',
    'c'
  ])
})
