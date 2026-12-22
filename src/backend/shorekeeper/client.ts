import os from 'node:os'
import { GlobalConfig } from 'backend/config'
import {
  decryptSecret,
  encryptSecret,
  isEncryptedSecretValue
} from 'backend/utils/secureSecret'
import type {
  ShorekeeperCatalogResponse,
  ShorekeeperGameManifest,
  ShorekeeperHealth,
  ShorekeeperMetadataPayload,
  ShorekeeperRemoteSaveMeta
} from 'common/types/shorekeeper'

export function normalizeShorekeeperUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/\/+$/, '')
}

export function getShorekeeperConfig() {
  const settings = GlobalConfig.get().getSettings()
  return {
    enabled: Boolean(settings.shorekeeperEnabled),
    url: normalizeShorekeeperUrl(settings.shorekeeperUrl ?? ''),
    smbMountPath: (settings.shorekeeperSmbMountPath ?? '').trim(),
    smartDrivePath: (settings.shorekeeperSmartDrivePath ?? '').trim(),
    localCacheDir: (settings.shorekeeperLocalCacheDir ?? '').trim(),
    saveBackupDir: (settings.shorekeeperSaveBackupDir ?? '').trim(),
    autoSyncSaves: Boolean(settings.shorekeeperAutoSyncSaves),
    syncScreenshots: Boolean(settings.shorekeeperSyncScreenshots),
    deviceName: (settings.shorekeeperDeviceName ?? '').trim() || os.hostname()
  }
}

export function hasStoredShorekeeperToken(): boolean {
  return Boolean(GlobalConfig.get().getSettings().shorekeeperToken)
}

export function getDecryptedShorekeeperToken(): string {
  const stored = GlobalConfig.get().getSettings().shorekeeperToken ?? ''
  if (!stored) {
    return ''
  }
  if (!isEncryptedSecretValue(stored, 'shorekeeper')) {
    const encrypted = encryptSecret(stored, 'shorekeeper')
    if (isEncryptedSecretValue(encrypted, 'shorekeeper')) {
      GlobalConfig.get().setSetting('shorekeeperToken', encrypted)
    }
    return stored
  }
  return decryptSecret(stored, 'shorekeeper')
}

export function setStoredShorekeeperToken(token: string): void {
  const trimmed = token.trim()
  const stored = trimmed ? encryptSecret(trimmed, 'shorekeeper') : ''
  GlobalConfig.get().setSetting('shorekeeperToken', stored)
}

export class ShorekeeperHttpError extends Error {
  status: number
  body: unknown

  constructor(status: number, message: string, body?: unknown) {
    super(message)
    this.name = 'ShorekeeperHttpError'
    this.status = status
    this.body = body
  }
}

export interface ShorekeeperConnectionOverride {
  url?: string
  token?: string
  deviceName?: string
}

export function getShorekeeperDeviceName(
  override?: ShorekeeperConnectionOverride
): string {
  const cfg = getShorekeeperConfig()
  return (override?.deviceName ?? cfg.deviceName).trim() || os.hostname()
}

export function resolveShorekeeperConnection(
  override?: ShorekeeperConnectionOverride
) {
  const cfg = getShorekeeperConfig()
  const url = normalizeShorekeeperUrl(override?.url ?? cfg.url)
  const token = (override?.token ?? getDecryptedShorekeeperToken()).trim()
  const deviceName = getShorekeeperDeviceName(override)

  if (!url) {
    throw new Error('Shorekeeper server URL is not configured')
  }
  if (!token) {
    throw new Error('Shorekeeper bearer token is not configured')
  }

  return { url, token, deviceName }
}

export async function shorekeeperFetch(
  endpoint: string,
  init: RequestInit = {},
  override?: ShorekeeperConnectionOverride
): Promise<Response> {
  const { url, token, deviceName } = resolveShorekeeperConnection(override)
  const headers = new Headers(init.headers)
  headers.set('Authorization', `Bearer ${token}`)
  headers.set('X-Heroic-Device', deviceName)

  return fetch(`${url}${endpoint}`, {
    ...init,
    headers
  })
}

export async function shorekeeperJson<T>(
  endpoint: string,
  init: RequestInit = {},
  override?: ShorekeeperConnectionOverride
): Promise<T> {
  const response = await shorekeeperFetch(endpoint, init, override)
  const text = await response.text()
  let parsed: unknown = null
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parsed = text
    }
  }
  if (!response.ok) {
    const message =
      typeof parsed === 'object' &&
      parsed !== null &&
      'error' in parsed &&
      typeof (parsed as { error: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `Shorekeeper HTTP ${response.status}`
    throw new ShorekeeperHttpError(response.status, message, parsed)
  }
  return parsed as T
}

export async function testShorekeeperConnection(
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperHealth> {
  return shorekeeperJson<ShorekeeperHealth>('/api/health', {}, override)
}

export async function fetchShorekeeperCatalog(
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperCatalogResponse> {
  return shorekeeperJson<ShorekeeperCatalogResponse>(
    '/api/catalog',
    {},
    override
  )
}

export async function fetchShorekeeperManifest(
  gameId: string,
  override?: ShorekeeperConnectionOverride,
  signal?: AbortSignal,
  verifyContents = false
): Promise<ShorekeeperGameManifest> {
  const manifest = await shorekeeperJson<ShorekeeperGameManifest>(
    `/api/games/${encodeURIComponent(gameId)}/manifest${verifyContents ? '?verify=1' : ''}`,
    { signal },
    override
  )
  if (manifest.id !== gameId)
    throw new Error('Shorekeeper returned a different game manifest')
  if (
    verifyContents &&
    !manifest.isArchive &&
    manifest.files.some(
      (file) => !file.sha256 || !/^[a-f0-9]{64}$/.test(file.sha256)
    )
  ) {
    throw new Error(
      'Shorekeeper could not verify file contents. Update the server before removing your local copy.'
    )
  }
  return manifest
}

export async function fetchShorekeeperMetadata(
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperMetadataPayload> {
  return shorekeeperJson<ShorekeeperMetadataPayload>(
    '/api/metadata',
    {},
    override
  )
}

export async function postShorekeeperMetadata(
  payload: Partial<ShorekeeperMetadataPayload>,
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperMetadataPayload> {
  return shorekeeperJson<ShorekeeperMetadataPayload>(
    '/api/metadata',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    },
    override
  )
}

export async function fetchShorekeeperSaveMeta(
  appName: string,
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperRemoteSaveMeta | null> {
  try {
    return await shorekeeperJson<ShorekeeperRemoteSaveMeta>(
      `/api/saves/${encodeURIComponent(appName)}/meta`,
      {},
      override
    )
  } catch (error) {
    if (error instanceof ShorekeeperHttpError && error.status === 404) {
      return null
    }
    throw error
  }
}

export async function downloadShorekeeperSaveZip(
  appName: string,
  override?: ShorekeeperConnectionOverride
): Promise<Buffer> {
  const response = await shorekeeperFetch(
    `/api/saves/${encodeURIComponent(appName)}`,
    {},
    override
  )
  if (!response.ok) {
    throw new ShorekeeperHttpError(
      response.status,
      `Failed to download save archive (${response.status})`
    )
  }
  return Buffer.from(await response.arrayBuffer())
}

export async function uploadShorekeeperSaveZip(
  appName: string,
  zipBuffer: Buffer,
  options?: { baseHash?: string; force?: boolean },
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperRemoteSaveMeta> {
  const query = options?.force ? '?force=1' : ''
  const headers: Record<string, string> = {
    'Content-Type': 'application/zip'
  }
  if (options?.baseHash) {
    headers['X-Base-Hash'] = options.baseHash
  }
  return shorekeeperJson<ShorekeeperRemoteSaveMeta>(
    `/api/saves/${encodeURIComponent(appName)}${query}`,
    {
      method: 'PUT',
      headers,
      body: new Uint8Array(zipBuffer)
    },
    override
  )
}
