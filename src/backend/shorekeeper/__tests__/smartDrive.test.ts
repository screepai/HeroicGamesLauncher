import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { join } from 'node:path'
import { FOLDER, RCLONE, Rig, sleep, until, type Pc } from './smartDriveRig'

const SHORT = 'may have newer saves of'
const DIFFERENT = 'have different saves of'
const OFFLINE = 'The NAS cannot be reached'
const UNCHECKED = 'Your latest saves may not be on the NAS'
const USE_NAS = 1
const USE_PC = 2

jest.setTimeout(60_000)

/** Plays, saves and closes with the NAS connected. */
async function session(pc: Pc, text: string, ...answers: number[]) {
  expect(await pc.play(...answers)).toBe('smart')
  pc.save(text)
  pc.close()
}

const kinds = RCLONE ? (['stand-in', 'rclone'] as const) : ['stand-in' as const]

describe.each(kinds)('saves on two PCs (%s)', (kind) => {
  let rig: Rig
  beforeEach(() => {
    rig = new Rig(kind)
  })
  afterEach(() => rig.end())

  it('uploads a save soon after it was written, then leaves nothing behind', async () => {
    const a = await rig.pc('A')
    expect(await a.play()).toBe('smart')
    expect(rig.notes()).toHaveLength(1)
    a.save('one')
    await until(async () => (await a.look()) && rig.nas() === 'one')
    expect(rig.notes()).toHaveLength(1)
    a.save('two')
    a.close()
    expect(await a.settle()).toBe(true)
    expect(rig.nas()).toBe('two')
    expect(rig.notes()).toEqual([])
    expect(a.hasRecord()).toBe(false)
    expect(a.questions).toEqual([])
  })

  it('never mistakes its own quick saves for those of another PC', async () => {
    const a = await rig.pc('A')
    await a.play()
    const last = kind === 'rclone' ? 40 : 16
    let playing = true
    const looking = (async () => {
      while (playing) {
        await a.look()
        await sleep(100)
      }
    })()
    for (let i = 0; i < last; i++) {
      a.save(`line ${i}`)
      await sleep(i % 4 ? 70 : 1500 + i * 5)
    }
    playing = false
    await looking
    a.close()
    expect(await a.settle()).toBe(true)
    expect(rig.nas()).toBe(`line ${last - 1}`)
    expect(a.notices).toEqual([])
  })

  describe('after A saved while the NAS was gone and B played on', () => {
    let a: Pc, b: Pc
    beforeEach(async () => {
      a = await rig.pc('A')
      b = await rig.pc('B')
      await a.play()
      a.connect(false)
      a.save('older from A')
      a.close()
      expect(await a.settle(1500)).toBe(false)

      // B is told, and does nothing unless its user insists.
      expect(await b.play()).toBe(false)
      expect(b.questions).toEqual([expect.stringContaining(SHORT)])
      await session(b, 'newer from B', 1)
      expect(await b.settle()).toBe(true)
      expect(rig.nas()).toBe('newer from B')
    })

    it.each([
      'as it was',
      'both restarted',
      ...(RCLONE ? ['Heroic restarted', 'drive restarted'] : [])
    ])('keeps the newer save when A comes back: %s', async (how) => {
      if (how === 'drive restarted' || how === 'both restarted') {
        a.drive.kill()
        await a.drive.start()
      }
      if (how === 'Heroic restarted' || how === 'both restarted')
        await a.startHeroic()
      a.connect(true)
      expect(await a.settle()).toBe(false)
      await sleep(500)
      await a.look()
      expect(rig.nas()).toBe('newer from B')
      expect(a.notices).toEqual([expect.stringContaining('different saves')])

      // Cancel leaves both alone, as often as it is chosen.
      expect(await a.play()).toBe(false)
      expect(a.questions).toEqual([expect.stringContaining(DIFFERENT)])
      expect(rig.nas()).toBe('newer from B')

      expect(await a.play(USE_NAS)).toBe('smart')
      expect(a.read()).toBe('newer from B')
      expect(rig.nas()).toBe('newer from B')
      expect(a.kept()).toEqual([['older from A', 'newer from B']])
    })

    it('continues with the NAS saves and keeps both versions', async () => {
      a.connect(true)
      expect(await a.play(USE_NAS)).toBe('smart')
      expect(a.read()).toBe('newer from B')
      expect(rig.nas()).toBe('newer from B')
      expect(a.kept()).toEqual([['older from A', 'newer from B']])
      a.save('next from A')
      a.close()
      expect(await a.settle()).toBe(true)
      expect(rig.nas()).toBe('next from A')
    })

    it('continues with the saves of this PC and keeps both versions', async () => {
      a.connect(true)
      expect(await a.play(USE_PC)).toBe('smart')
      expect(rig.nas()).toBe('older from A')
      expect(a.kept()).toEqual([['older from A', 'newer from B']])
    })

    it('asks again when the NAS changed after the question', async () => {
      a.connect(true)
      expect(await a.settle()).toBe(false)
      const shown = a.heroic.getSaveConflict(FOLDER)!
      rig.setNas('even newer')
      // A background check sees the new one while the question is open.
      await a.look()
      await sleep(720)
      await a.look()
      for (const use of ['pc', 'nas'] as const)
        expect(
          await a.heroic.resolveSaveConflict(FOLDER, use, shown)
        ).toBeUndefined()
      expect(rig.nas()).toBe('even newer')
    })

    it('never removes a save the NAS got after the question', async () => {
      a.save('slot of A', 'slot2.dat')
      a.connect(true)
      expect(await a.settle()).toBe(false)
      await sleep(720)
      await a.look()
      const shown = a.heroic.getSaveConflict(FOLDER)!
      expect(Object.keys(shown.files)).toContain(`${FOLDER}/slot2.dat`)
      rig.setNas('slot of B', 'slot2.dat')
      expect(
        await a.heroic.resolveSaveConflict(FOLDER, 'nas', shown)
      ).toBeUndefined()
      expect(rig.nas('slot2.dat')).toBe('slot of B')

      // The share alone drops out, so everything looks gone from the NAS.
      const record = JSON.parse(readFileSync(a.recordFile, 'utf8'))
      writeFileSync(
        a.recordFile,
        JSON.stringify({ ...record, mount: `${record.mount}-gone` })
      )
      const { [`${FOLDER}/slot2.dat`]: slot } = shown.files
      expect(
        await a.heroic.resolveSaveConflict(FOLDER, 'nas', {
          ...shown,
          files: { [`${FOLDER}/slot2.dat`]: slot }
        })
      ).toBeUndefined()
      expect(rig.nas('slot2.dat')).toBe('slot of B')
    })
  })

  it.each(['A', 'B'])(
    'is safe when both saved without the NAS and %s returns first',
    async (first) => {
      const pcs = [await rig.pc('A'), await rig.pc('B')]
      for (const pc of pcs) {
        await pc.play()
        pc.close()
        await pc.settle()
        pc.connect(false)
        expect(await pc.play(1)).toBe('smart')
        expect(pc.questions).toEqual([expect.stringContaining(OFFLINE)])
        pc.save(`from ${pc.name}`)
        pc.close()
      }
      const [early, late] = first === 'A' ? pcs : pcs.reverse()
      early.connect(true)
      expect(await early.settle()).toBe(true)
      expect(rig.nas()).toBe(`from ${early.name}`)
      late.connect(true)
      expect(await late.settle()).toBe(false)
      await sleep(300)
      expect(rig.nas()).toBe(`from ${early.name}`)
      expect(await late.play(USE_PC)).toBe('smart')
      expect(rig.nas()).toBe(`from ${late.name}`)
      expect(late.kept()).toEqual([[`from ${late.name}`, `from ${early.name}`]])
    }
  )

  it('uploads by itself after an outage when nobody else played', async () => {
    const a = await rig.pc('A')
    await a.play()
    a.connect(false)
    a.save('during the outage')
    a.close()
    expect(await a.settle(1500)).toBe(false)
    a.drive.kill()
    await a.drive.start()
    await a.startHeroic()
    a.connect(true)
    expect(await a.settle()).toBe(true)
    expect(rig.nas()).toBe('during the outage')
    expect(rig.notes()).toEqual([])
    expect(a.notices).toEqual([])
  })

  it('holds a save again when the NAS drops out during its upload, even without Heroic', async () => {
    const a = await rig.pc('A')
    await a.play()
    a.save('older from A')
    a.close()
    a.beforeRelease = () => a.connect(false)
    await a.look()
    await sleep(720)
    await a.look()
    // From here on nothing calls into Heroic: it has crashed.
    const held = async () => {
      const { queue } = (await (
        await fetch(`${a.drive.url}/vfs/queue`, { method: 'POST', body: '{}' })
      ).json()) as { queue: { expiry: number; uploading: boolean }[] }
      return queue.length === 1 && queue[0].expiry > 1e8 && !queue[0].uploading
    }
    await until(held)
    rig.setNas('newer from B')
    a.connect(true)
    await sleep(500)
    expect(rig.nas()).toBe('newer from B')
    a.beforeRelease = undefined
    await a.startHeroic()
    expect(await a.settle()).toBe(false)
    expect(rig.nas()).toBe('newer from B')
  })

  it('does not trust a game that another PC took over and finished', async () => {
    const a = await rig.pc('A')
    const b = await rig.pc('B')
    await a.play()
    // A sleeps with the game open. B plays and does not touch this file.
    expect(await b.play(1)).toBe('smart')
    b.save('from B', 'other.dat')
    b.close()
    expect(await b.settle()).toBe(true)
    await a.heroic.warnAboutTakenGames()
    expect(a.notices).toEqual([expect.stringContaining('another PC')])
    a.save('from A')
    a.close()
    expect(await a.settle()).toBe(false)
    expect(rig.nas()).toBe('base')
  })

  it('compares held saves whose record is lost or damaged', async () => {
    const a = await rig.pc('A')
    await a.play()
    a.connect(false)
    a.save('older from A')
    a.close()
    await a.look()
    writeFileSync(a.recordFile, '{"mou')
    rig.setNas('newer from B')
    a.connect(true)
    await a.startHeroic()
    expect(await a.settle()).toBe(false)
    expect(await a.play()).toBe(false)
    expect(a.questions).toEqual([expect.stringContaining(DIFFERENT)])
    expect(rig.nas()).toBe('newer from B')
    // Equal contents need no question.
    rig.setNas('older from A')
    expect(await a.play()).toBe('smart')
  })

  it('asks before older saves are used while the drive is off', async () => {
    const a = await rig.pc('A')
    await a.play()
    a.connect(false)
    a.save('older from A')
    a.close()
    await a.look()
    a.drive.kill()
    a.connect(true)
    expect(await a.play()).toBe(false)
    expect(a.questions).toEqual([expect.stringContaining(UNCHECKED)])
    // Playing from the share must not hide what the drive still holds.
    expect(await a.play(1)).toBe('share')
    rig.setNas('newer from the share')
    await a.drive.start()
    a.close()
    expect(await a.settle()).toBe(true)
    expect(await a.play()).toBe(false)
    expect(a.questions).toEqual([expect.stringContaining(DIFFERENT)])
    expect(rig.nas()).toBe('newer from the share')
  })

  it('uploads a save the game deleted before writing it again', async () => {
    const a = await rig.pc('A')
    await a.play()
    rig.removeNas()
    a.save('rewritten')
    a.close()
    expect(await a.settle()).toBe(true)
    expect(rig.nas()).toBe('rewritten')
  })

  it('asks about a held file the NAS no longer has, once nobody knows why', async () => {
    const a = await rig.pc('A')
    await a.play()
    a.connect(false)
    a.save('old slot', 'slot2.dat')
    a.close()
    await a.look()
    a.drive.kill()
    await a.drive.start()
    await a.startHeroic()
    rmSync(a.recordFile)
    a.connect(true)
    expect(await a.play()).toBe(false)
    expect(a.questions).toEqual([expect.stringContaining(DIFFERENT)])
    expect(rig.nas('slot2.dat')).toBeUndefined()
    // The drive does not even show this file, and must still let go of it.
    if (kind !== 'rclone') return
    expect(await a.play(USE_NAS)).toBe('smart')
    expect(a.questions).toHaveLength(1)
    expect(rig.nas('slot2.dat')).toBeUndefined()
  })

  it('lets no earlier check release saves the user just set aside', async () => {
    const a = await rig.pc('A')
    await a.play()
    a.save('held')
    a.close()
    await a.look()
    await sleep(720)
    const releases = jest.fn()
    a.beforeRelease = releases
    // The background check is comparing while the user decides.
    const check = a.look()
    const claim = a.heroic.claimSaves(a.game, { aside: true })
    await Promise.all([check, claim])
    const released = releases.mock.calls.length
    rig.setNas('played from the share')
    await a.look()
    await sleep(720)
    await a.look()
    expect(releases).toHaveBeenCalledTimes(released)
    if (released) await sleep(300)
    expect((await claim).state).toBe('ready')
  })

  it('stays on the share when the drive uploads by itself', async () => {
    const a = await rig.pc('A', 2)
    expect(await a.play()).toBe('share')
    expect(a.heroic.toSmartDrivePath(FOLDER, a.share)).toBe(a.share)
    a.close()
    expect(await a.settle()).toBe(true)
    expect(rig.notes()).toEqual([])
  })

  if (kind === 'rclone') {
    it('shows the overwrite this prevents', async () => {
      const a = await rig.pc('A', 1)
      const b = await rig.pc('B', 1)
      for (const pc of [a, b])
        readFileSync(join(pc.drivePath, FOLDER, 'save.dat'))
      a.connect(false)
      a.save('older from A')
      await sleep(400)
      b.save('newer from B')
      await until(() => rig.nas() === 'newer from B')
      a.connect(true)
      await until(() => rig.nas() === 'older from A', 40_000)
    })

    it('keeps the newer save when A slept through it', async () => {
      const a = await rig.pc('A')
      const b = await rig.pc('B')
      await a.play()
      a.save('older from A')
      a.drive.signal!('SIGSTOP')
      await session(b, 'newer from B', 1)
      expect(await b.settle()).toBe(true)
      a.drive.signal!('SIGCONT')
      a.close()
      expect(await a.settle()).toBe(false)
      expect(rig.nas()).toBe('newer from B')
    })
  } else {
    it('waits for a save that is still open', async () => {
      const a = await rig.pc('A')
      await a.play()
      a.standIn.markDirty(`${FOLDER}/save.dat`)
      a.close()
      expect(await a.settle(1000)).toBe(false)
      expect(rig.notes()).toHaveLength(1)
      a.save('closed now')
      expect(await a.settle()).toBe(true)
      expect(rig.nas()).toBe('closed now')
    })
  }
})

describe('smart NAS drive', () => {
  let rig: Rig
  let a: Pc
  beforeEach(async () => {
    rig = new Rig('stand-in')
    a = await rig.pc('A')
  })
  afterEach(() => rig.end())

  it('maps the paths of a game that launches from the drive', async () => {
    expect(await a.play()).toBe('smart')
    const { executable } = a.game.install
    expect(a.heroic.toSmartDrivePath(FOLDER, executable!)).toBe(
      join(a.drivePath, FOLDER, 'no-such-vn.exe')
    )
    expect(a.heroic.toSmartDrivePath(FOLDER, '/elsewhere/game.exe')).toBe(
      '/elsewhere/game.exe'
    )
    a.close()
    expect(a.heroic.toSmartDrivePath(FOLDER, executable!)).toBe(executable)
  })

  it('finds a game that was added to the NAS a moment ago', async () => {
    a.standIn.unlisted = FOLDER
    expect(await a.play()).toBe('smart')
    expect(
      a.standIn.calls.filter((call) => call === 'vfs/refresh')
    ).toHaveLength(3)
  })

  it('leaves local copies and PCs without a drive alone', async () => {
    a.game.shorekeeper!.mode = 'cached'
    expect(await a.play()).toBe('share')
    a.game.shorekeeper!.mode = 'nas-direct'
    a.config.smartDrivePath = ''
    expect(await a.play()).toBe('share')
    expect(await a.settle(0)).toBe(true)
    expect(a.standIn.calls).toEqual([])
    expect(rig.notes()).toEqual([])
  })

  it('uses the share when the drive is off and holds nothing', async () => {
    a.drive.kill()
    expect(await a.play()).toBe('share')
    a.close()
    expect(await a.settle()).toBe(true)
    expect(rig.notes()).toEqual([])
  })

  it('blocks a copy played from this PC while saves of it are held', async () => {
    await a.play()
    a.save('held')
    a.close()
    a.drive.kill()
    a.game.shorekeeper!.mode = 'cached'
    expect(await a.play()).toBe(false)
    expect(a.questions).toEqual([expect.stringContaining(UNCHECKED)])
    expect(await a.play(1)).toBe('share')
  })

  it('checks games an older Heroic still listed as waiting', async () => {
    const list = join(a.userData, 'smart-drive-pending.json')
    writeFileSync(list, 'damaged')
    a.save('held')
    rig.setNas('newer')
    expect(await a.play()).toBe(false)
    expect(a.questions).toEqual([expect.stringContaining(DIFFERENT)])
    expect(existsSync(list)).toBe(false)
  })

  it('does not start when it cannot remember the game', async () => {
    mkdirSync(`${a.recordFile}.tmp`, { recursive: true })
    expect(await a.play()).toBe(false)
    expect(a.questions).toEqual([expect.stringContaining(UNCHECKED)])
  })

  it('treats a damaged note as a game played elsewhere', async () => {
    const folder = join(rig.root, 'nas', '.heroic-saves')
    mkdirSync(folder)
    writeFileSync(join(folder, `${encodeURIComponent(FOLDER)}.json`), '{"se')
    expect(await a.play()).toBe(false)
    expect(a.questions).toEqual([expect.stringContaining(SHORT)])
    expect(await a.play(1)).toBe('smart')
  })
})
