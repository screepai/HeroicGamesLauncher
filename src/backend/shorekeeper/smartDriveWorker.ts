import { spawn, type ChildProcess } from 'node:child_process'

// File work on the NAS runs in its own process. A share that has gone away can
// block a read for minutes, and would take Heroic's own file access with it.
const SCRIPT = `
const fs = require('node:fs/promises'), path = require('node:path')
const { createHash } = require('node:crypto')
const missing = (error) => {
  if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null
  throw error
}
async function look(file) {
  const handle = await fs.open(file, 'r').catch(missing)
  if (!handle) return null
  try {
    const { size, mtimeMs } = await handle.stat()
    const hash = createHash('sha256')
    for await (const part of handle.createReadStream({ autoClose: false })) hash.update(part)
    return { size, mtime: Math.floor(mtimeMs / 1000), hash: hash.digest('hex') }
  } finally {
    await handle.close()
  }
}
async function walk(root) {
  const entries = await fs.readdir(root, { withFileTypes: true, recursive: true }).catch(missing)
  return (entries ?? []).filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath ?? entry.path, entry.name))
}
async function each(items, run) {
  const next = items.values()
  await Promise.all(Array.from({ length: 16 }, async () => { for (const item of next) await run(item) }))
}
async function owner(file) {
  const text = await fs.readFile(file, 'utf-8').catch(missing)
  if (text === null) return null
  try {
    const { session, device } = JSON.parse(text)
    if (typeof session === 'string' && session) return { session, device: String(device ?? '') }
  } catch {}
  return { session: '?', device: '' }
}
// After a restart without the NAS, the drive can hold a save that its folder
// does not show. The cached copy is read then, if all of it is there.
async function heldFile(a, name) {
  const file = path.join(a.drive, name)
  if (await fs.stat(file).catch(missing)) return file
  const { Size, Rs } = JSON.parse(await fs.readFile(path.join(a.meta, name), 'utf-8'))
  const whole = !Size || (Rs?.length === 1 && Rs[0].Pos === 0 && Rs[0].Size === Size)
  if (!whole) throw new Error('not readable: ' + name)
  return path.join(a.cache, name)
}
const note = (a) => path.join(a.mount, '.heroic-saves', a.note)
const jobs = {
  async compare(a) {
    // Proves the share is there: on a bare mount folder every file is missing.
    await fs.stat(path.join(a.mount, a.folder))
    const files = {}
    for (const name of a.files)
      files[name] = { nas: await look(path.join(a.mount, name)), pc: await look(await heldFile(a, name)) }
    return { owner: await owner(note(a)), files }
  },
  async owner(a) {
    await fs.stat(path.join(a.mount, a.folder))
    return { owner: await owner(note(a)) }
  },
  async take(a) {
    await fs.stat(path.join(a.mount, a.folder))
    const file = note(a), before = await owner(file)
    if (before && before.device !== a.device && before.session !== a.takeOver)
      return { owner: before, taken: false }
    await fs.mkdir(path.dirname(file), { recursive: true })
    const text = JSON.stringify({ session: a.session, device: a.device })
    if (before) {
      const temporary = file + '.' + a.session
      await fs.writeFile(temporary, text)
      await fs.rename(temporary, file)
    } else {
      await fs.writeFile(file, text, { flag: 'wx' }).catch((error) => {
        if (error.code !== 'EEXIST') throw error
      })
    }
    const now = await owner(file)
    return { owner: now, before, taken: now?.session === a.session }
  },
  async drop(a) {
    await fs.stat(path.join(a.mount, a.folder))
    const file = note(a)
    if ((await owner(file))?.session === a.session) await fs.rm(file, { force: true })
    return {}
  },
  async list(a) {
    const files = {}
    await each(await walk(path.join(a.drive, a.folder)), async (file) => {
      const { size, mtimeMs } = await fs.stat(file)
      files[path.relative(a.drive, file).split(path.sep).join('/')] = [size, Math.floor(mtimeMs / 1000)]
    })
    return { files }
  },
  // The drive marks a file dirty from its first write until it is on the NAS,
  // also while a program still has it open and no upload is counted.
  async dirty(a) {
    const files = []
    await each(await walk(path.join(a.meta, a.folder)), async (file) => {
      let dirty = true
      try { dirty = JSON.parse(await fs.readFile(file, 'utf-8')).Dirty !== false } catch {}
      if (dirty) files.push(path.relative(a.meta, file).split(path.sep).join('/'))
    })
    return { files }
  },
  // Lets saves go, then stays until each is on the NAS or held again. rclone
  // repeats a failed upload every five minutes without asking, so this must
  // outlive Heroic.
  async release(a, done) {
    const call = async (command, body) => {
      const response = await fetch(a.url + '/' + command, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...a.headers },
        body: JSON.stringify(body), signal: AbortSignal.timeout(5000)
      })
      if (!response.ok) throw new Error(command + ': ' + response.status)
      return response.json()
    }
    const due = new Map(a.files.map((file) => [file.id, file.due]))
    const mine = async () =>
      ((await call('vfs/queue', {})).queue ?? []).filter(({ id }) => due.has(id))
    // Due ones start in a moment, unless other uploads keep them waiting.
    const starting = ({ expiry }) => expiry <= 0 && Date.now() < patience
    for (const { id, expiry, uploading } of await mine())
      // Written again since the check: its time was reset and it stays held.
      if (!uploading && Math.abs(Date.now() / 1000 + expiry - due.get(id)) < 0.1)
        // One that vanished must not keep the others from being watched.
        await call('vfs/queue-set-expiry', { id, expiry: -expiry - 0.1, relative: true }).catch(() => {})
    const patience = Date.now() + 5000
    let failures = 0
    for (let first = true; failures < 20; first = false) {
      try {
        const left = await mine()
        const active = left.filter((item) => item.uploading || starting(item))
        for (const item of left)
          if (!active.includes(item) && item.expiry < a.hold / 2)
            await call('vfs/queue-set-expiry', { id: item.id, expiry: a.hold })
        failures = 0
        if (first) done()
        if (!active.length) return {}
      } catch {
        // A drive that was restarted holds everything again.
        failures++
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    return {}
  },
  async keep(a) {
    for (const [name, hash] of Object.entries(a.files)) {
      const from = a.drive ? await heldFile(a, name) : path.join(a.mount, name)
      const to = path.join(a.to, name)
      await fs.mkdir(path.dirname(to), { recursive: true })
      await fs.copyFile(from, to)
      if ((await look(to)).hash !== hash) throw new Error('changed meanwhile: ' + name)
    }
    return {}
  },
  // Gives the drive the NAS version, so what it uploads later changes nothing.
  async useNas(a) {
    // Without the share, every file would look gone from the NAS.
    await fs.stat(path.join(a.mount, a.folder))
    const versions = []
    for (const [name, hash] of Object.entries(a.files)) {
      const from = path.join(a.mount, name)
      const data = hash ? await fs.readFile(from) : null
      const same = data ? createHash('sha256').update(data).digest('hex') === hash : !(await look(from))
      if (!same) throw new Error('changed meanwhile: ' + name)
      versions.push([path.join(a.drive, name), data])
    }
    for (const [to, data] of versions) {
      // The drive forgets a held file only if its folder shows it.
      await fs.mkdir(path.dirname(to), { recursive: true })
      await fs.writeFile(to, data ?? '')
      if (!data) await fs.rm(to)
    }
    return {}
  }
}
let input = ''
process.stdin.on('data', (part) => (input += part)).on('end', async () => {
  let answered = false
  const answer = (result, then) => {
    if (answered) return then?.()
    answered = true
    process.stdout.write(JSON.stringify(result), then)
  }
  const end = () => process.exit(0)
  try {
    const args = JSON.parse(input)
    const ok = await jobs[args.job](args, () => answer({ ok: {} }))
    answer({ ok }, end)
  } catch (error) {
    answer({ error: String(error) }, end)
  }
})`

export type SaveFile = { size: number; mtime: number; hash: string } | null
export type SaveOwner = { session: string; device: string } | null

/** The drive, and the folders its cache keeps file contents and states in. */
export type DrivePaths = { drive: string; cache: string; meta: string }

type Folder = { mount: string; folder: string; note: string }
type Jobs = {
  compare: [
    Folder & DrivePaths & { files: string[] },
    { owner: SaveOwner; files: Record<string, { nas: SaveFile; pc: SaveFile }> }
  ]
  owner: [Folder, { owner: SaveOwner }]
  take: [
    Folder & { session: string; device: string; takeOver?: string },
    { owner: SaveOwner; before?: SaveOwner; taken: boolean }
  ]
  drop: [Folder & { session: string }, object]
  list: [
    { drive: string; folder: string },
    { files: Record<string, [size: number, mtime: number]> }
  ]
  dirty: [{ meta: string; folder: string }, { files: string[] }]
  release: [
    {
      url: string
      headers: Record<string, string>
      hold: number
      files: { id: number; due: number }[]
    },
    object
  ]
  keep: [
    (DrivePaths | { mount: string }) & {
      to: string
      files: Record<string, string>
    },
    object
  ]
  useNas: [
    {
      mount: string
      folder: string
      drive: string
      files: Record<string, string>
    },
    object
  ]
}

// Jobs that ran out of time and could not be ended yet.
const stuck = new Set<ChildProcess>()

/** Resolves undefined when the job failed or the NAS did not answer in time. */
export function runSaveJob<J extends keyof Jobs>(
  job: J,
  args: Jobs[J][0],
  timeoutMs = 20_000
): Promise<Jobs[J][1] | undefined> {
  if (stuck.size > 2) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', SCRIPT], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      stdio: ['pipe', 'pipe', 'ignore'],
      windowsHide: true,
      detached: job === 'release'
    })
    let output = ''
    const timer = setTimeout(() => {
      resolve(undefined)
      // This one must see its uploads through.
      if (job === 'release') return
      stuck.add(child)
      child.kill('SIGKILL')
    }, timeoutMs)
    child.stdout.on('data', (part) => {
      output += String(part)
      // It answers once and keeps running.
      if (job === 'release') finish()
    })
    child.stdin.on('error', () => {})
    child.once('error', () => {
      clearTimeout(timer)
      resolve(undefined)
    })
    const finish = () => {
      clearTimeout(timer)
      stuck.delete(child)
      try {
        resolve((JSON.parse(output) as { ok?: Jobs[J][1] }).ok)
      } catch {
        resolve(undefined)
      }
    }
    child.once('close', finish)
    if (job === 'release') child.unref()
    child.stdin.end(JSON.stringify({ job, ...args }))
  })
}
