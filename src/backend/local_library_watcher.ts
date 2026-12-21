import { type Dirent, type FSWatcher, promises as fs, watch } from 'fs'
import { basename, dirname, join, resolve } from 'path'

import { watchesShorekeeperShare } from './shorekeeper/watchedShare'
import { backendEvents } from './backend_events'
import { GlobalConfig } from './config'
import { addHandler, sendFrontendMessage } from './ipc'
import {
  getArchiveExtension,
  getArchivePart,
  getArchiveTitle
} from './local_library_archive'
import {
  localLibraryWatcherState,
  type LocalLibraryWatcherQueuedEntry,
  type LocalLibraryWatcherState
} from './local_library_watcher_state'
import { isWindows } from './constants/environment'
import { logWarning, LogPrefix } from './logger'

type LocalLibraryFolder = {
  folderPath: string
  isArchive: boolean
  title: string
}

type LocalLibraryWatcherOptions = {
  caseInsensitiveNames?: boolean
  entryStableChecks?: number
  entryStabilityIntervalMs?: number
  entryStabilityMaxAttempts?: number
  maxConcurrentStabilityChecks?: number
  watchDebounceMs?: number
  watchPollIntervalMs?: number
}

type EntryStabilitySignature = string | null | undefined

const WATCH_DEBOUNCE_MS = 500
const ENTRY_STABILITY_INTERVAL_MS = 1000
const ENTRY_STABLE_CHECKS = 2
const MAX_CONCURRENT_STABILITY_CHECKS = 2
const WATCH_POLL_INTERVAL_MS = 5000
// Gives up on an entry that never settles (about 30 minutes with the default
// interval) instead of polling it forever.
const ENTRY_STABILITY_MAX_ATTEMPTS = 1800
const SET_PATH_DEBOUNCE_MS = 200
const DIRECTORY_STABILITY_MAX_ENTRIES = 2000
const BUILTIN_IGNORED_ENTRY_NAMES = new Set([
  '$recycle.bin',
  'system volume information',
  '@eadir',
  '#recycle'
])

function isIgnoredLibraryEntryName(name: string): boolean {
  return (
    name.startsWith('.') || BUILTIN_IGNORED_ENTRY_NAMES.has(name.toLowerCase())
  )
}

function getLibraryEntryNames(
  entries: Dirent[],
  detectArchives = true
): Set<string> {
  return new Set(
    entries
      .filter(
        (entry) =>
          !isIgnoredLibraryEntryName(entry.name) &&
          (entry.isDirectory() ||
            (detectArchives &&
              entry.isFile() &&
              getArchiveExtension(entry.name) !== undefined &&
              (getArchivePart(entry.name)?.partNumber ?? 1) === 1))
      )
      .map((entry) => entry.name)
  )
}

function getAddedEntryNames(
  previousEntries: Set<string>,
  currentEntries: Set<string>,
  exclusionRules: string[] = [],
  caseInsensitive = false
): string[] {
  const toKey = (name: string) => (caseInsensitive ? name.toLowerCase() : name)
  const previousKeys = new Set([...previousEntries].map(toKey))

  return [...currentEntries].filter(
    (entry) =>
      !isIgnoredLibraryEntryName(entry) &&
      !previousKeys.has(toKey(entry)) &&
      !matchesExclusionRule(entry, exclusionRules)
  )
}

function wildcardToRegExp(pattern: string): RegExp {
  const escapedPattern = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replaceAll('*', '.*')
    .replaceAll('?', '.')

  return new RegExp(`^${escapedPattern}$`, 'i')
}

function matchesExclusionRule(
  directoryName: string,
  exclusionRules: string[]
): boolean {
  return exclusionRules.some((rule) => {
    const pattern = rule.trim()
    return pattern.length > 0 && wildcardToRegExp(pattern).test(directoryName)
  })
}

function delay(ms: number): Promise<void> {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, ms))
}

function getErrorCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined
}

async function getDirectoryStabilitySignature(
  directoryPath: string,
  maxEntries = DIRECTORY_STABILITY_MAX_ENTRIES
): Promise<string> {
  const signatureParts: string[] = []
  let visitedEntries = 0
  let truncated = false
  let rootMtimeMs = 0
  let rootEntryCount = 0

  async function collectEntrySignature(
    entryPath: string,
    relativePath: string
  ): Promise<void> {
    if (visitedEntries >= maxEntries) {
      truncated = true
      return
    }

    const stats = await fs.lstat(entryPath)
    visitedEntries++
    if (relativePath === '') {
      rootMtimeMs = stats.mtimeMs
    }
    const type = stats.isDirectory() ? 'directory' : 'file'
    signatureParts.push(
      `${relativePath}\0${type}\0${stats.size}\0${stats.mtimeMs}`
    )

    if (!stats.isDirectory()) {
      return
    }

    const entries = await fs.readdir(entryPath, { withFileTypes: true })
    if (relativePath === '') {
      rootEntryCount = entries.length
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))

    for (const entry of entries) {
      if (visitedEntries >= maxEntries) {
        truncated = true
        return
      }
      const childRelativePath = relativePath
        ? join(relativePath, entry.name)
        : entry.name
      await collectEntrySignature(
        join(entryPath, entry.name),
        childRelativePath
      )
    }
  }

  await collectEntrySignature(directoryPath, '')

  if (truncated) {
    signatureParts.push(
      `__truncated__\0${rootMtimeMs}\0${rootEntryCount}\0${visitedEntries}`
    )
  }

  return signatureParts.join('\0')
}

async function getArchiveStabilitySignature(
  archivePath: string
): Promise<EntryStabilitySignature> {
  const archiveDirectory = dirname(archivePath)
  const selectedPart = getArchivePart(basename(archivePath))
  const archivePartPaths = [archivePath]

  if (selectedPart) {
    const entries = await fs.readdir(archiveDirectory, {
      withFileTypes: true
    })
    const parts = entries
      .filter((entry) => entry.isFile())
      .map((entry) => ({
        name: entry.name,
        part: getArchivePart(entry.name)
      }))
      .filter(
        (
          candidate
        ): candidate is {
          name: string
          part: NonNullable<ReturnType<typeof getArchivePart>>
        } => candidate.part?.signature === selectedPart.signature
      )
      .sort((left, right) => left.part.partNumber - right.part.partNumber)
    if (
      !parts.length ||
      parts.some(({ part }, index) => part.partNumber !== index + 1)
    )
      return undefined
    archivePartPaths.splice(
      0,
      archivePartPaths.length,
      ...parts.map(({ name }) => join(archiveDirectory, name))
    )
  }

  const signatureParts: string[] = []
  for (const partPath of archivePartPaths) {
    const stats = await fs.stat(partPath)
    if (!stats.isFile()) {
      return null
    }

    if (!stats.size) return undefined
    signatureParts.push(
      `${basename(partPath)}\0${stats.size}\0${stats.mtimeMs}`
    )
  }

  return signatureParts.join('\0')
}

/**
 * Resolves to a signature while the entry exists and is readable, `null` when
 * waiting is pointless (the entry is gone, or access to it is denied) and
 * `undefined` for errors that may be transient (the caller retries them, up
 * to its attempt limit).
 */
async function getEntryStabilitySignature(
  entryPath: string,
  isArchive: boolean
): Promise<EntryStabilitySignature> {
  try {
    if (isArchive) {
      return await getArchiveStabilitySignature(entryPath)
    }

    const stats = await fs.stat(entryPath)
    if (stats.isDirectory()) {
      return await getDirectoryStabilitySignature(entryPath)
    }

    return null
  } catch (error) {
    const code = getErrorCode(error)
    if (code === 'ENOENT') {
      return null
    }

    if (code === 'EACCES' || code === 'EPERM') {
      logWarning(
        [`No permission to inspect local library entry "${entryPath}":`, error],
        LogPrefix.Backend
      )
      return null
    }

    return undefined
  }
}

class LocalLibraryWatcher {
  private rootPath = ''
  private knownEntries = new Set<string>()
  private pendingEntries = new Set<string>()
  private queuedEntries: LocalLibraryFolder[] = []
  // Delivery opens a dialog. Only an explicit decision consumes an archive.
  private sharedCatalog = false
  private reviewing = new Map<string, LocalLibraryFolder>()
  private suppressedEntries = new Set<string>()
  private activeStabilityChecks = 0
  private stabilityCheckQueue: Array<() => void> = []
  private exclusionRules: string[] = []
  private detectArchives = true
  private watcher: FSWatcher | undefined
  private reconcileTimeout: NodeJS.Timeout | undefined
  private reconcileInterval: NodeJS.Timeout | undefined
  private reconcileRequested = false
  private reconcileRunning = false
  private revision = 0
  private readonly caseInsensitiveNames: boolean
  private readonly entryStableChecks: number
  private readonly entryStabilityIntervalMs: number
  private readonly entryStabilityMaxAttempts: number
  private readonly maxConcurrentStabilityChecks: number
  private readonly watchDebounceMs: number
  private readonly watchPollIntervalMs: number

  constructor(
    private readonly onFolderAdded: (folder: LocalLibraryFolder) => void,
    private readonly state: LocalLibraryWatcherState = localLibraryWatcherState,
    options: LocalLibraryWatcherOptions = {}
  ) {
    this.caseInsensitiveNames = options.caseInsensitiveNames ?? isWindows
    this.entryStableChecks = options.entryStableChecks ?? ENTRY_STABLE_CHECKS
    this.entryStabilityMaxAttempts = Math.max(
      1,
      options.entryStabilityMaxAttempts ?? ENTRY_STABILITY_MAX_ATTEMPTS
    )
    this.entryStabilityIntervalMs =
      options.entryStabilityIntervalMs ?? ENTRY_STABILITY_INTERVAL_MS
    this.maxConcurrentStabilityChecks = Math.max(
      1,
      options.maxConcurrentStabilityChecks ?? MAX_CONCURRENT_STABILITY_CHECKS
    )
    this.watchDebounceMs = options.watchDebounceMs ?? WATCH_DEBOUNCE_MS
    this.watchPollIntervalMs = Math.max(
      1,
      options.watchPollIntervalMs ?? WATCH_POLL_INTERVAL_MS
    )
  }

  setExclusionRules(exclusionRules: string[]): void {
    this.exclusionRules = exclusionRules
  }

  setDetectArchives(detectArchives: boolean): void {
    this.detectArchives = detectArchives
  }

  /**
   * Entry names are compared through this key so that, on case-insensitive
   * file systems (Windows), `Game` and `game` are the same entry. The
   * pending and suppressed sets store keys; known entries keep real names.
   */
  private getEntryKey(name: string): string {
    return this.caseInsensitiveNames ? name.toLowerCase() : name
  }

  suppressPath(path: string): void {
    if (
      this.rootPath &&
      this.getEntryKey(dirname(resolve(path))) ===
        this.getEntryKey(resolve(this.rootPath))
    ) {
      const entryName = basename(path)
      const entryKey = this.getEntryKey(entryName)
      this.knownEntries.add(entryName)
      this.pendingEntries.delete(entryKey)
      this.queuedEntries = this.queuedEntries.filter(
        (queuedEntry) =>
          this.getEntryKey(basename(queuedEntry.folderPath)) !== entryKey
      )
      this.reviewing.delete(path)
      this.suppressedEntries.add(entryKey)
      void this.saveQueuedEntries(this.rootPath)
    }
  }

  catalogChanged(): void {
    if (this.sharedCatalog && this.rootPath) this.scheduleReconcile()
  }

  async setPath(rootPath: string, sharedCatalog = false): Promise<void> {
    this.stop()
    this.sharedCatalog = sharedCatalog
    const revision = this.revision

    const nextRootPath = rootPath.trim()
    if (!nextRootPath) {
      return
    }

    let entries: Dirent[]
    try {
      entries = await fs.readdir(nextRootPath, { withFileTypes: true })
    } catch (error) {
      logWarning(
        [`Unable to watch local library path "${nextRootPath}":`, error],
        LogPrefix.Backend
      )
      if (revision === this.revision) {
        this.reconcileTimeout = setTimeout(() => {
          if (revision === this.revision)
            void this.setPath(nextRootPath, sharedCatalog)
        }, this.watchPollIntervalMs)
        this.reconcileTimeout.unref()
      }
      return
    }

    if (revision !== this.revision) {
      return
    }

    this.rootPath = nextRootPath
    const currentEntries = getLibraryEntryNames(entries, this.detectArchives)
    this.knownEntries = currentEntries

    // The server has a native watcher on this mount. Opening another
    // synchronous fs.watch on an unavailable SMB drive can stall Electron.
    if (!sharedCatalog)
      try {
        this.watcher = watch(nextRootPath, () => this.scheduleReconcile())
        this.watcher.on('error', (error) => {
          if (revision !== this.revision) {
            return
          }

          logWarning(
            [`Local library watcher failed for "${nextRootPath}":`, error],
            LogPrefix.Backend
          )
          // Network shares can lose native notifications. Keep the poller alive.
          this.watcher?.close()
          this.watcher = undefined
        })
      } catch (error) {
        logWarning(
          [
            `Unable to start local library watcher for "${nextRootPath}":`,
            error
          ],
          LogPrefix.Backend
        )
        // Polling also works on filesystems without native watch support.
      }

    const previousEntries = await this.state.load(nextRootPath)
    if (revision !== this.revision) {
      return
    }

    const loadedQueuedEntries = await this.state.loadQueue(nextRootPath)
    if (revision !== this.revision) {
      return
    }

    const restored = this.filterQueuedEntries(
      loadedQueuedEntries,
      currentEntries
    )
    const restoredFolders = sharedCatalog
      ? []
      : restored.filter((entry) => !entry.isArchive)
    this.queuedEntries = [...restoredFolders]

    // On the first scan, baseline installed folders but offer existing archives.
    const baseline =
      previousEntries ??
      new Set(
        entries
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
      )
    // Recheck undrained archives alongside new arrivals. A download may have
    // resumed while Heroic was closed.
    const restoredKeys = new Set(
      restored
        .filter((entry) => entry.isArchive)
        .map((entry) => this.getEntryKey(basename(entry.folderPath)))
    )
    const queuedKeys = new Set(
      this.queuedEntries.map((entry) =>
        this.getEntryKey(basename(entry.folderPath))
      )
    )
    const addedEntries = getAddedEntryNames(
      new Set(
        [...baseline].filter(
          (name) => !restoredKeys.has(this.getEntryKey(name))
        )
      ),
      currentEntries,
      this.exclusionRules,
      this.caseInsensitiveNames
    ).filter((name) => !queuedKeys.has(this.getEntryKey(name)))
    this.reportAddedEntriesWhenReady(
      addedEntries,
      entries,
      nextRootPath,
      revision
    )

    // Persist the snapshot without pending entries before removing them from the queue.
    await this.saveKnownEntries(nextRootPath)
    if (revision !== this.revision) return
    await this.saveQueuedEntries(nextRootPath)
    if (revision !== this.revision) return
    restoredFolders.forEach((entry) => this.onFolderAdded(entry))

    // Native watch notifications can be dropped on some platforms/filesystems.
    this.reconcileInterval = setInterval(
      () => {
        this.requestReconcile()
      },
      sharedCatalog
        ? Math.max(this.watchPollIntervalMs, 30000)
        : this.watchPollIntervalMs
    )
    this.reconcileInterval.unref()
  }

  stop(): void {
    this.revision += 1

    if (this.reconcileTimeout) {
      clearTimeout(this.reconcileTimeout)
      this.reconcileTimeout = undefined
    }

    if (this.reconcileInterval) {
      clearInterval(this.reconcileInterval)
      this.reconcileInterval = undefined
    }

    this.watcher?.close()
    this.watcher = undefined
    this.reconcileRequested = false
    this.rootPath = ''
    this.knownEntries = new Set()
    this.pendingEntries = new Set()
    this.queuedEntries = []
    this.reviewing.clear()
    this.suppressedEntries = new Set()
  }

  async drainQueuedEntries(replay = false): Promise<LocalLibraryFolder[]> {
    const delivered = replay ? [...this.reviewing.values()] : []
    const queued = this.queuedEntries
    this.queuedEntries = []
    for (const entry of queued) {
      if (entry.isArchive) this.reviewing.set(entry.folderPath, entry)
    }
    if (this.rootPath && queued.length)
      await this.saveQueuedEntries(this.rootPath)
    return [...delivered, ...queued]
  }

  async acknowledgeArchives(paths: string[]): Promise<void> {
    let changed = false
    for (const path of paths) if (this.reviewing.delete(path)) changed = true
    if (changed && this.rootPath) await this.saveQueuedEntries(this.rootPath)
  }

  private scheduleReconcile(): void {
    if (this.reconcileTimeout) {
      clearTimeout(this.reconcileTimeout)
    }

    this.reconcileTimeout = setTimeout(() => {
      this.reconcileTimeout = undefined
      this.requestReconcile()
    }, this.watchDebounceMs)
  }

  private requestReconcile(): void {
    this.reconcileRequested = true
    if (!this.reconcileRunning) {
      void this.runRequestedReconciliations()
    }
  }

  private async runRequestedReconciliations(): Promise<void> {
    this.reconcileRunning = true
    try {
      while (this.reconcileRequested) {
        this.reconcileRequested = false
        await this.reconcile()
      }
    } finally {
      this.reconcileRunning = false
    }
  }

  private async reconcile(): Promise<void> {
    const watchedRootPath = this.rootPath
    const watchedRevision = this.revision
    if (!watchedRootPath) {
      return
    }

    let entries: Dirent[]
    try {
      entries = await fs.readdir(watchedRootPath, { withFileTypes: true })
    } catch (error) {
      logWarning(
        [`Unable to read local library path "${watchedRootPath}":`, error],
        LogPrefix.Backend
      )
      return
    }

    if (
      watchedRootPath !== this.rootPath ||
      watchedRevision !== this.revision
    ) {
      return
    }

    const currentEntries = getLibraryEntryNames(entries, this.detectArchives)
    const addedEntries = getAddedEntryNames(
      this.knownEntries,
      currentEntries,
      this.exclusionRules,
      this.caseInsensitiveNames
    ).filter(
      (entryName) =>
        !this.suppressedEntries.has(this.getEntryKey(entryName)) &&
        !this.pendingEntries.has(this.getEntryKey(entryName))
    )

    const currentEntryKeys = new Set(
      [...currentEntries].map((entryName) => this.getEntryKey(entryName))
    )
    for (const entryKey of this.suppressedEntries) {
      if (currentEntryKeys.has(entryKey)) {
        this.suppressedEntries.delete(entryKey)
      }
    }

    const changed =
      currentEntries.size !== this.knownEntries.size ||
      [...currentEntries].some((name) => !this.knownEntries.has(name))
    if (!changed) return
    this.knownEntries = currentEntries
    this.reportAddedEntriesWhenReady(
      addedEntries,
      entries,
      watchedRootPath,
      watchedRevision
    )
    await this.saveKnownEntries(watchedRootPath)
  }

  private getPersistableEntries(): Set<string> {
    return new Set(
      [...this.knownEntries].filter(
        (entryName) => !this.pendingEntries.has(this.getEntryKey(entryName))
      )
    )
  }

  private async saveKnownEntries(rootPath: string): Promise<void> {
    // Persisting is best effort; the state module already logs failures.
    await this.state
      .save(rootPath, this.getPersistableEntries())
      .catch(() => {})
  }

  private filterQueuedEntries(
    queuedEntries: LocalLibraryWatcherQueuedEntry[],
    currentEntries: Set<string>
  ): LocalLibraryFolder[] {
    const currentEntryKeys = new Set(
      [...currentEntries].map((entryName) => this.getEntryKey(entryName))
    )

    return queuedEntries.filter((queuedEntry) => {
      const entryName = basename(queuedEntry.folderPath)
      return (
        !isIgnoredLibraryEntryName(entryName) &&
        currentEntryKeys.has(this.getEntryKey(entryName)) &&
        !matchesExclusionRule(entryName, this.exclusionRules)
      )
    })
  }

  private async saveQueuedEntries(rootPath: string): Promise<void> {
    await this.state
      .saveQueue(rootPath, [...this.reviewing.values(), ...this.queuedEntries])
      .catch(() => {})
  }

  private reportAddedEntriesWhenReady(
    entryNames: string[],
    entries: Dirent[],
    rootPath: string,
    revision: number
  ): void {
    if (!entryNames.length) return
    const files = new Set(
      entries.filter((entry) => entry.isFile()).map((entry) => entry.name)
    )
    const archives: string[] = []
    for (const name of entryNames) {
      // The catalog already owns game folders on this exact share. Do not
      // walk the entire game via SMB or offer a duplicate sideload card.
      if (this.sharedCatalog && !files.has(name)) continue
      this.pendingEntries.add(this.getEntryKey(name))
      if (files.has(name)) {
        archives.push(name)
      } else {
        void this.reportStableEntries([name], false, rootPath, revision)
      }
    }
    if (archives.length) {
      void this.reportStableEntries(archives, true, rootPath, revision)
    }
  }

  private async acquireStabilityCheck(): Promise<() => void> {
    if (this.activeStabilityChecks < this.maxConcurrentStabilityChecks) {
      this.activeStabilityChecks++
    } else {
      await new Promise<void>((resolve) => {
        this.stabilityCheckQueue.push(resolve)
      })
    }

    return () => {
      const nextCheck = this.stabilityCheckQueue.shift()
      if (nextCheck) {
        nextCheck()
      } else {
        this.activeStabilityChecks--
      }
    }
  }

  private async sampleEntry(
    path: string,
    isArchive: boolean,
    revision: number
  ) {
    const release = await this.acquireStabilityCheck()
    try {
      return revision === this.revision
        ? await getEntryStabilitySignature(path, isArchive)
        : null
    } finally {
      release()
    }
  }

  private async reportStableEntries(
    names: string[],
    isArchive: boolean,
    rootPath: string,
    revision: number
  ): Promise<void> {
    // Sample a whole scan in rounds. Only filesystem work holds a slot, so a
    // large batch shares one quiet period. Split volumes need a longer pause.
    const requiredChecks =
      isArchive && names.some((name) => getArchivePart(name))
        ? this.entryStableChecks * 2
        : this.entryStableChecks
    let pending = names.map((name) => ({
      name,
      path: join(rootPath, name),
      signature: undefined as EntryStabilitySignature,
      stableChecks: 0
    }))

    for (
      let attempt = 1;
      pending.length && revision === this.revision;
      attempt++
    ) {
      const samples = await Promise.all(
        pending.map(({ path }) => this.sampleEntry(path, isArchive, revision))
      )
      if (revision !== this.revision) return

      const ready: LocalLibraryFolder[] = []
      pending = pending.filter((item, index) => {
        const { name, path } = item
        const key = this.getEntryKey(name)
        const signature = samples[index]
        item.stableChecks =
          signature && signature === item.signature ? item.stableChecks + 1 : 0
        item.signature = signature

        if (!this.pendingEntries.has(key) || this.suppressedEntries.has(key)) {
          this.pendingEntries.delete(key)
          return false
        }
        if (signature && item.stableChecks >= requiredChecks) {
          ready.push({
            folderPath: path,
            isArchive,
            title: isArchive ? getArchiveTitle(name) : name
          })
        } else if (
          signature !== null &&
          attempt < this.entryStabilityMaxAttempts
        ) {
          return true
        } else {
          if (signature !== null) {
            logWarning(
              [
                `Giving up on local library entry "${path}": it did not settle after ${attempt} checks`
              ],
              LogPrefix.Backend
            )
          }
          // Let a later scan retry an entry that disappeared or never settled.
          this.knownEntries.delete(name)
        }
        this.pendingEntries.delete(key)
        return false
      })

      if (ready.length) {
        // Publish the entire group before the first renderer drain.
        const queued = new Set(
          this.queuedEntries.map((entry) => entry.folderPath)
        )
        this.queuedEntries.push(
          ...ready.filter((entry) => !queued.has(entry.folderPath))
        )
        await this.saveQueuedEntries(rootPath)
        if (revision !== this.revision) return
        ready.forEach((entry) => this.onFolderAdded(entry))
      }
      if (ready.length || !pending.length) {
        await this.saveKnownEntries(rootPath)
      }
      if (pending.length) await delay(this.entryStabilityIntervalMs)
    }
  }
}

const localLibraryWatcher = new LocalLibraryWatcher((folder) => {
  sendFrontendMessage('localLibraryFolderAdded', folder)
})

let initialized = false

function suppressLocalLibraryPath(path: string): void {
  localLibraryWatcher.suppressPath(path)
}

function drainLocalLibraryWatcherQueue(
  _event?: unknown,
  replay = false
): Promise<LocalLibraryFolder[]> {
  return localLibraryWatcher.drainQueuedEntries(replay)
}

function applyLocalLibraryWatcherPath(): void {
  const settings = GlobalConfig.get().getSettings()
  const root =
    settings.enableLocalLibraryWatcher &&
    typeof settings.localLibrarySyncPath === 'string'
      ? settings.localLibrarySyncPath.trim()
      : ''
  localLibraryWatcher
    .setPath(root, watchesShorekeeperShare(settings))
    .catch((error) => {
      logWarning(
        ['Unable to update the local library watcher path:', error],
        LogPrefix.Backend
      )
    })
}

let setPathTimeout: NodeJS.Timeout | undefined

// Restoring a backup (or editing settings quickly) changes several watcher
// settings in a row. Coalesce them into a single watcher restart that reads
// the final settings.
function scheduleLocalLibraryWatcherPathUpdate(): void {
  if (setPathTimeout) {
    clearTimeout(setPathTimeout)
  }

  setPathTimeout = setTimeout(() => {
    setPathTimeout = undefined
    applyLocalLibraryWatcherPath()
  }, SET_PATH_DEBOUNCE_MS)
}

function initLocalLibraryWatcher(): void {
  if (initialized) {
    return
  }
  initialized = true

  const settings = GlobalConfig.get().getSettings()
  localLibraryWatcher.setExclusionRules(settings.localLibrarySyncExclusions)
  localLibraryWatcher.setDetectArchives(settings.detectLocalLibraryArchives)
  applyLocalLibraryWatcherPath()

  addHandler('drainLocalLibraryWatcherQueue', drainLocalLibraryWatcherQueue)
  addHandler('acknowledgeLibraryArchives', (_event, paths) =>
    localLibraryWatcher.acknowledgeArchives(paths)
  )

  backendEvents.on('shorekeeperCatalogChanged', () =>
    localLibraryWatcher.catalogChanged()
  )
  backendEvents.on('settingChanged', ({ key, newValue }) => {
    if (key === 'localLibrarySyncExclusions') {
      localLibraryWatcher.setExclusionRules(
        Array.isArray(newValue)
          ? newValue.filter((rule): rule is string => typeof rule === 'string')
          : []
      )
    }

    if (key === 'detectLocalLibraryArchives') {
      localLibraryWatcher.setDetectArchives(newValue === true)
    }

    if (
      key === 'enableLocalLibraryWatcher' ||
      key === 'detectLocalLibraryArchives' ||
      key === 'localLibrarySyncPath' ||
      key === 'shorekeeperEnabled' ||
      key === 'shorekeeperToken' ||
      key === 'shorekeeperUrl' ||
      key === 'shorekeeperSmbMountPath'
    ) {
      scheduleLocalLibraryWatcherPathUpdate()
    }
  })
}

export {
  DIRECTORY_STABILITY_MAX_ENTRIES,
  getAddedEntryNames,
  getArchiveExtension,
  getArchiveTitle as getEntryTitle,
  getDirectoryStabilitySignature,
  getLibraryEntryNames,
  initLocalLibraryWatcher,
  isIgnoredLibraryEntryName,
  LocalLibraryWatcher,
  matchesExclusionRule,
  drainLocalLibraryWatcherQueue,
  suppressLocalLibraryPath
}
