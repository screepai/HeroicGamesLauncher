// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.
// Engine rules mirrored from src/backend/vn_engine/detect.ts (adapted from Shiori, MIT, Copyright (c) 2026 len.) — keep both in sync.

import { readdir } from 'node:fs/promises'
import path from 'node:path'

const HELPER_EXE_REGEX =
  /^(?:launcher|config|configtool|setup|settings|unins\d*|uninstall|update|updater|crashreport|crashhandler|language)(?:[_-]?(?:x64|x86|64|32))?\.exe$/i

const NON_VN_ENGINES = new Set(['Unity'])

const SCORE_EXE_MATCH = 40
const SCORE_DIR_MATCH = 20
const SCORE_THRESHOLD = 20

const ENGINES = [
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
    ]
  },
  {
    name: 'KiriKiri',
    exePatterns: [/^krkr/, /kirikiri/],
    dirFiles: ['.xp3', 'data.xp3', 'startup.tjs']
  },
  {
    name: 'Buriko General Interpreter',
    exePatterns: [/^bgi\.exe$/, /ethornell/],
    dirFiles: ['sysgrp.arc', 'sysprg.arc', 'data01000.arc', 'bgi.gdb']
  },
  {
    name: 'AdvHD',
    exePatterns: [/^advhd/],
    dirFiles: ['rio.arc', '.ws2']
  },
  {
    name: 'CatSystem2',
    exePatterns: [/^cs2\.exe$/, /catsystem/],
    dirFiles: ['scene.int', 'config.int', 'cs2.conf']
  },
  {
    name: 'KaGuYa',
    exePatterns: [/kaguya/],
    dirFiles: ['message.dat']
  },
  {
    name: 'Majiro',
    exePatterns: [/majiro/],
    dirFiles: ['scenario.arc', '.mjo']
  },
  {
    name: 'Musica',
    exePatterns: [/musica/],
    dirFiles: ['scr.paz', 'sys.paz']
  },
  {
    name: 'Propeller',
    exePatterns: [],
    dirFiles: ['.mpk']
  },
  {
    name: 'ShSystem',
    exePatterns: [],
    dirFiles: ['.hxp', '.hst']
  },
  {
    name: 'AI6WIN',
    exePatterns: [/^ai[56]win/],
    dirFiles: ['mes.arc']
  },
  {
    name: 'Qlie',
    exePatterns: [/qlie/],
    dirFiles: ['.pack']
  },
  {
    name: 'Softpal',
    exePatterns: [],
    dirFiles: ['pal.dll', 'script.src']
  },
  {
    name: 'SystemNNN',
    exePatterns: [/systemnnn/],
    dirFiles: ['.spt', '.nnn']
  },
  {
    name: 'TmrHiroAdvSystem',
    exePatterns: [],
    dirFiles: ['.srp']
  },
  {
    name: 'TyranoScript',
    exePatterns: [/nw\.exe$/, /tyrano/],
    dirFiles: ['tyrano', 'data/scenario']
  },
  {
    name: 'SiglusEngine',
    exePatterns: [/siglus/, /^gameexe/],
    dirFiles: ['scene.pck', 'gameexe.dat']
  },
  {
    name: 'RealLive',
    exePatterns: [/reallive/, /^rlvm/],
    dirFiles: ['seen.txt', 'gameexe.ini']
  },
  {
    name: 'Artemis',
    exePatterns: [/artemis/],
    dirFiles: ['.pfs', 'root.pfs']
  },
  {
    name: 'YU-RIS',
    exePatterns: [/yuris/, /^ys_/],
    dirFiles: ['ysbin', '.ypf']
  },
  {
    name: 'NScripter',
    exePatterns: [/nscr/, /onscripter/, /ons\.exe$/],
    dirFiles: ['nscript.dat', '0.txt', 'arc.nsa']
  },
  {
    name: 'LiveMaker',
    exePatterns: [],
    dirFiles: ['live.dll']
  },
  {
    name: 'Unity',
    exePatterns: [],
    dirFiles: ['_data/globalgamemanagers', 'unityplayer.dll']
  }
]

const SUBDIR_RULES = new Set(['game', 'data'])

function getExeBasename(executable) {
  if (!executable) {
    return ''
  }
  const trimmed = String(executable).trim()
  if (!trimmed) {
    return ''
  }
  const parts = trimmed.split(/[\\/]/)
  return (parts[parts.length - 1] ?? '').toLowerCase()
}

export function isHelperExe(executable) {
  const base = getExeBasename(executable)
  return base.length > 0 && HELPER_EXE_REGEX.test(base)
}

export function fileMatches(rule, name) {
  if (rule.startsWith('.')) {
    return name.endsWith(rule)
  }
  return name === rule
}

async function readDirLower(dirPath) {
  try {
    const names = await readdir(dirPath)
    return names.map((name) => name.toLowerCase())
  } catch {
    return null
  }
}

async function scanFolder(folder) {
  let rawNames
  try {
    rawNames = await readdir(folder)
  } catch {
    return null
  }

  const topLevel = rawNames.map((name) => ({
    name,
    lower: name.toLowerCase()
  }))
  const topLevelLower = topLevel.map((entry) => entry.lower)
  const subdirs = new Map()

  for (const entry of topLevel) {
    if (SUBDIR_RULES.has(entry.lower) || entry.lower.endsWith('_data')) {
      const children = await readDirLower(path.join(folder, entry.name))
      if (children) {
        subdirs.set(entry.lower, children)
      }
    }
  }

  return { topLevel, topLevelLower, subdirs }
}

function pathRuleMatches(rule, scan) {
  const slashIndex = rule.indexOf('/')
  const dirRule = rule.slice(0, slashIndex)
  const childRule = rule.slice(slashIndex + 1)

  const matchingSubdirListings = []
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

function dirRuleMatches(rule, scan) {
  if (rule.includes('/')) {
    return pathRuleMatches(rule, scan)
  }
  return scan.topLevelLower.some((name) => fileMatches(rule, name))
}

function scoreEngine(engine, exeLower, scan) {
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

export async function detectVnEngine({ folder, executable }) {
  try {
    const exeLower = getExeBasename(executable)
    if (exeLower && HELPER_EXE_REGEX.test(exeLower)) {
      return { engine: null, isVnEngine: false }
    }

    const scan = folder ? await scanFolder(folder) : null
    if (!scan && !exeLower) {
      return { engine: null, isVnEngine: false }
    }

    let bestEngine = null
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

export async function detectFolderEngine(folder, executableRelPath) {
  if (executableRelPath && isHelperExe(executableRelPath)) {
    return { engine: null, isVnEngine: false }
  }

  const topResult = await detectVnEngine({
    folder,
    executable: executableRelPath
  })
  if (topResult.engine) {
    return topResult
  }

  const relParts = executableRelPath
    ? String(executableRelPath).split(/[\\/]/).filter(Boolean)
    : []
  if (relParts.length === 2) {
    return detectVnEngine({
      folder: path.join(folder, relParts[0]),
      executable: relParts[1]
    })
  }

  if (relParts.length === 0) {
    try {
      const entries = (await readdir(folder, { withFileTypes: true })).filter(
        (entry) => !entry.name.startsWith('.')
      )
      if (entries.length === 1 && entries[0].isDirectory()) {
        return detectVnEngine({ folder: path.join(folder, entries[0].name) })
      }
    } catch {
      // ignore unreadable folder
    }
  }

  return topResult
}
