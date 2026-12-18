import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { createGameFilesRoutes } from './gameFiles.mjs'
import { createShorekeeperServer } from './server.mjs'

function sha256Hex(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

async function startGameFilesTestServer(options = {}) {
  const rootTmp = await mkdtemp(path.join(os.tmpdir(), 'sk-gamefiles-'))
  const dataDir = path.join(rootTmp, 'data')
  const libraryDir = path.join(rootTmp, 'library')
  const outsideDir = path.join(rootTmp, 'outside')
  const gameDir = path.join(libraryDir, 'MyVN')
  await mkdir(dataDir, { recursive: true })
  await mkdir(gameDir, { recursive: true })
  await mkdir(outsideDir, { recursive: true })
  await writeFile(path.join(libraryDir, 'ArchiveGame.zip'), 'fake-zip')

  let invalidateCount = 0
  const entries = [
    {
      id: 'sk-myvn-1111',
      title: 'MyVN',
      relativePath: 'MyVN',
      isArchive: false
    },
    {
      id: 'sk-archive-2222',
      title: 'ArchiveGame',
      relativePath: 'ArchiveGame.zip',
      isArchive: true
    }
  ]

  const catalog = {
    async read() {
      return {
        items: entries,
        byId: new Map(entries.map((e) => [e.id, e]))
      }
    },
    invalidate() {
      invalidateCount += 1
    }
  }

  const handleGameFilesRequest = createGameFilesRoutes({
    dataDir,
    libraryDir,
    catalog,
    maxHistoryOps: options.maxHistoryOps,
    maxStagedFileBytes: options.maxStagedFileBytes,
    staleStagingMaxAgeMs: options.staleStagingMaxAgeMs
  })

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || '/', 'http://localhost')
    const handled = await handleGameFilesRequest(
      req,
      res,
      url,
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
    rootTmp,
    dataDir,
    libraryDir,
    outsideDir,
    gameDir,
    gameId: 'sk-myvn-1111',
    archiveGameId: 'sk-archive-2222',
    baseUrl,
    getInvalidateCount: () => invalidateCount,
    close: async () => {
      await new Promise((resolve) => server.close(resolve))
      await rm(rootTmp, { recursive: true, force: true })
    }
  }
}

async function stageAndCommit(
  ctx,
  { opId, destRelDir = '', files = [], dirs = [] }
) {
  const commitFiles = []
  for (const f of files) {
    const buf = Buffer.isBuffer(f.content)
      ? f.content
      : Buffer.from(f.content, 'utf8')
    const putRes = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/staging?op=${encodeURIComponent(opId)}&path=${encodeURIComponent(f.relPath)}`,
      {
        method: 'PUT',
        body: buf
      }
    )
    assert.equal(putRes.status, 200, `staging PUT failed for ${f.relPath}`)
    commitFiles.push({
      relPath: f.relPath,
      size: buf.length,
      sha256: f.sha256Override ?? sha256Hex(buf)
    })
  }

  return fetch(`${ctx.baseUrl}/api/games/${ctx.gameId}/files/commit`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      opId,
      destRelDir,
      files: commitFiles,
      dirs
    })
  })
}

test('rejects path traversal, drive letters, colons, NUL, and symlink escapes; listing never follows symlinks', async () => {
  const ctx = await startGameFilesTestServer()
  try {
    await writeFile(path.join(ctx.outsideDir, 'secret.txt'), 'top-secret')
    await symlink(ctx.outsideDir, path.join(ctx.gameDir, 'escape-dir'))
    await symlink(
      path.join(ctx.outsideDir, 'secret.txt'),
      path.join(ctx.gameDir, 'escape-file.txt')
    )
    await mkdir(path.join(ctx.gameDir, 'B_folder'))
    await mkdir(path.join(ctx.gameDir, 'a_folder'))
    await writeFile(path.join(ctx.gameDir, 'file10.txt'), 'ten')
    await writeFile(path.join(ctx.gameDir, 'file2.txt'), 'two')

    // List root: folders first, natural sort, symlinks not treated as dirs or followed.
    const listRes = await fetch(`${ctx.baseUrl}/api/games/${ctx.gameId}/files`)
    assert.equal(listRes.status, 200)
    const listData = await listRes.json()
    assert.equal(listData.relDir, '')
    assert.equal(listData.truncated, false)
    assert.deepEqual(
      listData.entries.map((e) => [e.name, e.isDir]),
      [
        ['a_folder', true],
        ['B_folder', true],
        ['escape-dir', false],
        ['escape-file.txt', false],
        ['file2.txt', false],
        ['file10.txt', false]
      ]
    )

    // Traversal and bad paths rejected on list and raw.
    for (const bad of [
      '../outside',
      '/etc/passwd',
      'C:\\Windows',
      'foo:bar',
      'foo\0bar',
      'escape-dir',
      'escape-dir/secret.txt',
      'escape-file.txt'
    ]) {
      const r1 = await fetch(
        `${ctx.baseUrl}/api/games/${ctx.gameId}/files?dir=${encodeURIComponent(bad)}`
      )
      assert.equal(r1.status, 400, `list should reject ${bad}`)

      const r2 = await fetch(
        `${ctx.baseUrl}/api/games/${ctx.gameId}/files/raw?path=${encodeURIComponent(bad)}`
      )
      assert.equal(r2.status, 400, `raw should reject ${bad}`)
    }

    // Valid raw download works.
    const rawOk = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/raw?path=file2.txt`
    )
    assert.equal(rawOk.status, 200)
    assert.equal(await rawOk.text(), 'two')
  } finally {
    await ctx.close()
  }
})

test('refuses archive catalog entries with 409 on all routes', async () => {
  const ctx = await startGameFilesTestServer()
  try {
    const rList = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.archiveGameId}/files`
    )
    assert.equal(rList.status, 409)

    const rMkdir = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.archiveGameId}/files/mkdir`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ relDir: '', name: 'sub' })
      }
    )
    assert.equal(rMkdir.status, 409)

    const rHistory = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.archiveGameId}/files/history`
    )
    assert.equal(rHistory.status, 409)
  } finally {
    await ctx.close()
  }
})

test('staging + commit with overwrite backs up original and undo restores byte-identical file', async () => {
  const ctx = await startGameFilesTestServer()
  try {
    const origBytes = Buffer.from([0x00, 0x01, 0x02, 0xff, 0xfe, 0x41, 0x42])
    const patchedBytes = Buffer.from([0xaa, 0xbb, 0xcc, 0xdd, 0xee])
    const targetPath = path.join(ctx.gameDir, 'patch.xp3')
    await writeFile(targetPath, origBytes)

    const commitRes = await stageAndCommit(ctx, {
      opId: 'op-copyin-0001',
      destRelDir: '',
      files: [
        { relPath: 'patch.xp3', content: patchedBytes },
        { relPath: 'extras/readme.txt', content: 'hello patch' }
      ],
      dirs: ['extras', 'extras/empty-dir']
    })
    assert.equal(commitRes.status, 200)
    const op = await commitRes.json()
    assert.equal(op.id, 'op-copyin-0001')
    assert.equal(op.kind, 'copy-in')
    assert.equal(op.undoable, true)
    assert.equal(op.undone, false)
    assert.equal(ctx.getInvalidateCount(), 1)

    // Files written, staging cleaned, backup created.
    assert.deepEqual(await readFile(targetPath), patchedBytes)
    assert.equal(
      await readFile(path.join(ctx.gameDir, 'extras', 'readme.txt'), 'utf8'),
      'hello patch'
    )
    assert.equal(
      existsSync(path.join(ctx.gameDir, 'extras', 'empty-dir')),
      true
    )
    assert.equal(
      existsSync(
        path.join(
          ctx.dataDir,
          'game-files',
          ctx.gameId,
          'staging',
          'op-copyin-0001'
        )
      ),
      false
    )
    assert.equal(
      existsSync(
        path.join(
          ctx.dataDir,
          'game-files',
          ctx.gameId,
          'backups',
          'op-copyin-0001'
        )
      ),
      true
    )

    // Undo restores byte-identical original and removes created files/dirs.
    const undoRes = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/undo`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opId: op.id })
      }
    )
    assert.equal(undoRes.status, 200)
    const undoneOp = await undoRes.json()
    assert.equal(undoneOp.undone, true)
    assert.equal(undoneOp.undoable, false)
    assert.equal(ctx.getInvalidateCount(), 2)

    assert.deepEqual(await readFile(targetPath), origBytes)
    assert.equal(existsSync(path.join(ctx.gameDir, 'extras')), false)
    assert.equal(
      existsSync(
        path.join(
          ctx.dataDir,
          'game-files',
          ctx.gameId,
          'backups',
          'op-copyin-0001'
        )
      ),
      false
    )
  } finally {
    await ctx.close()
  }
})

test('hash mismatch on commit leaves game directory completely untouched', async () => {
  const ctx = await startGameFilesTestServer()
  try {
    const existingPath = path.join(ctx.gameDir, 'keep.txt')
    await writeFile(existingPath, 'original')

    const commitRes = await stageAndCommit(ctx, {
      opId: 'op-badhash-01',
      files: [
        { relPath: 'keep.txt', content: 'overwrite-attempt' },
        {
          relPath: 'newfile.txt',
          content: 'new-data',
          sha256Override: '0'.repeat(64)
        }
      ]
    })
    assert.equal(commitRes.status, 400)
    const errBody = await commitRes.json()
    assert.match(errBody.error, /SHA-256 mismatch/i)

    assert.equal(await readFile(existingPath, 'utf8'), 'original')
    assert.equal(existsSync(path.join(ctx.gameDir, 'newfile.txt')), false)
    assert.equal(ctx.getInvalidateCount(), 0)
  } finally {
    await ctx.close()
  }
})

test('move, rename, and mkdir refuse existing targets (case-insensitive) and invalidate catalog', async () => {
  const ctx = await startGameFilesTestServer()
  try {
    await writeFile(path.join(ctx.gameDir, 'Alpha.txt'), 'a')
    await writeFile(path.join(ctx.gameDir, 'Beta.txt'), 'b')

    // mkdir works
    const mkdirOk = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/mkdir`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ relDir: '', name: 'SubDir' })
      }
    )
    assert.equal(mkdirOk.status, 200)
    assert.equal(ctx.getInvalidateCount(), 1)

    // mkdir refuses case-insensitive collision
    const mkdirDup = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/mkdir`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ relDir: '', name: 'subdir' })
      }
    )
    assert.equal(mkdirDup.status, 409)

    // rename refuses case-insensitive collision with another file
    const renameDup = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/rename`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rel: 'Alpha.txt', newName: 'beta.txt' })
      }
    )
    assert.equal(renameDup.status, 409)

    // case-only rename of the same file succeeds
    const renameCase = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/rename`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rel: 'Alpha.txt', newName: 'alpha.txt' })
      }
    )
    assert.equal(renameCase.status, 200)
    assert.equal(existsSync(path.join(ctx.gameDir, 'alpha.txt')), true)

    // move refuses existing case-insensitive target
    await writeFile(path.join(ctx.gameDir, 'SubDir', 'ALPHA.TXT'), 'existing')
    const moveDup = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/move`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fromRel: 'alpha.txt', toRelDir: 'SubDir' })
      }
    )
    assert.equal(moveDup.status, 409)

    // move to non-colliding target succeeds
    const moveOk = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/move`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fromRel: 'Beta.txt', toRelDir: 'SubDir' })
      }
    )
    assert.equal(moveOk.status, 200)
    assert.equal(existsSync(path.join(ctx.gameDir, 'SubDir', 'Beta.txt')), true)
    assert.equal(ctx.getInvalidateCount(), 3)
  } finally {
    await ctx.close()
  }
})

test('undo refused after external modification and lists changed paths', async () => {
  const ctx = await startGameFilesTestServer()
  try {
    const commitRes = await stageAndCommit(ctx, {
      opId: 'op-tamper-001',
      files: [{ relPath: 'script.txt', content: 'v1' }]
    })
    assert.equal(commitRes.status, 200)
    const op = await commitRes.json()

    // Externally edit file
    await writeFile(path.join(ctx.gameDir, 'script.txt'), 'v2-external-edit')

    const undoRes = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/undo`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opId: op.id })
      }
    )
    assert.equal(undoRes.status, 409)
    const err = await undoRes.json()
    assert.match(err.error, /script\.txt/)
  } finally {
    await ctx.close()
  }
})

test('undo enforces ordering between conflicting ops while allowing disjoint out-of-order undo', async () => {
  const ctx = await startGameFilesTestServer()
  try {
    // op1 creates a.txt
    const op1 = await (
      await stageAndCommit(ctx, {
        opId: 'op-order-0001',
        files: [{ relPath: 'a.txt', content: 'one' }]
      })
    ).json()

    // op2 renames a.txt -> b.txt (conflicts with op1)
    const op2 = await (
      await fetch(`${ctx.baseUrl}/api/games/${ctx.gameId}/files/rename`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rel: 'a.txt', newName: 'b.txt' })
      })
    ).json()

    // op3 creates disjoint c.txt
    const op3 = await (
      await stageAndCommit(ctx, {
        opId: 'op-order-0003',
        files: [{ relPath: 'c.txt', content: 'three' }]
      })
    ).json()

    // Undoing op1 while op2 is not undone must fail
    const undoOp1Blocked = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/undo`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opId: op1.id })
      }
    )
    assert.equal(undoOp1Blocked.status, 409)
    const blockedBody = await undoOp1Blocked.json()
    assert.match(blockedBody.error, new RegExp(op2.id))

    // Undoing op2 out-of-order relative to disjoint op3 succeeds!
    const undoOp2 = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/undo`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opId: op2.id })
      }
    )
    assert.equal(undoOp2.status, 200)

    // Now op1 can be undone (even though op3 is still active)
    const undoOp1Ok = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/undo`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ opId: op1.id })
      }
    )
    assert.equal(undoOp1Ok.status, 200)
    assert.equal(existsSync(path.join(ctx.gameDir, 'a.txt')), false)
    assert.equal(existsSync(path.join(ctx.gameDir, 'c.txt')), true)
    assert.ok(op3.id)
  } finally {
    await ctx.close()
  }
})

test('history cap evicts oldest ops and deletes evicted backup directories', async () => {
  const ctx = await startGameFilesTestServer({ maxHistoryOps: 3 })
  try {
    await writeFile(path.join(ctx.gameDir, 'shared.bin'), 'v0')

    const opIds = []
    for (let i = 1; i <= 5; i += 1) {
      const opId = `op-cap-00000${i}`
      const res = await stageAndCommit(ctx, {
        opId,
        files: [{ relPath: 'shared.bin', content: `v${i}` }]
      })
      assert.equal(res.status, 200)
      opIds.push(opId)
    }

    const histRes = await fetch(
      `${ctx.baseUrl}/api/games/${ctx.gameId}/files/history`
    )
    assert.equal(histRes.status, 200)
    const { ops } = await histRes.json()
    assert.deepEqual(
      ops.map((o) => o.id),
      [opIds[4], opIds[3], opIds[2]]
    )

    // Evicted backup dirs deleted, retained backup dirs exist
    const backupsRoot = path.join(
      ctx.dataDir,
      'game-files',
      ctx.gameId,
      'backups'
    )
    assert.equal(existsSync(path.join(backupsRoot, opIds[0])), false)
    assert.equal(existsSync(path.join(backupsRoot, opIds[1])), false)
    assert.equal(existsSync(path.join(backupsRoot, opIds[2])), true)
    assert.equal(existsSync(path.join(backupsRoot, opIds[4])), true)
  } finally {
    await ctx.close()
  }
})

test('stale staging directories older than 24h are cleaned on commit', async () => {
  const ctx = await startGameFilesTestServer()
  try {
    const staleDir = path.join(
      ctx.dataDir,
      'game-files',
      ctx.gameId,
      'staging',
      'op-stale-0001'
    )
    await mkdir(staleDir, { recursive: true })
    await writeFile(path.join(staleDir, 'leftover.bin'), 'stale')
    const oldTime = new Date(Date.now() - 25 * 60 * 60 * 1000)
    await utimes(staleDir, oldTime, oldTime)

    const res = await stageAndCommit(ctx, {
      opId: 'op-fresh-0001',
      files: [{ relPath: 'fresh.txt', content: 'ok' }]
    })
    assert.equal(res.status, 200)
    assert.equal(existsSync(staleDir), false)
  } finally {
    await ctx.close()
  }
})

test('mounted in createShorekeeperServer behind bearer authentication', async () => {
  const rootTmp = await mkdtemp(path.join(os.tmpdir(), 'sk-server-gf-'))
  const libraryDir = path.join(rootTmp, 'library')
  const dataDir = path.join(rootTmp, 'data')
  await mkdir(path.join(libraryDir, 'SampleVN'), { recursive: true })
  await writeFile(path.join(libraryDir, 'SampleVN', 'game.exe'), 'exe')

  const token = 'test-secret-token-1234'
  const server = createShorekeeperServer({ libraryDir, dataDir, token })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  const baseUrl = `http://127.0.0.1:${port}`

  try {
    const catRes = await fetch(`${baseUrl}/api/catalog`, {
      headers: { Authorization: `Bearer ${token}` }
    })
    assert.equal(catRes.status, 200)
    const { items } = await catRes.json()
    const gameId = items[0].id

    // Without auth -> 401
    const unauth = await fetch(`${baseUrl}/api/games/${gameId}/files`)
    assert.equal(unauth.status, 401)

    // With auth -> 200
    const authed = await fetch(`${baseUrl}/api/games/${gameId}/files`, {
      headers: { Authorization: `Bearer ${token}` }
    })
    assert.equal(authed.status, 200)
    const body = await authed.json()
    assert.equal(body.entries.length, 1)
    assert.equal(body.entries[0].name, 'game.exe')
  } finally {
    await new Promise((resolve) => server.close(resolve))
    await rm(rootTmp, { recursive: true, force: true })
  }
})
