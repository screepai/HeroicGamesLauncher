import type { GameInfo } from 'common/types'
import { groupGamesByCategory } from '../helpers/categorySections'

const first = { app_name: '1', runner: 'gog' } as GameInfo
const second = { app_name: '2', runner: 'steam' } as GameInfo
const other = { app_name: '1', runner: 'steam' } as GameInfo

it('preserves both orders, overlapping memberships and runner identity', () => {
  const library = [second, other, first]
  const sections = groupGamesByCategory(
    library,
    ['B', 'Hidden', 'A'],
    { A: ['1_gog', '1_gog'], B: ['1_gog', '2_steam'], Hidden: ['3_gog'] },
    'Other'
  )
  expect(sections).toEqual([
    { name: 'B', games: [second, first] },
    { name: 'A', games: [first] },
    { name: 'Other', games: [other] }
  ])
  expect(library).toEqual([second, other, first])
})

it('omits empty sections, including the uncategorized section', () => {
  expect(groupGamesByCategory([], [], {}, 'Other')).toEqual([])
  expect(
    groupGamesByCategory([first], ['A'], { A: ['1_gog'] }, 'Other')
  ).toEqual([{ name: 'A', games: [first] }])
  expect(groupGamesByCategory([other], [], {}, 'Other')).toEqual([
    { name: 'Other', games: [other] }
  ])
})
