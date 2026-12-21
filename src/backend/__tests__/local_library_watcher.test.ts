import { appendFileSync, promises as fs } from 'fs'
import { join } from 'path'

const mockAppSettings = {
  detectLocalLibraryArchives: true,
  enableLocalLibraryWatcher: true,
  localLibrarySyncExclusions: [] as string[],
  localLibrarySyncPath: ''
}

jest.mock('../backend_events', () => ({
  backendEvents: { on: jest.fn() }
}))
jest.mock('../config', () => ({
  GlobalConfig: {
    get: () => ({
      getSettings: () => mockAppSettings
    })
  }
}))
jest.mock('../ipc', () => ({
  addHandler: jest.fn(),
  sendFrontendMessage: jest.fn()
}))
jest.mock('../logger', () => ({
  logWarning: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))
jest.mock('../utils', () => ({
  spawnAsync: jest.fn()
}))

import {
  getAddedEntryNames,
  getArchiveExtension,
  getDirectoryStabilitySignature,
  getEntryTitle,
  getLibraryEntryNames,
  initLocalLibraryWatcher,
  isIgnoredLibraryEntryName,
  LocalLibraryWatcher,
  matchesExclusionRule,
  drainLocalLibraryWatcherQueue
} from '../local_library_watcher'
import type {
  LocalLibraryWatcherQueuedEntry,
  LocalLibraryWatcherState
} from '../local_library_watcher_state'
import { backendEvents } from '../backend_events'
import { addHandler, sendFrontendMessage } from '../ipc'
import { logWarning } from '../logger'

type SettingChangedHandler = (payload: {
  key: string
  oldValue: unknown
  newValue: unknown
}) => void

type SettingChangedOn = (
  eventName: 'settingChanged',
  listener: SettingChangedHandler
) => typeof backendEvents

const testWatcherOptions = {
  entryStableChecks: 2,
  entryStabilityIntervalMs: 25,
  watchDebounceMs: 25
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

async function waitFor(
  assertion: () => void,
  timeoutMs = 1000,
  intervalMs = 10
): Promise<void> {
  const startTime = Date.now()

  while (Date.now() - startTime < timeoutMs) {
    try {
      assertion()
      return
    } catch {
      await delay(intervalMs)
    }
  }

  assertion()
}

function createWatcherState(
  initialSnapshots: Record<string, string[]> = {}
): LocalLibraryWatcherState {
  const snapshots = new Map(
    Object.entries(initialSnapshots).map(([rootPath, entries]) => [
      rootPath,
      new Set(entries)
    ])
  )
  const queues = new Map<string, LocalLibraryWatcherQueuedEntry[]>()

  return {
    load(rootPath) {
      const entries = snapshots.get(rootPath)
      return Promise.resolve(entries ? new Set(entries) : undefined)
    },
    loadQueue(rootPath) {
      return Promise.resolve(queues.get(rootPath) ?? [])
    },
    save(rootPath, entries) {
      snapshots.set(rootPath, new Set(entries))
      return Promise.resolve()
    },
    saveQueue(rootPath, entries) {
      queues.set(
        rootPath,
        entries.map((entry) => ({ ...entry }))
      )
      return Promise.resolve()
    }
  }
}

describe('local library watcher', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    ;(logWarning as jest.Mock).mockClear()
  })

  it('finds only newly added entry names', () => {
    expect(
      getAddedEntryNames(
        new Set(['Existing Game']),
        new Set(['Existing Game', 'New Game'])
      )
    ).toEqual(['New Game'])
  })

  it.each([
    ['Game.zip', '.zip', 'Game'],
    ['Game.RAR', '.rar', 'Game'],
    ['Game.7z', '.7z', 'Game'],
    ['Game.part1.rar', '.rar', 'Game'],
    ['Game-part02.zip', '.zip', 'Game'],
    ['Game.7z.001', '.7z.001', 'Game'],
    ['Game.tar.gz', '.tar.gz', 'Game'],
    ['Game.tar.xz', '.tar.xz', 'Game'],
    ['Game.tzst', '.tzst', 'Game']
  ])(
    'recognizes %s as an archive and derives its title',
    (fileName, extension, title) => {
      expect(getArchiveExtension(fileName)).toBe(extension)
      expect(getEntryTitle(fileName)).toBe(title)
    }
  )

  it('does not treat ordinary files as archives', () => {
    expect(getArchiveExtension('Game.exe')).toBeUndefined()
    expect(getEntryTitle('Game.exe')).toBe('Game.exe')
  })

  it('watches only the first volume of a multipart archive', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-multipart-watcher-')
    )

    try {
      await fs.writeFile(join(rootPath, 'Game.part1.rar'), '')
      await fs.writeFile(join(rootPath, 'Game.part2.rar'), '')
      await fs.writeFile(join(rootPath, 'Other Game.7z.001'), '')
      await fs.writeFile(join(rootPath, 'Other Game.7z.002'), '')

      const entries = await fs.readdir(rootPath, { withFileTypes: true })
      expect(getLibraryEntryNames(entries)).toEqual(
        new Set(['Game.part1.rar', 'Other Game.7z.001'])
      )
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('ignores archives when archive detection is disabled', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-multipart-watcher-')
    )

    try {
      await fs.mkdir(join(rootPath, 'Folder Game'))
      await fs.writeFile(join(rootPath, 'Archive Game.zip'), '')

      const entries = await fs.readdir(rootPath, { withFileTypes: true })
      expect(getLibraryEntryNames(entries, false)).toEqual(
        new Set(['Folder Game'])
      )
    } finally {
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('matches exact and wildcard exclusion rules without treating names as regex', () => {
    expect(matchesExclusionRule('Downloads', ['downloads'])).toBe(true)
    expect(matchesExclusionRule('_temp-123', ['_temp-*'])).toBe(true)
    expect(matchesExclusionRule('Game 01', ['Game ??'])).toBe(true)
    expect(matchesExclusionRule('Game [Demo]', ['Game [Demo]'])).toBe(true)
    expect(matchesExclusionRule('Released Game', ['_temp-*'])).toBe(false)
  })

  it('filters excluded names from newly added directories', () => {
    expect(
      getAddedEntryNames(
        new Set(['Existing Game']),
        new Set(['Existing Game', '_temp-download', 'New Game']),
        ['_temp-*']
      )
    ).toEqual(['New Game'])
  })

  it('ignores existing folders and reports a newly added child folder', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    const existingFolderPath = join(rootPath, 'Existing Game')
    const newFolderPath = join(rootPath, 'New Game')
    await fs.mkdir(existingFolderPath)

    let resolveAddedFolder: (folder: {
      folderPath: string
      title: string
    }) => void
    const addedFolder = new Promise<{ folderPath: string; title: string }>(
      (resolve) => {
        resolveAddedFolder = resolve
      }
    )
    const watcher = new LocalLibraryWatcher(
      (folder) => resolveAddedFolder(folder),
      createWatcherState(),
      testWatcherOptions
    )

    try {
      await watcher.setPath(rootPath)
      await fs.mkdir(newFolderPath)

      await expect(addedFolder).resolves.toEqual({
        folderPath: newFolderPath,
        isArchive: false,
        title: 'New Game'
      })
    } finally {
      watcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('reports a renamed folder even when the watch event is delayed', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    const originalFolderPath = join(rootPath, 'Original Game')
    const renamedFolderPath = join(rootPath, 'Renamed Game')
    await fs.mkdir(originalFolderPath)

    const onFolderAdded = jest.fn()
    const watcher = new LocalLibraryWatcher(
      onFolderAdded,
      createWatcherState(),
      {
        ...testWatcherOptions,
        watchDebounceMs: 60_000,
        watchPollIntervalMs: 25
      }
    )

    try {
      await watcher.setPath(rootPath)
      await fs.rename(originalFolderPath, renamedFolderPath)

      await waitFor(() =>
        expect(onFolderAdded).toHaveBeenCalledWith({
          folderPath: renamedFolderPath,
          isArchive: false,
          title: 'Renamed Game'
        })
      )
    } finally {
      watcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('ignores previously seen archives and reports a newly added archive', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    await fs.writeFile(join(rootPath, 'Existing Game.zip'), '')
    const newArchivePath = join(rootPath, 'New Game.tar.gz')

    let resolveAddedFolder: (folder: {
      folderPath: string
      title: string
    }) => void
    const addedFolder = new Promise<{ folderPath: string; title: string }>(
      (resolve) => {
        resolveAddedFolder = resolve
      }
    )
    const watcher = new LocalLibraryWatcher(
      (folder) => resolveAddedFolder(folder),
      createWatcherState({ [rootPath]: ['Existing Game.zip'] }),
      testWatcherOptions
    )

    try {
      await watcher.setPath(rootPath)
      await fs.writeFile(newArchivePath, 'data')

      await expect(addedFolder).resolves.toEqual({
        folderPath: newArchivePath,
        isArchive: true,
        title: 'New Game'
      })
    } finally {
      watcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it.each(['first scan', 'restart', 'live'])(
    'queues a whole archive group before the first drain on %s',
    async (mode) => {
      const rootPath = await fs.mkdtemp(
        join(process.cwd(), '.tmp-heroic-group-')
      )
      const state = createWatcherState()
      const drains: Promise<LocalLibraryWatcherQueuedEntry[]>[] = []
      const watcher = new LocalLibraryWatcher(
        () => {
          drains.push(watcher.drainQueuedEntries())
        },
        state,
        { ...testWatcherOptions, maxConcurrentStabilityChecks: 1 }
      )
      watcher.setExclusionRules(['Ignored*'])
      try {
        await fs.mkdir(join(rootPath, 'Installed'))
        if (mode !== 'first scan') await watcher.setPath(rootPath)
        if (mode === 'restart') watcher.stop()
        for (const name of [
          'First.zip',
          'Second.7z.001',
          'Second.7z.002',
          'Third.rar',
          'Ignored.zip'
        ]) {
          await fs.writeFile(join(rootPath, name), 'data')
        }
        if (mode !== 'live') await watcher.setPath(rootPath)

        await waitFor(() => expect(drains.length).toBeGreaterThan(0))
        expect((await drains[0]).map((entry) => entry.title).sort()).toEqual([
          'First',
          'Second',
          'Third'
        ])
        await watcher.acknowledgeArchives(
          (await drains[0]).map((entry) => entry.folderPath)
        )
        await watcher.setPath(rootPath)
        await delay(180)
        expect((await Promise.all(drains)).flat()).toHaveLength(3)
      } finally {
        watcher.stop()
        await fs.rm(rootPath, { recursive: true, force: true })
      }
    }
  )

  it('rechecks undrained archives together with offline additions and lets active downloads finish later', async () => {
    const rootPath = await fs.mkdtemp(join(process.cwd(), '.tmp-heroic-group-'))
    const state = createWatcherState({ [rootPath]: ['Queued.zip'] })
    const added = jest.fn()
    const watcher = new LocalLibraryWatcher(added, state, testWatcherOptions)
    const downloading = join(rootPath, 'Downloading.zip')
    let writer: NodeJS.Timeout | undefined
    try {
      await state.saveQueue(rootPath, [
        {
          folderPath: join(rootPath, 'Queued.zip'),
          title: 'Queued',
          isArchive: true
        }
      ])
      await fs.writeFile(join(rootPath, 'Queued.zip'), 'data')
      await fs.writeFile(join(rootPath, 'Offline.zip'), 'data')
      await fs.writeFile(downloading, 'partial')
      writer = setInterval(() => appendFileSync(downloading, 'x'), 5)
      await watcher.setPath(rootPath)
      await waitFor(() => expect(added).toHaveBeenCalled())
      expect(
        (await watcher.drainQueuedEntries()).map((entry) => entry.title).sort()
      ).toEqual(['Offline', 'Queued'])
      clearInterval(writer)
      added.mockClear()
      await waitFor(() => expect(added).toHaveBeenCalled())
      expect(await watcher.drainQueuedEntries()).toEqual([
        expect.objectContaining({ folderPath: downloading })
      ])
    } finally {
      clearInterval(writer)
      watcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('waits for a newly added archive to stop changing before reporting it', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    const newArchivePath = join(rootPath, 'Downloading Game.zip')
    const onFolderAdded = jest.fn()
    const watcher = new LocalLibraryWatcher(
      onFolderAdded,
      createWatcherState(),
      testWatcherOptions
    )

    try {
      await watcher.setPath(rootPath)
      await fs.writeFile(newArchivePath, 'partial')
      await delay(60)
      await fs.appendFile(newArchivePath, ' content')

      expect(onFolderAdded).not.toHaveBeenCalled()
      await waitFor(() =>
        expect(onFolderAdded).toHaveBeenCalledWith({
          folderPath: newArchivePath,
          isArchive: true,
          title: 'Downloading Game'
        })
      )
    } finally {
      watcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('waits for a newly added folder tree to stop changing before reporting it', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    const newFolderPath = join(rootPath, 'Moving Game')
    const nestedFilePath = join(newFolderPath, 'data.bin')
    const onFolderAdded = jest.fn()
    const watcher = new LocalLibraryWatcher(
      onFolderAdded,
      createWatcherState(),
      testWatcherOptions
    )

    try {
      await watcher.setPath(rootPath)
      await fs.mkdir(newFolderPath)
      await fs.writeFile(nestedFilePath, 'partial')
      await delay(60)
      await fs.appendFile(nestedFilePath, ' content')

      expect(onFolderAdded).not.toHaveBeenCalled()
      await waitFor(() =>
        expect(onFolderAdded).toHaveBeenCalledWith({
          folderPath: newFolderPath,
          isArchive: false,
          title: 'Moving Game'
        })
      )
    } finally {
      watcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('reports folders and archives added while the watcher was stopped', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    const state = createWatcherState()
    const initialWatcher = new LocalLibraryWatcher(
      jest.fn(),
      state,
      testWatcherOptions
    )

    try {
      await fs.mkdir(join(rootPath, 'Existing Game'))
      await initialWatcher.setPath(rootPath)
      initialWatcher.stop()

      const newFolderPath = join(rootPath, 'Offline Folder')
      const newArchivePath = join(rootPath, 'Offline Archive.7z.001')
      await fs.mkdir(newFolderPath)
      await fs.writeFile(newArchivePath, 'data')
      await fs.writeFile(join(rootPath, 'Offline Archive.7z.002'), 'data')

      const addedFolders: Array<{
        folderPath: string
        isArchive: boolean
        title: string
      }> = []
      const restartedWatcher = new LocalLibraryWatcher(
        (folder) => addedFolders.push(folder),
        state,
        testWatcherOptions
      )
      await restartedWatcher.setPath(rootPath)

      await waitFor(() =>
        expect(
          addedFolders.sort((left, right) =>
            left.folderPath.localeCompare(right.folderPath)
          )
        ).toEqual(
          [
            {
              folderPath: newFolderPath,
              isArchive: false,
              title: 'Offline Folder'
            },
            {
              folderPath: newArchivePath,
              isArchive: true,
              title: 'Offline Archive'
            }
          ].sort((left, right) =>
            left.folderPath.localeCompare(right.folderPath)
          )
        )
      )

      restartedWatcher.stop()
    } finally {
      initialWatcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('keeps startup discoveries queued until the frontend drains them', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    const state = createWatcherState()
    const initialWatcher = new LocalLibraryWatcher(
      jest.fn(),
      state,
      testWatcherOptions
    )

    try {
      await fs.mkdir(join(rootPath, 'Existing Game'))
      await initialWatcher.setPath(rootPath)
      initialWatcher.stop()

      const newFolderPath = join(rootPath, 'Offline Folder')
      const newArchivePath = join(rootPath, 'Offline Archive.zip')
      await fs.mkdir(newFolderPath)
      await fs.writeFile(newArchivePath, 'data')

      const onFolderAdded = jest.fn()
      const restartedWatcher = new LocalLibraryWatcher(
        onFolderAdded,
        state,
        testWatcherOptions
      )
      await restartedWatcher.setPath(rootPath)

      await waitFor(() => expect(onFolderAdded).toHaveBeenCalledTimes(2))
      expect(
        (await restartedWatcher.drainQueuedEntries()).sort((left, right) =>
          left.folderPath.localeCompare(right.folderPath)
        )
      ).toEqual(
        [
          {
            folderPath: newFolderPath,
            isArchive: false,
            title: 'Offline Folder'
          },
          {
            folderPath: newArchivePath,
            isArchive: true,
            title: 'Offline Archive'
          }
        ].sort((left, right) => left.folderPath.localeCompare(right.folderPath))
      )
      await expect(restartedWatcher.drainQueuedEntries()).resolves.toEqual([])

      restartedWatcher.stop()
    } finally {
      initialWatcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('keeps queued startup discoveries across watcher rebuilds until drained', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    const state = createWatcherState()
    const initialWatcher = new LocalLibraryWatcher(
      jest.fn(),
      state,
      testWatcherOptions
    )

    try {
      await fs.mkdir(join(rootPath, 'Existing Game'))
      await initialWatcher.setPath(rootPath)
      initialWatcher.stop()

      const newFolderPath = join(rootPath, 'Rebuild Folder')
      await fs.mkdir(newFolderPath)

      const firstOnFolderAdded = jest.fn()
      const firstWatcher = new LocalLibraryWatcher(
        firstOnFolderAdded,
        state,
        testWatcherOptions
      )
      await firstWatcher.setPath(rootPath)
      await waitFor(() => expect(firstOnFolderAdded).toHaveBeenCalledTimes(1))
      firstWatcher.stop()

      const secondWatcher = new LocalLibraryWatcher(
        jest.fn(),
        state,
        testWatcherOptions
      )
      await secondWatcher.setPath(rootPath)

      await expect(secondWatcher.drainQueuedEntries()).resolves.toEqual([
        {
          folderPath: newFolderPath,
          isArchive: false,
          title: 'Rebuild Folder'
        }
      ])
      await expect(secondWatcher.drainQueuedEntries()).resolves.toEqual([])

      secondWatcher.stop()
    } finally {
      initialWatcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('does not report newly added folders matching an exclusion rule', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    const onFolderAdded = jest.fn()
    const watcher = new LocalLibraryWatcher(
      onFolderAdded,
      createWatcherState(),
      testWatcherOptions
    )
    watcher.setExclusionRules(['_temp-*'])

    try {
      await watcher.setPath(rootPath)
      await fs.mkdir(join(rootPath, '_temp-download'))
      await delay(100)

      expect(onFolderAdded).not.toHaveBeenCalled()
    } finally {
      watcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('keeps future extraction destinations suppressed across staging reconciles', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    const stagingPath = join(rootPath, '.heroic-extract-staging')
    const destinationPath = join(rootPath, 'Extracted Game')
    const onFolderAdded = jest.fn()
    const watcher = new LocalLibraryWatcher(
      onFolderAdded,
      createWatcherState(),
      testWatcherOptions
    )

    try {
      await watcher.setPath(rootPath)
      watcher.suppressPath(stagingPath)
      watcher.suppressPath(destinationPath)

      await fs.mkdir(stagingPath)
      await delay(100)
      await fs.rm(stagingPath, { recursive: true })
      await fs.mkdir(destinationPath)
      await delay(100)

      expect(onFolderAdded).not.toHaveBeenCalled()
    } finally {
      watcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('compares entry names case-insensitively when asked to', () => {
    const previousEntries = new Set(['Game'])
    const currentEntries = new Set(['game', 'New Game'])

    expect(getAddedEntryNames(previousEntries, currentEntries)).toEqual([
      'game',
      'New Game'
    ])
    expect(
      getAddedEntryNames(previousEntries, currentEntries, [], true)
    ).toEqual(['New Game'])
  })

  it.each([true, false])(
    'handles a differently cased extraction destination (case-insensitive: %p)',
    async (caseInsensitiveNames) => {
      const rootPath = await fs.mkdtemp(
        join(process.cwd(), '.tmp-heroic-local-library-')
      )
      const onFolderAdded = jest.fn()
      const watcher = new LocalLibraryWatcher(
        onFolderAdded,
        createWatcherState(),
        { ...testWatcherOptions, caseInsensitiveNames }
      )

      try {
        await watcher.setPath(rootPath)
        watcher.suppressPath(join(rootPath, 'extracted game'))
        await fs.mkdir(join(rootPath, 'Extracted Game'))

        if (caseInsensitiveNames) {
          // Windows: the folder created as "Extracted Game" is the suppressed one
          await delay(250)
          expect(onFolderAdded).not.toHaveBeenCalled()
        } else {
          await waitFor(() => expect(onFolderAdded).toHaveBeenCalledTimes(1))
        }
      } finally {
        watcher.stop()
        await fs.rm(rootPath, { recursive: true, force: true })
      }
    }
  )

  it('suppresses a path whose parent differs only by case on Windows', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    const onFolderAdded = jest.fn()
    const watcher = new LocalLibraryWatcher(
      onFolderAdded,
      createWatcherState(),
      { ...testWatcherOptions, caseInsensitiveNames: true }
    )

    try {
      await watcher.setPath(rootPath)
      watcher.suppressPath(join(rootPath.toUpperCase(), 'Extracted Game'))
      await fs.mkdir(join(rootPath, 'Extracted Game'))
      await delay(250)

      expect(onFolderAdded).not.toHaveBeenCalled()
    } finally {
      watcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('gives up on an entry that never stops changing', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    const entryPath = join(rootPath, 'Endless Download')
    const onFolderAdded = jest.fn()
    const state = createWatcherState()
    const watcher = new LocalLibraryWatcher(onFolderAdded, state, {
      ...testWatcherOptions,
      entryStabilityMaxAttempts: 4
    })
    let restartedWatcher: InstanceType<typeof LocalLibraryWatcher> | undefined
    let writer: NodeJS.Timeout | undefined

    try {
      await watcher.setPath(rootPath)
      await fs.mkdir(entryPath)
      writer = setInterval(() => {
        try {
          appendFileSync(join(entryPath, 'data.bin'), 'more data')
        } catch {
          // The folder is removed at the end of the test
        }
      }, 5)

      await waitFor(
        () =>
          expect(logWarning).toHaveBeenCalledWith(
            [expect.stringContaining('Giving up on local library entry')],
            'Backend'
          ),
        2000
      )

      // Once it settles after giving up, nothing is reported or retried
      clearInterval(writer)
      writer = undefined
      await delay(250)
      expect(onFolderAdded).not.toHaveBeenCalled()

      // It was not saved as already seen, so a restart offers it again
      watcher.stop()
      const onRestartedFolderAdded = jest.fn()
      restartedWatcher = new LocalLibraryWatcher(
        onRestartedFolderAdded,
        state,
        testWatcherOptions
      )
      await restartedWatcher.setPath(rootPath)
      await waitFor(() =>
        expect(onRestartedFolderAdded).toHaveBeenCalledWith(
          expect.objectContaining({ folderPath: entryPath })
        )
      )
    } finally {
      if (writer) clearInterval(writer)
      watcher.stop()
      restartedWatcher?.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it.each(['EACCES', 'EPERM'])(
    'treats %s while checking an entry as terminal',
    async (code) => {
      const rootPath = await fs.mkdtemp(
        join(process.cwd(), '.tmp-heroic-local-library-')
      )
      const entryPath = join(rootPath, 'Locked Game')
      const onFolderAdded = jest.fn()
      const watcher = new LocalLibraryWatcher(
        onFolderAdded,
        createWatcherState(),
        testWatcherOptions
      )
      const originalStat = fs.stat.bind(fs)
      let lockedChecks = 0
      jest.spyOn(fs, 'stat').mockImplementation((async (path: string) => {
        if (path === entryPath) {
          lockedChecks++
          throw Object.assign(new Error(code), { code })
        }
        return originalStat(path)
      }) as unknown as typeof fs.stat)

      try {
        await watcher.setPath(rootPath)
        await fs.mkdir(entryPath)

        await waitFor(() => expect(lockedChecks).toBe(1))
        await delay(250)

        expect(lockedChecks).toBe(1)
        expect(onFolderAdded).not.toHaveBeenCalled()
        expect(logWarning).toHaveBeenCalledWith(
          [expect.stringContaining('No permission'), expect.anything()],
          'Backend'
        )
      } finally {
        watcher.stop()
        await fs.rm(rootPath, { recursive: true, force: true })
      }
    }
  )

  it('retries transient errors while checking an entry', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    const entryPath = join(rootPath, 'Busy Game')
    const onFolderAdded = jest.fn()
    const watcher = new LocalLibraryWatcher(
      onFolderAdded,
      createWatcherState(),
      testWatcherOptions
    )
    const originalStat = fs.stat.bind(fs)
    let busyChecks = 0
    jest.spyOn(fs, 'stat').mockImplementation((async (path: string) => {
      if (path === entryPath && busyChecks < 2) {
        busyChecks++
        throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
      }
      return originalStat(path)
    }) as unknown as typeof fs.stat)

    try {
      await watcher.setPath(rootPath)
      await fs.mkdir(entryPath)

      await waitFor(() => expect(onFolderAdded).toHaveBeenCalledTimes(1))
      expect(busyChecks).toBe(2)
    } finally {
      watcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('stops watching when the global watcher setting is disabled', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-local-library-')
    )
    mockAppSettings.enableLocalLibraryWatcher = true
    mockAppSettings.localLibrarySyncPath = rootPath

    try {
      initLocalLibraryWatcher()
      await delay(100)

      expect(addHandler).toHaveBeenCalledWith(
        'drainLocalLibraryWatcherQueue',
        drainLocalLibraryWatcherQueue
      )

      await fs.mkdir(join(rootPath, 'Detected Game'))
      await waitFor(
        () => expect(sendFrontendMessage).toHaveBeenCalledTimes(1),
        4000
      )

      const settingChangedHandler = (
        backendEvents.on as unknown as jest.MockedFunction<SettingChangedOn>
      ).mock.calls.find(([eventName]) => eventName === 'settingChanged')?.[1]
      expect(settingChangedHandler).toBeDefined()

      mockAppSettings.enableLocalLibraryWatcher = false
      settingChangedHandler?.({
        key: 'enableLocalLibraryWatcher',
        oldValue: true,
        newValue: false
      })

      await fs.mkdir(join(rootPath, 'Ignored While Paused'))
      await delay(700)
      expect(sendFrontendMessage).toHaveBeenCalledTimes(1)
    } finally {
      mockAppSettings.enableLocalLibraryWatcher = false
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('ignores dot-prefixed and OS/NAS system entries case-insensitively', async () => {
    const ignoredNames = [
      '.stfolder',
      '.stversions',
      '.Trash-1000',
      '.heroic-extract-abc',
      '$RECYCLE.BIN',
      '$recycle.bin',
      'System Volume Information',
      'system volume information',
      '@eaDir',
      '@EADIR',
      '#recycle',
      '#RECYCLE'
    ]
    for (const name of ignoredNames) {
      expect(isIgnoredLibraryEntryName(name)).toBe(true)
    }
    expect(isIgnoredLibraryEntryName('Real Game')).toBe(false)
    expect(isIgnoredLibraryEntryName('Game.zip')).toBe(false)

    expect(
      getAddedEntryNames(
        new Set(['Existing']),
        new Set(['Existing', ...ignoredNames, 'Real Game'])
      )
    ).toEqual(['Real Game'])

    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-ignored-entries-')
    )
    const onFolderAdded = jest.fn()
    const watcher = new LocalLibraryWatcher(
      onFolderAdded,
      createWatcherState(),
      testWatcherOptions
    )

    try {
      await watcher.setPath(rootPath)
      for (const name of [
        '.stfolder',
        '.stversions',
        '.Trash-1000',
        '.heroic-extract-temp',
        '$RECYCLE.BIN',
        'System Volume Information',
        '@eaDir',
        '#recycle'
      ]) {
        await fs.mkdir(join(rootPath, name))
      }
      await fs.mkdir(join(rootPath, 'Valid Game'))

      await waitFor(() =>
        expect(onFolderAdded).toHaveBeenCalledWith({
          folderPath: join(rootPath, 'Valid Game'),
          isArchive: false,
          title: 'Valid Game'
        })
      )
      await delay(150)
      expect(onFolderAdded).toHaveBeenCalledTimes(1)

      const rawEntries = await fs.readdir(rootPath, { withFileTypes: true })
      expect(getLibraryEntryNames(rawEntries)).toEqual(new Set(['Valid Game']))
    } finally {
      watcher.stop()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })

  it('caps directory stability walks for large folders while preserving small-folder accuracy', async () => {
    const rootPath = await fs.mkdtemp(
      join(process.cwd(), '.tmp-heroic-capped-signature-')
    )

    try {
      for (let index = 0; index < 25; index++) {
        await fs.writeFile(
          join(rootPath, `file-${String(index).padStart(2, '0')}.bin`),
          `data-${index}`
        )
      }

      // Small folder (below cap): visits every entry, no truncation marker, detects last-file changes
      const smallSigBefore = await getDirectoryStabilitySignature(rootPath, 100)
      expect(smallSigBefore).not.toContain('__truncated__')
      await fs.appendFile(join(rootPath, 'file-24.bin'), '-more')
      const smallSigAfter = await getDirectoryStabilitySignature(rootPath, 100)
      expect(smallSigAfter).not.toBe(smallSigBefore)

      // Large folder (exceeds cap): stops lstat after maxEntries and appends truncation summary
      const lstatSpy = jest.spyOn(fs, 'lstat')
      const cappedSigBefore = await getDirectoryStabilitySignature(rootPath, 10)
      expect(lstatSpy.mock.calls.length).toBeLessThanOrEqual(10)
      expect(cappedSigBefore).toContain('__truncated__')

      // Adding another top-level file changes root mtime / top-level count even past the cap
      await fs.writeFile(join(rootPath, 'file-99.bin'), 'new-top-level')
      const cappedSigAfter = await getDirectoryStabilitySignature(rootPath, 10)
      expect(cappedSigAfter).not.toBe(cappedSigBefore)
    } finally {
      jest.restoreAllMocks()
      await fs.rm(rootPath, { recursive: true, force: true })
    }
  })
})

it('waits for a missing middle volume and a nonempty download before offering either archive', async () => {
  const dir = await fs.mkdtemp(join(process.cwd(), '.tmp-heroic-gap-'))
  const added = jest.fn()
  const watcher = new LocalLibraryWatcher(
    added,
    createWatcherState(),
    testWatcherOptions
  )
  try {
    await fs.writeFile(join(dir, 'Game.7z.001'), 'first')
    await fs.writeFile(join(dir, 'Game.7z.003'), 'third')
    await fs.writeFile(join(dir, 'Other.rar'), '')
    await watcher.setPath(dir)
    await delay(230)
    expect(added).not.toHaveBeenCalled()
    await fs.writeFile(join(dir, 'Game.7z.002'), 'second')
    await fs.writeFile(join(dir, 'Other.rar'), 'complete')
    await waitFor(() => expect(added).toHaveBeenCalledTimes(2))
  } finally {
    watcher.stop()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

it('replays an unanswered archive after restart and only forgets it on acknowledgement', async () => {
  const dir = await fs.mkdtemp(join(process.cwd(), '.tmp-heroic-review-'))
  const state = createWatcherState()
  const added = jest.fn()
  const watcher = new LocalLibraryWatcher(added, state, testWatcherOptions)
  try {
    const file = join(dir, 'Pending.zip')
    await fs.writeFile(file, 'data')
    await watcher.setPath(dir)
    await waitFor(() => expect(added).toHaveBeenCalledTimes(1))
    expect(await watcher.drainQueuedEntries()).toHaveLength(1)
    expect(await watcher.drainQueuedEntries()).toHaveLength(0)
    await watcher.setPath(dir)
    await waitFor(() => expect(added).toHaveBeenCalledTimes(2))
    expect(await watcher.drainQueuedEntries()).toHaveLength(1)
    await watcher.acknowledgeArchives([file])
    expect(await state.loadQueue(dir)).toHaveLength(0)
    await watcher.setPath(dir)
    await delay(170)
    expect(added).toHaveBeenCalledTimes(2)
  } finally {
    watcher.stop()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

it('retries a watched mount that was missing at startup', async () => {
  const dir = await fs.mkdtemp(join(process.cwd(), '.tmp-heroic-mount-'))
  const mount = join(dir, 'mount')
  const added = jest.fn()
  const watcher = new LocalLibraryWatcher(added, createWatcherState(), {
    ...testWatcherOptions,
    watchPollIntervalMs: 30
  })
  try {
    await watcher.setPath(mount)
    await fs.mkdir(mount)
    await fs.writeFile(join(mount, 'New.zip'), 'data')
    await waitFor(() => expect(added).toHaveBeenCalledTimes(1))
  } finally {
    watcher.stop()
    await fs.rm(dir, { recursive: true, force: true })
  }
})

it('lets the catalog own NAS folders and samples only archives after an event', async () => {
  const root = await fs.mkdtemp(join(process.cwd(), '.tmp-heroic-shared-'))
  const state = createWatcherState({ [root]: [] })
  const notify = jest.fn()
  const watcher = new LocalLibraryWatcher(notify, state, {
    ...testWatcherOptions,
    watchPollIntervalMs: 60000
  })
  const game = join(root, 'Already cataloged')
  try {
    await fs.mkdir(game)
    await fs.writeFile(join(game, 'play.exe'), 'game')
    await state.saveQueue(root, [
      { folderPath: game, title: 'Already cataloged', isArchive: false }
    ])
    await watcher.setPath(root, true)
    await fs.mkdir(join(root, 'Published remotely'))
    await fs.writeFile(join(root, 'New.zip'), 'new')
    watcher.catalogChanged()
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ isArchive: true })
      )
    )
    expect(notify).toHaveBeenCalledTimes(1)
    const [archive] = await watcher.drainQueuedEntries()
    expect(archive.folderPath).toBe(join(root, 'New.zip'))
    await watcher.acknowledgeArchives([archive.folderPath])
    const save = jest.spyOn(state, 'save')
    watcher.catalogChanged()
    await delay(130)
    expect(save).not.toHaveBeenCalled()
    await watcher.setPath(root)
    await delay(130)
    expect(notify).toHaveBeenCalledTimes(1)
  } finally {
    watcher.stop()
    await fs.rm(root, { recursive: true, force: true })
  }
})
