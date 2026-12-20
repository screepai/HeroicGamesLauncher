import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile
} from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import {
  checkRarDecoder,
  assertNotLoneTarExtraction,
  extractArchiveWithFallbacks,
  isCompressedTarName,
  isCp932Zip,
  parseArchivePasswordsEnv,
  runTwoStageTar7z,
  spawnCapture
} from './archive.mjs'
import { createShorekeeperServer, ensureToken } from './server.mjs'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { path7z } = require('7zip-bin-full')

function crc32(buffer) {
  let crc = 0xffffffff
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i]
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
    }
  }
  return (crc ^ 0xffffffff) >>> 0
}

function buildTestZip(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const entry of entries) {
    const flags = entry.flags ?? 0
    const checksum = crc32(entry.content)
    const localHeader = Buffer.alloc(30 + entry.name.length)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(flags, 6)
    localHeader.writeUInt16LE(0, 8)
    localHeader.writeUInt32LE(checksum, 14)
    localHeader.writeUInt32LE(entry.content.length, 18)
    localHeader.writeUInt32LE(entry.content.length, 22)
    localHeader.writeUInt16LE(entry.name.length, 26)
    entry.name.copy(localHeader, 30)
    localParts.push(localHeader, entry.content)

    const centralHeader = Buffer.alloc(46 + entry.name.length)
    centralHeader.writeUInt32LE(0x02014b50, 0)
    centralHeader.writeUInt16LE(0x0014, 4)
    centralHeader.writeUInt16LE(20, 6)
    centralHeader.writeUInt16LE(flags, 8)
    centralHeader.writeUInt16LE(0, 10)
    centralHeader.writeUInt32LE(checksum, 16)
    centralHeader.writeUInt32LE(entry.content.length, 20)
    centralHeader.writeUInt32LE(entry.content.length, 24)
    centralHeader.writeUInt16LE(entry.name.length, 28)
    centralHeader.writeUInt32LE(offset, 42)
    entry.name.copy(centralHeader, 46)
    centralParts.push(centralHeader)

    offset += localHeader.length + entry.content.length
  }

  const centralDirectory = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralDirectory.length, 12)
  eocd.writeUInt32LE(offset, 16)

  return Buffer.concat([...localParts, centralDirectory, eocd])
}

// Shift_JIS (CP932) raw bytes for "ゲーム/セーブ.txt"
const CP932_GAME_SAVE_NAME = Buffer.from([
  0x83, 0x51, 0x81, 0x5b, 0x83, 0x80, 0x2f, 0x83, 0x5a, 0x81, 0x5b, 0x83, 0x75,
  0x2e, 0x74, 0x78, 0x74
])

test('isCompressedTarName matches compressed tar extensions only', () => {
  assert.equal(isCompressedTarName('/vns/Game.tar.gz'), true)
  assert.equal(isCompressedTarName('/vns/Game.tgz'), true)
  assert.equal(isCompressedTarName('/vns/Game.tar.xz'), true)
  assert.equal(isCompressedTarName('/vns/Game.txz'), true)
  assert.equal(isCompressedTarName('/vns/Game.tar.bz2'), true)
  assert.equal(isCompressedTarName('/vns/Game.tar.gz.001'), true)
  assert.equal(isCompressedTarName('/vns/Game.tar'), false)
  assert.equal(isCompressedTarName('/vns/Game.zip'), false)
})

test('isCp932Zip detects Shift_JIS zips without bit 11 and ignores UTF-8 or ASCII zips', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'sk-cp932-detect-'))
  try {
    const cp932Path = path.join(tmpRoot, 'cp932.zip')
    const utf8Path = path.join(tmpRoot, 'utf8.zip')
    const asciiPath = path.join(tmpRoot, 'ascii.zip')
    const invalidPath = path.join(tmpRoot, 'invalid.zip')

    await writeFile(
      cp932Path,
      buildTestZip([
        {
          name: CP932_GAME_SAVE_NAME,
          content: Buffer.from('save'),
          flags: 0
        }
      ])
    )
    await writeFile(
      utf8Path,
      buildTestZip([
        {
          name: Buffer.from('ゲーム/セーブ.txt', 'utf8'),
          content: Buffer.from('save'),
          flags: 0x0800
        }
      ])
    )
    await writeFile(
      asciiPath,
      buildTestZip([
        {
          name: Buffer.from('Game/save.txt', 'ascii'),
          content: Buffer.from('save'),
          flags: 0
        }
      ])
    )
    await writeFile(
      invalidPath,
      buildTestZip([
        {
          name: Buffer.from([0x80, 0x80, 0x2e, 0x74, 0x78, 0x74]),
          content: Buffer.from('bad'),
          flags: 0
        }
      ])
    )

    assert.equal(await isCp932Zip(cp932Path), true)
    assert.equal(await isCp932Zip(utf8Path), false)
    assert.equal(await isCp932Zip(asciiPath), false)
    assert.equal(await isCp932Zip(invalidPath), false)
  } finally {
    await rm(tmpRoot, { recursive: true, force: true })
  }
})

test('server tar.gz extraction tries tar -xf first, falls back to 2-stage 7z, and rejects lone .tar', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'sk-tar-test-'))
  try {
    const srcDir = path.join(tmpRoot, 'src')
    await mkdir(path.join(srcDir, 'TarGame'), { recursive: true })
    await writeFile(path.join(srcDir, 'TarGame', 'game.exe'), 'TAR-EXE')
    const archivePath = path.join(tmpRoot, 'TarGame.tar.gz')
    const tarCreate = spawnSync(
      'tar',
      ['-czf', archivePath, '-C', srcDir, 'TarGame'],
      { encoding: 'utf8' }
    )
    assert.equal(tarCreate.status, 0, tarCreate.stderr)

    // 1) tar -xf is tried FIRST and extracts real files
    const staging1 = path.join(tmpRoot, 'staging1')
    await mkdir(staging1, { recursive: true })
    const calls = []
    await extractArchiveWithFallbacks(archivePath, staging1, undefined, {
      spawnCapture: (cmd, args) => {
        calls.push([cmd, ...args])
        return spawnCapture(cmd, args)
      }
    })
    assert.equal(calls[0][0], 'tar')
    assert.equal(calls[0][1], '-xf')
    assert.equal(
      await readFile(path.join(staging1, 'TarGame', 'game.exe'), 'utf8'),
      'TAR-EXE'
    )

    // 2) Fallback to 2-stage 7z when tar is missing
    const staging2 = path.join(tmpRoot, 'staging2')
    await mkdir(staging2, { recursive: true })
    const twoStageCalls = []
    await extractArchiveWithFallbacks(archivePath, staging2, undefined, {
      spawnCapture: async () => ({
        code: -1,
        stdout: '',
        stderr: 'not found',
        notFound: true
      }),
      runTwoStageTar7z: (bin, arch, dest) => {
        twoStageCalls.push(bin)
        return runTwoStageTar7z(bin, arch, dest)
      }
    })
    assert.ok(twoStageCalls.length >= 1)
    assert.equal(
      await readFile(path.join(staging2, 'TarGame', 'game.exe'), 'utf8'),
      'TAR-EXE'
    )

    // 3) Lone *.tar guard rejects incomplete single-stage extraction
    const loneTarDir = path.join(tmpRoot, 'lone-tar')
    await mkdir(loneTarDir, { recursive: true })
    await writeFile(path.join(loneTarDir, 'TarGame.tar'), 'fake-tar')
    await assert.rejects(
      () => assertNotLoneTarExtraction(loneTarDir),
      /only unpacked an inner \.tar file/i
    )
  } finally {
    await rm(tmpRoot, { recursive: true, force: true })
  }
})

test('server CP932 zip uses unzip -O CP932 first and extracts decoded Japanese names', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'sk-cp932-extract-'))
  try {
    const cp932ZipPath = path.join(tmpRoot, 'JP.zip')
    await writeFile(
      cp932ZipPath,
      buildTestZip([
        {
          name: CP932_GAME_SAVE_NAME,
          content: Buffer.from('jp-save-content'),
          flags: 0
        }
      ])
    )

    const staging = path.join(tmpRoot, 'staging')
    await mkdir(staging, { recursive: true })
    const calls = []
    await extractArchiveWithFallbacks(cp932ZipPath, staging, undefined, {
      spawnCapture: (cmd, args) => {
        calls.push([cmd, ...args])
        return spawnCapture(cmd, args)
      }
    })

    assert.equal(calls[0][0], 'unzip')
    assert.deepEqual(calls[0].slice(1, 3), ['-O', 'CP932'])
    assert.equal(
      await readFile(path.join(staging, 'ゲーム', 'セーブ.txt'), 'utf8'),
      'jp-save-content'
    )

    // Non-CP932 (UTF-8 flag) zip keeps current order (7z before unzip)
    const utf8ZipPath = path.join(tmpRoot, 'UTF8.zip')
    await writeFile(
      utf8ZipPath,
      buildTestZip([
        {
          name: Buffer.from('Game/readme.txt', 'utf8'),
          content: Buffer.from('utf8-content'),
          flags: 0x0800
        }
      ])
    )
    const stagingUtf8 = path.join(tmpRoot, 'staging-utf8')
    await mkdir(stagingUtf8, { recursive: true })
    const utf8Calls = []
    await extractArchiveWithFallbacks(utf8ZipPath, stagingUtf8, undefined, {
      spawnCapture: (cmd, args) => {
        utf8Calls.push([cmd, ...args])
        return spawnCapture(cmd, args)
      }
    })
    assert.notEqual(utf8Calls[0][0], 'unzip')
    assert.equal(
      await readFile(path.join(stagingUtf8, 'Game', 'readme.txt'), 'utf8'),
      'utf8-content'
    )
  } finally {
    await rm(tmpRoot, { recursive: true, force: true })
  }
})

test('shorekeeper HTTP server extracts uploaded .tar.gz and CP932 .zip archives cleanly', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'sk-http-archive-'))
  const libraryDir = path.join(tmpRoot, 'vns')
  const dataDir = path.join(tmpRoot, 'data')
  await mkdir(libraryDir, { recursive: true })
  const token = await ensureToken(dataDir)
  const server = createShorekeeperServer({
    libraryDir,
    dataDir,
    token,
    hostName: 'shorekeeper-test'
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const headers = { Authorization: `Bearer ${token}` }

  try {
    // 1) Upload + extract .tar.gz
    const tarSrc = path.join(tmpRoot, 'src')
    await mkdir(path.join(tarSrc, 'Tsukihime'), { recursive: true })
    await writeFile(path.join(tarSrc, 'Tsukihime', 'tsukihime.exe'), 'EXE')
    const tarPath = path.join(tmpRoot, 'Tsukihime.tar.gz')
    const tarCreate = spawnSync(
      'tar',
      ['-czf', tarPath, '-C', tarSrc, 'Tsukihime'],
      { encoding: 'utf8' }
    )
    assert.equal(tarCreate.status, 0, tarCreate.stderr)

    const tarUpload = await fetch(
      `${baseUrl}/api/archives/${encodeURIComponent('Tsukihime.tar.gz')}?extract=1&deleteArchive=1`,
      { method: 'PUT', headers, body: await readFile(tarPath) }
    )
    assert.equal(tarUpload.status, 200)
    const tarBody = await tarUpload.json()
    assert.equal(tarBody.extracted.executableRelPath, 'tsukihime.exe')
    assert.equal(
      existsSync(path.join(libraryDir, 'Tsukihime', 'tsukihime.exe')),
      true
    )

    // 2) Upload + extract CP932 .zip
    const cp932Bytes = buildTestZip([
      {
        name: CP932_GAME_SAVE_NAME,
        content: Buffer.from('jp-http-save'),
        flags: 0
      }
    ])
    const cp932Upload = await fetch(
      `${baseUrl}/api/archives/${encodeURIComponent('JPGame.zip')}?extract=1&deleteArchive=1`,
      { method: 'PUT', headers, body: cp932Bytes }
    )
    assert.equal(cp932Upload.status, 200)
    assert.equal(
      await readFile(path.join(libraryDir, 'JPGame', 'セーブ.txt'), 'utf8'),
      'jp-http-save'
    )
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    await rm(tmpRoot, { recursive: true, force: true })
  }
})

test('parseArchivePasswordsEnv defaults to ryuugames.com and handles empty/comma lists', () => {
  assert.deepEqual(parseArchivePasswordsEnv(undefined), ['ryuugames.com'])
  assert.deepEqual(parseArchivePasswordsEnv(''), [])
  assert.deepEqual(parseArchivePasswordsEnv(' a , b , a , '), ['a', 'b'])
})

test('shorekeeper server tries passwords array in order, uses env default for auto-extract, and rejects bad types with 400', async () => {
  const tmpRoot = await mkdtemp(path.join(os.tmpdir(), 'sk-passwords-'))
  const libraryDir = path.join(tmpRoot, 'vns')
  const dataDir = path.join(tmpRoot, 'data')
  await mkdir(libraryDir, { recursive: true })
  await mkdir(dataDir, { recursive: true })
  const token = await ensureToken(dataDir, 'test-token-pw')

  const prev7z = process.env.SHOREKEEPER_7Z_BIN
  const prevEnvPws = process.env.SHOREKEEPER_ARCHIVE_PASSWORDS
  process.env.SHOREKEEPER_7Z_BIN = path7z
  delete process.env.SHOREKEEPER_ARCHIVE_PASSWORDS

  const server = createShorekeeperServer({
    libraryDir,
    dataDir,
    token,
    hostName: 'shorekeeper-test',
    autoExtract: true
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const baseUrl = `http://127.0.0.1:${server.address().port}`
  const authHeaders = { Authorization: `Bearer ${token}` }

  try {
    const srcDir = path.join(tmpRoot, 'src')
    await mkdir(path.join(srcDir, 'EncVN'), { recursive: true })
    await writeFile(path.join(srcDir, 'EncVN', 'game.exe'), 'ENC-VN-EXE')

    const encArchivePath = path.join(tmpRoot, 'EncVN.7z')
    const createRes = spawnSync(
      path7z,
      [
        'a',
        '-t7z',
        '-mhe=on',
        '-pryuugames.com',
        encArchivePath,
        path.join(srcDir, 'EncVN')
      ],
      { encoding: 'utf8' }
    )
    assert.equal(createRes.status, 0, createRes.stderr)
    const encArchiveBytes = await readFile(encArchivePath)

    // 1) Auto-extract (SHOREKEEPER_AUTO_EXTRACT=1) uses default 'ryuugames.com'
    const autoRes = await fetch(
      `${baseUrl}/api/archives/${encodeURIComponent('AutoEncVN.7z')}?deleteArchive=1`,
      { method: 'PUT', headers: authHeaders, body: encArchiveBytes }
    )
    assert.equal(autoRes.status, 200)
    const autoBody = await autoRes.json()
    assert.equal(autoBody.extracted.executableRelPath, 'game.exe')
    assert.equal(
      await readFile(path.join(libraryDir, 'AutoEncVN', 'game.exe'), 'utf8'),
      'ENC-VN-EXE'
    )

    // 2) Upload without extracting, then test POST /api/games/:id/extract validation & password order
    const uploadRes = await fetch(
      `${baseUrl}/api/archives/${encodeURIComponent('ManualEncVN.7z')}?extract=0`,
      { method: 'PUT', headers: authHeaders, body: encArchiveBytes }
    )
    assert.equal(uploadRes.status, 200)
    const uploadBody = await uploadRes.json()
    const gameId = uploadBody.uploaded.id

    // Bad types rejected with 400
    const badPayloads = [
      { passwords: 'not-an-array' },
      { passwords: [123] },
      { passwords: Array.from({ length: 11 }, (_, i) => `pw-${i}`) },
      { passwords: ['a'.repeat(257)] },
      { password: 42 }
    ]
    for (const payload of badPayloads) {
      const badRes = await fetch(
        `${baseUrl}/api/games/${encodeURIComponent(gameId)}/extract`,
        {
          method: 'POST',
          headers: { ...authHeaders, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        }
      )
      assert.equal(
        badRes.status,
        400,
        `expected 400 for ${JSON.stringify(payload)}`
      )
    }

    // Wrong passwords list -> 400 password error
    const wrongRes = await fetch(
      `${baseUrl}/api/games/${encodeURIComponent(gameId)}/extract`,
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({ passwords: ['wrong-1', 'wrong-2'] })
      }
    )
    assert.equal(wrongRes.status, 400)

    // Passwords array tried in order -> succeeds on second entry
    const okRes = await fetch(
      `${baseUrl}/api/games/${encodeURIComponent(gameId)}/extract`,
      {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          passwords: ['wrong-first', 'ryuugames.com'],
          deleteArchive: true
        })
      }
    )
    assert.equal(okRes.status, 200)
    const okBody = await okRes.json()
    assert.equal(okBody.game.executableRelPath, 'game.exe')
    assert.equal(okBody.deletedArchive, true)
  } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
    if (prev7z === undefined) delete process.env.SHOREKEEPER_7Z_BIN
    else process.env.SHOREKEEPER_7Z_BIN = prev7z
    if (prevEnvPws === undefined)
      delete process.env.SHOREKEEPER_ARCHIVE_PASSWORDS
    else process.env.SHOREKEEPER_ARCHIVE_PASSWORDS = prevEnvPws
    await rm(tmpRoot, { recursive: true, force: true })
  }
})

test('missing RAR codec retries a clean directory and reports one actionable error', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'rar-codec-'))
  try {
    const deps = {
      sevenZipBins: ['limited', 'full'],
      spawnCapture: async (cmd) => {
        assert.deepEqual(await readdir(dir), [])
        if (cmd === 'full') return { code: 0 }
        if (cmd === '7za')
          return { code: 2, stdout: '', stderr: 'Cannot open as archive' }
        await writeFile(path.join(dir, 'partial'), '')
        return {
          code: 2,
          stdout: '',
          stderr: 'ERROR: Unsupported Method : game.exe'
        }
      }
    }
    await extractArchiveWithFallbacks('game.rar', dir, '', deps)
    await assert.rejects(
      extractArchiveWithFallbacks('game.rar', dir, '', {
        ...deps,
        sevenZipBins: ['limited', '7za']
      }),
      /7zip-rar/
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('RAR preflight distinguishes header readers from actual decoders', async () => {
  const list = async (bin) => ({
    code: 0,
    stdout:
      '0 ...F... Rar5 rar r00\n' + (bin === 'full' ? '1 D     40305 Rar5' : '')
  })
  await assert.rejects(checkRarDecoder(5, ['headers'], list), /7zip-rar/)
  await checkRarDecoder(5, ['headers', 'full'], list)
})
