import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createToolsRoutes } from './tools.mjs'

async function startToolsTestServer(options = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'shorekeeper-tools-'))
  const handleToolsRequest = createToolsRoutes({
    dataDir,
    onHashComputed: options.onHashComputed,
    token: options.token
  })

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    const handled = await handleToolsRequest(
      req,
      res,
      url.pathname,
      req.method || 'GET'
    )
    if (!handled) {
      res.writeHead(404, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: 'Not found' }))
    }
  })

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  const baseUrl = `http://127.0.0.1:${address.port}`

  return {
    dataDir,
    leDir: path.join(dataDir, 'tools', 'locale-emulator'),
    baseUrl,
    close: async () => {
      await new Promise((resolve) => server.close(resolve))
      await rm(dataDir, { recursive: true, force: true })
    }
  }
}

function sha256Hex(content) {
  return createHash('sha256').update(content).digest('hex')
}

test('manifest returns 404 when folder is missing or lacks LEProc.exe', async () => {
  const ctx = await startToolsTestServer()
  try {
    const missingRes = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/manifest`
    )
    assert.equal(missingRes.status, 404)

    await mkdir(ctx.leDir, { recursive: true })
    await writeFile(path.join(ctx.leDir, 'LoaderDll.dll'), 'dll-bytes')

    const noExeRes = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/manifest`
    )
    assert.equal(noExeRes.status, 404)
  } finally {
    await ctx.close()
  }
})

test('manifest returns version and accurate sha256 hashes, cached across repeat calls', async () => {
  const hashedPaths = []
  const ctx = await startToolsTestServer({
    onHashComputed: (relPath) => hashedPaths.push(relPath)
  })

  try {
    await mkdir(path.join(ctx.leDir, 'Lang'), { recursive: true })
    const exeBytes = Buffer.from('MZ-FAKE-LEPROC')
    const configXml = '<LEConfig version="2.5.0.1"></LEConfig>'
    const langText = 'ja=Japanese'

    await writeFile(path.join(ctx.leDir, 'LEProc.exe'), exeBytes)
    await writeFile(path.join(ctx.leDir, 'LEConfig.xml'), configXml, 'utf8')
    await writeFile(path.join(ctx.leDir, 'Lang', 'ja.txt'), langText, 'utf8')

    const res1 = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/manifest`
    )
    assert.equal(res1.status, 200)
    const manifest1 = await res1.json()

    assert.equal(manifest1.version, '2.5.0.1')
    assert.deepEqual(manifest1.files, [
      {
        relPath: 'Lang/ja.txt',
        size: Buffer.byteLength(langText),
        sha256: sha256Hex(langText)
      },
      {
        relPath: 'LEConfig.xml',
        size: Buffer.byteLength(configXml),
        sha256: sha256Hex(configXml)
      },
      {
        relPath: 'LEProc.exe',
        size: exeBytes.length,
        sha256: sha256Hex(exeBytes)
      }
    ])
    assert.equal(hashedPaths.length, 3)

    // Repeat call should hit the (relPath, size, mtime) cache and compute 0 hashes.
    const res2 = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/manifest`
    )
    assert.equal(res2.status, 200)
    const manifest2 = await res2.json()
    assert.deepEqual(manifest2, manifest1)
    assert.equal(hashedPaths.length, 3)

    // Modifying a file invalidates only that file's cached hash.
    const updatedLang = 'ja=Japanese-v2'
    await writeFile(path.join(ctx.leDir, 'Lang', 'ja.txt'), updatedLang, 'utf8')
    const res3 = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/manifest`
    )
    assert.equal(res3.status, 200)
    const manifest3 = await res3.json()
    const langFile = manifest3.files.find((f) => f.relPath === 'Lang/ja.txt')
    assert.equal(langFile.sha256, sha256Hex(updatedLang))
    assert.equal(hashedPaths.length, 4)
  } finally {
    await ctx.close()
  }
})

test('file endpoint streams manifest files, rejects traversal, and returns 404 for unknown paths', async () => {
  const ctx = await startToolsTestServer()
  try {
    await mkdir(path.join(ctx.leDir, 'Lang'), { recursive: true })
    await writeFile(path.join(ctx.leDir, 'LEProc.exe'), 'LEPROC-BINARY')
    await writeFile(path.join(ctx.leDir, 'Lang', 'en.txt'), 'en=English')
    await writeFile(path.join(ctx.dataDir, 'secret.txt'), 'TOP-SECRET')

    const okRes = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/file?path=${encodeURIComponent('Lang/en.txt')}`
    )
    assert.equal(okRes.status, 200)
    assert.equal(await okRes.text(), 'en=English')

    for (const badPath of [
      '../secret.txt',
      '../../secret.txt',
      'Lang/../../secret.txt',
      '/etc/passwd',
      'Lang\\en.txt',
      ''
    ]) {
      const badRes = await fetch(
        `${ctx.baseUrl}/api/tools/locale-emulator/file?path=${encodeURIComponent(badPath)}`
      )
      assert.equal(
        badRes.status,
        400,
        `expected 400 for traversal/invalid path: ${badPath}`
      )
    }

    const unknownRes = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/file?path=${encodeURIComponent('does-not-exist.dll')}`
    )
    assert.equal(unknownRes.status, 404)
  } finally {
    await ctx.close()
  }
})

test('PUT file and POST commit enforce bearer auth, validate paths/hashes, and atomically publish', async () => {
  const token = 'secret-test-token'
  const ctx = await startToolsTestServer({ token })
  const authHeaders = { Authorization: `Bearer ${token}` }

  try {
    // Missing/wrong bearer token is rejected.
    const unauthPut = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/file?path=LEProc.exe`,
      { method: 'PUT', body: 'EXE' }
    )
    assert.equal(unauthPut.status, 401)

    const wrongCommit = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/commit`,
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer wrong',
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ files: [] })
      }
    )
    assert.equal(wrongCommit.status, 401)

    // Path traversal is rejected on PUT.
    const badPut = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/file?path=${encodeURIComponent('../escape.exe')}`,
      { method: 'PUT', headers: authHeaders, body: 'EVIL' }
    )
    assert.equal(badPut.status, 400)

    const exeBytes = Buffer.from('MZ-OFFICIAL-LEPROC')
    const versionXml =
      '<?xml version="1.0" encoding="utf-8"?><LEVersion Version="2.5.0.1" />'
    const langXml = '<Lang>ja</Lang>'

    for (const [relPath, content] of [
      ['LEProc.exe', exeBytes],
      ['LEVersion.xml', versionXml],
      ['Lang/ja.xaml', langXml]
    ]) {
      const putRes = await fetch(
        `${ctx.baseUrl}/api/tools/locale-emulator/file?path=${encodeURIComponent(relPath)}`,
        {
          method: 'PUT',
          headers: authHeaders,
          body: content
        }
      )
      assert.equal(putRes.status, 200)
      const putJson = await putRes.json()
      assert.equal(putJson.ok, true)
      assert.equal(putJson.sha256, sha256Hex(content))
    }

    // Commit without LEProc.exe is refused.
    const noExeCommit = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/commit`,
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: [{ relPath: 'LEVersion.xml', sha256: sha256Hex(versionXml) }]
        })
      }
    )
    assert.equal(noExeCommit.status, 400)

    // Commit with wrong hash is refused.
    const badHashCommit = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/commit`,
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: [{ relPath: 'LEProc.exe', sha256: sha256Hex('WRONG-BYTES') }]
        })
      }
    )
    assert.equal(badHashCommit.status, 400)

    // Still 404 before a valid commit.
    const preManifest = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/manifest`
    )
    assert.equal(preManifest.status, 404)

    // Valid commit atomically publishes the staged directory.
    const commitRes = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/commit`,
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: [
            { relPath: 'LEProc.exe', sha256: sha256Hex(exeBytes) },
            { relPath: 'LEVersion.xml', sha256: sha256Hex(versionXml) },
            { relPath: 'Lang/ja.xaml', sha256: sha256Hex(langXml) }
          ]
        })
      }
    )
    assert.equal(commitRes.status, 200)
    const commitJson = await commitRes.json()
    assert.equal(commitJson.ok, true)
    assert.equal(commitJson.manifest.version, '2.5.0.1')
    assert.equal(commitJson.manifest.files.length, 3)

    // Manifest and file download now serve the committed copy.
    const manifestRes = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/manifest`
    )
    assert.equal(manifestRes.status, 200)
    const manifest = await manifestRes.json()
    assert.equal(manifest.version, '2.5.0.1')

    const fileRes = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/file?path=${encodeURIComponent('Lang/ja.xaml')}`
    )
    assert.equal(fileRes.status, 200)
    assert.equal(await fileRes.text(), langXml)
  } finally {
    await ctx.close()
  }
})

test('PUT file and POST commit return 409 when NAS already has a Locale Emulator copy', async () => {
  const token = 'secret-test-token'
  const ctx = await startToolsTestServer({ token })
  const authHeaders = { Authorization: `Bearer ${token}` }

  try {
    await mkdir(ctx.leDir, { recursive: true })
    await writeFile(path.join(ctx.leDir, 'LEProc.exe'), 'EXISTING-COPY')

    const putRes = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/file?path=LEProc.exe`,
      { method: 'PUT', headers: authHeaders, body: 'NEW-COPY' }
    )
    assert.equal(putRes.status, 409)

    const commitRes = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/commit`,
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          files: [{ relPath: 'LEProc.exe', sha256: sha256Hex('NEW-COPY') }]
        })
      }
    )
    assert.equal(commitRes.status, 409)

    const fileRes = await fetch(
      `${ctx.baseUrl}/api/tools/locale-emulator/file?path=LEProc.exe`
    )
    assert.equal(fileRes.status, 200)
    assert.equal(await fileRes.text(), 'EXISTING-COPY')
  } finally {
    await ctx.close()
  }
})
