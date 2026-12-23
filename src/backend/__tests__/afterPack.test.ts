import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const afterPack = jest.requireActual<
  (context: {
    electronPlatformName: string
    appOutDir: string
  }) => Promise<void>
>('../../../meta/afterPack.js')

const onPosix = process.platform === 'win32' ? describe.skip : describe

onPosix('packaged file permissions', () => {
  let appOutDir: string
  const mode = (name: string) =>
    (statSync(join(appOutDir, name)).mode & 0o777).toString(8)

  beforeEach(() => {
    appOutDir = mkdtempSync(join(tmpdir(), 'heroic-after-pack-'))
    mkdirSync(join(appOutDir, 'resources'))
    chmodSync(join(appOutDir, 'resources'), 0o777)
    writeFileSync(join(appOutDir, 'heroic'), '')
    chmodSync(join(appOutDir, 'heroic'), 0o777)
    writeFileSync(join(appOutDir, 'resources', 'app.asar'), '')
    chmodSync(join(appOutDir, 'resources', 'app.asar'), 0o666)
  })

  afterEach(() => rmSync(appOutDir, { recursive: true, force: true }))

  it('lets only the owner change Linux program files', async () => {
    symlinkSync('/nonexistent/target', join(appOutDir, 'link'))
    await afterPack({ electronPlatformName: 'linux', appOutDir })
    expect(mode('.')).toBe('755')
    expect(mode('resources')).toBe('755')
    expect(mode('heroic')).toBe('755')
    expect(mode('resources/app.asar')).toBe('644')
  })

  it('leaves other platforms alone', async () => {
    await afterPack({ electronPlatformName: 'win32', appOutDir })
    expect(mode('resources/app.asar')).toBe('666')
  })
})
