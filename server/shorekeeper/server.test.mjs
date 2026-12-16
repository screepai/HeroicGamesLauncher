import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createShorekeeperServer, ensureToken } from './server.mjs'

async function startTestServer() {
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
    smbShareHint: '//shorekeeper/vns'
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`

  return {
    baseUrl,
    token,
    libraryDir,
    dataDir,
    close: async () => {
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
