import { createReadStream, createWriteStream } from 'node:fs'
import { rename, rm, utimes } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import http from 'node:http'
import https from 'node:https'
import { pipeline } from 'node:stream/promises'
import type { resolveShorekeeperConnection } from './client'

const concurrency = 5
const agentOptions = {
  keepAlive: true,
  maxSockets: concurrency,
  maxFreeSockets: concurrency,
  timeout: 60_000
}
const httpAgent = new http.Agent(agentOptions)
const httpsAgent = new https.Agent(agentOptions)
const active = new Map<
  string,
  { controller: AbortController; sealed: boolean; uploadFolder?: string }
>()
const cancelled = new Error('Transfer cancelled')

export function cancelTransfer(appName: string): boolean {
  const transfer = active.get(appName)
  if (!transfer || transfer.sealed || transfer.controller.signal.aborted)
    return false
  transfer.controller.abort(cancelled)
  return true
}

// A catalog event can arrive before the first upload has a canonical ID.
export function isUploadingFolder(folder: string) {
  return Array.from(active.values()).some(
    (transfer) => transfer.uploadFolder === folder
  )
}

export function startTransfer(appName: string) {
  if (active.has(appName)) return
  const transfer = {
    controller: new AbortController(),
    sealed: false,
    uploadFolder: undefined as string | undefined
  }
  active.set(appName, transfer)
  const { controller } = transfer
  const { signal } = controller
  return {
    signal,
    setUploadFolder(folder: string) {
      if (isUploadingFolder(folder))
        throw new Error('Another upload is already writing this game folder')
      transfer.uploadFolder = folder
    },
    get cancelled() {
      return signal.reason === cancelled
    },
    // Once committing an install or extraction starts, cancellation would
    // promise a rollback we cannot provide.
    seal() {
      signal.throwIfAborted()
      transfer.sealed = true
    },
    finish() {
      active.delete(appName)
    },
    async run<T>(files: T[], processFile: (file: T) => Promise<void>) {
      const remaining = files.values()
      async function worker() {
        try {
          for (const file of remaining) {
            signal.throwIfAborted()
            await processFile(file)
          }
        } catch (error) {
          controller.abort(error)
        }
      }
      // Wait for every worker's stream and temporary-file cleanup before
      // releasing the transfer key for a retry.
      await Promise.all(
        Array.from({ length: Math.min(concurrency, files.length) }, worker)
      )
      signal.throwIfAborted()
    }
  }
}

type Connection = ReturnType<typeof resolveShorekeeperConnection>
type FileRequest = {
  connection: Connection
  endpoint: string
  signal: AbortSignal
  path: string
  size: number
  mtimeMs?: number
  onChunk: (bytes: number) => void
}

function requestFile(
  { connection, endpoint, signal }: FileRequest,
  headers?: http.OutgoingHttpHeaders
) {
  signal.throwIfAborted()
  const url = new URL(connection.url + endpoint)
  const secure = url.protocol === 'https:'
  const transport = secure ? https : http
  const request = transport.request(url, {
    method: headers ? 'PUT' : 'GET',
    signal,
    agent: secure ? httpsAgent : httpAgent,
    headers: {
      Authorization: `Bearer ${connection.token}`,
      'X-Heroic-Device': connection.deviceName,
      ...headers
    }
  })
  const response = new Promise<http.IncomingMessage>((resolve, reject) => {
    request.once('response', resolve)
    request.once('error', reject)
  })
  return { request, response }
}

async function readReply(response: http.IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of response) chunks.push(chunk as Buffer)
  const raw = Buffer.concat(chunks).toString('utf8')
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    /* The server may return a plain text error. */
  }
  const status = response.statusCode ?? 500
  if (status < 200 || status >= 300) {
    throw new Error(
      (parsed as { error?: string })?.error ||
        raw ||
        `Shorekeeper HTTP ${status}`
    )
  }
  return parsed
}

export async function uploadFile<T>(
  options: FileRequest & {
    password?: string
    onSent?: () => void
  }
): Promise<T> {
  const { signal, size, path, password, onSent, onChunk } = options
  const { request, response } = requestFile(options, {
    'Content-Type': 'application/octet-stream',
    'Content-Length': size,
    ...(password ? { 'X-Archive-Password': password } : {})
  })
  const file = createReadStream(path)
  file.on('data', (chunk) => onChunk(chunk.length))
  const sending = pipeline(file, request, { signal }).then(() => onSent?.())
  try {
    const [, reply] = await Promise.all([sending, response.then(readReply)])
    return reply as T
  } catch (error) {
    request.destroy()
    await sending.catch(() => undefined)
    throw error
  }
}

export async function downloadFile(options: FileRequest) {
  const { signal, path, size, onChunk } = options
  const { request, response } = requestFile(options)
  request.end()
  const incoming = await response
  if (incoming.statusCode !== 200) {
    await readReply(incoming)
    throw new Error(`Unexpected download response: ${incoming.statusCode}`)
  }
  const temp = join(dirname(path), `.shorekeeper-${randomUUID()}.part`)
  const output = createWriteStream(temp, { flags: 'wx' })
  incoming.on('data', (chunk: Buffer) => onChunk(chunk.length))
  try {
    await pipeline(incoming, output, { signal })
    signal.throwIfAborted()
    if (output.bytesWritten !== size)
      throw new Error(`Incomplete download: ${path}`)
    await rename(temp, path)
    if (
      typeof options.mtimeMs === 'number' &&
      Number.isFinite(options.mtimeMs)
    ) {
      const mtime = new Date(options.mtimeMs)
      await utimes(path, mtime, mtime)
    }
  } catch (error) {
    await rm(temp, { force: true })
    throw error
  }
}
