import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  link,
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  writeFile
} from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { detectFolderEngine } from './engine.mjs'
import { createShorekeeperServer, ensureToken } from './server.mjs'

async function startTestServer(extraOptions = {}) {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'shorekeeper-test-'))
  const libraryDir = path.join(tmpRoot, 'vns')
  const dataDir = path.join(tmpRoot, 'data')
  await mkdir(path.join(libraryDir, 'Clannad', 'data'), { recursive: true })
  await writeFile(
    path.join(libraryDir, 'Clannad', 'clannad.exe'),
    Buffer.from('FAKE-EXE-CONTENT-0123456789')
  )
  await writeFile(
    path.join(libraryDir, 'Clannad', 'uninstall.exe'),
    Buffer.from('UNINSTALLER')
  )
  await writeFile(
    path.join(libraryDir, 'Clannad', 'data', 'script.bin'),
    Buffer.from('ABCDEFGHIJ0123456789')
  )
  await writeFile(
    path.join(libraryDir, 'Saya no Uta.zip'),
    Buffer.from('PK-FAKE-ZIP')
  )

  const token = await ensureToken(dataDir)
  const server = createShorekeeperServer({
    libraryDir,
    dataDir,
    token,
    hostName: 'shorekeeper-test',
    smbShareHint: '//shorekeeper/vns',
    ...extraOptions
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`

  return {
    baseUrl,
    token,
    libraryDir,
    dataDir,
    tmpRoot,
    close: async () => {
      server.closeAllConnections?.()
      await new Promise((resolve) => server.close(resolve))
      await rm(tmpRoot, { recursive: true, force: true })
    }
  }
}

test('auth: public ping, protected health rejects missing/invalid token and accepts valid token', async () => {
  const ctx = await startTestServer()
  try {
    const pingRes = await fetch(`${ctx.baseUrl}/api/ping`)
    assert.equal(pingRes.status, 200)

    const unauth = await fetch(`${ctx.baseUrl}/api/health`)
    assert.equal(unauth.status, 401)

    const wrong = await fetch(`${ctx.baseUrl}/api/health`, {
      headers: { Authorization: 'Bearer wrong-token' }
    })
    assert.equal(wrong.status, 401)

    const ok = await fetch(`${ctx.baseUrl}/api/health`, {
      headers: { Authorization: `Bearer ${ctx.token}` }
    })
    assert.equal(ok.status, 200)
    const body = await ok.json()
    assert.equal(body.ok, true)
    assert.equal(body.hostName, 'shorekeeper-test')
    assert.equal(body.libraryCount, 2)
  } finally {
    await ctx.close()
  }
})

test('live catalog skips unchanged responses and tracks launcher changes without a restart', async () => {
  const ctx = await startTestServer()
  try {
    const headers = { Authorization: 'Bearer ' + ctx.token }
    const url = ctx.baseUrl + '/api/catalog?live=1'
    assert.equal((await fetch(url)).status, 401)
    const first = await fetch(url, { headers })
    assert.equal((await first.json()).items.length, 2)
    const etag = first.headers.get('etag')
    assert.ok(etag)
    headers['If-None-Match'] = etag
    assert.equal((await fetch(url, { headers })).status, 304)
    await writeFile(
      path.join(ctx.dataDir, 'catalog-launchers.json'),
      JSON.stringify({
        Clannad: [{ title: 'Revised', executable: 'clannad.exe' }]
      })
    )
    const changed = await fetch(url, { headers })
    assert.equal(changed.status, 200)
    assert.notEqual(changed.headers.get('etag'), etag)
    assert.ok(
      (await changed.json()).items.some((item) => item.title === 'Revised')
    )
    await rm(ctx.libraryDir, { recursive: true })
    assert.equal((await fetch(url, { headers })).status, 503)
  } finally {
    await ctx.close()
  }
})

test('pinned launchers share files but retain distinct stable save IDs', async () => {
  const ctx = await startTestServer()
  try {
    const catalog = async () => {
      const res = await fetch(ctx.baseUrl + '/api/catalog', {
        headers: { Authorization: 'Bearer ' + ctx.token }
      })
      assert.equal(res.status, 200)
      return (await res.json()).items.filter((item) => !item.isArchive)
    }
    const [original] = await catalog()
    const folder = path.join(ctx.libraryDir, 'Clannad')
    await writeFile(path.join(folder, 'data', 'alt.exe'), 'alternative')
    await writeFile(
      path.join(ctx.dataDir, 'catalog-launchers.json'),
      JSON.stringify({
        Clannad: [
          { title: 'Original', executable: 'clannad.exe' },
          { title: 'Alternative', executable: 'data/alt.exe' },
          { executable: 'data/alt.exe' },
          { executable: '../elsewhere.exe' }
        ],
        Empty: []
      })
    )
    await mkdir(path.join(ctx.libraryDir, 'Empty'))
    const [alt, main] = await catalog()
    assert.equal(main.id, original.id)
    assert.equal(alt.relativePath, original.relativePath)
    assert.equal(alt.executableRelPath, 'data/alt.exe')
    assert.notEqual(main.id, alt.id)
    await rm(path.join(folder, 'clannad.exe'))
    await mkdir(path.join(ctx.libraryDir, '.invalidate'))
    assert.deepEqual(
      (await catalog()).map((item) => item.id),
      [alt.id]
    )
  } finally {
    await ctx.close()
  }
})

test('catalog, manifest, range downloads, and path traversal guard', async () => {
  const ctx = await startTestServer()
  const headers = { Authorization: `Bearer ${ctx.token}` }
  try {
    const catalogRes = await fetch(`${ctx.baseUrl}/api/catalog`, { headers })
    assert.equal(catalogRes.status, 200)
    const catalog = await catalogRes.json()
    assert.equal(catalog.items.length, 2)

    const clannad = catalog.items.find((g) => g.title === 'Clannad')
    const saya = catalog.items.find((g) => g.title === 'Saya no Uta')
    assert.ok(clannad)
    assert.equal(clannad.isArchive, false)
    assert.equal(clannad.executableRelPath, 'clannad.exe')
    assert.ok(saya)
    assert.equal(saya.isArchive, true)

    const manifestRes = await fetch(
      `${ctx.baseUrl}/api/games/${encodeURIComponent(clannad.id)}/manifest`,
      { headers }
    )
    assert.equal(manifestRes.status, 200)
    const manifest = await manifestRes.json()
    assert.equal(manifest.files.length, 3)

    // HTTP Range download
    const rangeRes = await fetch(
      `${ctx.baseUrl}/api/games/${encodeURIComponent(clannad.id)}/file?path=${encodeURIComponent('data/script.bin')}`,
      { headers: { ...headers, Range: 'bytes=0-9' } }
    )
    assert.equal(rangeRes.status, 206)
    assert.equal(await rangeRes.text(), 'ABCDEFGHIJ')

    // Path traversal rejection (must NOT serve files outside gameRoot)
    const traversalRes = await fetch(
      `${ctx.baseUrl}/api/games/${encodeURIComponent(clannad.id)}/file?path=${encodeURIComponent('../../data/token.txt')}`,
      { headers }
    )
    assert.ok(traversalRes.status === 400 || traversalRes.status === 404)
  } finally {
    await ctx.close()
  }
})

test('catalog totals match the ordered manifest across batches and folders', async () => {
  const ctx = await startTestServer()
  const headers = { Authorization: `Bearer ${ctx.token}` }
  try {
    const folder = path.join(ctx.libraryDir, 'Clannad')
    for (const name of ['a.exe', 'b.exe', 'c.bin', 'd.bin', 'z.bin', '.tmp']) {
      await writeFile(path.join(folder, name), name)
    }
    const catalog = await fetch(`${ctx.baseUrl}/api/catalog`, { headers })
    const game = (await catalog.json()).items.find((g) => g.title === 'Clannad')
    const manifest = await fetch(
      `${ctx.baseUrl}/api/games/${encodeURIComponent(game.id)}/manifest`,
      { headers }
    )
    const { files } = await manifest.json()
    const expected = (await readdir(folder, { withFileTypes: true }))
      .filter((entry) => !entry.name.startsWith('.'))
      .map((entry) => (entry.isDirectory() ? 'data/script.bin' : entry.name))
    assert.deepEqual(
      files.map((file) => file.relativePath),
      expected
    )
    assert.equal(
      game.executableRelPath,
      expected.find((name) => ['a.exe', 'b.exe', 'clannad.exe'].includes(name))
    )
    assert.equal(game.fileCount, files.length)
    assert.equal(
      game.sizeBytes,
      files.reduce((sum, file) => sum + file.size, 0)
    )
  } finally {
    await ctx.close()
  }
})

async function postPlaytime(ctx, game, totalPlayed) {
  return fetch(`${ctx.baseUrl}/api/metadata`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${ctx.token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({ playtime: { [game]: { totalPlayed } } })
  })
}

test('concurrent metadata updates survive across servers sharing a directory', async (t) => {
  const first = await startTestServer()
  t.after(first.close)
  const second = await startTestServer({ dataDir: first.dataDir })
  t.after(second.close)
  const expected = {}
  for (let i = 0; i < 100; i++) {
    const replies = await Promise.all([
      postPlaytime(first, `a${i}`, i),
      postPlaytime(second, `b${i}`, i)
    ])
    for (const reply of replies) {
      assert.equal(reply.status, 200)
      await reply.json()
    }
    expected[`a${i}`] = { totalPlayed: i }
    expected[`b${i}`] = { totalPlayed: i }
  }
  const saved = await readFile(
    path.join(first.dataDir, 'metadata.json'),
    'utf8'
  )
  assert.deepEqual(JSON.parse(saved).playtime, expected)
})

test('metadata POST preserves damaged files and recovers after repair', async (t) => {
  const ctx = await startTestServer()
  t.after(ctx.close)
  const file = path.join(ctx.dataDir, 'metadata.json')
  for (const damaged of ['{"playtime":', '[]', '{"playtime":false}']) {
    await writeFile(file, damaged)
    const reply = await postPlaytime(ctx, 'new', 2)
    assert.equal(reply.status, 500)
    assert.equal(await readFile(file, 'utf8'), damaged)
  }

  const repaired = JSON.stringify({ playtime: { old: { totalPlayed: 1 } } })
  await writeFile(file, repaired)
  // A hard link keeps the old bytes only if publication replaces the file.
  const previous = path.join(ctx.dataDir, 'previous.json')
  await link(file, previous)
  const reply = await postPlaytime(ctx, 'new', 2)
  assert.equal(reply.status, 200)
  assert.equal(await readFile(previous, 'utf8'), repaired)
  assert.deepEqual((await reply.json()).playtime, {
    old: { totalPlayed: 1 },
    new: { totalPlayed: 2 }
  })
})

test('metadata is gzipped only for clients that accept it', async () => {
  const ctx = await startTestServer()
  const request = async (acceptEncoding, init = {}) => {
    const res = await fetch(`${ctx.baseUrl}/api/metadata`, {
      ...init,
      headers: {
        Authorization: `Bearer ${ctx.token}`,
        'Accept-Encoding': acceptEncoding
      }
    })
    return {
      encoding: res.headers.get('content-encoding'),
      body: await res.json()
    }
  }
  try {
    const payload = { playtime: { clannad: { totalPlayed: 120 } } }
    const posted = await request('gzip, deflate', {
      method: 'POST',
      body: JSON.stringify(payload)
    })
    assert.equal(posted.encoding, 'gzip')
    const zipped = await request('gzip, deflate')
    assert.equal(zipped.encoding, 'gzip')
    for (const refused of ['identity', 'gzip;q=0, identity']) {
      const plain = await request(refused)
      assert.equal(plain.encoding, null)
      assert.deepEqual(plain.body, zipped.body)
    }
    assert.equal(zipped.body.playtime.clannad.totalPlayed, 120)
    assert.deepEqual(posted.body, zipped.body)
  } finally {
    await ctx.close()
  }
})

test('metadata merge, save 409 conflict + force, and screenshot upload/download', async () => {
  const ctx = await startTestServer()
  const headers = {
    Authorization: `Bearer ${ctx.token}`,
    'X-Heroic-Device': 'demiurge'
  }
  try {
    // Metadata merge
    const merge1 = await fetch(`${ctx.baseUrl}/api/metadata`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        vndbMatches: { clannad: { vndbId: 'v4', title: 'CLANNAD' } },
        playtime: { clannad: { totalPlayed: 120 } },
        readingSessions: [
          {
            id: 's1',
            appName: 'clannad',
            startedAt: '2026-01-01T00:00:00Z',
            endedAt: '2026-01-01T02:00:00Z',
            durationSeconds: 7200
          }
        ]
      })
    })
    assert.equal(merge1.status, 200)

    const merge2 = await fetch(`${ctx.baseUrl}/api/metadata`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        playtime: {
          clannad: { totalPlayed: 90 },
          whitealbum2: { totalPlayed: 45 }
        },
        readingSessions: [
          {
            id: 's2',
            appName: 'whitealbum2',
            startedAt: '2026-01-02T00:00:00Z',
            endedAt: '2026-01-02T00:45:00Z',
            durationSeconds: 2700
          }
        ]
      })
    })
    const merged = await merge2.json()
    assert.equal(merged.playtime.clannad.totalPlayed, 120) // max wins
    assert.equal(merged.playtime.whitealbum2.totalPlayed, 45)
    assert.equal(merged.readingSessions.length, 2)

    // Save upload + conflict check
    const save1 = await fetch(`${ctx.baseUrl}/api/saves/clannad`, {
      method: 'PUT',
      headers: { ...headers, 'Content-Type': 'application/zip' },
      body: Buffer.from('ZIP-V1')
    })
    assert.equal(save1.status, 200)
    const meta1 = await save1.json()
    assert.ok(meta1.hash)

    // Upload with stale base hash -> 409 Conflict
    const conflict = await fetch(`${ctx.baseUrl}/api/saves/clannad`, {
      method: 'PUT',
      headers: {
        ...headers,
        'Content-Type': 'application/zip',
        'X-Base-Hash': 'stale-hash'
      },
      body: Buffer.from('ZIP-V2')
    })
    assert.equal(conflict.status, 409)
    const conflictBody = await conflict.json()
    assert.equal(conflictBody.remote.hash, meta1.hash)

    // Forced upload succeeds
    const forced = await fetch(`${ctx.baseUrl}/api/saves/clannad?force=1`, {
      method: 'PUT',
      headers: {
        ...headers,
        'Content-Type': 'application/zip'
      },
      body: Buffer.from('ZIP-V2')
    })
    assert.equal(forced.status, 200)

    const downloaded = await fetch(`${ctx.baseUrl}/api/saves/clannad`, {
      headers
    })
    assert.equal(downloaded.status, 200)
    assert.equal(
      Buffer.from(await downloaded.arrayBuffer()).toString(),
      'ZIP-V2'
    )

    // Screenshots
    const pngBase64 = Buffer.from('FAKE-PNG-BYTES').toString('base64')
    const shotUp = await fetch(`${ctx.baseUrl}/api/screenshots`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 'shot-1',
        appName: 'clannad',
        runner: 'sideload',
        title: 'CLANNAD',
        capturedAt: '2026-01-01T00:00:00Z',
        pngBase64
      })
    })
    assert.equal(shotUp.status, 200)

    const shotList = await (
      await fetch(`${ctx.baseUrl}/api/screenshots`, { headers })
    ).json()
    assert.equal(shotList.items.length, 1)
    assert.equal(shotList.items[0].title, 'CLANNAD')

    const shotFile = await fetch(`${ctx.baseUrl}/api/screenshots/shot-1/file`, {
      headers
    })
    assert.equal(shotFile.status, 200)
    assert.equal(
      Buffer.from(await shotFile.arrayBuffer()).toString(),
      'FAKE-PNG-BYTES'
    )
  } finally {
    await ctx.close()
  }
})

test('archive upload streaming, server-side extraction, unwrap, and archive cleanup', async () => {
  const ctx = await startTestServer()
  const headers = {
    Authorization: `Bearer ${ctx.token}`,
    'X-Heroic-Device': 'demiurge'
  }
  const stageRoot = await mkdtemp(path.join(os.tmpdir(), 'sk-zip-src-'))
  try {
    // Reject traversal & unsupported extensions
    const badName = await fetch(
      `${ctx.baseUrl}/api/archives/${encodeURIComponent('../evil.zip')}`,
      { method: 'PUT', headers, body: Buffer.from('nope') }
    )
    assert.equal(badName.status, 400)

    const badExt = await fetch(
      `${ctx.baseUrl}/api/archives/${encodeURIComponent('not-an-archive.txt')}`,
      { method: 'PUT', headers, body: Buffer.from('nope') }
    )
    assert.equal(badExt.status, 400)

    // Create a real zip with a single top-level wrapper folder using 7z
    const vnSrcDir = path.join(stageRoot, 'Subahibi')
    await mkdir(vnSrcDir, { recursive: true })
    await writeFile(path.join(vnSrcDir, 'Subahibi.exe'), 'SUBAHIBI-EXE')
    await writeFile(path.join(vnSrcDir, 'script.dat'), 'CHAPTER-1')
    const zipPath = path.join(stageRoot, 'Subahibi.zip')
    const zipRun = spawnSync('7z', ['a', '-tzip', zipPath, vnSrcDir], {
      encoding: 'utf8'
    })
    assert.equal(zipRun.status, 0, zipRun.stderr)

    const zipBytes = await import('node:fs/promises').then((fs) =>
      fs.readFile(zipPath)
    )

    // 1) Upload without extracting -> appears as archive in catalog
    const uploadOnly = await fetch(
      `${ctx.baseUrl}/api/archives/${encodeURIComponent('Subahibi.zip')}?extract=0`,
      { method: 'PUT', headers, body: zipBytes }
    )
    assert.equal(uploadOnly.status, 200)
    const uploadOnlyBody = await uploadOnly.json()
    assert.equal(uploadOnlyBody.uploaded.isArchive, true)
    assert.equal(uploadOnlyBody.uploaded.title, 'Subahibi')

    // 2) Extract on server via POST /api/games/:id/extract with deleteArchive=true
    const extractRes = await fetch(
      `${ctx.baseUrl}/api/games/${encodeURIComponent(uploadOnlyBody.uploaded.id)}/extract`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ deleteArchive: true })
      }
    )
    assert.equal(extractRes.status, 200)
    const extractBody = await extractRes.json()
    assert.equal(extractBody.game.isArchive, false)
    assert.equal(extractBody.game.executableRelPath, 'Subahibi.exe')
    assert.equal(extractBody.deletedArchive, true)
    assert.equal(existsSync(path.join(ctx.libraryDir, 'Subahibi.zip')), false)
    assert.equal(
      existsSync(path.join(ctx.libraryDir, 'Subahibi', 'Subahibi.exe')),
      true
    )

    // 3) One-shot upload + extract + deleteArchive
    const oneShot = await fetch(
      `${ctx.baseUrl}/api/archives/${encodeURIComponent('SubahibiOneShot.zip')}?extract=1&deleteArchive=1`,
      { method: 'PUT', headers, body: zipBytes }
    )
    assert.equal(oneShot.status, 200)
    const oneShotBody = await oneShot.json()
    assert.equal(oneShotBody.extracted.title, 'SubahibiOneShot')
    assert.equal(oneShotBody.extracted.executableRelPath, 'Subahibi.exe')
    assert.equal(oneShotBody.deletedArchive, true)
    assert.equal(
      existsSync(path.join(ctx.libraryDir, 'SubahibiOneShot', 'Subahibi.exe')),
      true
    )

    // 4) Multipart archive upload (.7z.001 + .7z.002) -> grouped as 1 catalog entry, extracted, all volumes deleted!
    const multiSrcDir = path.join(stageRoot, 'MultiVN')
    await mkdir(multiSrcDir, { recursive: true })
    await writeFile(
      path.join(multiSrcDir, 'MultiVN.exe'),
      Buffer.alloc(6000, 65)
    )
    await writeFile(path.join(multiSrcDir, 'voice.dat'), Buffer.alloc(6000, 66))
    const multiOut = path.join(stageRoot, 'MultiVN.7z')
    const multiRun = spawnSync(
      '7z',
      ['a', '-t7z', '-mx=0', '-v6k', multiOut, multiSrcDir],
      { encoding: 'utf8' }
    )
    assert.equal(multiRun.status, 0, multiRun.stderr)
    const part1Bytes = await import('node:fs/promises').then((fs) =>
      fs.readFile(`${multiOut}.001`)
    )
    const part2Bytes = await import('node:fs/promises').then((fs) =>
      fs.readFile(`${multiOut}.002`)
    )

    // Upload part 2 first without extracting -> incomplete group hidden from catalog
    const upPart2 = await fetch(
      `${ctx.baseUrl}/api/archives/${encodeURIComponent('MultiVN.7z.002')}?extract=0`,
      { method: 'PUT', headers, body: part2Bytes }
    )
    assert.equal(upPart2.status, 200)
    const midCatalog = await (
      await fetch(`${ctx.baseUrl}/api/catalog`, { headers })
    ).json()
    assert.equal(
      midCatalog.items.some((g) => g.title === 'MultiVN'),
      false
    )

    // Upload part 1 with ?parts=2&extract=0 -> now grouped into 1 catalog item with fileCount=2
    const upPart1 = await fetch(
      `${ctx.baseUrl}/api/archives/${encodeURIComponent('MultiVN.7z.001')}?parts=2&extract=0`,
      { method: 'PUT', headers, body: part1Bytes }
    )
    assert.equal(upPart1.status, 200)
    const fullCatalog = await (
      await fetch(`${ctx.baseUrl}/api/catalog`, { headers })
    ).json()
    const multiItem = fullCatalog.items.find((g) => g.title === 'MultiVN')
    assert.ok(multiItem)
    assert.equal(multiItem.isArchive, true)
    assert.equal(multiItem.fileCount, 2)

    // Extract multipart archive with deleteArchive=true -> removes BOTH .001 and .002!
    const multiExtract = await fetch(
      `${ctx.baseUrl}/api/games/${encodeURIComponent(multiItem.id)}/extract`,
      {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ deleteArchive: true })
      }
    )
    assert.equal(multiExtract.status, 200)
    const multiExtractBody = await multiExtract.json()
    assert.equal(multiExtractBody.game.executableRelPath, 'MultiVN.exe')
    assert.equal(multiExtractBody.deletedArchive, true)
    assert.equal(existsSync(path.join(ctx.libraryDir, 'MultiVN.7z.001')), false)
    assert.equal(existsSync(path.join(ctx.libraryDir, 'MultiVN.7z.002')), false)
    assert.equal(
      existsSync(path.join(ctx.libraryDir, 'MultiVN', 'MultiVN.exe')),
      true
    )
  } finally {
    await rm(stageRoot, { recursive: true, force: true })
    await ctx.close()
  }
})

test('backup changes are pushed to connected clients', async () => {
  const ctx = await startTestServer()
  const headers = { Authorization: `Bearer ${ctx.token}` }
  const url = `${ctx.baseUrl}/api/backups/heroic-kagari.zip`
  const controller = new AbortController()
  try {
    const stream = await fetch(`${ctx.baseUrl}/api/catalog/events`, {
      headers,
      signal: controller.signal
    })
    const reader = stream.body.getReader()
    const decoder = new TextDecoder()
    let seen = ''
    const waitForBackups = async (count) => {
      while (seen.split('event: backups\n').length - 1 < count) {
        const { value, done } = await reader.read()
        if (done) throw new Error('stream ended')
        seen += decoder.decode(value, { stream: true })
      }
    }
    // Sent on connection too, for changes made while disconnected
    await waitForBackups(1)
    const put = await fetch(url, { method: 'PUT', headers, body: 'PK' })
    assert.equal(put.status, 201)
    await waitForBackups(2)
    const removed = await fetch(url, { method: 'DELETE', headers })
    assert.equal(removed.status, 200)
    await waitForBackups(3)
  } finally {
    controller.abort()
    await ctx.close()
  }
})

test('config backup upload, list, download, delete, and filename validation', async () => {
  const ctx = await startTestServer()
  const headers = {
    Authorization: `Bearer ${ctx.token}`,
    'X-Heroic-Device': 'demiurge',
    'X-Shorekeeper-Platform': 'linux',
    'X-Shorekeeper-Version': '3.0.0-beta.3',
    'X-Shorekeeper-Stages': 'globalSettings,uiPreferences,gameLists,readingLog'
  }
  try {
    // Reject traversal and non-zip names
    const badTraversal = await fetch(
      `${ctx.baseUrl}/api/backups/${encodeURIComponent('../escape.zip')}`,
      { method: 'PUT', headers, body: Buffer.from('bad') }
    )
    assert.equal(badTraversal.status, 400)

    const badExt = await fetch(
      `${ctx.baseUrl}/api/backups/${encodeURIComponent('config.json')}`,
      { method: 'PUT', headers, body: Buffer.from('{}') }
    )
    assert.equal(badExt.status, 400)

    const payload = Buffer.from('PK\x03\x04FAKE-HEROIC-BACKUP-ZIP')
    const fileName = 'heroic-demiurge-2026-12-17.zip'
    const putRes = await fetch(
      `${ctx.baseUrl}/api/backups/${encodeURIComponent(fileName)}`,
      { method: 'PUT', headers, body: payload }
    )
    assert.equal(putRes.status, 201)
    const created = await putRes.json()
    assert.equal(created.fileName, fileName)
    assert.equal(created.deviceName, 'demiurge')
    assert.equal(created.platform, 'linux')
    assert.deepEqual(created.stages, [
      'globalSettings',
      'uiPreferences',
      'gameLists',
      'readingLog'
    ])

    const listRes = await fetch(`${ctx.baseUrl}/api/backups`, { headers })
    assert.equal(listRes.status, 200)
    const listBody = await listRes.json()
    assert.equal(listBody.items.length, 1)
    assert.equal(listBody.items[0].fileName, fileName)

    const dlRes = await fetch(
      `${ctx.baseUrl}/api/backups/${encodeURIComponent(fileName)}`,
      { headers }
    )
    assert.equal(dlRes.status, 200)
    assert.deepEqual(Buffer.from(await dlRes.arrayBuffer()), payload)

    const delRes = await fetch(
      `${ctx.baseUrl}/api/backups/${encodeURIComponent(fileName)}`,
      { method: 'DELETE', headers }
    )
    assert.equal(delRes.status, 200)

    const afterList = await (
      await fetch(`${ctx.baseUrl}/api/backups`, { headers })
    ).json()
    assert.equal(afterList.items.length, 0)
  } finally {
    await ctx.close()
  }
})

test('metadata lastPlayedDevice merge: newer wins, older/equal keeps, old data stays valid', async () => {
  const ctx = await startTestServer()
  try {
    // Seed legacy metadata.json without lastPlayedDevice
    await writeFile(
      path.join(ctx.dataDir, 'metadata.json'),
      JSON.stringify({
        version: 1,
        updatedAt: '2026-02-01T00:00:00.000Z',
        playtime: {
          legacyGame: {
            firstPlayed: '2026-01-01T00:00:00.000Z',
            lastPlayed: '2026-02-01T00:00:00.000Z',
            totalPlayed: 30
          }
        }
      }),
      'utf8'
    )

    const postMeta = async (device, playtime) => {
      const res = await fetch(`${ctx.baseUrl}/api/metadata`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${ctx.token}`,
          'X-Heroic-Device': device,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ playtime })
      })
      assert.equal(res.status, 200)
      return res.json()
    }

    // Older incoming for legacyGame keeps existing without adding lastPlayedDevice;
    // brand new clannad with lastPlayed sets lastPlayedDevice = kagari.
    const m1 = await postMeta('kagari', {
      legacyGame: {
        lastPlayed: '2026-01-15T00:00:00.000Z',
        totalPlayed: 10
      },
      clannad: {
        firstPlayed: '2026-03-01T09:00:00.000Z',
        lastPlayed: '2026-03-01T10:00:00.000Z',
        totalPlayed: 60
      }
    })
    assert.equal(m1.playtime.legacyGame.lastPlayed, '2026-02-01T00:00:00.000Z')
    assert.equal(m1.playtime.legacyGame.lastPlayedDevice, undefined)
    assert.equal(m1.playtime.clannad.lastPlayed, '2026-03-01T10:00:00.000Z')
    assert.equal(m1.playtime.clannad.lastPlayedDevice, 'kagari')

    // Newer incoming from demiurge wins for both clannad and legacyGame
    const m2 = await postMeta('demiurge', {
      legacyGame: {
        lastPlayed: '2026-03-02T12:00:00.000Z',
        totalPlayed: 45
      },
      clannad: {
        lastPlayed: '2026-03-02T12:00:00.000Z',
        totalPlayed: 90
      }
    })
    assert.equal(m2.playtime.legacyGame.lastPlayedDevice, 'demiurge')
    assert.equal(m2.playtime.clannad.lastPlayed, '2026-03-02T12:00:00.000Z')
    assert.equal(m2.playtime.clannad.lastPlayedDevice, 'demiurge')

    // Older incoming from kagari keeps demiurge
    const m3 = await postMeta('kagari', {
      clannad: {
        lastPlayed: '2026-03-01T20:00:00.000Z',
        totalPlayed: 80
      }
    })
    assert.equal(m3.playtime.clannad.lastPlayed, '2026-03-02T12:00:00.000Z')
    assert.equal(m3.playtime.clannad.lastPlayedDevice, 'demiurge')

    // Equal timestamp from kagari also keeps demiurge
    const m4 = await postMeta('kagari', {
      clannad: {
        lastPlayed: '2026-03-02T12:00:00.000Z',
        totalPlayed: 90
      }
    })
    assert.equal(m4.playtime.clannad.lastPlayedDevice, 'demiurge')
  } finally {
    await ctx.close()
  }
})

test('catalog engine detection: KiriKiri, nested subfolder, Unity isVnEngine false, helper skipped, and unchanged folder not rescanned', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'shorekeeper-engine-'))
  const libraryDir = path.join(tmpRoot, 'vns')
  const dataDir = path.join(tmpRoot, 'data')

  // 1) KiriKiri folder (data.xp3 + exe)
  await mkdir(path.join(libraryDir, 'KiriVN'), { recursive: true })
  await writeFile(path.join(libraryDir, 'KiriVN', 'KiriVN.exe'), 'EXE')
  await writeFile(path.join(libraryDir, 'KiriVN', 'data.xp3'), 'XP3')

  // 2) One level down subfolder with exe + data.xp3
  await mkdir(path.join(libraryDir, 'NestedKiri', 'inner'), {
    recursive: true
  })
  await writeFile(
    path.join(libraryDir, 'NestedKiri', 'inner', 'Game.exe'),
    'EXE'
  )
  await writeFile(
    path.join(libraryDir, 'NestedKiri', 'inner', 'data.xp3'),
    'XP3'
  )

  // 3) Unity folder -> engine: 'Unity', isVnEngine: false
  await mkdir(path.join(libraryDir, 'UnityTitle', 'UnityTitle_Data'), {
    recursive: true
  })
  await writeFile(path.join(libraryDir, 'UnityTitle', 'UnityTitle.exe'), 'EXE')
  await writeFile(path.join(libraryDir, 'UnityTitle', 'UnityPlayer.dll'), 'DLL')
  await writeFile(
    path.join(
      libraryDir,
      'UnityTitle',
      'UnityTitle_Data',
      'globalgamemanagers'
    ),
    'UNITY'
  )

  // 4) Helper exe only -> skipped
  await mkdir(path.join(libraryDir, 'HelperOnly'), { recursive: true })
  await writeFile(path.join(libraryDir, 'HelperOnly', 'unins000.exe'), 'UNINS')
  await writeFile(path.join(libraryDir, 'HelperOnly', 'data.xp3'), 'XP3')

  // 5) Archive -> engine: null, isVnEngine: false
  await writeFile(path.join(libraryDir, 'ArchivedVN.zip'), 'PK-ZIP')

  const scannedFolders = []
  const token = await ensureToken(dataDir)
  const server = createShorekeeperServer({
    libraryDir,
    dataDir,
    token,
    hostName: 'shorekeeper-engine-test',
    detectEngine: async (folder, exeRelPath) => {
      scannedFolders.push(path.basename(folder))
      return detectFolderEngine(folder, exeRelPath)
    }
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const headers = { Authorization: `Bearer ${token}` }

  try {
    const res1 = await fetch(`${baseUrl}/api/catalog`, { headers })
    assert.equal(res1.status, 200)
    const cat1 = await res1.json()
    const byTitle = (items, title) => items.find((g) => g.title === title)

    assert.equal(byTitle(cat1.items, 'KiriVN')?.engine, 'KiriKiri')
    assert.equal(byTitle(cat1.items, 'KiriVN')?.isVnEngine, true)

    assert.equal(byTitle(cat1.items, 'NestedKiri')?.engine, 'KiriKiri')
    assert.equal(byTitle(cat1.items, 'NestedKiri')?.isVnEngine, true)

    assert.equal(byTitle(cat1.items, 'UnityTitle')?.engine, 'Unity')
    assert.equal(byTitle(cat1.items, 'UnityTitle')?.isVnEngine, false)

    assert.equal(byTitle(cat1.items, 'HelperOnly')?.engine, null)
    assert.equal(byTitle(cat1.items, 'HelperOnly')?.isVnEngine, false)

    assert.equal(byTitle(cat1.items, 'ArchivedVN')?.engine, null)
    assert.equal(byTitle(cat1.items, 'ArchivedVN')?.isVnEngine, false)

    const countAfterFirst = scannedFolders.length
    assert.equal(countAfterFirst, 4)

    // Second catalog read with no changes -> zero engine rescans
    const res2 = await fetch(`${baseUrl}/api/catalog`, { headers })
    assert.equal(res2.status, 200)
    assert.equal(scannedFolders.length, countAfterFirst)

    // Add a brand new folder -> bumps libraryDir mtime, but unchanged folders are NOT rescanned
    await mkdir(path.join(libraryDir, 'RenPyVN', 'game'), { recursive: true })
    await writeFile(path.join(libraryDir, 'RenPyVN', 'RenPyVN.exe'), 'EXE')
    await writeFile(
      path.join(libraryDir, 'RenPyVN', 'game', 'script.rpyc'),
      'RPYC'
    )

    const res3 = await fetch(`${baseUrl}/api/catalog`, { headers })
    assert.equal(res3.status, 200)
    const cat3 = await res3.json()
    assert.equal(byTitle(cat3.items, 'RenPyVN')?.engine, "Ren'Py")
    assert.equal(byTitle(cat3.items, 'RenPyVN')?.isVnEngine, true)
    assert.equal(byTitle(cat3.items, 'KiriVN')?.engine, 'KiriKiri')
    assert.deepEqual(scannedFolders.slice(countAfterFirst), ['RenPyVN'])
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await rm(tmpRoot, { recursive: true, force: true })
  }
})

test('metadata customCategories LWW: move A->B beats older membership, tombstones, re-add, old-client compat, order and sync mode', async () => {
  const ctx = await startTestServer()
  const postMeta = async (device, body) => {
    const res = await fetch(`${ctx.baseUrl}/api/metadata`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${ctx.token}`,
        'X-Heroic-Device': device,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(body)
    })
    assert.equal(res.status, 200)
    return res.json()
  }

  try {
    // 1) Initial membership on device1: game1 in Playing at T1
    const m1 = await postMeta('device1', {
      categoryMembership: {
        Playing: {
          'sk-clannad_sideload': {
            member: true,
            updatedAt: '2026-06-01T10:00:00.000Z',
            device: 'device1'
          }
        },
        Finished: {}
      },
      categoryTombstones: {},
      customCategoriesOrder: ['Playing', 'Finished'],
      categoriesOrderUpdatedAt: '2026-06-01T10:00:00.000Z',
      vndbLabelCategorySyncMode: 'ask',
      vndbLabelCategorySyncModeUpdatedAt: '2026-06-01T10:00:00.000Z'
    })
    assert.deepEqual(m1.customCategories, {
      Playing: ['sk-clannad_sideload'],
      Finished: []
    })
    assert.deepEqual(m1.customCategoriesOrder, ['Playing', 'Finished'])
    assert.equal(m1.vndbLabelCategorySyncMode, 'ask')

    // 2) Device1 moves game1 from Playing -> Finished at T2
    const m2 = await postMeta('device1', {
      categoryMembership: {
        Playing: {
          'sk-clannad_sideload': {
            member: false,
            updatedAt: '2026-06-01T11:00:00.000Z',
            device: 'device1'
          }
        },
        Finished: {
          'sk-clannad_sideload': {
            member: true,
            updatedAt: '2026-06-01T11:00:00.000Z',
            device: 'device1'
          }
        }
      },
      categoryTombstones: {}
    })
    assert.deepEqual(m2.customCategories, {
      Playing: [],
      Finished: ['sk-clannad_sideload']
    })

    // 3) Device2 sends older membership (still in Playing at T1) -> game stays only in Finished
    const m3 = await postMeta('device2', {
      categoryMembership: {
        Playing: {
          'sk-clannad_sideload': {
            member: true,
            updatedAt: '2026-06-01T10:00:00.000Z',
            device: 'device2'
          }
        }
      },
      categoryTombstones: {}
    })
    assert.deepEqual(m3.customCategories, {
      Playing: [],
      Finished: ['sk-clannad_sideload']
    })

    // 4) Device1 deletes Playing at T3 and updates order + sync mode -> Playing removed
    const m4 = await postMeta('device1', {
      categoryMembership: {},
      categoryTombstones: {
        Playing: '2026-06-01T12:00:00.000Z'
      },
      customCategoriesOrder: ['Finished'],
      categoriesOrderUpdatedAt: '2026-06-01T12:00:00.000Z',
      vndbLabelCategorySyncMode: 'automatic',
      vndbLabelCategorySyncModeUpdatedAt: '2026-06-01T12:00:00.000Z'
    })
    assert.deepEqual(m4.customCategories, {
      Finished: ['sk-clannad_sideload']
    })
    assert.deepEqual(m4.customCategoriesOrder, ['Finished'])
    assert.equal(m4.vndbLabelCategorySyncMode, 'automatic')

    // 5) Device2 sends older membership for deleted Playing (T2 < T3) + older order + older sync mode -> stays deleted
    const m5 = await postMeta('device2', {
      categoryMembership: {
        Playing: {
          'sk-old_sideload': {
            member: true,
            updatedAt: '2026-06-01T11:30:00.000Z',
            device: 'device2'
          }
        }
      },
      categoryTombstones: {},
      customCategoriesOrder: ['Playing', 'Finished'],
      categoriesOrderUpdatedAt: '2026-06-01T11:30:00.000Z',
      vndbLabelCategorySyncMode: 'disabled',
      vndbLabelCategorySyncModeUpdatedAt: '2026-06-01T11:30:00.000Z'
    })
    assert.deepEqual(m5.customCategories, {
      Finished: ['sk-clannad_sideload']
    })
    assert.deepEqual(m5.customCategoriesOrder, ['Finished'])
    assert.equal(m5.vndbLabelCategorySyncMode, 'automatic')

    // 6) Newer re-add after deletion (T4 > T3) wins, without resurrecting older pre-deletion games
    const m6 = await postMeta('device2', {
      categoryMembership: {
        Playing: {
          'sk-new_sideload': {
            member: true,
            updatedAt: '2026-06-01T13:00:00.000Z',
            device: 'device2'
          }
        }
      },
      categoryTombstones: {},
      customCategoriesOrder: ['Playing', 'Finished'],
      categoriesOrderUpdatedAt: '2026-06-01T13:00:00.000Z'
    })
    assert.deepEqual(m6.customCategories, {
      Playing: ['sk-new_sideload'],
      Finished: ['sk-clannad_sideload']
    })
    assert.deepEqual(m6.customCategoriesOrder, ['Playing', 'Finished'])

    // 7) Old-client plain payload (no categoryMembership/categoryTombstones) adds listed games and NEVER removes existing ones
    const m7 = await postMeta('legacy-device', {
      customCategories: {
        Backlog: ['sk-saya_sideload']
      },
      customCategoriesOrder: ['Backlog']
    })
    assert.deepEqual(m7.customCategories, {
      Playing: ['sk-new_sideload'],
      Finished: ['sk-clannad_sideload'],
      Backlog: ['sk-saya_sideload']
    })
    assert.deepEqual(m7.customCategoriesOrder, [
      'Playing',
      'Finished',
      'Backlog'
    ])
  } finally {
    await ctx.close()
  }
})

function sha1(value) {
  return createHash('sha1').update(value).digest('hex')
}

test('walkthrough hub auth scopes: phone token restricted to phone routes; bearer reaches all; /m cookie & 404 when missing', async () => {
  const missingPhoneDir = await mkdtemp(
    path.join(os.tmpdir(), 'shorekeeper-empty-phone-')
  )
  const ctx = await startTestServer({ phoneDir: missingPhoneDir })
  const bearerHeaders = { Authorization: `Bearer ${ctx.token}` }

  try {
    // Bearer gets /api/phone/link using request Host header
    const linkRes = await fetch(`${ctx.baseUrl}/api/phone/link`, {
      headers: bearerHeaders
    })
    assert.equal(linkRes.status, 200)
    const { url: phoneUrl } = await linkRes.json()
    const parsedPhoneUrl = new URL(phoneUrl)
    assert.equal(parsedPhoneUrl.origin, ctx.baseUrl)
    assert.equal(parsedPhoneUrl.pathname, '/m')
    const phoneToken = parsedPhoneUrl.searchParams.get('t')
    assert.ok(phoneToken && phoneToken.length >= 40)
    assert.equal(existsSync(path.join(ctx.dataDir, 'phone-token')), true)

    // Unauthenticated requests to phone routes -> 401
    assert.equal((await fetch(`${ctx.baseUrl}/m`)).status, 401)
    assert.equal((await fetch(`${ctx.baseUrl}/api/phone/state`)).status, 401)
    assert.equal(
      (await fetch(`${ctx.baseUrl}/api/phone/state?t=wrong`)).status,
      401
    )

    // Phone token CANNOT reach non-phone /api routes (query, cookie, or Bearer)
    const restrictedPaths = [
      '/api/health',
      '/api/catalog',
      '/api/phone/link',
      '/api/now-playing',
      `/api/walkthroughs/${sha1('https://seiya-saiga.com/test.html')}`,
      '/api/walkthrough-progress/sideload:test'
    ]
    for (const p of restrictedPaths) {
      const viaQuery = await fetch(
        `${ctx.baseUrl}${p}?t=${encodeURIComponent(phoneToken)}`
      )
      assert.equal(viaQuery.status, 401, `query phone token blocked on ${p}`)

      const viaCookie = await fetch(`${ctx.baseUrl}${p}`, {
        headers: { Cookie: `sk_phone=${phoneToken}` }
      })
      assert.equal(viaCookie.status, 401, `cookie phone token blocked on ${p}`)

      const viaBearer = await fetch(`${ctx.baseUrl}${p}`, {
        headers: { Authorization: `Bearer ${phoneToken}` }
      })
      assert.equal(viaBearer.status, 401, `bearer phone token blocked on ${p}`)
    }

    // Phone token CAN reach /api/phone/state and bearer can too
    const stateByQuery = await fetch(
      `${ctx.baseUrl}/api/phone/state?t=${encodeURIComponent(phoneToken)}`
    )
    assert.equal(stateByQuery.status, 200)
    const stateByBearer = await fetch(`${ctx.baseUrl}/api/phone/state`, {
      headers: bearerHeaders
    })
    assert.equal(stateByBearer.status, 200)

    // When phone static files do not exist yet, /m, /m/app.js, /m/app.css return 404 (when authenticated)
    assert.equal(
      (await fetch(`${ctx.baseUrl}/m?t=${encodeURIComponent(phoneToken)}`))
        .status,
      404
    )
    assert.equal(
      (
        await fetch(
          `${ctx.baseUrl}/m/app.js?t=${encodeURIComponent(phoneToken)}`
        )
      ).status,
      404
    )
    assert.equal(
      (
        await fetch(
          `${ctx.baseUrl}/m/app.css?t=${encodeURIComponent(phoneToken)}`
        )
      ).status,
      404
    )

    // Once phone static files exist, /m serves index.html + sets HttpOnly SameSite=Strict cookie sk_phone
    await writeFile(
      path.join(missingPhoneDir, 'index.html'),
      '<!doctype html><title>Phone</title>'
    )
    await writeFile(path.join(missingPhoneDir, 'app.js'), 'console.log("ok")')
    await writeFile(path.join(missingPhoneDir, 'app.css'), 'body{}')

    const mRes = await fetch(
      `${ctx.baseUrl}/m?t=${encodeURIComponent(phoneToken)}`
    )
    assert.equal(mRes.status, 200)
    assert.match(mRes.headers.get('content-type') || '', /text\/html/)
    const setCookie = mRes.headers.get('set-cookie') || ''
    assert.match(setCookie, new RegExp(`sk_phone=${phoneToken}`))
    assert.match(setCookie, /HttpOnly/i)
    assert.match(setCookie, /SameSite=Strict/i)

    // Cookie authenticates /m/app.js, /m/app.css, and /api/phone/state without ?t=
    const cookieHeader = { Cookie: `sk_phone=${phoneToken}` }
    const jsRes = await fetch(`${ctx.baseUrl}/m/app.js`, {
      headers: cookieHeader
    })
    assert.equal(jsRes.status, 200)
    assert.equal(await jsRes.text(), 'console.log("ok")')

    const cssRes = await fetch(`${ctx.baseUrl}/m/app.css`, {
      headers: cookieHeader
    })
    assert.equal(cssRes.status, 200)
    assert.equal(await cssRes.text(), 'body{}')

    const stateByCookie = await fetch(`${ctx.baseUrl}/api/phone/state`, {
      headers: cookieHeader
    })
    assert.equal(stateByCookie.status, 200)

    // Rotating phone token by deleting phone-token invalidates old token
    await rm(path.join(ctx.dataDir, 'phone-token'))
    const rotatedLinkRes = await fetch(`${ctx.baseUrl}/api/phone/link`, {
      headers: bearerHeaders
    })
    const { url: rotatedUrl } = await rotatedLinkRes.json()
    const rotatedToken = new URL(rotatedUrl).searchParams.get('t')
    assert.ok(rotatedToken && rotatedToken !== phoneToken)
    assert.equal(
      (
        await fetch(
          `${ctx.baseUrl}/api/phone/state?t=${encodeURIComponent(phoneToken)}`
        )
      ).status,
      401
    )
    assert.equal(
      (
        await fetch(
          `${ctx.baseUrl}/api/phone/state?t=${encodeURIComponent(rotatedToken)}`
        )
      ).status,
      200
    )
  } finally {
    await rm(missingPhoneDir, { recursive: true, force: true })
    await ctx.close()
  }
})

test('walkthrough hub cache: english-map merge (union, incoming wins), 404, 5MB limit, and key validation', async () => {
  const ctx = await startTestServer()
  const headers = {
    Authorization: `Bearer ${ctx.token}`,
    'Content-Type': 'application/json'
  }
  const url = 'https://seiya-saiga.com/game/hook/happyweekend.html'
  const key = sha1(url)

  try {
    // Missing -> 404
    assert.equal(
      (await fetch(`${ctx.baseUrl}/api/walkthroughs/${key}`, { headers }))
        .status,
      404
    )

    // Key validation: reject uppercase, short, non-hex, traversal
    for (const badKey of [
      key.toUpperCase(),
      'abc123',
      'z'.repeat(40),
      encodeURIComponent('../evil')
    ]) {
      const res = await fetch(`${ctx.baseUrl}/api/walkthroughs/${badKey}`, {
        headers
      })
      assert.equal(
        res.status,
        400,
        `expected 400 for walkthrough key ${badKey}`
      )
    }

    // PUT #1
    const baseWt = {
      source: 'seiya-saiga',
      title: 'Happy Weekend',
      url,
      routes: [
        {
          name: 'Yuki',
          image: '',
          steps: [
            {
              kind: 'choice',
              text: 'Talk to Yuki',
              hint: '',
              image: '',
              spoiler: false
            }
          ]
        }
      ],
      translated: true,
      english: { 椎名雪: 'Yuki (old)', 陽向: 'Hinata' }
    }
    const put1 = await fetch(`${ctx.baseUrl}/api/walkthroughs/${key}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify(baseWt)
    })
    assert.equal(put1.status, 204)

    // PUT #2 from another device: incoming wins on overlapping key, union preserves others
    const put2 = await fetch(`${ctx.baseUrl}/api/walkthroughs/${key}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        ...baseWt,
        english: { 椎名雪: 'Shiina Yuki', 一緒に帰る: 'Walk home together' }
      })
    })
    assert.equal(put2.status, 204)

    const gotRes = await fetch(`${ctx.baseUrl}/api/walkthroughs/${key}`, {
      headers
    })
    assert.equal(gotRes.status, 200)
    const got = await gotRes.json()
    assert.deepEqual(got.english, {
      椎名雪: 'Shiina Yuki',
      陽向: 'Hinata',
      一緒に帰る: 'Walk home together'
    })

    // Oversized body (> 5 MB) rejected with 413
    const huge = JSON.stringify({
      ...baseWt,
      title: 'x'.repeat(5 * 1024 * 1024 + 1024)
    })
    const tooBig = await fetch(`${ctx.baseUrl}/api/walkthroughs/${key}`, {
      method: 'PUT',
      headers,
      body: huge
    })
    assert.equal(tooBig.status, 413)
  } finally {
    await ctx.close()
  }
})

test('walkthrough hub progress LWW, phone mutations, and gameKey validation', async () => {
  const ctx = await startTestServer()
  const bearerHeaders = {
    Authorization: `Bearer ${ctx.token}`,
    'Content-Type': 'application/json'
  }
  const url = 'https://seiya-saiga.com/game/hook/happyweekend.html'

  try {
    // Reject bad game keys
    for (const badGameKey of [
      encodeURIComponent('../evil'),
      encodeURIComponent('.hidden'),
      encodeURIComponent('a/b'),
      encodeURIComponent('foo..bar')
    ]) {
      const res = await fetch(
        `${ctx.baseUrl}/api/walkthrough-progress/${badGameKey}`,
        { headers: bearerHeaders }
      )
      assert.equal(res.status, 400, `expected 400 for gameKey ${badGameKey}`)
    }

    // Valid colon & dotted gameKey works safely on disk
    const gameKey = 'sideload:my.dotted.app'
    const encodedKey = encodeURIComponent(gameKey)
    assert.equal(
      (
        await fetch(`${ctx.baseUrl}/api/walkthrough-progress/${encodedKey}`, {
          headers: bearerHeaders
        })
      ).status,
      404
    )

    // Initial PUT at T2
    const putT2 = await fetch(
      `${ctx.baseUrl}/api/walkthrough-progress/${encodedKey}`,
      {
        method: 'PUT',
        headers: bearerHeaders,
        body: JSON.stringify({
          url,
          checked: ['0:0:deadbeef'],
          currentRoute: 0,
          updatedAt: '2026-06-01T12:00:00.000Z'
        })
      }
    )
    assert.equal(putT2.status, 200)
    const bodyT2 = await putT2.json()
    assert.deepEqual(bodyT2.checked, ['0:0:deadbeef'])
    assert.equal(bodyT2.currentRoute, 0)

    // Stale PUT at T1 loses LWW and returns T2
    const putT1 = await fetch(
      `${ctx.baseUrl}/api/walkthrough-progress/${encodedKey}`,
      {
        method: 'PUT',
        headers: bearerHeaders,
        body: JSON.stringify({
          url,
          checked: ['0:9:11111111'],
          currentRoute: 2,
          updatedAt: '2026-06-01T11:00:00.000Z'
        })
      }
    )
    assert.equal(putT1.status, 200)
    const bodyT1 = await putT1.json()
    assert.deepEqual(bodyT1.checked, ['0:0:deadbeef'])
    assert.equal(bodyT1.updatedAt, '2026-06-01T12:00:00.000Z')

    // Newer PUT at T3 wins LWW
    const putT3 = await fetch(
      `${ctx.baseUrl}/api/walkthrough-progress/${encodedKey}`,
      {
        method: 'PUT',
        headers: bearerHeaders,
        body: JSON.stringify({
          url,
          checked: ['0:0:deadbeef', '0:1:cafebabe'],
          currentRoute: 1,
          updatedAt: '2026-06-01T13:00:00.000Z'
        })
      }
    )
    assert.equal(putT3.status, 200)
    const bodyT3 = await putT3.json()
    assert.deepEqual(bodyT3.checked, ['0:0:deadbeef', '0:1:cafebabe'])
    assert.equal(bodyT3.currentRoute, 1)

    // Phone progress & route mutations via phone token
    const { url: phoneUrl } = await (
      await fetch(`${ctx.baseUrl}/api/phone/link`, { headers: bearerHeaders })
    ).json()
    const phoneToken = new URL(phoneUrl).searchParams.get('t')

    const phoneCheck = await fetch(
      `${ctx.baseUrl}/api/phone/progress?t=${encodeURIComponent(phoneToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gameKey,
          url,
          stepId: '1:0:abcdef01',
          checked: true
        })
      }
    )
    assert.equal(phoneCheck.status, 200)
    const afterPhoneCheck = await phoneCheck.json()
    assert.deepEqual(afterPhoneCheck.checked, [
      '0:0:deadbeef',
      '0:1:cafebabe',
      '1:0:abcdef01'
    ])
    assert.equal(afterPhoneCheck.currentRoute, 1)

    const phoneUncheck = await fetch(
      `${ctx.baseUrl}/api/phone/progress?t=${encodeURIComponent(phoneToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gameKey,
          url,
          stepId: '0:0:deadbeef',
          checked: false
        })
      }
    )
    assert.equal(phoneUncheck.status, 200)
    assert.deepEqual((await phoneUncheck.json()).checked, [
      '0:1:cafebabe',
      '1:0:abcdef01'
    ])

    const phoneRoute = await fetch(
      `${ctx.baseUrl}/api/phone/route?t=${encodeURIComponent(phoneToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gameKey, url, currentRoute: 2 })
      }
    )
    assert.equal(phoneRoute.status, 200)
    const afterRoute = await phoneRoute.json()
    assert.equal(afterRoute.currentRoute, 2)
    assert.deepEqual(afterRoute.checked, ['0:1:cafebabe', '1:0:abcdef01'])
  } finally {
    await ctx.close()
  }
})

test('walkthrough hub now-playing: newest device wins, DELETE falls back, recent capped at 8, phone state resolves active and ?gameKey=', async () => {
  const ctx = await startTestServer()
  const headers = {
    Authorization: `Bearer ${ctx.token}`,
    'Content-Type': 'application/json'
  }
  const wtUrl = 'https://seiya-saiga.com/game/key/clannad.html'
  const wtKey = sha1(wtUrl)

  try {
    // Store a walkthrough and progress for game-1
    await fetch(`${ctx.baseUrl}/api/walkthroughs/${wtKey}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        source: 'seiya-saiga',
        title: 'CLANNAD',
        url: wtUrl,
        routes: [{ name: 'Nagisa', image: '', steps: [] }]
      })
    })
    await fetch(`${ctx.baseUrl}/api/walkthrough-progress/sk-clannad-0001`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        url: wtUrl,
        checked: ['0:0:12345678'],
        currentRoute: 0,
        updatedAt: '2026-06-01T10:00:00.000Z'
      })
    })

    // Device A starts earlier
    const putA = await fetch(`${ctx.baseUrl}/api/now-playing`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        gameKey: 'sk-clannad-0001',
        title: 'CLANNAD',
        coverUrl: 'https://t.vndb.org/cv/clannad.jpg',
        walkthroughKey: wtKey,
        routeText: 'Nagisa',
        routeIndex: 0,
        device: 'demiurge',
        startedAt: '2026-06-01T10:00:00.000Z'
      })
    })
    assert.equal(putA.status, 204)

    // Device B starts newer -> Device B wins active
    const putB = await fetch(`${ctx.baseUrl}/api/now-playing`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        gameKey: 'sideload:saya',
        title: 'Saya no Uta',
        walkthroughKey: null,
        routeText: null,
        routeIndex: null,
        device: 'kagari',
        startedAt: '2026-06-01T11:00:00.000Z'
      })
    })
    assert.equal(putB.status, 204)

    const np1 = await (
      await fetch(`${ctx.baseUrl}/api/now-playing`, { headers })
    ).json()
    assert.equal(np1.active.device, 'kagari')
    assert.equal(np1.active.gameKey, 'sideload:saya')
    assert.equal(np1.recent.length, 2)
    assert.equal(np1.recent[0].gameKey, 'sideload:saya')

    // Phone state with ?gameKey=sk-clannad-0001 browses recent game's walkthrough + progress
    const { url: phoneUrl } = await (
      await fetch(`${ctx.baseUrl}/api/phone/link`, { headers })
    ).json()
    const phoneToken = new URL(phoneUrl).searchParams.get('t')

    const browseState = await (
      await fetch(
        `${ctx.baseUrl}/api/phone/state?t=${encodeURIComponent(phoneToken)}&gameKey=sk-clannad-0001`
      )
    ).json()
    assert.equal(browseState.active.gameKey, 'sideload:saya')
    assert.equal(browseState.walkthrough.title, 'CLANNAD')
    assert.deepEqual(browseState.progress.checked, ['0:0:12345678'])

    // DELETE kagari -> active falls back to demiurge
    const delB = await fetch(`${ctx.baseUrl}/api/now-playing?device=kagari`, {
      method: 'DELETE',
      headers
    })
    assert.equal(delB.status, 204)

    const activeState = await (
      await fetch(
        `${ctx.baseUrl}/api/phone/state?t=${encodeURIComponent(phoneToken)}`
      )
    ).json()
    assert.equal(activeState.active.device, 'demiurge')
    assert.equal(activeState.walkthrough.title, 'CLANNAD')
    assert.deepEqual(activeState.progress.checked, ['0:0:12345678'])

    // Push 10 distinct games -> recent list capped at 8
    for (let i = 1; i <= 10; i += 1) {
      await fetch(`${ctx.baseUrl}/api/now-playing`, {
        method: 'PUT',
        headers,
        body: JSON.stringify({
          gameKey: `sideload:game-${i}`,
          title: `Game ${i}`,
          device: 'demiurge',
          startedAt: `2026-06-01T12:${String(i).padStart(2, '0')}:00.000Z`
        })
      })
    }
    const npRecent = await (
      await fetch(`${ctx.baseUrl}/api/now-playing`, { headers })
    ).json()
    assert.equal(npRecent.recent.length, 8)
    assert.equal(npRecent.recent[0].gameKey, 'sideload:game-10')
    assert.equal(npRecent.recent[7].gameKey, 'sideload:game-3')

    // Stop last session -> active becomes null
    await fetch(`${ctx.baseUrl}/api/now-playing?device=demiurge`, {
      method: 'DELETE',
      headers
    })
    const npEmpty = await (
      await fetch(`${ctx.baseUrl}/api/now-playing`, { headers })
    ).json()
    assert.equal(npEmpty.active, null)
    assert.equal(npEmpty.recent.length, 8)
  } finally {
    await ctx.close()
  }
})

test('walkthrough hub SSE emits initial state, updates on progress change, and cleans up on disconnect', async () => {
  const ctx = await startTestServer({ ssePingMs: 60_000 })
  const headers = {
    Authorization: `Bearer ${ctx.token}`,
    'Content-Type': 'application/json'
  }
  const gameKey = 'sk-sse-game'
  const wtUrl = 'https://seiya-saiga.com/game/test/sse.html'
  const wtKey = sha1(wtUrl)

  const controller = new AbortController()
  try {
    await fetch(`${ctx.baseUrl}/api/now-playing`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        gameKey,
        title: 'SSE Game',
        walkthroughKey: wtKey,
        device: 'demiurge',
        startedAt: '2026-06-01T10:00:00.000Z'
      })
    })

    const { url: phoneUrl } = await (
      await fetch(`${ctx.baseUrl}/api/phone/link`, { headers })
    ).json()
    const phoneToken = new URL(phoneUrl).searchParams.get('t')

    const sseRes = await fetch(
      `${ctx.baseUrl}/api/phone/events?t=${encodeURIComponent(phoneToken)}`,
      { signal: controller.signal }
    )
    assert.equal(sseRes.status, 200)
    assert.match(sseRes.headers.get('content-type') || '', /text\/event-stream/)

    const reader = sseRes.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''

    async function nextEvent() {
      while (true) {
        const idx = buffer.indexOf('\n\n')
        if (idx !== -1) {
          const block = buffer.slice(0, idx)
          buffer = buffer.slice(idx + 2)
          let event = 'message'
          let data = ''
          for (const line of block.split('\n')) {
            if (line.startsWith('event:')) event = line.slice(6).trim()
            if (line.startsWith('data:')) data += line.slice(5).trim()
          }
          return { event, data: data ? JSON.parse(data) : null }
        }
        const { value, done } = await reader.read()
        if (done) throw new Error('SSE stream ended unexpectedly')
        buffer += decoder.decode(value, { stream: true })
      }
    }

    // 1) Initial state event on connect
    const ev1 = await nextEvent()
    assert.equal(ev1.event, 'state')
    assert.equal(ev1.data.active.gameKey, gameKey)
    assert.equal(ev1.data.progress, null)

    // 2) Update progress -> SSE emits updated state
    await fetch(`${ctx.baseUrl}/api/walkthrough-progress/${gameKey}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        url: wtUrl,
        checked: ['0:0:aabbccdd'],
        currentRoute: 0,
        updatedAt: '2026-06-01T10:05:00.000Z'
      })
    })

    const ev2 = await nextEvent()
    assert.equal(ev2.event, 'state')
    assert.deepEqual(ev2.data.progress.checked, ['0:0:aabbccdd'])
    assert.equal(ev2.data.progress.currentRoute, 0)

    // 3) Phone progress POST -> SSE emits updated state
    await fetch(
      `${ctx.baseUrl}/api/phone/progress?t=${encodeURIComponent(phoneToken)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          gameKey,
          url: wtUrl,
          stepId: '0:1:11223344',
          checked: true
        })
      }
    )

    const ev3 = await nextEvent()
    assert.equal(ev3.event, 'state')
    assert.deepEqual(ev3.data.progress.checked, [
      '0:0:aabbccdd',
      '0:1:11223344'
    ])

    // Disconnect client cleanly
    controller.abort()
    await reader.cancel().catch(() => {})
  } finally {
    controller.abort()
    await ctx.close()
  }
})

test('item 7: PUT /api/saves/:id keeps newest 10 history copies, fails safely when history backup fails, serializes concurrent base-hash checks, and cleans up interrupted uploads', async () => {
  const ctx = await startTestServer()
  const headers = {
    Authorization: `Bearer ${ctx.token}`,
    'X-Heroic-Device': 'demiurge',
    'Content-Type': 'application/zip'
  }
  const savesDir = path.join(ctx.dataDir, 'saves')

  try {
    // 1) Initial upload -> no history yet
    const putSave = async (id, content, extraHeaders = {}, query = '') => {
      const res = await fetch(
        `${ctx.baseUrl}/api/saves/${encodeURIComponent(id)}${query}`,
        {
          method: 'PUT',
          headers: { ...headers, ...extraHeaders },
          body: Buffer.from(content)
        }
      )
      return { status: res.status, body: await res.json() }
    }

    const r1 = await putSave('clannad', 'SAVE-V1')
    assert.equal(r1.status, 200)
    const histDir = path.join(savesDir, 'history', 'clannad')
    assert.equal(existsSync(histDir), false)

    // Re-uploading identical bytes does not create a history copy
    const r1Dup = await putSave('clannad', 'SAVE-V1', {}, '?force=1')
    assert.equal(r1Dup.status, 200)
    assert.equal(existsSync(histDir), false)

    // Upload 12 distinct replacements (V2..V13) -> keeps newest 10 replaced versions (V3..V12)
    const metas = [r1Dup.body]
    for (let i = 2; i <= 13; i++) {
      const r = await putSave('clannad', `SAVE-V${i}`, {}, '?force=1')
      assert.equal(r.status, 200)
      metas.push(r.body)
    }

    const historyFiles = (await readdir(histDir))
      .filter((f) => f.endsWith('.zip'))
      .sort()
    assert.equal(historyFiles.length, 10)

    // Expected retained history entries are metas[2] (V3) through metas[11] (V12)
    const expectedNames = metas.slice(2, 12).map((m) => {
      const stamp = m.updatedAt.replace(/[:.]/g, '-')
      return `${stamp}-${m.hash.slice(0, 8)}.zip`
    })
    assert.deepEqual(historyFiles, expectedNames.sort())
    const latestArchivedBytes = await readFile(
      path.join(histDir, expectedNames[expectedNames.length - 1]),
      'utf8'
    )
    assert.equal(latestArchivedBytes, 'SAVE-V12')

    // 2) If keeping the old copy fails, fail the request and leave current save untouched
    const failInit = await putSave('failgame', 'KEEP-ME-V1')
    assert.equal(failInit.status, 200)
    // Block history directory creation by placing a regular file where savesDir/history/failgame should be
    await mkdir(path.join(savesDir, 'history'), { recursive: true })
    await writeFile(path.join(savesDir, 'history', 'failgame'), 'BLOCKER')

    const failOverwrite = await putSave(
      'failgame',
      'SHOULD-NOT-OVERWRITE',
      {},
      '?force=1'
    )
    assert.equal(failOverwrite.status, 500)
    const afterFailDownload = await fetch(`${ctx.baseUrl}/api/saves/failgame`, {
      headers: { Authorization: `Bearer ${ctx.token}` }
    })
    assert.equal(afterFailDownload.status, 200)
    assert.equal(await afterFailDownload.text(), 'KEEP-ME-V1')
    const afterFailMeta = await (
      await fetch(`${ctx.baseUrl}/api/saves/failgame/meta`, {
        headers: { Authorization: `Bearer ${ctx.token}` }
      })
    ).json()
    assert.equal(afterFailMeta.hash, failInit.body.hash)

    // 3) Two concurrent PUTs with the same base hash: serialized re-check lets one win (200) and rejects the other (409)
    const raceInit = await putSave('racegame', 'RACE-BASE')
    assert.equal(raceInit.status, 200)
    const baseHash = raceInit.body.hash

    const startStagedPut = (payloadPart1, payloadPart2) => {
      const targetUrl = new URL(`${ctx.baseUrl}/api/saves/racegame`)
      let releaseSecondChunk
      const gate = new Promise((resolve) => {
        releaseSecondChunk = resolve
      })
      const responsePromise = new Promise((resolve, reject) => {
        const req = http.request(
          {
            hostname: targetUrl.hostname,
            port: targetUrl.port,
            path: targetUrl.pathname,
            method: 'PUT',
            headers: {
              Authorization: `Bearer ${ctx.token}`,
              'X-Heroic-Device': 'demiurge',
              'Content-Type': 'application/zip',
              'X-Base-Hash': baseHash,
              'Content-Length':
                Buffer.byteLength(payloadPart1) +
                Buffer.byteLength(payloadPart2)
            }
          },
          (res) => {
            const chunks = []
            res.on('data', (c) => chunks.push(c))
            res.on('end', () => {
              resolve({
                status: res.statusCode,
                body: JSON.parse(Buffer.concat(chunks).toString('utf8'))
              })
            })
          }
        )
        req.on('error', reject)
        req.write(payloadPart1)
        gate.then(() => {
          req.end(payloadPart2)
        })
      })
      return { responsePromise, release: releaseSecondChunk }
    }

    const reqA = startStagedPut('RACE-A-', 'WINNER-OR-LOSER')
    const reqB = startStagedPut('RACE-B-', 'WINNER-OR-LOSER')
    await new Promise((r) => setTimeout(r, 40))
    reqA.release()
    reqB.release()
    const [resA, resB] = await Promise.all([
      reqA.responsePromise,
      reqB.responsePromise
    ])
    const statuses = [resA.status, resB.status].sort((a, b) => a - b)
    assert.deepEqual(statuses, [200, 409])
    const winner = resA.status === 200 ? resA.body : resB.body
    const loser = resA.status === 409 ? resA.body : resB.body
    assert.equal(loser.remote.hash, winner.hash)

    // 4) Interrupted upload removes temp file and leaves current save untouched
    const intInit = await putSave('interrupted', 'INTACT-SAVE')
    assert.equal(intInit.status, 200)

    await new Promise((resolve) => {
      const targetUrl = new URL(`${ctx.baseUrl}/api/saves/interrupted?force=1`)
      const req = http.request({
        hostname: targetUrl.hostname,
        port: targetUrl.port,
        path: `${targetUrl.pathname}${targetUrl.search}`,
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${ctx.token}`,
          'X-Heroic-Device': 'demiurge',
          'Content-Type': 'application/zip',
          'Content-Length': 10_000
        }
      })
      req.on('error', () => resolve())
      req.on('close', () => resolve())
      req.write(Buffer.alloc(128, 88))
      setTimeout(() => {
        req.destroy()
      }, 40)
    })

    await new Promise((r) => setTimeout(r, 80))
    const afterIntDl = await fetch(`${ctx.baseUrl}/api/saves/interrupted`, {
      headers: { Authorization: `Bearer ${ctx.token}` }
    })
    assert.equal(afterIntDl.status, 200)
    assert.equal(await afterIntDl.text(), 'INTACT-SAVE')

    const savesDirEntries = await readdir(savesDir)
    const leftoverTemps = savesDirEntries.filter(
      (name) => name.startsWith('.') || name.includes('.tmp')
    )
    assert.deepEqual(leftoverTemps, [])
  } finally {
    await ctx.close()
  }
})

test('extracts a single wrapped volume set, retains credits and leaves game assets alone', async () => {
  const ctx = await startTestServer({
    async runArchiveExtractor(input, output) {
      const name = path.basename(input)
      if (name === 'Game.7z.001') {
        assert.equal(await readFile(input.slice(0, -1) + '2', 'utf8'), 'part2')
        await writeFile(path.join(output, 'Game.exe'), 'play')
      } else if (name === 'Assets.rar') {
        await writeFile(path.join(output, 'Game.exe'), 'play')
        await writeFile(path.join(output, 'data.zip'), 'data')
      } else {
        assert.ok(['Wrapper.rar', 'Missing.rar'].includes(name))
        await writeFile(path.join(output, 'credits.txt'), 'notes')
        const dir = path.join(output, 'bundle')
        await mkdir(dir)
        await writeFile(path.join(dir, 'Game.7z.001'), 'part1')
        const last = name === 'Wrapper.rar' ? '002' : '003'
        await writeFile(path.join(dir, 'Game.7z.' + last), 'part2')
      }
    }
  })
  const upload = (name) =>
    fetch(
      ctx.baseUrl + '/api/archives/' + name + '?extract=1&deleteArchive=1',
      {
        method: 'PUT',
        headers: { Authorization: 'Bearer ' + ctx.token },
        body: 'archive'
      }
    )
  try {
    const res = await upload('Wrapper.rar')
    assert.equal(res.status, 200)
    const dir = path.join(ctx.libraryDir, 'Wrapper')
    assert.equal(await readFile(path.join(dir, 'credits.txt'), 'utf8'), 'notes')
    assert.deepEqual(await readdir(path.join(dir, 'bundle')), ['Game.exe'])
    assert.equal((await upload('Assets.rar')).status, 200)
    assert.equal(
      await readFile(path.join(ctx.libraryDir, 'Assets/data.zip'), 'utf8'),
      'data'
    )
    assert.equal((await upload('Missing.rar')).status, 400)
    assert.ok(existsSync(path.join(ctx.libraryDir, 'Missing.rar')))
    assert.ok(!existsSync(path.join(ctx.libraryDir, 'Missing')))
    assert.ok(
      !(await readdir(ctx.libraryDir)).some((n) =>
        n.startsWith('.shorekeeper-extract-')
      )
    )
  } finally {
    await ctx.close()
  }
})

test('live catalog includes metadataUpdatedAt and LWW merges favourite/hidden removals', async () => {
  const ctx = await startTestServer()
  const headers = {
    Authorization: `Bearer ${ctx.token}`,
    'Content-Type': 'application/json'
  }
  try {
    const initialLive = await fetch(`${ctx.baseUrl}/api/catalog?live=1`, {
      headers: { Authorization: `Bearer ${ctx.token}` }
    })
    assert.equal(initialLive.status, 200)
    const initialPayload = await initialLive.json()
    assert.equal(initialPayload.metadataUpdatedAt, null)

    // Device A adds a favourite and hides a game
    const addRes = await fetch(`${ctx.baseUrl}/api/metadata`, {
      method: 'POST',
      headers: { ...headers, 'X-Heroic-Device': 'kagari' },
      body: JSON.stringify({
        favourites: [{ appName: 'sk-a', title: 'Game A' }],
        favouritesMembership: {
          'sk-a': {
            member: true,
            title: 'Game A',
            updatedAt: '2026-12-21T07:00:00.000Z',
            device: 'kagari'
          }
        },
        hidden: [{ appName: 'sk-b', title: 'Game B' }],
        hiddenMembership: {
          'sk-b': {
            member: true,
            title: 'Game B',
            updatedAt: '2026-12-21T07:00:00.000Z',
            device: 'kagari'
          }
        }
      })
    })
    assert.equal(addRes.status, 200)
    const afterAdd = await addRes.json()
    assert.deepEqual(afterAdd.favourites, [
      { appName: 'sk-a', title: 'Game A' }
    ])
    assert.deepEqual(afterAdd.hidden, [{ appName: 'sk-b', title: 'Game B' }])

    // Live catalog now reports metadataUpdatedAt matching the server write
    const liveAfterAdd = await fetch(`${ctx.baseUrl}/api/catalog?live=1`, {
      headers: { Authorization: `Bearer ${ctx.token}` }
    })
    assert.equal(liveAfterAdd.status, 200)
    const livePayload = await liveAfterAdd.json()
    assert.equal(livePayload.metadataUpdatedAt, afterAdd.updatedAt)

    // Device B removes favourite and unhides game with a newer timestamp
    const removeRes = await fetch(`${ctx.baseUrl}/api/metadata`, {
      method: 'POST',
      headers: { ...headers, 'X-Heroic-Device': 'demiurge' },
      body: JSON.stringify({
        favourites: [],
        favouritesMembership: {
          'sk-a': {
            member: false,
            title: 'Game A',
            updatedAt: '2026-12-21T07:05:00.000Z',
            device: 'demiurge'
          }
        },
        hidden: [],
        hiddenMembership: {
          'sk-b': {
            member: false,
            title: 'Game B',
            updatedAt: '2026-12-21T07:05:00.000Z',
            device: 'demiurge'
          }
        }
      })
    })
    assert.equal(removeRes.status, 200)
    const afterRemove = await removeRes.json()
    assert.deepEqual(afterRemove.favourites, [])
    assert.deepEqual(afterRemove.hidden, [])

    // Stale first-sync client sending EPOCH membership cannot resurrect removed item
    const staleRes = await fetch(`${ctx.baseUrl}/api/metadata`, {
      method: 'POST',
      headers: { ...headers, 'X-Heroic-Device': 'old-laptop' },
      body: JSON.stringify({
        favourites: [{ appName: 'sk-a', title: 'Game A' }],
        favouritesMembership: {
          'sk-a': {
            member: true,
            title: 'Game A',
            updatedAt: '1970-01-01T00:00:00.000Z',
            device: 'old-laptop'
          }
        }
      })
    })
    assert.equal(staleRes.status, 200)
    const afterStale = await staleRes.json()
    assert.deepEqual(afterStale.favourites, [])
  } finally {
    await ctx.close()
  }
})
