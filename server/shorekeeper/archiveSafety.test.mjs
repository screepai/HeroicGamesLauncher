import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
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
async function fixture(t, runArchiveExtractor, detectEngine) {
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
    runArchiveExtractor,
    detectEngine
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
  return { libraryDir, request, catalog, file, dataDir }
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
  const check = (filename, uploadBytes, reviewFolders) =>
    request(
      'archives/preflight',
      'POST',
      JSON.stringify({ filename, uploadBytes, reviewFolders })
    )
  assert.equal((await check('Existing.zip', 1)).status, 409)
  assert.equal((await check('Existing.zip', 1, true)).status, 200)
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

test('Folder review publishes only the chosen tree and keeps a shared original', async (t) => {
  const { file, request, catalog } = await fixture(t, async (_, dir) => {
    const game = join(dir, 'wrapper', 'ゲーム')
    await mkdir(game, { recursive: true })
    await writeFile(join(dir, 'credits.txt'), 'credits')
    await writeFile(join(game, 'play.exe'), 'play')
    await writeFile(join(game, '.settings'), 'save')
  })
  await writeFile(file('[Ryuugames] RY-test.rar'), 'original')
  const [archive] = await catalog()
  const response = await request(
    'games/' + archive.id + '/prepare-extraction',
    'POST',
    '{}'
  )
  assert.equal(response.status, 200)
  const { review } = await response.json()
  assert.deepEqual(
    review.folders.map((f) => [f.relativePath, f.files]),
    [
      ['', 3],
      ['wrapper', 2],
      ['wrapper/ゲーム', 2]
    ]
  )
  assert.equal(review.folders[0].executable, 'wrapper/ゲーム/play.exe')
  assert.deepEqual(
    (await catalog()).map((g) => g.id),
    [archive.id]
  )
  const publish = (relativePath, destinationName) =>
    request(
      'archives/reviews/' + review.id,
      'POST',
      JSON.stringify({ relativePath, destinationName })
    )
  await mkdir(file('Taken'))
  for (const [root, name, status] of [
    ['..', 'Game', 400],
    ['', '../bad', 400],
    ['', ' .x', 400],
    ['', 'NUL', 400],
    ['', 'taken', 409]
  ]) {
    assert.equal((await publish(root, name)).status, status)
  }
  const res = await publish('wrapper/ゲーム', 'Game')
  assert.equal(res.status, 200)
  const { game } = await res.json()
  assert.equal(game.executableRelPath, 'play.exe')
  assert.equal(game.relativePath, 'Game')
  assert.deepEqual((await readdir(file('Game'))).sort(), [
    '.settings',
    'play.exe'
  ])
  assert.equal(await readFile(file(archive.relativePath), 'utf8'), 'original')
  // A timed-out response can be replayed without moving or deleting files again.
  const retry = await publish('wrapper/ゲーム', 'Game')
  assert.equal(retry.status, 200)
  assert.equal((await retry.json()).game.id, game.id)
  assert.equal((await publish('', 'Other')).status, 409)
  assert.equal(await readFile(file('Game/play.exe'), 'utf8'), 'play')
})

test('Folder review can be discarded or rename a flat game without re-extracting', async (t) => {
  const { file, request, catalog, libraryDir } = await fixture(
    t,
    async (_, dir) => writeFile(join(dir, 'Game.exe'), 'game')
  )
  await writeFile(file('release.zip'), 'zip')
  const [archive] = await catalog()
  const prepare = async () =>
    (
      await (
        await request(
          'games/' + archive.id + '/prepare-extraction',
          'POST',
          JSON.stringify({ deleteArchive: true })
        )
      ).json()
    ).review
  const first = await prepare()
  assert.equal(
    (await request('archives/reviews/' + first.id, 'DELETE')).status,
    200
  )
  assert.deepEqual(await readdir(libraryDir), ['release.zip'])
  const second = await prepare()
  const result = await request(
    'archives/reviews/' + second.id,
    'POST',
    JSON.stringify({ relativePath: '', destinationName: 'New Name' })
  )
  assert.equal(result.status, 200)
  assert.deepEqual(await readdir(libraryDir), ['New Name'])
  assert.equal(await readFile(file('New Name/Game.exe'), 'utf8'), 'game')
})

test('A renamed game can keep its original catalog ID and new executable path', async (t) => {
  const { file, catalog, dataDir } = await fixture(t)
  await mkdir(file('wrapper/game'), { recursive: true })
  await writeFile(file('wrapper/game/play.exe'), 'play')
  const [before] = await catalog()
  await rename(file('wrapper/game'), file('Game'))
  await rm(file('wrapper'), { recursive: true })
  await writeFile(
    join(dataDir, 'catalog-launchers.json'),
    JSON.stringify({
      Game: [{ idFromFolder: 'wrapper', executable: 'play.exe' }]
    })
  )
  const [after] = await catalog()
  assert.equal(after.id, before.id)
  assert.equal(after.relativePath, 'Game')
  assert.equal(after.executableRelPath, 'play.exe')
  await mkdir(file('wrapper'))
  await writeFile(file('wrapper/another.exe'), 'new game')
  const items = await catalog()
  assert.equal(items.length, 2)
  assert.notEqual(
    items.find((game) => game.relativePath === 'wrapper').id,
    before.id
  )
})

test('a changed archive cannot publish an outdated review or delete the replacement', async (t) => {
  const { file, request, catalog } = await fixture(t, async (_, dir) =>
    writeFile(join(dir, 'play.exe'), 'old')
  )
  await writeFile(file('Game.zip'), 'original')
  const [archive] = await catalog()
  const prepare = () =>
    request(
      'games/' + archive.id + '/prepare-extraction',
      'POST',
      JSON.stringify({ deleteArchive: true })
    )
  const { review } = await (await prepare()).json()
  await writeFile(file('replacement'), 'replaced')
  await rename(file('replacement'), file('Game.zip'))
  const result = await request(
    'archives/reviews/' + review.id,
    'POST',
    JSON.stringify({ relativePath: '', destinationName: 'Game' })
  )
  assert.equal(result.status, 409)
  assert.equal(await readFile(file('Game.zip'), 'utf8'), 'replaced')
  assert.equal(
    (await catalog()).some((game) => !game.isArchive),
    false
  )
  await request('archives/reviews/' + review.id, 'DELETE')
})

test('concurrent review requests do not unpack the same archive twice', async (t) => {
  let unpacked = 0
  let release
  const gate = new Promise((resolve) => {
    release = resolve
  })
  const { file, request, catalog } = await fixture(t, async (_, dir) => {
    unpacked++
    if (unpacked === 1) await gate
    await writeFile(join(dir, 'play.exe'), 'data')
  })
  await writeFile(file('Game.zip'), 'original')
  const [archive] = await catalog()
  const prepare = () =>
    request('games/' + archive.id + '/prepare-extraction', 'POST', '{}')
  const pending = [prepare(), prepare()]
  try {
    assert.equal((await Promise.race(pending)).status, 409)
  } finally {
    release()
  }
  const responses = await Promise.all(pending)
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409])
  assert.equal(unpacked, 1)
  const { review } = await responses.find((r) => r.status === 200).json()
  await request('archives/reviews/' + review.id, 'DELETE')
  const retry = await prepare()
  assert.equal(retry.status, 200)
  await request('archives/reviews/' + (await retry.json()).review.id, 'DELETE')
})

test('a newly arrived split volume invalidates a pending selection', async (t) => {
  const { file, request, catalog, libraryDir } = await fixture(
    t,
    async (_, dir) => {
      await writeFile(join(dir, 'play.exe'), 'game')
    }
  )
  await writeFile(file('Game.7z.001'), 'start')
  const [archive] = await catalog()
  const { review } = await (
    await request(
      'games/' + archive.id + '/prepare-extraction',
      'POST',
      JSON.stringify({ deleteArchive: true })
    )
  ).json()
  await writeFile(file('Game.7z.002'), 'end')
  const response = await request(
    'archives/reviews/' + review.id,
    'POST',
    JSON.stringify({ relativePath: '', destinationName: 'Game' })
  )
  assert.equal(response.status, 409)
  await request('archives/reviews/' + review.id, 'DELETE')
  assert.deepEqual((await readdir(libraryDir)).sort(), [
    'Game.7z.001',
    'Game.7z.002'
  ])
})

test('failed catalog detection leaves a review retryable and the original untouched', async (t) => {
  let fail = true
  const { file, request, catalog, libraryDir } = await fixture(
    t,
    async (_, dir) => {
      await writeFile(join(dir, 'play.exe'), 'game')
    },
    async () => {
      if (fail) throw new Error('test detection failure')
      return { engine: null, isVnEngine: false }
    }
  )
  await writeFile(file('Novel.zip'), 'data')
  const [archive] = await catalog()
  const { review } = await (
    await request(
      'games/' + archive.id + '/prepare-extraction',
      'POST',
      JSON.stringify({ deleteArchive: true })
    )
  ).json()
  const publish = () =>
    request(
      'archives/reviews/' + review.id,
      'POST',
      JSON.stringify({ relativePath: '', destinationName: 'Novel' })
    )
  assert.equal((await publish()).status, 500)
  assert.equal(await readFile(file('Novel.zip'), 'utf8'), 'data')
  assert.equal((await readdir(libraryDir)).includes('Novel'), false)
  fail = false
  assert.equal((await publish()).status, 200)
  assert.deepEqual(await readdir(libraryDir), ['Novel'])
})

test('only a requested verification manifest reads and returns file contents as digests', async (t) => {
  const { file, request, catalog } = await fixture(t)
  await mkdir(file('Sample'))
  const exe = file('Sample/play.exe')
  const manifest = async (verify) =>
    (
      await request(
        'games/' +
          (await catalog())[0].id +
          '/manifest' +
          (verify ? '?verify=1' : '')
      )
    ).json()
  await writeFile(exe, 'game')
  assert.equal((await manifest(false)).files[0].sha256, undefined)
  for (const bytes of ['game', 'edit']) {
    await writeFile(exe, bytes)
    await utimes(exe, 1700000000, 1700000000)
    const actual = (await manifest(true)).files[0].sha256
    assert.equal(actual, createHash('sha256').update(bytes).digest('hex'))
  }
})

test('upload finalization returns the catalog identity for renamed and multi-launcher games', async (t) => {
  const { file, catalog, request, dataDir } = await fixture(t)
  await mkdir(file('old'))
  await writeFile(file('old/play.exe'), 'play')
  await writeFile(file('old/bonus.exe'), 'bonus')
  const [before] = await catalog()
  await rename(file('old'), file('New'))
  await writeFile(
    join(dataDir, 'catalog-launchers.json'),
    JSON.stringify({
      New: [
        { idFromFolder: 'old', title: 'Main', executable: 'play.exe' },
        { title: 'Bonus', executable: 'bonus.exe' }
      ]
    })
  )
  const items = await catalog()
  const bonus = items.find((x) => x.title === 'Bonus')
  const finalize = (gameId) =>
    request(
      'games/upload-finalize',
      'POST',
      JSON.stringify({ folderName: 'New', gameId })
    )
  const first = await (await finalize()).json()
  assert.equal(first.game.id, before.id)
  assert.equal(first.game.executableRelPath, 'play.exe')
  const second = await (await finalize(bonus.id)).json()
  assert.equal(second.game.id, bonus.id)
  assert.equal(second.game.executableRelPath, 'bonus.exe')
  assert.equal((await finalize('other-game')).status, 409)
  await rm(file('New/play.exe'))
  assert.equal((await finalize(before.id)).status, 409)
})
