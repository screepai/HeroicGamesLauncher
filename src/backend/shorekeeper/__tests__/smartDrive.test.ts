import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import type { GameInfo } from 'common/types'

let mockRoot = ''
let mockDrive = ''

jest.mock('node:child_process', () => ({ spawn: jest.fn() }))
jest.mock('backend/logger', () => ({
  LogPrefix: { Backend: 'Backend' },
  logInfo: jest.fn(),
  logWarning: jest.fn()
}))
jest.mock('backend/constants/paths', () => ({
  get userDataPath() {
    return mockRoot
  }
}))
jest.mock('backend/shorekeeper/client', () => ({
  getShorekeeperConfig: () => ({
    smbMountPath: join(mockRoot, 'share'),
    smartDrivePath: mockDrive
  })
}))
jest.mock('backend/shorekeeper/localCopyGuard', () => ({
  isPathInsideOrEqual: (parent: string, target: string) =>
    target === parent || target.startsWith(`${parent}/`)
}))

import {
  closeSmartDriveGame,
  forgetSmartDriveSaves,
  prepareSmartDrive,
  settleSmartDrive,
  toSmartDrivePath
} from '../smartDrive'

// Uploads the fake drive reports as waiting; undefined means it is not running.
let queued: number | undefined
let stats: object | undefined
let cacheMode: number | string | undefined
// A folder the fake drive has not noticed yet.
let unlisted = ''
const calls: string[] = []

function makeGame(name = 'Happy Weekend', mode = 'nas-direct'): GameInfo {
  return {
    app_name: name,
    title: name,
    runner: 'sideload',
    install: { executable: join(mockRoot, 'share', name, 'game.exe') },
    shorekeeper: { id: name, mode }
  } as unknown as GameInfo
}

const pendingFile = () => join(mockRoot, 'smart-drive-pending.json')
const pending = () =>
  (JSON.parse(readFileSync(pendingFile(), 'utf-8')) as { games: string[] })
    .games

describe('smart NAS drive', () => {
  const realFetch = global.fetch

  beforeEach(async () => {
    mockRoot = await mkdtemp(join(tmpdir(), 'smart-drive-'))
    mockDrive = join(mockRoot, 'drive')
    queued = 0
    stats = undefined
    cacheMode = 2
    unlisted = ''
    calls.length = 0
    for (const name of ['Happy Weekend', 'Other']) {
      await mkdir(join(mockDrive, name), { recursive: true })
      await writeFile(join(mockDrive, name, 'game.exe'), 'game')
    }
    global.fetch = jest.fn((url: string, init: { body: string }) => {
      if (queued === undefined) return Promise.reject(new Error('offline'))
      const command = url.split('5572/')[1]
      calls.push(command)
      const { dir = '' } = JSON.parse(init.body) as { dir?: string }
      if (command === 'vfs/refresh' && !dir) unlisted = ''
      return Promise.resolve(
        Response.json(
          command === 'vfs/stats'
            ? {
                opt: { CacheMode: cacheMode },
                diskCache: stats ?? {
                  uploadsInProgress: 0,
                  uploadsQueued: queued
                }
              }
            : {
                result: {
                  [dir]: dir && dir === unlisted ? 'file does not exist' : 'OK'
                }
              }
        )
      )
    }) as unknown as typeof fetch
  })

  afterEach(async () => {
    global.fetch = realFetch
    await rm(mockRoot, { recursive: true, force: true })
  })

  it('launches a NAS game from the drive after refreshing its folder', async () => {
    const game = makeGame()
    await writeFile(join(mockRoot, 'smart-drive-login'), 'nas:secret\n')
    expect(await prepareSmartDrive(game)).toBe('smart')
    expect(calls).toEqual(['vfs/refresh', 'vfs/stats'])
    expect(global.fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: `Basic ${btoa('nas:secret')}`
        })
      })
    )
    expect(toSmartDrivePath(game.app_name, game.install.executable!)).toBe(
      join(mockDrive, 'Happy Weekend', 'game.exe')
    )
    expect(toSmartDrivePath(game.app_name, '/elsewhere/game.exe')).toBe(
      '/elsewhere/game.exe'
    )
  })

  it.each([
    [2, 0],
    ['writes', 0],
    [3, 1],
    ['full', 1],
    [undefined, 1]
  ])(
    'fetches files early only if the drive keeps them: %s',
    async (mode, times) => {
      jest.mocked(spawn).mockReturnValue({
        once: (event: string, done: () => void) => event === 'exit' && done()
      } as unknown as ReturnType<typeof spawn>)
      cacheMode = mode
      expect(await prepareSmartDrive(makeGame())).toBe('smart')
      expect(spawn).toHaveBeenCalledTimes(times)
    }
  )

  it('finds a game that was added to the NAS a moment ago', async () => {
    unlisted = 'Happy Weekend'
    expect(await prepareSmartDrive(makeGame())).toBe('smart')
    expect(calls.filter((call) => call === 'vfs/refresh')).toHaveLength(3)
  })

  it('leaves local copies and unconfigured devices alone', async () => {
    expect(await prepareSmartDrive(makeGame('Other', 'cached'))).toBe('share')
    mockDrive = ''
    expect(await prepareSmartDrive(makeGame())).toBe('share')
    expect(await settleSmartDrive('Happy Weekend', 0)).toBe(true)
    expect(calls).toEqual([])
  })

  it('falls back to the share when the drive is off and nothing is waiting', async () => {
    queued = undefined
    const game = makeGame()
    expect(await prepareSmartDrive(game)).toBe('share')
    expect(toSmartDrivePath(game.app_name, game.install.executable!)).toBe(
      game.install.executable
    )
    expect(await settleSmartDrive(game.app_name, 0)).toBe(true)
  })

  it('refuses the share while newer saves are stuck in the drive', async () => {
    const game = makeGame()
    await prepareSmartDrive(game)
    closeSmartDriveGame(game.app_name)
    queued = undefined
    expect(await settleSmartDrive(game.app_name, 0)).toBe(false)
    // Other games keep syncing.
    expect(await settleSmartDrive('Other', 0)).toBe(true)
    expect(await prepareSmartDrive(game)).toBe('blocked')
    expect(await prepareSmartDrive(makeGame('Other'))).toBe('share')
    mockDrive = ''
    expect(await prepareSmartDrive(game)).toBe('blocked')
  })

  it('reports saves as settled only once every upload has finished', async () => {
    const game = makeGame()
    await prepareSmartDrive(game)
    closeSmartDriveGame(game.app_name)
    queued = 2
    expect(await settleSmartDrive(game.app_name, 0)).toBe(false)
    expect(pending()).toEqual([game.app_name])
    const settled = settleSmartDrive(game.app_name, 5000)
    queued = 0
    expect(await settled).toBe(true)
    expect(pending()).toEqual([])
  })

  it('keeps a running game marked, whatever settles meanwhile', async () => {
    await prepareSmartDrive(makeGame())
    await prepareSmartDrive(makeGame('Other'))
    closeSmartDriveGame('Other')
    expect(await settleSmartDrive('Other', 0)).toBe(true)
    // A manual sync mid-session confirms the saves so far, not later ones.
    expect(await settleSmartDrive('Happy Weekend', 0)).toBe(true)
    expect(pending()).toEqual(['Happy Weekend'])
  })

  it('does not take missing upload counts for finished uploads', async () => {
    const game = makeGame()
    await prepareSmartDrive(game)
    closeSmartDriveGame(game.app_name)
    for (stats of [{}, { uploadsInProgress: 0 }, { uploadsQueued: 0 }])
      expect(await settleSmartDrive(game.app_name, 0)).toBe(false)
    expect(pending()).toEqual([game.app_name])
  })

  it.each([
    '',
    '["Happy We',
    '[]',
    '{"all":false}',
    '{"all":false,"games":[1]}'
  ])(
    'holds every game back when its record is damaged: %s',
    async (content) => {
      await writeFile(pendingFile(), content)
      queued = undefined
      expect(await settleSmartDrive('Happy Weekend', 0)).toBe(false)
      expect(await prepareSmartDrive(makeGame())).toBe('blocked')

      // Each game is cleared by the drive itself, and stays cleared.
      queued = 0
      expect(await settleSmartDrive('Happy Weekend', 0)).toBe(true)
      queued = undefined
      expect(await settleSmartDrive('Happy Weekend', 0)).toBe(true)
      expect(await prepareSmartDrive(makeGame())).toBe('share')
      expect(await settleSmartDrive('Other', 0)).toBe(false)

      // Playing again puts it back under watch.
      queued = 0
      expect(await prepareSmartDrive(makeGame())).toBe('smart')
      closeSmartDriveGame('Happy Weekend')
      queued = undefined
      expect(await prepareSmartDrive(makeGame())).toBe('blocked')
    }
  )

  it('asks before older saves are used after leaving the drive', async () => {
    await prepareSmartDrive(makeGame())
    closeSmartDriveGame('Happy Weekend')
    const local = makeGame('Happy Weekend', 'cached')
    queued = 1
    expect(await prepareSmartDrive(local)).toBe('blocked')
    mockDrive = ''
    expect(await prepareSmartDrive(makeGame())).toBe('blocked')
    queued = 0
    expect(await prepareSmartDrive(local)).toBe('share')
    expect(pending()).toEqual([])
  })

  it('lets the user give up on a lost drive, one game at a time', async () => {
    await writeFile(pendingFile(), 'damaged')
    queued = undefined
    const store = { ...makeGame('Epic'), shorekeeper: undefined }
    expect(await prepareSmartDrive(store)).toBe('share')
    const local = makeGame('Other', 'cached')
    expect(await prepareSmartDrive(local)).toBe('blocked')
    forgetSmartDriveSaves('Other')
    expect(await prepareSmartDrive(local)).toBe('share')
    expect(await settleSmartDrive('Other', 0)).toBe(true)
    expect(await prepareSmartDrive(makeGame())).toBe('blocked')
  })

  it('honours that choice even when it cannot be recorded', async () => {
    const game = makeGame()
    await prepareSmartDrive(game)
    await mkdir(`${pendingFile()}.tmp`)
    queued = undefined
    expect(await prepareSmartDrive(game)).toBe('blocked')
    forgetSmartDriveSaves(game.app_name)
    expect(await prepareSmartDrive(game)).toBe('share')
    // Back on the drive, its new saves are watched again.
    queued = 0
    expect(await prepareSmartDrive(game)).toBe('smart')
    closeSmartDriveGame(game.app_name)
    queued = undefined
    expect(await prepareSmartDrive(game)).toBe('blocked')
  })

  it('stays off the drive when it cannot record the game', async () => {
    await mkdir(`${pendingFile()}.tmp`)
    const game = makeGame()
    expect(await prepareSmartDrive(game)).toBe('share')
    expect(existsSync(pendingFile())).toBe(false)
    expect(toSmartDrivePath(game.app_name, game.install.executable!)).toBe(
      game.install.executable
    )
  })
})
