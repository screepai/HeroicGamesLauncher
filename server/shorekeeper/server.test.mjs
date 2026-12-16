import test from 'node:test'
import assert from 'node:assert/strict'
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
    assert.equal(Buffer.from(await downloaded.arrayBuffer()).toString(), 'ZIP-V2')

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
