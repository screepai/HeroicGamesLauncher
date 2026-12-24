import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { basename, join, relative, sep } from 'node:path'
import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeSync
} from 'graceful-fs'
import i18next from 'i18next'
import { isWindows } from 'backend/constants/environment'
import { userDataPath } from 'backend/constants/paths'
import { notify } from 'backend/dialog/dialog'
import { logInfo, LogPrefix, logWarning } from 'backend/logger'
import { libraryStore } from 'backend/storeManagers/sideload/electronStores'
import type { GameInfo } from 'common/types'
import { getShorekeeperConfig } from './client'
import { isPathInsideOrEqual } from './localCopyGuard'
import {
  runSaveJob,
  type DrivePaths,
  type SaveFile,
  type SaveOwner
} from './smartDriveWorker'

// The smart drive holds every save it is given and uploads nothing by itself,
// not even after a restart. Heroic compares a held save with the NAS and only
// then lets it go, so a save that waited out an outage cannot replace a newer
// one from another PC. A note on the NAS names the PC that may still have
// saves of a game, which warns the others before they play.

const CONTROL_URL = 'http://127.0.0.1:5572'
const HOLD_SECONDS = 3e8
// The drive counts its upload delay in nanoseconds. An hour or more means it
// was set up to hold saves.
const HOLDS_SAVES_NS = 3.6e12

export type VfsStats = {
  opt?: { CacheMode?: number | string; WriteBack?: number }
  diskCache?: { path?: string; pathMeta?: string }
}
type HeldFile = {
  name: string
  id: number
  expiry: number
  uploading: boolean
}

// rclone only answers callers that log in. Written as "user:password" when
// the drive is set up on this device.
function controlLogin(): Record<string, string> {
  try {
    const file = join(userDataPath, 'smart-drive-login')
    const login = readFileSync(file, 'utf-8').trim()
    return { Authorization: `Basic ${btoa(login)}` }
  } catch {
    return {}
  }
}

export async function control<T>(
  command: string,
  body: object,
  timeoutMs: number
) {
  try {
    const response = await fetch(`${CONTROL_URL}/${command}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...controlLogin() },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (response.ok) return (await response.json()) as T
    logWarning(
      `Smart NAS drive refused ${command} (${response.status})`,
      LogPrefix.Backend
    )
    return undefined
  } catch {
    return undefined
  }
}

async function drivePaths(drive: string): Promise<DrivePaths | undefined> {
  const stats = await control<VfsStats>('vfs/stats', {}, 5000)
  const { path: cache, pathMeta: meta } = stats?.diskCache ?? {}
  return cache && meta ? { drive, cache, meta } : undefined
}

export const holdsSaves = (stats: VfsStats | undefined) =>
  (stats?.opt?.WriteBack ?? 0) >= HOLDS_SAVES_NS

type GameFolder = {
  mount: string
  drive: string
  /** Launcher path inside the share. */
  inShare: string
  folder: string
}

/** Where a game played from the NAS lives, if a smart drive is set up. */
export function locateNasGame(gameInfo: GameInfo): GameFolder | undefined {
  const { install, shorekeeper } = gameInfo
  const { smbMountPath: mount, smartDrivePath: drive } = getShorekeeperConfig()
  const executable = install.executable
  if (
    !drive ||
    !mount ||
    !executable ||
    shorekeeper?.mode !== 'nas-direct' ||
    !isPathInsideOrEqual(mount, executable)
  )
    return undefined
  const inShare = relative(mount, executable)
  const [folder, inFolder] = inShare.split(sep)
  // A launcher directly in the library root has no folder of its own.
  return inFolder ? { mount, drive, inShare, folder } : undefined
}

// What Heroic must remember about a game until its saves are on the NAS.
type SaveRecord = {
  mount: string
  folder: string
  note: string
  executable: string
  /** Set once the game was launched from the drive. */
  drive?: string
  /** Matches the note on the NAS while no other PC took the game over. */
  session?: string
  /** Started without the NAS, so there was no way to leave a note. */
  offline?: boolean
  /** Plays from the share while the drive still holds saves of the game. */
  aside?: boolean
  /** Another PC had the game since; an unchanged file proves nothing then. */
  strict?: boolean
  /** Started and not seen closing yet. */
  running?: boolean
  /** Size and time of the NAS files when the game started. */
  base: Record<string, [size: number, mtime: number]>
  /** Contents this PC let go itself. */
  sent: Record<string, string[]>
  /** NAS contents the user agreed to replace, empty for a missing file. */
  accepted?: Record<string, string>
}

const recordFolder = () => join(userDataPath, 'smart-drive-saves')
const fileName = (id: string) => encodeURIComponent(id).replace(/\*/g, '%2A')
const recordFile = (appName: string) =>
  join(recordFolder(), `${fileName(appName)}.json`)

const findGame = (match: (game: GameInfo) => boolean) =>
  libraryStore.get('games', []).find(match)

function newRecord(gameInfo: GameInfo, place: GameFolder): SaveRecord {
  return {
    mount: place.mount,
    folder: place.folder,
    note: `${fileName(gameInfo.shorekeeper?.id || gameInfo.app_name)}.json`,
    executable: basename(place.inShare),
    base: {},
    sent: {}
  }
}

function readRecord(appName: string): SaveRecord | undefined {
  try {
    const record = JSON.parse(
      readFileSync(recordFile(appName), 'utf-8')
    ) as SaveRecord
    if (record.mount && record.folder && record.base && record.sent)
      return record
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
  }
  // Nothing is known, so only saves equal to the NAS copy may pass.
  logWarning(`${recordFile(appName)} is damaged`, LogPrefix.Backend)
  const game = findGame((entry) => entry.app_name === appName)
  const place = game && locateNasGame(game)
  if (!place) return undefined
  return { ...newRecord(game, place), drive: place.drive, strict: true }
}

function writeRecord(appName: string, record: SaveRecord): boolean {
  const temporary = `${recordFile(appName)}.tmp`
  try {
    mkdirSync(recordFolder(), { recursive: true })
    const file = openSync(temporary, 'w')
    try {
      writeSync(file, JSON.stringify(record))
      fsyncSync(file)
    } finally {
      closeSync(file)
    }
    renameSync(temporary, recordFile(appName))
    return true
  } catch (error) {
    logWarning(
      ['Could not update the smart NAS drive record:', error],
      LogPrefix.Backend
    )
    return false
  }
}

/** Changes the record as it is now, not as it was before some waiting. */
function updateRecord(
  appName: string,
  change: (record: SaveRecord) => Partial<SaveRecord>
): boolean {
  const record = readRecord(appName)
  return (
    Boolean(record) && writeRecord(appName, { ...record!, ...change(record!) })
  )
}

function recordedGames(): string[] {
  try {
    return readdirSync(recordFolder())
      .filter((name) => name.endsWith('.json'))
      .map((name) => decodeURIComponent(name.slice(0, -5)))
  } catch {
    return []
  }
}

export type SaveConflict = {
  files: Record<string, { nas: SaveFile; pc: SaveFile }>
  owner: SaveOwner
}

const running = new Set<string>()
const conflicts = new Map<string, SaveConflict>()
// When each held file was due at the last look. Writing to it resets that.
const looks = new Map<string, { at: number; due: Map<string, number> }>()
const LOOK_GAP = 0.6
const offlineStarts = new Set<string>()
const checks = new Map<string, Promise<SaveState>>()
// Games whose record is being decided on, which no check may cross.
const paused = new Set<string>()

/**
 * `clean`: every save of the game is on the NAS. `waiting`: some are still on
 * their way. `conflict`: held back, the NAS has different ones. `unknown`: the
 * drive or the NAS did not answer.
 */
type SaveState = 'clean' | 'waiting' | 'conflict' | 'unknown'

export const getSaveConflict = (appName: string) => conflicts.get(appName)

const heldFiles = async () =>
  (await control<{ queue?: HeldFile[] }>('vfs/queue', {}, 5000))?.queue

const inFolder = (name: string, folder: string) => {
  const prefix = `${folder}/`
  return isWindows
    ? name.toLowerCase().startsWith(prefix.toLowerCase())
    : name.startsWith(prefix)
}

function isProcessRunning(executable: string): Promise<boolean> {
  return new Promise((resolve) => {
    const [command, args] = isWindows
      ? ['tasklist', ['/FI', `IMAGENAME eq ${executable}`, '/NH', '/FO', 'CSV']]
      : [
          'pgrep',
          ['-f', '--', executable.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')]
        ]
    execFile(command, args, { windowsHide: true }, (error, stdout) => {
      if (isWindows)
        resolve(Boolean(error) || stdout.trimStart().startsWith('"'))
      // pgrep ends with 1 when nothing matches.
      else resolve(error?.code !== 1)
    })
  })
}

async function check(appName: string): Promise<SaveState> {
  const record = readRecord(appName)
  if (!record) return 'clean'
  const { mount, folder, note, drive } = record

  if (drive) {
    const queue = await heldFiles()
    if (!queue) return 'unknown'
    const held = queue.filter(({ name }) => inFolder(name, folder))
    // One that is due is about to upload.
    const idle = held.filter(
      ({ uploading, expiry }) => !uploading && expiry > 0
    )
    // rclone retries a failed upload by itself within five minutes.
    for (const { id, expiry } of idle)
      if (expiry < HOLD_SECONDS / 2)
        await control(
          'vfs/queue-set-expiry',
          { id, expiry: HOLD_SECONDS },
          5000
        )
    // Games often write a save under another name first and then rename it, so
    // a file must look the same twice. Looks too close together prove nothing.
    const now = Date.now() / 1000
    const last = looks.get(appName)
    if (idle.length && last && now >= last.at && now - last.at < LOOK_GAP)
      return 'waiting'
    const files = idle.map((file) => ({
      ...file,
      key: `${file.id}:${file.name}`,
      due: now + file.expiry
    }))
    looks.set(appName, {
      at: now,
      due: new Map(files.map(({ key, due }) => [key, due]))
    })
    const settled = files.filter(
      ({ key, due }) => Math.abs((last?.due.get(key) ?? 0) - due) < 0.1
    )

    if (settled.length) {
      const names = settled.map(({ name }) => name)
      const paths = await drivePaths(drive)
      const found =
        paths &&
        (await runSaveJob('compare', {
          ...{ mount, folder, note, ...paths },
          files: names
        }))
      if (!found) return 'unknown'
      const { owner, files } = found
      const strict =
        record.strict ||
        (owner
          ? owner.session !== record.session
          : Boolean(record.session) && !record.offline)
      const isSafe = (name: string) => {
        const { nas, pc } = files[name]
        if (!pc) return false
        if (nas?.hash === pc.hash) return true
        if (record.accepted?.[name] === (nas?.hash ?? '')) return true
        if (strict) return false
        if (!nas || record.sent[name]?.includes(nas.hash)) return true
        const base = record.base[name.toLowerCase()]
        return base?.[0] === nas.size && base[1] === nas.mtime
      }
      const differing = names.filter((name) => !isSafe(name))
      if (differing.length) {
        const known = conflicts.has(appName)
        conflicts.set(appName, {
          owner,
          files: Object.fromEntries(
            differing.map((name) => [name, files[name]])
          )
        })
        if (!known) reportConflict(appName)
        return 'conflict'
      }
      conflicts.delete(appName)
      // rclone uploads four at a time. More would wait on an old comparison.
      const next = settled.slice(0, 4)
      // Written first: after a crash Heroic must know its own uploads.
      const recorded = updateRecord(appName, ({ sent }) => {
        for (const { name } of next)
          sent[name] = [...(sent[name] ?? []).slice(-3), files[name].pc!.hash]
        return { sent }
      })
      if (!recorded) return 'unknown'
      await runSaveJob('release', {
        url: CONTROL_URL,
        headers: controlLogin(),
        hold: HOLD_SECONDS,
        files: next.map(({ id, due }) => ({ id, due }))
      })
      return 'waiting'
    }
    if (held.length) return 'waiting'
    conflicts.delete(appName)
    if (running.has(appName)) return 'clean'

    const paths = await drivePaths(drive)
    if (!paths) return 'unknown'
    const dirty = await runSaveJob('dirty', { meta: paths.meta, folder })
    if (!dirty) return 'unknown'
    if (dirty.files.length) return 'waiting'
  }

  if (running.has(appName)) return 'clean'
  if (record.running) {
    // Heroic restarted, or the game outlives the program that started it.
    if (await isProcessRunning(record.executable)) return 'clean'
    // The user can have started it again meanwhile.
    if (running.has(appName)) return 'clean'
    // It can have saved just before closing, so look once more.
    return updateRecord(appName, () => ({ running: false }))
      ? 'waiting'
      : 'unknown'
  }
  // The game may have been launched again while this check ran.
  const { session } = record
  // Without the NAS the note stays, and so does the record to clear it later.
  if (session && !(await runSaveJob('drop', { mount, folder, note, session })))
    return 'clean'
  if (!running.has(appName) && readRecord(appName)?.session === session)
    rmSync(recordFile(appName), { force: true })
  return 'clean'
}

async function withoutChecks<T>(appName: string, work: () => Promise<T>) {
  paused.add(appName)
  try {
    await checks.get(appName)
    return await work()
  } finally {
    paused.delete(appName)
  }
}

function checkOnce(appName: string): Promise<SaveState> {
  if (paused.has(appName)) return Promise.resolve('unknown')
  let current = checks.get(appName)
  if (!current) {
    current = check(appName)
      .catch((error): SaveState => {
        logWarning(
          [`Could not check the held saves of ${appName}:`, error],
          LogPrefix.Backend
        )
        return 'unknown'
      })
      .finally(() => checks.delete(appName))
    checks.set(appName, current)
  }
  return current
}

function reportConflict(appName: string) {
  const title = findGame((game) => game.app_name === appName)?.title ?? appName
  logWarning(
    `Held back saves of ${title}: the NAS has different ones`,
    LogPrefix.Backend
  )
  notify({
    title,
    body: i18next.t('shorekeeper.notify.savesHeld', {
      defaultValue:
        'This PC and the NAS have different saves. Nothing was replaced. Close the game and press Play to choose.'
    })
  })
}

/**
 * Waits until the saves a game wrote through the smart drive are on the NAS.
 * Resolves false when that cannot be confirmed: the share may then hold other
 * saves than the drive, so this game's saves must not be synced or replaced.
 */
export async function settleSmartDrive(
  appName: string,
  timeoutMs: number,
  /** How long to go on without an answer from the drive or the NAS. */
  silenceMs = timeoutMs
): Promise<boolean> {
  const started = Date.now()
  for (;;) {
    const state = await checkOnce(appName)
    if (state === 'clean') return true
    const limit = state === 'unknown' ? silenceMs : timeoutMs
    if (state === 'conflict' || Date.now() - started >= limit) return false
    await new Promise((resolve) => setTimeout(resolve, 700))
  }
}

const unknownFolders = new Set<string>()

/** Gives held saves without a record one, so they are compared as well. */
async function adoptHeldSaves() {
  const queue = await heldFiles()
  const folders = new Set(queue?.map(({ name }) => name.split('/')[0]))
  for (const folder of folders) {
    const game = findGame((entry) => {
      const place = locateNasGame(entry)
      return Boolean(place) && inFolder(`${folder}/`, place!.folder)
    })
    const place = game && locateNasGame(game)
    if (!place) {
      if (!unknownFolders.has(folder))
        logWarning(
          `The smart NAS drive holds files in "${folder}", which is no known game`,
          LogPrefix.Backend
        )
      unknownFolders.add(folder)
      continue
    }
    if (readRecord(game.app_name)) continue
    writeRecord(game.app_name, {
      ...newRecord(game, place),
      drive: place.drive,
      strict: true
    })
  }
}

// Heroic before this version kept one list and had no other knowledge.
function adoptOldList() {
  const old = join(userDataPath, 'smart-drive-pending.json')
  let listed: (appName: string) => boolean = () => true
  try {
    const { all, games } = JSON.parse(readFileSync(old, 'utf-8')) as {
      all: boolean
      games: string[]
    }
    listed = (appName) => games.includes(appName) !== all
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
  }
  for (const game of libraryStore.get('games', [])) {
    const place = locateNasGame(game)
    if (place && listed(game.app_name) && !readRecord(game.app_name))
      writeRecord(game.app_name, {
        ...newRecord(game, place),
        drive: place.drive,
        strict: true
      })
  }
  rmSync(old, { force: true })
}

/** Also true for a game that outlived the program or Heroic starting it. */
export async function isNasGameRunning(appName: string): Promise<boolean> {
  if (running.has(appName)) return true
  const record = readRecord(appName)
  return Boolean(record?.running) && isProcessRunning(record!.executable)
}

let watching = false

/** Moves held saves to the NAS in the background, for as long as Heroic runs. */
export function watchSmartDriveSaves() {
  if (watching) return
  watching = true
  let nextAdoption = 0
  const pass = async () => {
    let delay = 15_000
    try {
      if (Date.now() >= nextAdoption) {
        nextAdoption = Date.now() + 60_000
        adoptOldList()
        if (getShorekeeperConfig().smartDrivePath) await adoptHeldSaves()
      }
      for (const appName of recordedGames()) {
        const state = await checkOnce(appName)
        if (state === 'waiting' || (state === 'clean' && running.has(appName)))
          delay = 1500
      }
    } catch (error) {
      logWarning(['Smart NAS drive check failed:', error], LogPrefix.Backend)
    }
    setTimeout(() => void pass(), delay).unref()
  }
  void pass()
}

/** Call after this PC slept: another one may have played its open games. */
export async function warnAboutTakenGames() {
  for (const appName of running) {
    const record = readRecord(appName)
    if (!record?.session || record.offline) continue
    const { mount, folder, note, session } = record
    const found = await runSaveJob('owner', { mount, folder, note })
    if (!found || found.owner?.session === session) continue
    const game = findGame((entry) => entry.app_name === appName)
    notify({
      title: game?.title ?? appName,
      body: i18next.t('shorekeeper.notify.playedElsewhere', {
        defaultValue:
          'This game was played on another PC in the meantime. Close it here without saving, then start it again.'
      })
    })
  }
}

/** Whether the user chose to play without the NAS this time. */
export const startedOffline = (appName: string) => offlineStarts.has(appName)

export type SaveClaim =
  | { state: 'ready' }
  /** The NAS does not answer. */
  | { state: 'offline' }
  /** The NAS answers, but held saves of this PC cannot be checked. */
  | { state: 'blocked' }
  | { state: 'conflict'; conflict: SaveConflict }
  | { state: 'owned'; owner: { session: string; device: string } }

type ClaimOptions = { takeOver?: string; offline?: boolean; aside?: boolean }

/**
 * Makes this PC the one that may save a game, before anything reads or writes
 * its saves. Every other answer than `ready` needs the user's decision:
 * `takeOver` names the session to take the game from, `offline` plays without
 * the NAS, `aside` plays from the share and compares held saves afterwards.
 */
export async function claimSaves(
  gameInfo: GameInfo,
  options: ClaimOptions = {}
): Promise<SaveClaim> {
  const { app_name: appName } = gameInfo
  const place = locateNasGame(gameInfo)
  running.delete(appName)
  offlineStarts.delete(appName)
  if (place && !options.aside) {
    adoptOldList()
    await adoptHeldSaves()
  }

  const settled =
    options.aside ||
    options.offline ||
    (await settleSmartDrive(appName, readRecord(appName) ? 15_000 : 0, 2000))
  return withoutChecks(appName, () => decideClaim(gameInfo, settled, options))
}

async function decideClaim(
  gameInfo: GameInfo,
  settled: boolean,
  options: ClaimOptions
): Promise<SaveClaim> {
  const { app_name: appName } = gameInfo
  const place = locateNasGame(gameInfo)
  const conflict = conflicts.get(appName)
  if (!settled && conflict) return { state: 'conflict', conflict }
  const old = readRecord(appName)
  if (!place) {
    if (options.aside) rmSync(recordFile(appName), { force: true })
    return { state: settled ? 'ready' : 'blocked' }
  }

  const { mount, folder } = place
  const fresh = newRecord(gameInfo, place)
  const { note } = fresh
  if (options.offline) {
    const record = old ?? { ...fresh, session: randomUUID(), offline: true }
    if (!writeRecord(appName, { ...record, running: true }))
      return { state: 'blocked' }
    running.add(appName)
    offlineStarts.add(appName)
    watchSmartDriveSaves()
    return { state: 'ready' }
  }
  if (!settled) {
    const reachable = await runSaveJob('owner', { mount, folder, note })
    return { state: reachable ? 'blocked' : 'offline' }
  }

  const session = randomUUID()
  const claim = await runSaveJob('take', {
    ...{ mount, folder, note, session },
    device: hostname(),
    takeOver: options.takeOver
  })
  if (!claim) return { state: 'offline' }
  if (!claim.taken)
    return claim.owner
      ? { state: 'owned', owner: claim.owner }
      : { state: 'offline' }
  if (
    !writeRecord(appName, {
      ...fresh,
      session,
      running: true,
      aside: options.aside
    })
  )
    return { state: 'blocked' }
  running.add(appName)
  watchSmartDriveSaves()
  return { state: 'ready' }
}

/** Remembers the NAS files a game starts from. False if that failed. */
export async function startHoldingSaves(
  appName: string,
  drive: string
): Promise<boolean> {
  const record = readRecord(appName)
  if (!record || record.aside) return false
  const listed = await runSaveJob('list', { drive, folder: record.folder })
  if (!listed) return false
  const base = Object.fromEntries(
    Object.entries(listed.files).map(([name, file]) => [
      name.toLowerCase(),
      file
    ])
  )
  // Saves held since an earlier session keep what they started from.
  return updateRecord(appName, (now) => ({
    drive,
    base: { ...base, ...now.base }
  }))
}

/**
 * Call when a game has closed, so its note clears once its saves arrive.
 * With `mayStillRun` its process is looked for first.
 */
export function finishHoldingSaves(appName: string, mayStillRun: boolean) {
  if (!running.delete(appName) || mayStillRun) return
  if (readRecord(appName)) updateRecord(appName, () => ({ running: false }))
}

/**
 * Settles a conflict the way the user chose. Both versions are copied to a
 * folder on this PC first. Resolves to that folder, or undefined if either
 * version changed meanwhile or could not be copied; nothing is replaced then.
 */
export const resolveSaveConflict = (
  appName: string,
  use: 'pc' | 'nas',
  shown: SaveConflict
) => withoutChecks(appName, () => settleConflict(appName, use, shown))

async function settleConflict(
  appName: string,
  use: 'pc' | 'nas',
  // What the user saw, not what a check found since.
  conflict: SaveConflict
): Promise<string | undefined> {
  const record = readRecord(appName)
  if (!record?.drive) return undefined
  const { mount, drive } = record
  const hashes = (side: 'nas' | 'pc') =>
    Object.fromEntries(
      Object.entries(conflict.files).map(([name, file]) => [
        name,
        file[side]?.hash ?? ''
      ])
    )
  const existing = (side: 'nas' | 'pc') =>
    Object.fromEntries(Object.entries(hashes(side)).filter(([, hash]) => hash))

  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const kept = join(userDataPath, 'kept-saves', fileName(appName), stamp)
  // A drive that was started without the NAS does not show all its files yet.
  await control('vfs/refresh', {}, 10_000)
  await control(
    'vfs/refresh',
    { dir: record.folder, recursive: 'true' },
    30_000
  )
  const paths = await drivePaths(drive)
  const copied =
    paths &&
    (await runSaveJob(
      'keep',
      { ...paths, to: join(kept, 'this-pc'), files: existing('pc') },
      60_000
    )) &&
    (await runSaveJob(
      'keep',
      { mount, to: join(kept, 'nas'), files: existing('nas') },
      60_000
    ))
  if (!copied) return undefined

  const done =
    use === 'pc'
      ? updateRecord(appName, () => ({ accepted: hashes('nas') }))
      : await runSaveJob(
          'useNas',
          { mount, folder: record.folder, drive, files: hashes('nas') },
          60_000
        )
  if (!done) return undefined
  conflicts.delete(appName)
  logInfo(`Kept both versions of the saves in ${kept}`, LogPrefix.Backend)
  return kept
}
