#!/usr/bin/env node
import os from 'node:os'
import path from 'node:path'
import {
  createShorekeeperServer,
  ensurePhoneToken,
  ensureToken
} from './server.mjs'

const libraryDir = process.env.SHOREKEEPER_LIBRARY_DIR || path.resolve('./vns')
const dataDir = process.env.SHOREKEEPER_DATA_DIR || path.resolve('./data')
const port = Number(process.env.SHOREKEEPER_PORT ?? 7842)
const bind = process.env.SHOREKEEPER_BIND || '0.0.0.0'
const hostName = process.env.SHOREKEEPER_HOSTNAME || os.hostname()
const smbShareHint = process.env.SHOREKEEPER_SMB_HINT || ''
const autoExtract = process.env.SHOREKEEPER_AUTO_EXTRACT === '1'
const archivePasswords = process.env.SHOREKEEPER_ARCHIVE_PASSWORDS

const token = await ensureToken(dataDir, process.env.SHOREKEEPER_TOKEN)
await ensurePhoneToken(dataDir)

const server = createShorekeeperServer({
  libraryDir,
  dataDir,
  token,
  hostName,
  smbShareHint,
  autoExtract,
  archivePasswords
})

server.listen(port, bind, () => {
  const addr = server.address()
  const actualPort = typeof addr === 'object' && addr ? addr.port : port
  console.log(`[Shorekeeper] Listening on http://${bind}:${actualPort}`)
  console.log(`[Shorekeeper] Library dir: ${libraryDir}`)
  console.log(`[Shorekeeper] Data dir:    ${dataDir}`)
  if (!process.env.SHOREKEEPER_TOKEN) {
    console.log(
      `[Shorekeeper] Bearer token saved to ${path.join(dataDir, 'token.txt')}`
    )
    console.log(`[Shorekeeper] Token: ${token}`)
  }
})
