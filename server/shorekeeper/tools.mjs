import { createHash, timingSafeEqual } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import {
  lstat,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile
} from 'node:fs/promises'
import path from 'node:path'

const MAX_UPLOAD_FILE_BYTES = 50 * 1024 * 1024
const MAX_COMMIT_BODY_BYTES = 1 * 1024 * 1024

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  })
  res.end(body)
}

function isSafeRelPath(relPath) {
  if (
    typeof relPath !== 'string' ||
    !relPath ||
    relPath.startsWith('/') ||
    relPath.includes('\\') ||
    relPath.includes('\0')
  ) {
    return false
  }
  const segments = relPath.split('/')
  return segments.every(
    (segment) => segment.length > 0 && segment !== '.' && segment !== '..'
  )
}

async function computeFileSha256(filePath) {
  const hash = createHash('sha256')
  await new Promise((resolve, reject) => {
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('end', resolve)
    stream.on('error', reject)
  })
  return hash.digest('hex')
}

function tokensEqual(a, b) {
  const aBuf = Buffer.from(a)
  const bBuf = Buffer.from(b)
  if (aBuf.length !== bBuf.length) {
    return false
  }
  return timingSafeEqual(aBuf, bBuf)
}

function hasValidBearer(req, token) {
  if (!token) {
    return true
  }
  const authHeader = req.headers?.authorization || ''
  const bearer = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : ''
  return Boolean(bearer && tokensEqual(bearer, token))
}

async function readRequestBody(req, maxBytes) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += buf.length
    if (total > maxBytes) {
      const err = new Error('Request body too large')
      err.statusCode = 413
      throw err
    }
    chunks.push(buf)
  }
  return Buffer.concat(chunks)
}

function parseXmlVersion(xml) {
  const withoutProlog = xml.replace(/<\?xml[\s\S]*?\?>/gi, '')
  const attrMatch = withoutProlog.match(/\bversion\s*=\s*["']([^"']+)["']/i)
  if (attrMatch?.[1]?.trim()) {
    return attrMatch[1].trim()
  }
  const tagMatch = withoutProlog.match(
    /<version>\s*([^<\s][^<]*)\s*<\/version>/i
  )
  if (tagMatch?.[1]?.trim()) {
    return tagMatch[1].trim()
  }
  return null
}

async function readToolVersion(toolDir, files) {
  for (const xmlName of ['leversion.xml', 'leconfig.xml']) {
    const xmlEntry = files.find(
      (file) => file.relPath.toLowerCase() === xmlName
    )
    if (!xmlEntry) continue
    try {
      const xml = await readFile(
        path.join(toolDir, ...xmlEntry.relPath.split('/')),
        'utf8'
      )
      const parsed = parseXmlVersion(xml)
      if (parsed) {
        return parsed
      }
    } catch {
      // Fall through to next version file check.
    }
  }

  const versionEntry = files.find(
    (file) => file.relPath.toLowerCase() === 'version'
  )
  if (versionEntry) {
    try {
      const raw = await readFile(
        path.join(toolDir, ...versionEntry.relPath.split('/')),
        'utf8'
      )
      const firstLine = raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find(Boolean)
      if (firstLine) {
        return firstLine
      }
    } catch {
      // Ignore unreadable VERSION file.
    }
  }

  return null
}

async function walkRegularFiles(rootDir, currentDir = rootDir, prefix = '') {
  const entries = await readdir(currentDir, { withFileTypes: true })
  const results = []

  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name)
    const relPath = prefix ? `${prefix}/${entry.name}` : entry.name

    if (entry.isSymbolicLink()) {
      continue
    }
    if (entry.isDirectory()) {
      const nested = await walkRegularFiles(rootDir, fullPath, relPath)
      results.push(...nested)
    } else if (entry.isFile()) {
      const info = await lstat(fullPath)
      if (!info.isFile()) continue
      results.push({
        relPath,
        fullPath,
        size: info.size,
        mtimeMs: info.mtimeMs
      })
    }
  }

  return results
}

export function createToolsRoutes({ dataDir, onHashComputed, token }) {
  const resolvedDataDir = path.resolve(dataDir)
  const toolsRootDir = path.resolve(resolvedDataDir, 'tools')
  const leDir = path.resolve(toolsRootDir, 'locale-emulator')
  const stagingDir = path.resolve(toolsRootDir, '.locale-emulator-staging')
  const hashCache = new Map()

  async function buildLocaleEmulatorManifest() {
    if (!existsSync(leDir)) {
      hashCache.clear()
      return null
    }
    const dirInfo = await lstat(leDir)
    if (!dirInfo.isDirectory()) {
      hashCache.clear()
      return null
    }

    const walked = await walkRegularFiles(leDir)
    const hasLeProc = walked.some(
      (entry) => entry.relPath.toLowerCase() === 'leproc.exe'
    )
    if (!hasLeProc) {
      return null
    }

    walked.sort((a, b) => a.relPath.localeCompare(b.relPath))

    const activePaths = new Set()
    const files = []
    for (const entry of walked) {
      activePaths.add(entry.relPath)
      const cached = hashCache.get(entry.relPath)
      let sha256
      if (
        cached &&
        cached.size === entry.size &&
        cached.mtimeMs === entry.mtimeMs
      ) {
        sha256 = cached.sha256
      } else {
        sha256 = await computeFileSha256(entry.fullPath)
        hashCache.set(entry.relPath, {
          size: entry.size,
          mtimeMs: entry.mtimeMs,
          sha256
        })
        if (typeof onHashComputed === 'function') {
          onHashComputed(entry.relPath)
        }
      }
      files.push({
        relPath: entry.relPath,
        size: entry.size,
        sha256
      })
    }

    for (const key of hashCache.keys()) {
      if (!activePaths.has(key)) {
        hashCache.delete(key)
      }
    }

    const version = await readToolVersion(leDir, files)
    return { version, files }
  }

  async function hasExistingLocaleEmulator() {
    const manifest = await buildLocaleEmulatorManifest()
    return Boolean(manifest)
  }

  return async function handleToolsRequest(req, res, pathname, method) {
    if (pathname === '/api/tools/locale-emulator/file' && method === 'PUT') {
      if (!hasValidBearer(req, token)) {
        sendJson(res, 401, { error: 'Unauthorized' })
        return true
      }

      const url = new URL(req.url || '/', 'http://localhost')
      const relPath = url.searchParams.get('path')
      if (!isSafeRelPath(relPath)) {
        sendJson(res, 400, { error: 'Invalid file path' })
        return true
      }

      if (await hasExistingLocaleEmulator()) {
        sendJson(res, 409, {
          error: 'Locale Emulator already exists on Shorekeeper'
        })
        return true
      }

      const destPath = path.resolve(stagingDir, ...relPath.split('/'))
      if (
        destPath !== stagingDir &&
        !destPath.startsWith(`${stagingDir}${path.sep}`)
      ) {
        sendJson(res, 400, { error: 'Invalid file path' })
        return true
      }

      let body
      try {
        body = await readRequestBody(req, MAX_UPLOAD_FILE_BYTES)
      } catch (err) {
        sendJson(res, err?.statusCode || 400, {
          error: err instanceof Error ? err.message : 'Failed to read body'
        })
        return true
      }

      await mkdir(path.dirname(destPath), { recursive: true })
      await writeFile(destPath, body)
      const sha256 = createHash('sha256').update(body).digest('hex')
      sendJson(res, 200, {
        ok: true,
        relPath,
        size: body.length,
        sha256
      })
      return true
    }

    if (pathname === '/api/tools/locale-emulator/commit' && method === 'POST') {
      if (!hasValidBearer(req, token)) {
        sendJson(res, 401, { error: 'Unauthorized' })
        return true
      }

      if (await hasExistingLocaleEmulator()) {
        sendJson(res, 409, {
          error: 'Locale Emulator already exists on Shorekeeper'
        })
        return true
      }

      let payload
      try {
        const raw = await readRequestBody(req, MAX_COMMIT_BODY_BYTES)
        payload = JSON.parse(raw.toString('utf8'))
      } catch (err) {
        sendJson(res, err?.statusCode || 400, {
          error: 'Invalid JSON body'
        })
        return true
      }

      const files = payload?.files
      if (!Array.isArray(files) || files.length === 0) {
        sendJson(res, 400, { error: 'files must be a non-empty array' })
        return true
      }

      const seen = new Set()
      let hasLeProc = false
      for (const entry of files) {
        if (
          !entry ||
          typeof entry.relPath !== 'string' ||
          !isSafeRelPath(entry.relPath) ||
          typeof entry.sha256 !== 'string' ||
          !/^[a-f0-9]{64}$/i.test(entry.sha256.trim())
        ) {
          sendJson(res, 400, { error: 'Invalid file entry in commit payload' })
          return true
        }
        const key = entry.relPath.toLowerCase()
        if (seen.has(key)) {
          sendJson(res, 400, {
            error: `Duplicate file entry: ${entry.relPath}`
          })
          return true
        }
        seen.add(key)
        if (key === 'leproc.exe') {
          hasLeProc = true
        }
      }

      if (!hasLeProc) {
        sendJson(res, 400, { error: 'Commit must include LEProc.exe' })
        return true
      }

      if (!existsSync(stagingDir)) {
        sendJson(res, 400, { error: 'No staged files found' })
        return true
      }

      for (const entry of files) {
        const stagedPath = path.resolve(stagingDir, ...entry.relPath.split('/'))
        if (!stagedPath.startsWith(`${stagingDir}${path.sep}`)) {
          sendJson(res, 400, { error: 'Invalid file path' })
          return true
        }
        let info
        try {
          info = await lstat(stagedPath)
        } catch {
          sendJson(res, 400, {
            error: `Missing staged file: ${entry.relPath}`
          })
          return true
        }
        if (!info.isFile()) {
          sendJson(res, 400, {
            error: `Staged entry is not a regular file: ${entry.relPath}`
          })
          return true
        }
        const actualHash = await computeFileSha256(stagedPath)
        if (actualHash.toLowerCase() !== entry.sha256.trim().toLowerCase()) {
          sendJson(res, 400, {
            error: `SHA-256 mismatch for ${entry.relPath}`
          })
          return true
        }
      }

      // Remove any extra leftover files in stagingDir not listed in commit.
      const expectedPaths = new Set(files.map((entry) => entry.relPath))
      const stagedFiles = await walkRegularFiles(stagingDir)
      for (const staged of stagedFiles) {
        if (!expectedPaths.has(staged.relPath)) {
          await rm(staged.fullPath, { force: true })
        }
      }

      if (await hasExistingLocaleEmulator()) {
        sendJson(res, 409, {
          error: 'Locale Emulator already exists on Shorekeeper'
        })
        return true
      }

      await mkdir(toolsRootDir, { recursive: true })
      if (existsSync(leDir)) {
        await rm(leDir, { recursive: true, force: true })
      }
      await rename(stagingDir, leDir)
      hashCache.clear()

      const manifest = await buildLocaleEmulatorManifest()
      sendJson(res, 200, { ok: true, manifest })
      return true
    }

    if (method !== 'GET') {
      return false
    }

    if (pathname === '/api/tools/locale-emulator/manifest') {
      const manifest = await buildLocaleEmulatorManifest()
      if (!manifest) {
        sendJson(res, 404, {
          error: 'Locale Emulator is not available on Shorekeeper'
        })
        return true
      }
      sendJson(res, 200, manifest)
      return true
    }

    if (pathname === '/api/tools/locale-emulator/file') {
      const url = new URL(req.url || '/', 'http://localhost')
      const relPath = url.searchParams.get('path')
      if (!isSafeRelPath(relPath)) {
        sendJson(res, 400, { error: 'Invalid file path' })
        return true
      }

      const manifest = await buildLocaleEmulatorManifest()
      if (!manifest) {
        sendJson(res, 404, {
          error: 'Locale Emulator is not available on Shorekeeper'
        })
        return true
      }

      const entry = manifest.files.find((file) => file.relPath === relPath)
      if (!entry) {
        sendJson(res, 404, { error: 'File not found' })
        return true
      }

      const fullPath = path.resolve(leDir, ...entry.relPath.split('/'))
      if (fullPath !== leDir && !fullPath.startsWith(`${leDir}${path.sep}`)) {
        sendJson(res, 400, { error: 'Invalid file path' })
        return true
      }

      const info = await stat(fullPath)
      res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': info.size
      })
      createReadStream(fullPath).pipe(res)
      return true
    }

    return false
  }
}
