import { spawn } from 'node:child_process'
import { open, readdir, rm } from 'node:fs/promises'
import path from 'node:path'

const COMPRESSED_TAR_EXTENSIONS = [
  '.tar.bz2',
  '.tar.gz',
  '.tar.lz',
  '.tar.lz4',
  '.tar.lzma',
  '.tar.xz',
  '.tar.zst',
  '.taz',
  '.tbz',
  '.tbz2',
  '.tgz',
  '.tlz',
  '.txz',
  '.tzst'
]

const ZIP_EOCD_SIGNATURE = 0x06054b50
const ZIP_CDH_SIGNATURE = 0x02014b50
const ZIP64_EOCD_LOCATOR_SIGNATURE = 0x07064b50
const ZIP64_EOCD_SIGNATURE = 0x06064b50
const ZIP_UTF8_FLAG = 0x0800
const MAX_ZIP_COMMENT_LENGTH = 0xffff
const MAX_CD_READ_BYTES = 64 * 1024 * 1024

const PASSWORD_ERROR_PATTERN =
  /wrong password|cannot open encrypted|data error in encrypted|incorrect password/i

export const DEFAULT_ARCHIVE_PASSWORDS = ['ryuugames.com']
export const MAX_ARCHIVE_PASSWORDS = 10
export const MAX_ARCHIVE_PASSWORD_LENGTH = 256

export function isArchivePasswordError(err) {
  return Boolean(
    err?.isPasswordError ||
    (typeof err?.message === 'string' &&
      (err.message === 'Archive password is required or incorrect' ||
        PASSWORD_ERROR_PATTERN.test(err.message)))
  )
}

export function parseArchivePasswordsEnv(raw) {
  if (raw === undefined) {
    return [...DEFAULT_ARCHIVE_PASSWORDS]
  }
  const seen = new Set()
  const result = []
  for (const part of String(raw).split(',')) {
    const trimmed = part.trim()
    if (
      !trimmed ||
      trimmed.length > MAX_ARCHIVE_PASSWORD_LENGTH ||
      seen.has(trimmed)
    ) {
      continue
    }
    seen.add(trimmed)
    result.push(trimmed)
    if (result.length >= MAX_ARCHIVE_PASSWORDS) {
      break
    }
  }
  return result
}

export function isCompressedTarName(filePath) {
  const lower = path
    .basename(filePath)
    .toLowerCase()
    .replace(/\.\d{3,}$/, '')
  return COMPRESSED_TAR_EXTENSIONS.some((ext) => lower.endsWith(ext))
}

function hasHighByte(bytes) {
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] >= 0x80) return true
  }
  return false
}

export async function isCp932Zip(zipPath) {
  if (!zipPath.toLowerCase().endsWith('.zip')) {
    return false
  }

  let handle
  try {
    handle = await open(zipPath, 'r')
    const { size } = await handle.stat()
    if (size < 22) {
      return false
    }

    const tailLen = Math.min(size, MAX_ZIP_COMMENT_LENGTH + 22)
    const tailOffset = size - tailLen
    const tail = Buffer.alloc(tailLen)
    await handle.read(tail, 0, tailLen, tailOffset)

    let eocdPos = -1
    for (let pos = tailLen - 22; pos >= 0; pos--) {
      if (tail.readUInt32LE(pos) === ZIP_EOCD_SIGNATURE) {
        const commentLen = tail.readUInt16LE(pos + 20)
        if (pos + 22 + commentLen === tailLen) {
          eocdPos = pos
          break
        }
      }
    }
    if (eocdPos === -1) {
      return false
    }

    let cdSize = tail.readUInt32LE(eocdPos + 12)
    let cdOffset = tail.readUInt32LE(eocdPos + 16)

    if (cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      const locatorPos = eocdPos - 20
      if (
        locatorPos < 0 ||
        tail.readUInt32LE(locatorPos) !== ZIP64_EOCD_LOCATOR_SIGNATURE
      ) {
        return false
      }
      const zip64EocdOffset = Number(tail.readBigUInt64LE(locatorPos + 8))
      if (!Number.isSafeInteger(zip64EocdOffset) || zip64EocdOffset < 0) {
        return false
      }
      const zip64Eocd = Buffer.alloc(56)
      await handle.read(zip64Eocd, 0, 56, zip64EocdOffset)
      if (zip64Eocd.readUInt32LE(0) !== ZIP64_EOCD_SIGNATURE) {
        return false
      }
      cdSize = Number(zip64Eocd.readBigUInt64LE(40))
      cdOffset = Number(zip64Eocd.readBigUInt64LE(48))
    }

    if (
      !Number.isSafeInteger(cdSize) ||
      !Number.isSafeInteger(cdOffset) ||
      cdSize <= 0 ||
      cdSize > MAX_CD_READ_BYTES ||
      cdOffset < 0 ||
      cdOffset + cdSize > size
    ) {
      return false
    }

    const cd = Buffer.alloc(cdSize)
    await handle.read(cd, 0, cdSize, cdOffset)

    const shiftJisDecoder = new TextDecoder('shift_jis', { fatal: true })
    let cp932Count = 0
    let pos = 0

    while (pos + 46 <= cd.length) {
      if (cd.readUInt32LE(pos) !== ZIP_CDH_SIGNATURE) {
        return false
      }
      const flags = cd.readUInt16LE(pos + 8)
      const nameLen = cd.readUInt16LE(pos + 28)
      const extraLen = cd.readUInt16LE(pos + 30)
      const commentLen = cd.readUInt16LE(pos + 32)
      const nameEnd = pos + 46 + nameLen
      if (nameEnd > cd.length) {
        return false
      }

      const rawName = cd.subarray(pos + 46, nameEnd)
      if ((flags & ZIP_UTF8_FLAG) === 0 && hasHighByte(rawName)) {
        try {
          shiftJisDecoder.decode(rawName)
          cp932Count++
        } catch {
          return false
        }
      }

      pos = nameEnd + extraLen + commentLen
    }

    return cp932Count > 0
  } catch {
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

export function spawnCapture(cmd, args) {
  return new Promise((resolve) => {
    let stdout = ''
    let stderr = ''
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', (error) => {
      resolve({
        code: -1,
        stdout,
        stderr: error.message,
        notFound: error.code === 'ENOENT'
      })
    })
    child.on('close', (code) => {
      resolve({ code: code ?? 1, stdout, stderr, notFound: false })
    })
  })
}

function waitChild(child) {
  return new Promise((resolve) => {
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      resolve(result)
    }
    child.once('error', (error) =>
      finish({ code: -1, notFound: error.code === 'ENOENT', error })
    )
    child.once('close', (code) =>
      finish({ code: code ?? 1, notFound: false, error: null })
    )
  })
}

export async function runTwoStageTar7z(bin, archivePath, stagingDir) {
  const outer = spawn(bin, ['x', '-so', '-y', '--', archivePath], {
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const inner = spawn(
    bin,
    ['x', '-si', '-ttar', '-y', '-sccUTF-8', `-o${stagingDir}`],
    { stdio: ['pipe', 'pipe', 'pipe'] }
  )

  let outerStderr = ''
  let innerStdout = ''
  let innerStderr = ''

  outer.stderr.on('data', (chunk) => {
    outerStderr += chunk.toString('utf8')
  })
  inner.stdout.on('data', (chunk) => {
    innerStdout += chunk.toString('utf8')
  })
  inner.stderr.on('data', (chunk) => {
    innerStderr += chunk.toString('utf8')
  })

  outer.stdout.on('error', () => {})
  inner.stdin.on('error', () => {})
  outer.stdout.pipe(inner.stdin)

  const outerDone = waitChild(outer).then((res) => {
    if (res.code !== 0 || res.notFound) {
      inner.stdin.end()
      if (res.notFound && inner.exitCode === null) inner.kill()
    }
    return res
  })
  const innerDone = waitChild(inner).then((res) => {
    outer.stdout.unpipe(inner.stdin)
    if (res.code !== 0 || res.notFound) {
      if (outer.exitCode === null) outer.kill()
    }
    return res
  })

  const [outerRes, innerRes] = await Promise.all([outerDone, innerDone])
  if (outerRes.notFound || innerRes.notFound) {
    return {
      code: -1,
      stdout: '',
      stderr: outerRes.error?.message || innerRes.error?.message || '',
      notFound: true
    }
  }

  const outerFailed = outerRes.code !== 0
  const code = outerFailed ? outerRes.code : innerRes.code
  const stderr = outerFailed
    ? [outerStderr.trim(), innerStderr.trim()].filter(Boolean).join('\n')
    : [innerStderr.trim(), outerStderr.trim()].filter(Boolean).join('\n')

  return {
    code,
    stdout: innerStdout,
    stderr,
    notFound: false
  }
}

export async function assertNotLoneTarExtraction(stagingDir) {
  const entries = (await readdir(stagingDir, { withFileTypes: true })).filter(
    (entry) => !entry.name.startsWith('.') && entry.name !== '__MACOSX'
  )
  if (
    entries.length === 1 &&
    entries[0].isFile() &&
    entries[0].name.toLowerCase().endsWith('.tar')
  ) {
    const err = new Error(
      'Compressed tar archive only unpacked an inner .tar file'
    )
    err.statusCode = 500
    throw err
  }
}

export async function clearDirectoryContents(dir) {
  const entries = await readdir(dir)
  await Promise.all(
    entries.map((name) =>
      rm(path.join(dir, name), { recursive: true, force: true })
    )
  )
}

function makeExtractorError(stdout, stderr) {
  const combined = `${stdout}\n${stderr}`
  if (PASSWORD_ERROR_PATTERN.test(combined)) {
    const err = new Error('Archive password is required or incorrect')
    err.statusCode = 400
    err.isPasswordError = true
    return err
  }
  const err = new Error(
    stderr.trim() || stdout.trim() || 'Archive extraction failed'
  )
  err.statusCode = 500
  return err
}

function configured7ZipBins() {
  return [
    ...(process.env.SHOREKEEPER_7Z_BIN ? [process.env.SHOREKEEPER_7Z_BIN] : []),
    '7zz',
    '7z',
    '7za'
  ]
}

function rarCodecError() {
  return Object.assign(
    new Error(
      'Unsupported RAR compression on Shorekeeper. Install the 7zip-rar codec or configure SHOREKEEPER_7Z_BIN with a RAR-capable 7-Zip.'
    ),
    { statusCode: 500 }
  )
}

// A format listing alone only proves the tool can read the archive index.
// The Codecs table must list a decoder for the requested RAR generation.
export async function checkRarDecoder(
  version,
  bins = configured7ZipBins(),
  run = spawnCapture
) {
  const codec =
    version === 5 ? /\bD\s+40305\s+Rar5\b/i : /\bD\s+4030[123]\s+Rar[123]\b/i
  for (const bin of bins) {
    const result = await run(bin, ['i'])
    if (result.code === 0 && codec.test(result.stdout)) return
  }
  throw rarCodecError()
}

export async function extractArchiveWithFallbacks(
  archivePath,
  stagingDir,
  password,
  deps = {}
) {
  const spawnFn = deps.spawnCapture ?? spawnCapture
  const twoStageTarFn = deps.runTwoStageTar7z ?? runTwoStageTar7z
  const tarBin = deps.tarBin ?? 'tar'
  const unzipBin = deps.unzipBin ?? 'unzip'
  const sevenZipBins = deps.sevenZipBins ?? configured7ZipBins()

  if (isCompressedTarName(archivePath)) {
    let lastError = null
    const tarRes = await spawnFn(tarBin, ['-xf', archivePath, '-C', stagingDir])
    if (!tarRes.notFound) {
      if (tarRes.code === 0) {
        await assertNotLoneTarExtraction(stagingDir)
        return
      }
      lastError = makeExtractorError(tarRes.stdout, tarRes.stderr)
      await clearDirectoryContents(stagingDir)
    }

    for (const bin of sevenZipBins) {
      const res = await twoStageTarFn(bin, archivePath, stagingDir)
      if (res.notFound) {
        continue
      }
      if (res.code === 0) {
        await assertNotLoneTarExtraction(stagingDir)
        return
      }
      throw makeExtractorError(res.stdout, res.stderr)
    }

    if (lastError) {
      throw lastError
    }
    const err = new Error(
      'No supported archive extractor (tar, 7zz, 7z, 7za) found on Shorekeeper'
    )
    err.statusCode = 500
    throw err
  }

  const lower = archivePath.toLowerCase()
  const cp932Zip = lower.endsWith('.zip') && (await isCp932Zip(archivePath))
  const candidates = []

  if (cp932Zip) {
    candidates.push({
      cmd: unzipBin,
      args: [
        '-O',
        'CP932',
        '-o',
        ...(password ? ['-P', password] : []),
        archivePath,
        '-d',
        stagingDir
      ]
    })
  }

  for (const bin of sevenZipBins) {
    candidates.push({
      cmd: bin,
      args: [
        'x',
        '-y',
        '-sccUTF-8',
        `-p${password ?? ''}`,
        `-o${stagingDir}`,
        '--',
        archivePath
      ]
    })
  }

  if (lower.endsWith('.zip') && !cp932Zip) {
    candidates.push({
      cmd: unzipBin,
      args: [
        '-o',
        ...(password ? ['-P', password] : []),
        archivePath,
        '-d',
        stagingDir
      ]
    })
  }

  let missingRarCodec = false
  for (const candidate of candidates) {
    const res = await spawnFn(candidate.cmd, candidate.args)
    if (res.notFound) {
      continue
    }
    if (res.code === 0) {
      return
    }
    if (
      /\.rar(?:\.\d{3,})?$/i.test(lower) &&
      /unsupported method/i.test(res.stderr)
    ) {
      missingRarCodec = true
      await clearDirectoryContents(stagingDir)
      continue
    }
    // A reduced 7za build may not even recognize RAR. Keep the useful
    // diagnostic from the full build unless the new error calls for a retry.
    const error = makeExtractorError(res.stdout, res.stderr)
    if (!missingRarCodec || isArchivePasswordError(error)) throw error
    await clearDirectoryContents(stagingDir)
  }

  if (missingRarCodec) throw rarCodecError()
  const err = new Error(
    'No supported archive extractor (7zz, 7z, 7za, unzip, tar) found on Shorekeeper'
  )
  err.statusCode = 500
  throw err
}
