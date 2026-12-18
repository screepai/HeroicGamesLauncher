// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import Store from 'electron-store'
import { existsSync, readdirSync } from 'graceful-fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import os from 'node:os'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isWindows } from 'backend/constants/environment'
import { appFolder, userDataPath } from 'backend/constants/paths'

export type SaveCandidateConfidence = 'exact' | 'engine' | 'generic'

export interface SaveLocationCandidate {
  path: string
  confidence: SaveCandidateConfidence
  reason: string
}

export type SaveFolderSource =
  | 'user'
  | 'confirmed'
  | 'engine-exact'
  | 'engine'
  | 'generic'
  | 'profile-scan'
  | null

export interface SaveFolderInfo {
  path: string | null
  source: SaveFolderSource
  engine: string | null
  insideInstall: boolean
}

export type ConfirmedSaveLocationSource = 'discovered' | 'sync'

export interface ConfirmedSaveLocation {
  path: string
  confirmedAt: string
  source: ConfirmedSaveLocationSource
}

interface SaveLocationsStoreSchema {
  locations: Record<string, ConfirmedSaveLocation>
}

export type SaveLocationsStore = Store<SaveLocationsStoreSchema>

export const COMMON_VN_SAVE_SUBDIRS = [
  'savedata',
  'save',
  'saves',
  'UserData',
  'userdata',
  'data/save',
  'data/savedata',
  'game/saves',
  'SaveData',
  'SAVEDAT'
] as const

const ENGINE_SAVE_SUBDIRS: Readonly<Record<string, readonly string[]>> = {
  RealLive: ['SAVEDAT', 'savedata'],
  SiglusEngine: ['savedata'],
  KiriKiri: ['savedata', 'save'],
  'Buriko General Interpreter': ['UserData', 'savedata']
}

const RENPY_SAVE_DIR_RE =
  /^\s*(?:define\s+)?config\.save_directory\s*=\s*(?:[uUrR])?(["'])([^"'\r\n]+)\1/

let overrideStore: SaveLocationsStore | null = null
let defaultStore: SaveLocationsStore | null = null
let defaultStoreCwd: string | null = null

function resolveDefaultStoreCwd(): string {
  if (userDataPath && isAbsolute(userDataPath)) {
    return join(userDataPath, 'store')
  }
  if (appFolder && isAbsolute(appFolder)) {
    return join(appFolder, 'store')
  }
  return 'store'
}

export function createSaveLocationsStore(
  cwd: string = resolveDefaultStoreCwd()
): SaveLocationsStore {
  return new Store<SaveLocationsStoreSchema>({
    cwd,
    name: 'shorekeeper-save-locations',
    clearInvalidConfig: true
  })
}

/** Overrides the backing store instance (useful in tests with a temp store). */
export function setSaveLocationsStore(store: SaveLocationsStore | null): void {
  overrideStore = store
  if (store === null) {
    defaultStore = null
    defaultStoreCwd = null
  }
}

function getSaveLocationsStore(): SaveLocationsStore | null {
  if (overrideStore) {
    return overrideStore
  }
  const cwd = resolveDefaultStoreCwd()
  if (defaultStore && defaultStoreCwd === cwd) {
    return defaultStore
  }
  try {
    defaultStore = createSaveLocationsStore(cwd)
    defaultStoreCwd = cwd
    return defaultStore
  } catch {
    return null
  }
}

function readAllConfirmedLocations(): Record<string, ConfirmedSaveLocation> {
  const store = getSaveLocationsStore()
  if (!store) {
    return {}
  }
  try {
    const raw = store.get('locations', {})
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {}
    }
    return raw
  } catch {
    return {}
  }
}

export function getConfirmedSaveLocation(
  appName: string
): ConfirmedSaveLocation | null {
  if (!appName) {
    return null
  }
  const entry = readAllConfirmedLocations()[appName]
  if (
    !entry ||
    typeof entry.path !== 'string' ||
    !entry.path.trim() ||
    typeof entry.confirmedAt !== 'string' ||
    (entry.source !== 'discovered' && entry.source !== 'sync')
  ) {
    return null
  }
  return entry
}

export function setConfirmedSaveLocation(
  appName: string,
  savePath: string,
  source: ConfirmedSaveLocationSource
): ConfirmedSaveLocation | null {
  if (!appName || !savePath.trim()) {
    return null
  }
  const store = getSaveLocationsStore()
  if (!store) {
    return null
  }
  const record: ConfirmedSaveLocation = {
    path: savePath,
    confirmedAt: new Date().toISOString(),
    source
  }
  try {
    const all = { ...readAllConfirmedLocations(), [appName]: record }
    store.set('locations', all)
    return record
  } catch {
    return null
  }
}

export function clearConfirmedSaveLocation(appName: string): void {
  if (!appName) {
    return
  }
  const store = getSaveLocationsStore()
  if (!store) {
    return
  }
  try {
    const all = { ...readAllConfirmedLocations() }
    if (appName in all) {
      delete all[appName]
      store.set('locations', all)
    }
  } catch {
    // ignore store write failures
  }
}

function normalizePathKey(targetPath: string): string {
  const resolved = resolve(targetPath)
  return isWindows ? resolved.toLowerCase() : resolved
}

export async function isExistingDirectory(
  targetPath: string
): Promise<boolean> {
  try {
    const info = await stat(targetPath)
    return info.isDirectory()
  } catch {
    return false
  }
}

export function isPathInsideInstall(
  savePath: string | null | undefined,
  gameRoot: string | null | undefined
): boolean {
  if (!savePath || !gameRoot) {
    return false
  }
  const resolvedRoot = resolve(gameRoot)
  const resolvedSave = resolve(savePath)
  const normRoot = isWindows ? resolvedRoot.toLowerCase() : resolvedRoot
  const normSave = isWindows ? resolvedSave.toLowerCase() : resolvedSave
  const rel = relative(normRoot, normSave)
  if (rel === '') {
    return true
  }
  return rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel)
}

function collectWinePrefixProfileRoots(winePrefix: string): string[] {
  const roots: string[] = []
  const driveCCandidates = [
    join(winePrefix, 'drive_c'),
    join(winePrefix, 'pfx', 'drive_c')
  ]
  for (const driveC of driveCCandidates) {
    const usersDir = join(driveC, 'users')
    if (!existsSync(usersDir)) continue

    const userNames = new Set<string>(['steamuser'])
    try {
      userNames.add(os.userInfo().username)
    } catch {
      // ignore if username unavailable
    }
    try {
      for (const entry of readdirSync(usersDir, { withFileTypes: true })) {
        if (
          entry.isDirectory() &&
          !entry.name.startsWith('.') &&
          entry.name !== 'Public' &&
          entry.name !== 'Default'
        ) {
          userNames.add(entry.name)
        }
      }
    } catch {
      // ignore unreadable usersDir
    }
    userNames.add('Public')
    userNames.add('Default')

    for (const user of userNames) {
      const userRoot = join(usersDir, user)
      if (!existsSync(userRoot)) continue
      roots.push(
        join(userRoot, 'AppData', 'Roaming'),
        join(userRoot, 'AppData', 'Local'),
        join(userRoot, 'AppData', 'LocalLow'),
        join(userRoot, 'Documents'),
        join(userRoot, 'My Documents'),
        join(userRoot, 'Saved Games')
      )
    }
  }
  return roots
}

export function getProfileSearchRoots(winePrefix?: string): string[] {
  const roots: string[] = []
  if (isWindows) {
    const home = os.homedir()
    const appData = process.env.APPDATA || join(home, 'AppData', 'Roaming')
    const localAppData =
      process.env.LOCALAPPDATA || join(home, 'AppData', 'Local')
    roots.push(
      appData,
      localAppData,
      join(home, 'AppData', 'LocalLow'),
      join(home, 'Documents'),
      join(home, 'Saved Games')
    )
  } else if (winePrefix) {
    roots.push(...collectWinePrefixProfileRoots(winePrefix))
  }
  return Array.from(new Set(roots)).filter((dir) => existsSync(dir))
}

function expandProfileRoots(profileRoots: string[]): string[] {
  const expanded: string[] = []
  for (const root of profileRoots) {
    if (!root) continue
    expanded.push(root)
    if (
      existsSync(join(root, 'drive_c', 'users')) ||
      existsSync(join(root, 'pfx', 'drive_c', 'users'))
    ) {
      expanded.push(
        ...collectWinePrefixProfileRoots(root).filter((dir) => existsSync(dir))
      )
    }
  }
  return Array.from(new Set(expanded))
}

function isSafePathSegment(value: string): boolean {
  if (!value || value === '.' || value === '..') {
    return false
  }
  return !/[/\\]/.test(value)
}

export async function readUnityAppInfo(
  gameRoot: string
): Promise<{ company: string; product: string } | null> {
  let entries
  try {
    entries = await readdir(gameRoot, { withFileTypes: true })
  } catch {
    return null
  }
  const dataDirs = entries
    .filter(
      (entry) =>
        entry.isDirectory() && entry.name.toLowerCase().endsWith('_data')
    )
    .sort((a, b) => a.name.localeCompare(b.name))

  for (const dir of dataDirs) {
    const appInfoPath = join(gameRoot, dir.name, 'app.info')
    let raw: string
    try {
      raw = await readFile(appInfoPath, 'utf8')
    } catch {
      continue
    }
    const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/)
    const company = (lines[0] ?? '').trim()
    const product = (lines[1] ?? '').trim()
    if (isSafePathSegment(company) && isSafePathSegment(product)) {
      return { company, product }
    }
  }
  return null
}

export async function readRenPySaveDirectory(
  gameRoot: string
): Promise<string | null> {
  const optionsPath = join(gameRoot, 'game', 'options.rpy')
  let raw: string
  try {
    raw = await readFile(optionsPath, 'utf8')
  } catch {
    return null
  }
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/)
  let matched: string | null = null
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) {
      continue
    }
    const match = RENPY_SAVE_DIR_RE.exec(line)
    if (!match) {
      continue
    }
    const candidate = match[2].trim()
    if (isSafePathSegment(candidate)) {
      matched = candidate
    }
  }
  return matched
}

async function collectUnityExactCandidates(
  gameRoot: string,
  profileRoots: string[]
): Promise<Array<{ path: string; reason: string }>> {
  const appInfo = await readUnityAppInfo(gameRoot)
  if (!appInfo) {
    return []
  }
  const { company, product } = appInfo
  const reason = `Unity app.info (${company}/${product})`
  const candidates: Array<{ path: string; reason: string }> = []

  if (isWindows) {
    const userProfile = process.env.USERPROFILE || os.homedir()
    candidates.push({
      path: join(userProfile, 'AppData', 'LocalLow', company, product),
      reason
    })
  }

  for (const root of expandProfileRoots(profileRoots)) {
    if (basename(root).toLowerCase() === 'locallow') {
      candidates.push({
        path: join(root, company, product),
        reason
      })
    }
  }

  if (!isWindows) {
    if (process.env.XDG_CONFIG_HOME) {
      candidates.push({
        path: join(process.env.XDG_CONFIG_HOME, 'unity3d', company, product),
        reason
      })
    }
    candidates.push({
      path: join(os.homedir(), '.config', 'unity3d', company, product),
      reason
    })
  }

  return candidates
}

async function collectRenPyExactCandidates(
  gameRoot: string,
  profileRoots: string[]
): Promise<Array<{ path: string; reason: string }>> {
  const saveDir = await readRenPySaveDirectory(gameRoot)
  if (!saveDir) {
    return []
  }
  const candidates: Array<{ path: string; reason: string }> = [
    {
      path: join(gameRoot, 'game', 'saves'),
      reason: `Ren'Py options.rpy (game/saves)`
    }
  ]

  const externalReason = `Ren'Py options.rpy (RenPy/${saveDir})`
  if (isWindows) {
    const appData =
      process.env.APPDATA || join(os.homedir(), 'AppData', 'Roaming')
    candidates.push({
      path: join(appData, 'RenPy', saveDir),
      reason: externalReason
    })
  }

  for (const root of expandProfileRoots(profileRoots)) {
    if (basename(root).toLowerCase() === 'roaming') {
      candidates.push({
        path: join(root, 'RenPy', saveDir),
        reason: externalReason
      })
    }
  }

  if (!isWindows) {
    candidates.push({
      path: join(os.homedir(), '.renpy', saveDir),
      reason: `Ren'Py options.rpy (~/.renpy/${saveDir})`
    })
  }

  return candidates
}

export async function getEngineSaveCandidates(
  gameRoot: string,
  engine: string | null,
  profileRoots: string[]
): Promise<SaveLocationCandidate[]> {
  if (!gameRoot || !(await isExistingDirectory(gameRoot))) {
    return []
  }

  const results: SaveLocationCandidate[] = []
  const seen = new Set<string>()

  const addIfExistingDir = async (
    candidatePath: string,
    confidence: SaveCandidateConfidence,
    reason: string
  ): Promise<void> => {
    const key = normalizePathKey(candidatePath)
    if (seen.has(key)) {
      return
    }
    if (await isExistingDirectory(candidatePath)) {
      seen.add(key)
      results.push({ path: candidatePath, confidence, reason })
    }
  }

  if (engine === 'Unity') {
    const unityCandidates = await collectUnityExactCandidates(
      gameRoot,
      profileRoots
    )
    for (const candidate of unityCandidates) {
      await addIfExistingDir(candidate.path, 'exact', candidate.reason)
    }
  } else if (engine === "Ren'Py") {
    const renpyCandidates = await collectRenPyExactCandidates(
      gameRoot,
      profileRoots
    )
    for (const candidate of renpyCandidates) {
      await addIfExistingDir(candidate.path, 'exact', candidate.reason)
    }
  }

  const engineSubdirs = engine ? ENGINE_SAVE_SUBDIRS[engine] : undefined
  if (engineSubdirs) {
    for (const sub of engineSubdirs) {
      await addIfExistingDir(
        join(gameRoot, ...sub.split('/')),
        'engine',
        `${engine} default (${sub})`
      )
    }
  }

  for (const sub of COMMON_VN_SAVE_SUBDIRS) {
    await addIfExistingDir(
      join(gameRoot, ...sub.split('/')),
      'generic',
      `Common save folder (${sub})`
    )
  }

  return results
}
