import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { GameInfo } from 'common/types'

// Two PCs with their own Heroic and smart drive, and a folder playing the NAS.
// The drive is a small stand-in, or real rclone when RCLONE_BIN names one.

export const RCLONE = process.env.RCLONE_BIN
export const FOLDER = 'Happy Weekend'
export const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms))

export async function until(what: () => boolean | Promise<boolean>, ms = 9000) {
  const end = Date.now() + ms
  while (!(await what())) {
    if (Date.now() > end) throw new Error(`gave up waiting for ${what}`)
    await sleep(50)
  }
}

export interface Drive {
  url: string
  start(): Promise<void>
  /** Ends it the hard way. */
  kill(): void
  /** Freezes and thaws it, as sleep does. */
  signal?(name: 'SIGSTOP' | 'SIGCONT'): void
  save(name: string, text: string): void
}

type Item = {
  id: number
  name: string
  due: number
  uploading: boolean
}

/** Answers like rclone and moves files the way its write-back does. */
class StandInDrive implements Drive {
  url = ''
  calls: string[] = []
  cacheMode: number | string | undefined = 2
  /** A folder it has not noticed yet. */
  unlisted = ''
  private server?: Server
  private timer?: NodeJS.Timeout
  private items: Item[] = []
  private nextId = 1
  private readonly meta: string
  private readonly cache: string

  constructor(
    private readonly path: string,
    private readonly share: string,
    public writeBack: number
  ) {
    this.meta = `${path}-meta`
    this.cache = `${path}-cache`
  }

  async start() {
    // Files it still held come back with the full delay.
    this.items = []
    if (existsSync(this.meta))
      for (const entry of readdirSync(this.meta, {
        recursive: true,
        withFileTypes: true
      }))
        if (entry.isFile()) {
          const name = join(entry.parentPath, entry.name).slice(
            this.meta.length + 1
          )
          this.queue(name)
          // Like rclone, it cannot show such a file while the NAS is gone.
          if (!existsSync(this.share))
            rmSync(join(this.path, name), { force: true })
        }
    this.server = createServer((request, response) => {
      let body = ''
      request.on('data', (part) => (body += part))
      request.on('end', () => {
        const command = request.url!.slice(1)
        this.calls.push(command)
        const answer = this.answer(command, JSON.parse(body))
        response.statusCode = answer ? 200 : 500
        response.end(JSON.stringify(answer ?? {}))
      })
    })
    await new Promise<void>((resolve) =>
      this.server!.listen(0, '127.0.0.1', resolve)
    )
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    this.timer = setInterval(() => this.upload(), 20)
  }

  kill() {
    clearInterval(this.timer)
    this.server?.closeAllConnections()
    this.server?.close()
  }

  save(name: string, text: string) {
    mkdirSync(dirname(join(this.path, name)), { recursive: true })
    writeFileSync(join(this.path, name), text)
    mkdirSync(dirname(join(this.cache, name)), { recursive: true })
    writeFileSync(join(this.cache, name), text)
    this.markDirty(name)
    this.queue(name)
  }

  /** As left by a program that has a save open. */
  markDirty(name: string) {
    mkdirSync(dirname(join(this.meta, name)), { recursive: true })
    writeFileSync(join(this.meta, name), '{"Dirty":true}')
  }

  private queue(name: string) {
    const due = Date.now() + this.writeBack * 1000
    const item = this.items.find((entry) => entry.name === name)
    if (item) Object.assign(item, { due, uploading: false })
    else this.items.push({ id: this.nextId++, name, due, uploading: false })
  }

  private upload() {
    for (const item of [...this.items]) {
      if (item.due > Date.now()) continue
      // One look shows the upload under way, the next its end.
      if (!item.uploading) {
        item.uploading = true
        continue
      }
      try {
        const shown = join(this.path, item.name)
        copyFileSync(
          existsSync(shown) ? shown : join(this.cache, item.name),
          join(this.share, item.name)
        )
        rmSync(join(this.meta, item.name))
        this.items = this.items.filter((entry) => entry !== item)
      } catch {
        Object.assign(item, { uploading: false, due: Date.now() + 300_000 })
      }
    }
  }

  private answer(command: string, body: Record<string, never>) {
    const { dir = '', id, expiry, relative } = body
    if (command === 'vfs/queue')
      return {
        queue: this.items.map((item) => ({
          ...item,
          expiry: (item.due - Date.now()) / 1000
        }))
      }
    if (command === 'vfs/queue-set-expiry') {
      const item = this.items.find((entry) => entry.id === id)
      if (!item) return undefined
      item.due = (relative ? item.due : Date.now()) + expiry * 1000
      return {}
    }
    if (command === 'vfs/stats')
      return {
        opt: { CacheMode: this.cacheMode, WriteBack: this.writeBack * 1e9 },
        diskCache: { path: this.cache, pathMeta: this.meta }
      }
    if (dir === '') this.unlisted = ''
    if (dir === this.unlisted && dir)
      return { result: { [dir]: 'file does not exist' } }
    for (const entry of existsSync(join(this.share, dir))
      ? readdirSync(join(this.share, dir), { withFileTypes: true })
      : []) {
      const name = join(dir, entry.name)
      if (!entry.isFile()) continue
      const held = this.items.some((item) => item.name === name)
      if (held && existsSync(join(this.path, name))) continue
      mkdirSync(join(this.path, dir), { recursive: true })
      const from = join(held ? this.cache : this.share, name)
      spawnSync('cp', ['-p', from, join(this.path, name)])
    }
    return { result: { [dir]: 'OK' } }
  }
}

let nextPort = 5700 + (process.pid % 200)

class RcloneDrive implements Drive {
  url: string
  private child?: ChildProcess
  private readonly port = nextPort++

  constructor(
    private readonly path: string,
    private readonly share: string,
    public writeBack: number
  ) {
    this.url = `http://127.0.0.1:${this.port}`
  }

  async start() {
    mkdirSync(this.path, { recursive: true })
    this.child = spawn(
      RCLONE!,
      [
        ...['mount', `${this.share}/`, this.path, '--config', '/dev/null'],
        ...['--vfs-cache-mode', 'writes', '--cache-dir', `${this.path}-cache`],
        ...['--vfs-write-back', `${this.writeBack}s`, '--dir-cache-time', '1h'],
        ...['--rc', '--rc-no-auth', '--rc-addr', `127.0.0.1:${this.port}`],
        ...['--log-level', 'INFO', '--log-file', `${this.path}.log`]
      ],
      { stdio: 'ignore' }
    )
    await until(() => spawnSync('mountpoint', ['-q', this.path]).status === 0)
    await until(() =>
      fetch(`${this.url}/vfs/queue`, { method: 'POST' }).then(
        ({ ok }) => ok,
        () => false
      )
    )
  }

  kill() {
    this.child?.kill('SIGCONT')
    this.child?.kill('SIGKILL')
    spawnSync('fusermount3', ['-uz', this.path])
  }

  signal(name: 'SIGSTOP' | 'SIGCONT') {
    this.child?.kill(name)
  }

  save(name: string, text: string) {
    writeFileSync(join(this.path, name), text)
  }
}

type Heroic = typeof import('../smartDriveSaves') &
  typeof import('../smartDrive') &
  typeof import('../smartDriveDialogs')

export class Pc {
  readonly drive: Drive
  readonly share: string
  readonly drivePath: string
  readonly userData: string
  readonly game: GameInfo
  heroic!: Heroic
  /** Button numbers for the coming questions. Anything unexpected cancels. */
  answers: number[] = []
  questions: string[] = []
  notices: string[] = []
  /** Runs just before saves are let go. */
  beforeRelease?: () => void
  config: { smbMountPath: string; smartDrivePath: string }

  constructor(
    private readonly root: string,
    readonly name: string,
    kind: 'stand-in' | 'rclone',
    writeBack = 3.1536e8
  ) {
    this.share = join(root, `share-${name}`)
    this.drivePath = join(root, `drive-${name}`)
    this.userData = join(root, `heroic-${name}`)
    mkdirSync(this.userData)
    this.config = { smbMountPath: this.share, smartDrivePath: this.drivePath }
    this.drive = new (kind === 'rclone' ? RcloneDrive : StandInDrive)(
      this.drivePath,
      this.share,
      writeBack
    )
    this.game = makeGame(this.share)
    this.connect(true)
  }

  get standIn() {
    return this.drive as StandInDrive
  }

  connect(on: boolean) {
    rmSync(this.share, { force: true })
    symlinkSync(join(this.root, on ? 'nas' : 'gone'), this.share)
  }

  /** Starts Heroic, or starts it again after a crash. */
  async startHeroic() {
    await jest.isolateModulesAsync(async () => {
      const t = (_key: string, value: string | Record<string, string>) => {
        const values = typeof value === 'string' ? {} : value
        const text = typeof value === 'string' ? value : value.defaultValue
        return text.replace(/{{(\w+)}}/g, (_match, name) => values[name] ?? '')
      }
      jest.doMock('i18next', () => ({ __esModule: true, default: { t } }))
      jest.doMock('electron', () => ({
        dialog: {
          showMessageBox: async (box: {
            title: string
            detail: string
            defaultId: number
            cancelId: number
          }) => {
            if (box.defaultId || box.cancelId) throw new Error('unsafe default')
            this.questions.push(`${box.title}\n${box.detail}`)
            return { response: this.answers.shift() ?? 0 }
          }
        }
      }))
      jest.doMock('backend/logger', () => ({
        LogPrefix: {},
        logInfo: () => {},
        logWarning: () => {}
      }))
      jest.doMock('backend/constants/environment', () => ({ isWindows: false }))
      jest.doMock('backend/constants/paths', () => ({
        userDataPath: this.userData
      }))
      jest.doMock('backend/dialog/dialog', () => ({
        notify: ({ body }: { body: string }) => this.notices.push(body)
      }))
      jest.doMock('backend/storeManagers/sideload/electronStores', () => ({
        libraryStore: { get: () => [this.game] }
      }))
      jest.doMock('backend/shorekeeper/client', () => ({
        getShorekeeperConfig: () => this.config
      }))
      jest.doMock('backend/shorekeeper/localCopyGuard', () => ({
        isPathInsideOrEqual: (parent: string, target: string) =>
          target === parent || target.startsWith(`${parent}/`)
      }))
      jest.doMock('node:os', () => ({ hostname: () => this.name }))
      const worker = jest.requireActual<typeof import('../smartDriveWorker')>(
        '../smartDriveWorker'
      )
      jest.doMock('../smartDriveWorker', () => ({
        runSaveJob: ((job, args, timeoutMs) => {
          if (job !== 'release') return worker.runSaveJob(job, args, timeoutMs)
          this.beforeRelease?.()
          return worker.runSaveJob(
            job,
            { ...args, url: this.drive.url },
            timeoutMs
          )
        }) as typeof worker.runSaveJob
      }))
      this.heroic = {
        ...(await import('../smartDriveSaves')),
        ...(await import('../smartDrive')),
        ...(await import('../smartDriveDialogs'))
      }
    })
    callAs(this)
  }

  /** What the launcher does before the game starts. False when cancelled. */
  async play(...answers: number[]) {
    this.answers = answers
    this.questions = []
    if (!(await this.heroic.claimSavesOrAsk(this.game))) return false
    return this.heroic.prepareSmartDrive(this.game)
  }

  save(text: string, name = 'save.dat') {
    this.drive.save(`${FOLDER}/${name}`, text)
  }

  close() {
    this.heroic.closeSmartDriveGame(FOLDER)
  }

  /** One look of the background check. True once all is on the NAS. */
  look() {
    return this.heroic.settleSmartDrive(FOLDER, 0)
  }

  settle(ms = 8000) {
    return this.heroic.settleSmartDrive(FOLDER, ms)
  }

  read(name = 'save.dat') {
    return readFileSync(join(this.drivePath, FOLDER, name), 'utf-8')
  }

  hasRecord() {
    return existsSync(this.recordFile)
  }

  get recordFile() {
    return join(
      this.userData,
      'smart-drive-saves',
      `${encodeURIComponent(FOLDER)}.json`
    )
  }

  /** The kept copies of both versions, newest first. */
  kept() {
    const root = join(this.userData, 'kept-saves', encodeURIComponent(FOLDER))
    return readdirSync(root)
      .reverse()
      .map((stamp) =>
        ['this-pc', 'nas'].map((side) => {
          const file = join(root, stamp, side, FOLDER, 'save.dat')
          return existsSync(file) ? readFileSync(file, 'utf-8') : undefined
        })
      )
  }
}

// Every PC reaches its own drive under the same address. Tests let one PC act
// at a time, so it can be swapped underneath.
let current: Pc | undefined

function callAs(pc: Pc) {
  const heroic = pc.heroic as unknown as Record<string, unknown>
  for (const [name, value] of Object.entries(heroic))
    if (typeof value === 'function')
      heroic[name] = (...args: unknown[]) => {
        current = pc
        return (value as (...args: unknown[]) => unknown)(...args)
      }
}

function makeGame(share: string): GameInfo {
  return {
    app_name: FOLDER,
    title: FOLDER,
    runner: 'sideload',
    install: { executable: join(share, FOLDER, 'no-such-vn.exe') },
    shorekeeper: { id: FOLDER, mode: 'nas-direct' }
  } as unknown as GameInfo
}

export class Rig {
  readonly root = mkdtempSync(join(tmpdir(), 'smart-drive-'))
  private readonly pcs: Pc[] = []
  private readonly realFetch = global.fetch

  constructor(private readonly kind: 'stand-in' | 'rclone') {
    mkdirSync(join(this.root, 'nas', FOLDER), { recursive: true })
    writeFileSync(join(this.root, 'nas', FOLDER, 'no-such-vn.exe'), 'game')
    this.setNas('base')
    global.fetch = ((url: string, init: RequestInit) =>
      this.realFetch(
        url.replace('http://127.0.0.1:5572', current?.drive.url ?? ''),
        init
      )) as typeof fetch
  }

  async pc(name: string, writeBack?: number) {
    const pc = new Pc(this.root, name, this.kind, writeBack)
    this.pcs.push(pc)
    await pc.drive.start()
    await pc.startHeroic()
    return pc
  }

  setNas(text: string, name = 'save.dat') {
    writeFileSync(join(this.root, 'nas', FOLDER, name), text)
  }

  removeNas(name = 'save.dat') {
    unlinkSync(join(this.root, 'nas', FOLDER, name))
  }

  nas(name = 'save.dat') {
    try {
      return readFileSync(join(this.root, 'nas', FOLDER, name), 'utf-8')
    } catch {
      return undefined
    }
  }

  notes() {
    const folder = join(this.root, 'nas', '.heroic-saves')
    return existsSync(folder) ? readdirSync(folder) : []
  }

  end() {
    for (const pc of this.pcs) pc.drive.kill()
    global.fetch = this.realFetch
    rmSync(this.root, { recursive: true, force: true })
  }
}
