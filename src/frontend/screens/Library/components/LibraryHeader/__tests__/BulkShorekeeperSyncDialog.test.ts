import type { GameInfo } from 'common/types'
import { isShorekeeperPushableGame } from '../BulkShorekeeperSyncDialog'

function makeGame(overrides: Partial<GameInfo>): GameInfo {
  return {
    runner: 'sideload',
    app_name: 'vn-1',
    title: 'Test VN',
    art_cover: '',
    art_square: '',
    is_installed: true,
    canRunOffline: true,
    folder_name: '/games/TestVN',
    install: {
      platform: 'Windows',
      install_path: '/games/TestVN',
      executable: '/games/TestVN/game.exe',
      is_dlc: false
    },
    ...overrides
  }
}

describe('isShorekeeperPushableGame', () => {
  it('accepts locally installed sideloaded games and cached Shorekeeper games', () => {
    expect(isShorekeeperPushableGame(makeGame({}))).toBe(true)
    expect(
      isShorekeeperPushableGame(
        makeGame({
          shorekeeper: {
            id: 'sk-1',
            relativePath: 'TestVN',
            isArchive: false,
            sizeBytes: 100,
            mode: 'cached',
            lastSyncedAt: '2026-01-01T00:00:00Z'
          }
        })
      )
    ).toBe(true)
  })

  it('skips non-sideload, uninstalled, remote, and nas-direct games', () => {
    expect(isShorekeeperPushableGame(makeGame({ runner: 'gog' }))).toBe(false)
    expect(isShorekeeperPushableGame(makeGame({ is_installed: false }))).toBe(
      false
    )
    expect(
      isShorekeeperPushableGame(
        makeGame({
          shorekeeper: {
            id: 'sk-1',
            relativePath: 'TestVN',
            isArchive: false,
            sizeBytes: 100,
            mode: 'nas-direct',
            lastSyncedAt: '2026-01-01T00:00:00Z'
          }
        })
      )
    ).toBe(false)
  })
})
