// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import { readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import type { GameInfo } from 'common/types'

export interface VnEngineDetectionInput {
  folder: string
  executable?: string
}

export interface VnEngineDetectionResult {
  engine: string | null
  isVnEngine: boolean
}

interface EngineRule {
  name: string
  exePatterns: readonly RegExp[]
  dirFiles: readonly string[]
  japanese: boolean
}

interface FolderEntry {
  name: string
  lower: string
}

interface FolderScan {
  topLevel: FolderEntry[]
  topLevelLower: string[]
  subdirs: Map<string, string[]>
}

const HELPER_EXE_REGEX =
  /^(?:launcher|config|configtool|setup|settings|unins\d*|uninstall|update|updater|crashreport|crashhandler|language)(?:[_-]?(?:x64|x86|64|32))?\.exe$/i

const NON_VN_ENGINES = new Set<string>(['Unity'])

const SCORE_EXE_MATCH = 40
const SCORE_DIR_MATCH = 20
const SCORE_THRESHOLD = 20

const ENGINES: readonly EngineRule[] = [
  {
    name: "Ren'Py",
    exePatterns: [],
    dirFiles: [
      '.rpa',
      '.rpyc',
      'renpy',
      'game/script',
      'game/.rpa',
      'game/.rpyc'
    ],
    japanese: false
  },
  {
    name: 'KiriKiri',
    exePatterns: [/^krkr/, /kirikiri/],
    dirFiles: ['.xp3', 'data.xp3', 'startup.tjs'],
    japanese: true
  },
  {
    name: 'Buriko General Interpreter',
    exePatterns: [/^bgi\.exe$/, /ethornell/],
    dirFiles: ['sysgrp.arc', 'sysprg.arc', 'data01000.arc', 'bgi.gdb'],
    japanese: true
  },
  {
    name: 'AdvHD',
    exePatterns: [/^advhd/],
    dirFiles: ['rio.arc', '.ws2'],
    japanese: true
  },
  {
    name: 'CatSystem2',
    exePatterns: [/^cs2\.exe$/, /catsystem/],
    dirFiles: ['scene.int', 'config.int', 'cs2.conf'],
    japanese: true
  },
  {
    name: 'KaGuYa',
    exePatterns: [/kaguya/],
    dirFiles: ['message.dat'],
    japanese: true
  },
  {
    name: 'Majiro',
    exePatterns: [/majiro/],
    dirFiles: ['scenario.arc', '.mjo'],
    japanese: true
  },
  {
    name: 'Musica',
    exePatterns: [/musica/],
    dirFiles: ['scr.paz', 'sys.paz'],
    japanese: true
  },
  {
    name: 'Propeller',
    exePatterns: [],
    dirFiles: ['.mpk'],
    japanese: true
  },
  {
    name: 'ShSystem',
    exePatterns: [],
    dirFiles: ['.hxp', '.hst'],
    japanese: true
  },
  {
    name: 'AI6WIN',
    exePatterns: [/^ai[56]win/],
    dirFiles: ['mes.arc'],
    japanese: true
  },
  {
    name: 'Qlie',
    exePatterns: [/qlie/],
    dirFiles: ['.pack'],
    japanese: true
  },
  {
    name: 'Softpal',
    exePatterns: [],
    dirFiles: ['pal.dll', 'script.src'],
    japanese: true
  },
  {
    name: 'SystemNNN',
    exePatterns: [/systemnnn/],
    dirFiles: ['.spt', '.nnn'],
    japanese: true
  },
  {
    name: 'TmrHiroAdvSystem',
    exePatterns: [],
    dirFiles: ['.srp'],
    japanese: true
  },
  {
    name: 'TyranoScript',
    exePatterns: [/nw\.exe$/, /tyrano/],
    dirFiles: ['tyrano', 'data/scenario'],
    japanese: false
  },
  {
    name: 'SiglusEngine',
    exePatterns: [/siglus/, /^gameexe/],
    dirFiles: ['scene.pck', 'gameexe.dat'],
    japanese: true
  },
  {
    name: 'RealLive',
    exePatterns: [/reallive/, /^rlvm/],
    dirFiles: ['seen.txt', 'gameexe.ini'],
    japanese: true
  },
  {
    name: 'Artemis',
    exePatterns: [/artemis/],
    dirFiles: ['.pfs', 'root.pfs'],
    japanese: true
  },
  {
    name: 'YU-RIS',
    exePatterns: [/yuris/, /^ys_/],
    dirFiles: ['ysbin', '.ypf'],
    japanese: true
  },
  {
    name: 'NScripter',
    exePatterns: [/nscr/, /onscripter/, /ons\.exe$/],
    dirFiles: ['nscript.dat', '0.txt', 'arc.nsa'],
    japanese: true
  },
  {
    name: 'LiveMaker',
    exePatterns: [],
    dirFiles: ['live.dll'],
    japanese: true
  },
  {
    name: 'Unity',
    exePatterns: [],
    dirFiles: ['_data/globalgamemanagers', 'unityplayer.dll'],
    japanese: false
  }
]

const JAPANESE_ENGINES = new Set<string>(
  ENGINES.filter((engine) => engine.japanese).map((engine) => engine.name)
)

export function isJapaneseEngine(engine: string | null): boolean {
  return engine !== null && JAPANESE_ENGINES.has(engine)
}

const SUBDIR_RULES = new Set<string>(['game', 'data'])

const folderScanCache = new Map<string, FolderScan | null>()

function getExeBasename(executable?: string): string {
  if (!executable) {
    return ''
  }
  const trimmed = executable.trim()
  if (!trimmed) {
    return ''
  }
  const parts = trimmed.split(/[\\/]/)
  return (parts[parts.length - 1] ?? '').toLowerCase()
}

export function isHelperExe(executable?: string): boolean {
  const base = getExeBasename(executable)
  return base.length > 0 && HELPER_EXE_REGEX.test(base)
}

export function fileMatches(rule: string, name: string): boolean {
  if (rule.startsWith('.')) {
    return name.endsWith(rule)
  }
  return name === rule
}

function normalizeFolder(folder: string): string {
  const trimmed = folder.trim()
  if (!trimmed) {
    return ''
  }
  const resolved = resolve(trimmed)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

async function readDirLower(dirPath: string): Promise<string[] | null> {
  try {
    const names = await readdir(dirPath)
    return names.map((name) => name.toLowerCase())
  } catch {
    return null
  }
}

async function scanFolder(folder: string): Promise<FolderScan | null> {
  const normalized = normalizeFolder(folder)
  if (!normalized) {
    return null
  }
  if (folderScanCache.has(normalized)) {
    return folderScanCache.get(normalized) ?? null
  }

  let rawNames: string[]
  try {
    rawNames = await readdir(folder)
  } catch {
    folderScanCache.set(normalized, null)
    return null
  }

  const topLevel: FolderEntry[] = rawNames.map((name) => ({
    name,
    lower: name.toLowerCase()
  }))
  const topLevelLower = topLevel.map((entry) => entry.lower)
  const subdirs = new Map<string, string[]>()

  for (const entry of topLevel) {
    if (SUBDIR_RULES.has(entry.lower) || entry.lower.endsWith('_data')) {
      const children = await readDirLower(join(folder, entry.name))
      if (children) {
        subdirs.set(entry.lower, children)
      }
    }
  }

  const scan: FolderScan = { topLevel, topLevelLower, subdirs }
  folderScanCache.set(normalized, scan)
  return scan
}

function pathRuleMatches(rule: string, scan: FolderScan): boolean {
  const slashIndex = rule.indexOf('/')
  const dirRule = rule.slice(0, slashIndex)
  const childRule = rule.slice(slashIndex + 1)

  const matchingSubdirListings: string[][] = []
  if (dirRule.startsWith('_')) {
    for (const [dirLower, children] of scan.subdirs.entries()) {
      if (dirLower.endsWith(dirRule)) {
        matchingSubdirListings.push(children)
      }
    }
  } else {
    const children = scan.subdirs.get(dirRule)
    if (children) {
      matchingSubdirListings.push(children)
    }
  }

  for (const children of matchingSubdirListings) {
    if (childRule.startsWith('.')) {
      if (children.some((name) => fileMatches(childRule, name))) {
        return true
      }
    } else if (
      children.some(
        (name) => name === childRule || name.startsWith(`${childRule}.`)
      )
    ) {
      return true
    }
  }

  return false
}

function dirRuleMatches(rule: string, scan: FolderScan): boolean {
  if (rule.includes('/')) {
    return pathRuleMatches(rule, scan)
  }
  return scan.topLevelLower.some((name) => fileMatches(rule, name))
}

function scoreEngine(
  engine: EngineRule,
  exeLower: string,
  scan: FolderScan | null
): number {
  let score = 0
  if (
    exeLower &&
    engine.exePatterns.some((pattern) => pattern.test(exeLower))
  ) {
    score += SCORE_EXE_MATCH
  }
  if (
    scan &&
    engine.dirFiles.length > 0 &&
    engine.dirFiles.some((rule) => dirRuleMatches(rule, scan))
  ) {
    score += SCORE_DIR_MATCH
  }
  return score
}

export function clearVnEngineCache(): void {
  folderScanCache.clear()
}

export async function detectVnEngine(
  input: VnEngineDetectionInput
): Promise<VnEngineDetectionResult> {
  try {
    const exeLower = getExeBasename(input.executable)
    if (exeLower && HELPER_EXE_REGEX.test(exeLower)) {
      return { engine: null, isVnEngine: false }
    }

    const scan = input.folder ? await scanFolder(input.folder) : null
    if (!scan && !exeLower) {
      return { engine: null, isVnEngine: false }
    }

    let bestEngine: string | null = null
    let bestScore = 0
    for (const engine of ENGINES) {
      const score = scoreEngine(engine, exeLower, scan)
      if (score > bestScore) {
        bestScore = score
        bestEngine = engine.name
      }
    }

    if (!bestEngine || bestScore < SCORE_THRESHOLD) {
      return { engine: null, isVnEngine: false }
    }

    return {
      engine: bestEngine,
      isVnEngine: !NON_VN_ENGINES.has(bestEngine)
    }
  } catch {
    return { engine: null, isVnEngine: false }
  }
}

export async function getVnEngineForGame(
  gameInfo: Pick<GameInfo, 'install'> | null | undefined
): Promise<VnEngineDetectionResult> {
  const executable = gameInfo?.install?.executable
  const folder =
    gameInfo?.install?.install_path ||
    (executable ? dirname(executable) : undefined)
  if (!folder) {
    return { engine: null, isVnEngine: false }
  }
  return detectVnEngine({ folder, executable })
}
