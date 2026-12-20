import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  utimes,
  writeFile,
  appendFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createShorekeeperServer } from './server.mjs'

// All requests go to an ephemeral server with a disposable library.
async function fixture(t, runArchiveExtractor) {
  const root = await mkdtemp(join(tmpdir(), 'archive-audit-'))
  const libraryDir = join(root, 'library')
  const dataDir = join(root, 'data')
  await mkdir(libraryDir)
  await mkdir(dataDir)
  const token = randomUUID()
  const server = createShorekeeperServer({
    libraryDir,
    dataDir,
    token,
    runArchiveExtractor
  })
  t.after(async () => {
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    await rm(root, { recursive: true, force: true })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const request = (route, method = 'GET', body) =>
    fetch('http://127.0.0.1:' + server.address().port + '/api/' + route, {
      method,
      body,
      headers: { Authorization: 'Bearer ' + token }
    })
  async function catalog() {
    const response = await request('catalog')
    assert.equal(response.status, 200)
    return (await response.json()).items
  }
  const file = (name) => join(libraryDir, name)
  return { libraryDir, request, catalog, file }
}

test('A1. A rejected multipart upload preserves the previously stored first part', async (t) => {
  const { file, request } = await fixture(t)
  await writeFile(file('Game.7z.001'), 'original')
  const response = await request(
    'archives/Game.7z.001?extract=0&parts=2',
    'PUT',
    'replacement'
  )
  assert.equal(response.status, 400)
  assert.equal(await readFile(file('Game.7z.001'), 'utf8'), 'original')
})

test('A2. Extraction cleanup preserves a replacement with identical size and modification time', async (t) => {
  const { file, request, catalog } = await fixture(t, async (input, output) => {
    await writeFile(join(output, 'Game.exe'), 'game')
    const { mtime } = await stat(input)
    await writeFile(input + '.new', 'BBBB')
    await utimes(input + '.new', mtime, mtime)
    await rename(input + '.new', input)
  })
  await writeFile(file('Game.zip'), 'AAAA')
  await utimes(file('Game.zip'), 1700000000, 1700000000)
  const [game] = await catalog()
  await request(
    'games/' + game.id + '/extract',
    'POST',
    JSON.stringify({ deleteArchive: true })
  )
  assert.equal(
    await readFile(file('Game.zip'), 'utf8').catch((e) => e.code),
    'BBBB'
  )
})

test('A3. Finishing an in-place NAS copy updates the archive size on the next catalog request', async (t) => {
  const { file, catalog } = await fixture(t)
  await writeFile(file('Game.zip'), 'A')
  assert.equal((await catalog())[0].sizeBytes, 1)
  await appendFile(file('Game.zip'), 'BCD')
  assert.equal((await catalog())[0].sizeBytes, 4)
})

test('A4. An incomplete inner set does not publish a game or consume the outer archive', async (t) => {
  const { file, request, libraryDir } = await fixture(t, async (_, output) => {
    await writeFile(join(output, 'Game.7z.001'), 'one')
    await writeFile(join(output, 'Game.7z.003'), 'three')
  })
  const response = await request(
    'archives/Game.rar?extract=1&deleteArchive=1',
    'PUT',
    'original'
  )
  assert.equal(response.status, 400)
  assert.equal(await readFile(file('Game.rar'), 'utf8'), 'original')
  assert.deepEqual(await readdir(libraryDir), ['Game.rar'])
})

test('A5. A hidden top-level file survives unwrapping a game folder', async (t) => {
  const { file, request } = await fixture(t, async (_, output) => {
    await mkdir(join(output, 'Game'))
    await writeFile(join(output, 'Game', 'Game.exe'), 'game')
    await writeFile(join(output, '.runtime'), 'required')
  })
  const response = await request(
    'archives/Game.zip?extract=1&deleteArchive=1',
    'PUT',
    'original'
  )
  assert.equal(response.status, 200)
  assert.equal(
    await readFile(file('Game/.runtime'), 'utf8').catch((e) => e.code),
    'required'
  )
})

test('A6. A shorter upload cannot overwrite a complete volume set', async (t) => {
  const { file, request } = await fixture(t)
  for (const number of ['001', '002', '003'])
    await writeFile(file('Game.7z.' + number), 'old' + number)
  const tail = await request('archives/Game.7z.002?extract=0', 'PUT', 'new002')
  const first = await request(
    'archives/Game.7z.001?extract=0&parts=2',
    'PUT',
    'new001'
  )
  assert.ok(!first.ok || !tail.ok)
  const contents = await Promise.all(
    ['001', '002', '003'].map((n) => readFile(file('Game.7z.' + n), 'utf8'))
  )
  assert.deepEqual(contents, ['old001', 'old002', 'old003'])
})

test('preflight rejects a destination conflict and an oversized upload before receiving files', async (t) => {
  const { request, file, libraryDir } = await fixture(t)
  await mkdir(file('Existing'))
  const check = (filename, uploadBytes) =>
    request(
      'archives/preflight',
      'POST',
      JSON.stringify({ filename, uploadBytes })
    )
  assert.equal((await check('Existing.zip', 1)).status, 409)
  assert.equal((await check('New.zip', Number.MAX_SAFE_INTEGER)).status, 507)
  assert.equal((await check('New.zip', 1)).status, 200)
  assert.deepEqual(await readdir(libraryDir), ['Existing'])
})

test('an identical retry preserves the existing archive identity', async (t) => {
  const { request, file } = await fixture(t)
  await writeFile(file('Same.zip'), 'same bytes')
  const before = await stat(file('Same.zip'))
  const retry = await request(
    'archives/Same.zip?extract=0',
    'PUT',
    'same bytes'
  )
  assert.equal(retry.status, 200)
  assert.equal((await stat(file('Same.zip'))).ino, before.ino)
  const different = await request(
    'archives/Same.zip?extract=0',
    'PUT',
    'xxxx bytes'
  )
  assert.equal(different.status, 409)
  assert.equal(await readFile(file('Same.zip'), 'utf8'), 'same bytes')
})
