import type { GameInfo, InstalledInfo } from 'common/types'
import { attachInstalledGames } from '../installedGames'

it.each(['first', 'last'] as const)(
  'uses the %s matching install and preserves unmatched entries',
  (tie) => {
    const entries = ['first', 'last'].map(
      (install_path) => ({ appName: 'a', install_path }) as InstalledInfo
    )
    const untouched = {
      app_name: 'b',
      is_installed: true,
      install: { install_path: 'existing' }
    } as GameInfo
    const games = [
      { app_name: 'a' },
      untouched,
      { app_name: 'a' }
    ] as GameInfo[]
    attachInstalledGames(games, [...entries, {} as InstalledInfo], tie)
    expect(games.map((game) => game.install.install_path)).toEqual([
      tie,
      'existing',
      tie
    ])
    expect(games.every((game) => game.is_installed)).toBe(true)
  }
)
