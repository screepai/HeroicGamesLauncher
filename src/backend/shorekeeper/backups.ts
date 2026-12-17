import { app } from 'electron'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { HeroicBackupStageId } from 'common/types/importExport'
import type {
  ShorekeeperBackupDownloadResult,
  ShorekeeperBackupItem,
  ShorekeeperBackupUploadResult
} from 'common/types/shorekeeper'
import { exportHeroicBackup } from 'backend/importExport/export'
import {
  getShorekeeperConfig,
  shorekeeperFetch,
  shorekeeperJson,
  type ShorekeeperConnectionOverride
} from './client'

function makeBackupFileName(deviceName: string, now = new Date()): string {
  const safeDevice =
    deviceName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'heroic'
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`
  return `heroic-${safeDevice}-${stamp}.zip`
}

export async function listShorekeeperBackups(
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperBackupItem[]> {
  const data = await shorekeeperJson<{ items?: ShorekeeperBackupItem[] }>(
    '/api/backups',
    { method: 'GET' },
    override
  )
  return Array.isArray(data?.items) ? data.items : []
}

export async function uploadBackupToShorekeeper(
  args: { stages: HeroicBackupStageId[]; fileName?: string },
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperBackupUploadResult> {
  const cfg = getShorekeeperConfig()
  const deviceName = override?.deviceName?.trim() || cfg.deviceName
  const fileName =
    args.fileName?.trim() && args.fileName.trim().toLowerCase().endsWith('.zip')
      ? path.basename(args.fileName.trim())
      : makeBackupFileName(deviceName)

  const tempDir = path.join(os.tmpdir(), 'heroic-shorekeeper-backup-upload')
  await mkdir(tempDir, { recursive: true })
  const tempZip = path.join(tempDir, `${Date.now()}-${fileName}`)

  try {
    const exported = await exportHeroicBackup({
      outputPath: tempZip,
      stages: args.stages
    })
    if (!exported.success) {
      return {
        ok: false,
        error: exported.error || 'Failed to export Heroic backup'
      }
    }

    const zipBytes = await readFile(tempZip)
    const response = await shorekeeperFetch(
      `/api/backups/${encodeURIComponent(fileName)}`,
      {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/zip',
          'X-Shorekeeper-Platform': process.platform,
          'X-Shorekeeper-Version': app.getVersion(),
          'X-Shorekeeper-Stages': args.stages.join(',')
        },
        body: new Uint8Array(zipBytes)
      },
      override
    )

    if (!response.ok) {
      const text = await response.text().catch(() => '')
      return {
        ok: false,
        error: text || `Shorekeeper returned HTTP ${response.status}`
      }
    }

    const backup = (await response.json()) as ShorekeeperBackupItem
    return { ok: true, backup }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    }
  } finally {
    await rm(tempZip, { force: true }).catch(() => undefined)
  }
}

export async function downloadBackupFromShorekeeper(
  fileName: string,
  override?: ShorekeeperConnectionOverride
): Promise<ShorekeeperBackupDownloadResult> {
  const safeName = path.basename(fileName.trim())
  if (!safeName || !safeName.toLowerCase().endsWith('.zip')) {
    return { ok: false, error: 'Invalid backup filename' }
  }

  try {
    const response = await shorekeeperFetch(
      `/api/backups/${encodeURIComponent(safeName)}`,
      { method: 'GET' },
      override
    )
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      return {
        ok: false,
        error: text || `Shorekeeper returned HTTP ${response.status}`
      }
    }

    const destDir = path.join(os.tmpdir(), 'heroic-shorekeeper-backups')
    await mkdir(destDir, { recursive: true })
    const localPath = path.join(destDir, safeName)
    const bytes = Buffer.from(await response.arrayBuffer())
    await writeFile(localPath, bytes)
    return { ok: true, localPath }
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function deleteShorekeeperBackup(
  fileName: string,
  override?: ShorekeeperConnectionOverride
): Promise<boolean> {
  const safeName = path.basename(fileName.trim())
  if (!safeName || !safeName.toLowerCase().endsWith('.zip')) {
    return false
  }
  const response = await shorekeeperFetch(
    `/api/backups/${encodeURIComponent(safeName)}`,
    { method: 'DELETE' },
    override
  )
  return response.ok
}
