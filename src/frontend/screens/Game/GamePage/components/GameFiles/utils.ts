import type { GameFileEntry } from 'common/types/gameFiles'
import {
  getDateTimeFormat,
  getNumberFormat,
  getRelativeTimeFormat
} from 'frontend/helpers/intlFormatters'

export const MOVE_MIME = 'application/x-heroic-gamefiles'
export const MAX_NAME_LENGTH = 255

export interface Crumb {
  label: string
  relPath: string
}

export type NameProblem = 'empty' | 'invalid' | 'dots' | 'tooLong' | 'exists'

export function joinRel(dir: string, name: string): string {
  return dir ? `${dir}/${name}` : name
}

export function parentRel(rel: string): string {
  const index = rel.lastIndexOf('/')
  return index === -1 ? '' : rel.slice(0, index)
}

export function baseName(rel: string): string {
  const index = rel.lastIndexOf('/')
  return index === -1 ? rel : rel.slice(index + 1)
}

/** True when `rel` is `ancestor` itself or lives anywhere below it. */
export function isSameOrInside(ancestor: string, rel: string): boolean {
  if (rel === ancestor) return true
  return ancestor !== '' && rel.startsWith(`${ancestor}/`)
}

export function buildCrumbs(relDir: string, rootLabel: string): Crumb[] {
  const crumbs: Crumb[] = [{ label: rootLabel, relPath: '' }]
  if (!relDir) return crumbs
  let acc = ''
  for (const part of relDir.split('/').filter(Boolean)) {
    acc = joinRel(acc, part)
    crumbs.push({ label: part, relPath: acc })
  }
  return crumbs
}

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB']

export function formatBytes(bytes: number, locale?: string): string {
  if (!Number.isFinite(bytes) || bytes < 0) return ''
  let value = bytes
  let unit = 0
  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit += 1
  }
  const digits = unit === 0 || value >= 100 ? 0 : value >= 10 ? 1 : 2
  const formatted = getNumberFormat(locale, {
    maximumFractionDigits: digits
  }).format(value)
  return `${formatted} ${UNITS[unit]}`
}

const RELATIVE_STEPS: Array<[Intl.RelativeTimeFormatUnit, number]> = [
  ['year', 365 * 24 * 3600],
  ['month', 30 * 24 * 3600],
  ['week', 7 * 24 * 3600],
  ['day', 24 * 3600],
  ['hour', 3600],
  ['minute', 60]
]

export function formatRelativeTime(
  value: string | number | Date,
  now: number = Date.now(),
  locale?: string
): string {
  const time = new Date(value).getTime()
  if (Number.isNaN(time)) return ''
  const seconds = Math.round((time - now) / 1000)
  const formatter = getRelativeTimeFormat(locale, { numeric: 'auto' })
  const abs = Math.abs(seconds)
  for (const [unit, size] of RELATIVE_STEPS) {
    if (abs >= size) {
      return formatter.format(Math.trunc(seconds / size), unit)
    }
  }
  return formatter.format(0, 'second')
}

export function formatDate(
  value: string | number | Date,
  locale?: string
): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return getDateTimeFormat(locale, {
    dateStyle: 'medium',
    timeStyle: 'short'
  }).format(date)
}

/** Returns why `name` can't be used, or null. Comparison with siblings ignores case. */
export function validateName(
  name: string,
  siblings: string[],
  current?: string
): NameProblem | null {
  const trimmed = name.trim()
  if (!trimmed) return 'empty'
  if (trimmed === '.' || trimmed === '..') return 'dots'
  if (/[\\/\0]/.test(trimmed)) return 'invalid'
  if (trimmed.length > MAX_NAME_LENGTH) return 'tooLong'
  if (current !== undefined && trimmed === current) return null
  const lower = trimmed.toLowerCase()
  if (
    siblings.some(
      (sibling) => sibling !== current && sibling.toLowerCase() === lower
    )
  ) {
    return 'exists'
  }
  return null
}

/** Length of the name without its extension, for pre-selecting in the rename input. */
export function stemLength(name: string, isDir: boolean): number {
  if (isDir) return name.length
  const dot = name.lastIndexOf('.')
  return dot > 0 ? dot : name.length
}

const CHANGED_PATHS = /path\(s\) changed since the operation:\s*([\s\S]+)$/

export interface UndoFailure {
  message: string
  paths: string[]
}

/** Splits the "…changed since the operation: a, b" backend error into a list. */
export function parseUndoError(error: string): UndoFailure {
  const match = CHANGED_PATHS.exec(error)
  if (!match) return { message: error, paths: [] }
  const paths = match[1]
    .split(', ')
    .map((path) => path.trim())
    .filter(Boolean)
  return { message: error.slice(0, match.index).trim(), paths }
}

export interface CopyCounts {
  created: number
  replaced: number
}

/** The backend only reports counts inside the op summary, e.g. "(12 new, 3 overwritten)". */
export function parseCopySummary(summary: string): CopyCounts | null {
  const created = /(\d+) new/.exec(summary)
  const replaced = /(\d+) overwritten/.exec(summary)
  if (!created && !replaced) return null
  return {
    created: created ? Number(created[1]) : 0,
    replaced: replaced ? Number(replaced[1]) : 0
  }
}

export function isGameRunningError(error: string): boolean {
  return /game is running|while the game is/i.test(error)
}

function entryRange(
  entries: GameFileEntry[],
  from: number,
  to: number
): string[] {
  const [start, end] = from <= to ? [from, to] : [to, from]
  return entries.slice(start, end + 1).map((entry) => entry.relPath)
}

export interface SelectionState {
  selected: string[]
  anchor: string | null
}

export interface SelectionMods {
  ctrl: boolean
  shift: boolean
}

/** Single, Ctrl/Cmd-toggle and Shift-range selection over a flat list. */
export function applySelection(
  entries: GameFileEntry[],
  state: SelectionState,
  targetRel: string,
  mods: SelectionMods
): SelectionState {
  const target = entries.findIndex((entry) => entry.relPath === targetRel)
  if (target === -1) return state

  if (mods.shift && state.anchor) {
    const anchor = entries.findIndex((entry) => entry.relPath === state.anchor)
    if (anchor !== -1) {
      const range = entryRange(entries, anchor, target)
      const selected = mods.ctrl
        ? [...new Set([...state.selected, ...range])]
        : range
      return { selected, anchor: state.anchor }
    }
  }

  if (mods.ctrl) {
    const selected = state.selected.includes(targetRel)
      ? state.selected.filter((rel) => rel !== targetRel)
      : [...state.selected, targetRel]
    return { selected, anchor: targetRel }
  }

  return { selected: [targetRel], anchor: targetRel }
}

/** Electron wraps thrown handler errors; keep just the message. */
export function cleanIpcError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(
    /^Error invoking remote method '[^']+':\s*(Error:\s*)?/,
    ''
  )
}
