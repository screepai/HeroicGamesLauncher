// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import type { Entry, Route, Step } from 'common/types/walkthrough'
import { resolveUrl } from './http'

export const SEIYA_INDEX_URL = 'https://seiya-saiga.com/game/kouryaku.html'
export const SEIYA_INDEX_BASE = 'https://seiya-saiga.com/game/'

export type Token =
  | { type: 'tag'; value: string }
  | { type: 'text'; value: string }

export function tokens(html: string): Token[] {
  const out: Token[] = []
  let pos = 0
  while (pos < html.length) {
    const nextTag = html.indexOf('<', pos)
    if (nextTag === -1) {
      out.push({ type: 'text', value: html.slice(pos) })
      break
    }
    if (nextTag === pos) {
      const close = html.indexOf('>', pos)
      const end = close === -1 ? html.length : close + 1
      out.push({ type: 'tag', value: html.slice(pos, end) })
      pos = end
    } else {
      out.push({ type: 'text', value: html.slice(pos, nextTag) })
      pos = nextTag
    }
  }
  return out
}

export function tagName(tag: string): string {
  const match = /^<([a-zA-Z0-9/]+)/.exec(tag)
  return match ? match[1].toLowerCase() : ''
}

export function attrRaw(tag: string, name: string): string | null {
  const pattern = new RegExp(`(?:^|\\s)${name}=`, 'i')
  const match = pattern.exec(tag)
  if (!match) {
    return null
  }
  let value = tag.slice(match.index + match[0].length)
  if (value.startsWith('"') || value.startsWith("'")) {
    value = value.slice(1)
  }
  const endMatch = /["'\s>]/.exec(value)
  return endMatch ? value.slice(0, endMatch.index) : value
}

export function attr(tag: string, name: string): string | null {
  const raw = attrRaw(tag, name)
  return raw !== null ? raw.toLowerCase() : null
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' '
}

export function entities(text: string): string {
  let out = ''
  let pos = 0
  while (pos < text.length) {
    const amp = text.indexOf('&', pos)
    if (amp === -1) {
      out += text.slice(pos)
      break
    }
    out += text.slice(pos, amp)
    const slice = text.slice(amp, amp + 11)
    const semi = slice.indexOf(';')
    if (semi <= 1) {
      out += '&'
      pos = amp + 1
      continue
    }
    const name = slice.slice(1, semi)
    let decoded: string | null = NAMED_ENTITIES[name] ?? null
    if (decoded === null && name.startsWith('#')) {
      const numStr = name.slice(1)
      let codePoint = Number.NaN
      if (numStr.startsWith('x') || numStr.startsWith('X')) {
        if (/^[0-9a-fA-F]+$/.test(numStr.slice(1))) {
          codePoint = Number.parseInt(numStr.slice(1), 16)
        }
      } else if (/^[0-9]+$/.test(numStr)) {
        codePoint = Number.parseInt(numStr, 10)
      }
      if (
        Number.isInteger(codePoint) &&
        codePoint >= 0 &&
        codePoint <= 0x10ffff &&
        !(codePoint >= 0xd800 && codePoint <= 0xdfff)
      ) {
        decoded = String.fromCodePoint(codePoint)
      }
    }
    if (decoded !== null) {
      out += decoded
      pos = amp + semi + 1
    } else {
      out += '&'
      pos = amp + 1
    }
  }
  return out
}

export function clean(text: string): string {
  return entities(text)
    .split(/\s+/u)
    .filter((word) => word.length > 0)
    .join(' ')
}

function isRed(color: string): boolean {
  const hex = color.startsWith('#') ? color.slice(1) : color
  if (hex.length !== 6) {
    return color === 'red'
  }
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return false
  }
  return r >= 0xc0 && g <= 0x40 && b <= 0x40
}

function isBlue(color: string): boolean {
  return (
    color === '#0000ff' ||
    color === '#0000cc' ||
    color === '#0033ff' ||
    color === 'blue'
  )
}

class Line {
  plain = ''
  colored: string[] = []
  firstColor: string | null | undefined = undefined
  checkbox = false
  continues = false

  add(text: string, color: string | null): void {
    if (clean(text).length === 0) {
      if (color === null) {
        this.plain += text
      }
      return
    }
    if (this.firstColor === undefined) {
      this.firstColor = color
    }
    if (color !== null && clean(this.plain).length > 0) {
      this.colored.push(text)
    } else {
      this.plain += text
    }
  }

  main(): string {
    return clean(this.plain)
  }

  hint(): string {
    return clean(this.colored.join(' '))
  }

  text(): string {
    return [this.main(), this.hint()]
      .filter((part) => part.length > 0)
      .join(' ')
  }
}

function trimMarks(text: string): string {
  return text.replace(/^[\s：:│|⇒━]+|[\s：:│|⇒━]+$/gu, '')
}

function makeStep(kind: Step['kind'], text: string, hint = ''): Step {
  return { kind, text, hint, image: '', spoiler: false }
}

function finishLine(line: Line, steps: Step[]): void {
  const text = line.text()
  if (text.length === 0) {
    return
  }
  if (line.continues && !line.checkbox) {
    const last = steps[steps.length - 1]
    if (last && last.kind === 'choice') {
      const trimmed = trimMarks(text)
      if (trimmed.length > 0) {
        last.hint = last.hint.length > 0 ? `${last.hint} ${trimmed}` : trimmed
      }
      return
    }
  }

  const color = line.firstColor ?? ''
  let step: Step
  if (line.checkbox) {
    const main = trimMarks(line.main())
    const hint = trimMarks(line.hint())
    if (main.length === 0) {
      step = makeStep('choice', hint)
    } else {
      step = makeStep('choice', main, hint)
    }
  } else if (isBlue(color)) {
    step = makeStep('ending', trimMarks(text))
  } else if (isRed(color) || text.startsWith('◆')) {
    step = makeStep('save', trimMarks(text))
  } else if (color.length > 0 && text.startsWith('★')) {
    step = makeStep('choice', trimMarks(text))
  } else if (color.length === 0 && text.startsWith('■')) {
    step = makeStep('heading', trimMarks(text))
  } else {
    step = makeStep('note', trimMarks(text))
  }

  if (step.text.length > 0) {
    steps.push(step)
  }
}

const LINE_BREAK_TAGS = new Set([
  'br',
  'hr',
  'p',
  '/p',
  'div',
  '/div',
  'tr',
  '/tr',
  'td',
  '/td',
  'th',
  '/th',
  'table',
  '/table'
])

function stepsOf(cellTokens: Token[]): Step[] {
  const steps: Step[] = []
  const colors: Array<string | null> = []
  let inLabel = false
  let line = new Line()

  for (const token of cellTokens) {
    if (token.type === 'text') {
      let activeColor: string | null = null
      for (let i = colors.length - 1; i >= 0; i -= 1) {
        if (colors[i] !== null) {
          activeColor = colors[i]
          break
        }
      }
      line.add(token.value, activeColor)
      continue
    }

    const name = tagName(token.value)
    if (LINE_BREAK_TAGS.has(name)) {
      finishLine(line, steps)
      line = new Line()
      line.continues = inLabel
    } else if (name === 'font' || name === 'span') {
      colors.push(attr(token.value, 'color'))
    } else if (name === '/font' || name === '/span') {
      colors.pop()
    } else if (name === 'input' && attr(token.value, 'type') === 'checkbox') {
      line.checkbox = true
    } else if (name === 'label') {
      inLabel = true
    } else if (name === '/label') {
      inLabel = false
    }
  }

  finishLine(line, steps)
  return steps
}

interface TableCell {
  header: boolean
  depth: number
  tokens: Token[]
}

interface TableRow {
  depth: number
  cells: TableCell[]
}

function closeCells(open: TableCell[], rows: TableRow[], depth: number): void {
  while (open.length > 0 && open[open.length - 1].depth >= depth) {
    const cell = open.pop()!
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      if (rows[i].depth === cell.depth) {
        rows[i].cells.push(cell)
        break
      }
    }
  }
}

function extractRows(html: string): TableRow[] {
  const rows: TableRow[] = []
  const open: TableCell[] = []
  let depth = 0

  for (const token of tokens(html)) {
    if (token.type === 'tag') {
      const name = tagName(token.value)
      if (name === 'table') {
        depth += 1
      } else if (name === '/table') {
        closeCells(open, rows, depth)
        depth = Math.max(0, depth - 1)
      } else if (name === 'tr') {
        closeCells(open, rows, depth)
        rows.push({ depth, cells: [] })
      } else if (name === 'td' || name === 'th') {
        closeCells(open, rows, depth)
        const header = attr(token.value, 'bgcolor') === '#ccffff'
        open.push({ header, depth, tokens: [] })
        continue
      } else if (name === '/td' || name === '/th') {
        closeCells(open, rows, depth)
        continue
      }
    }
    for (const cell of open) {
      cell.tokens.push(token)
    }
  }
  closeCells(open, rows, 0)
  return rows
}

export function parseSeiyaPage(html: string): Route[] {
  const routes: Route[] = []
  const pending: Array<{ depth: number; heads: string[] }> = []

  for (const row of extractRows(html)) {
    const { depth, cells } = row
    if (cells.length === 0) {
      continue
    }
    if (cells.every((cell) => cell.header)) {
      const heads = cells.map((cell) => {
        const raw = cell.tokens
          .map((token) => (token.type === 'text' ? token.value : ' '))
          .join('')
        return clean(raw)
      })
      for (let i = pending.length - 1; i >= 0; i -= 1) {
        if (pending[i].depth === depth) {
          pending.splice(i, 1)
        }
      }
      pending.push({ depth, heads })
      continue
    }

    const pendingIndex = pending.findIndex((entry) => entry.depth === depth)
    if (pendingIndex === -1) {
      continue
    }
    const { heads } = pending.splice(pendingIndex, 1)[0]
    const count = Math.min(heads.length, cells.length)
    for (let i = 0; i < count; i += 1) {
      const steps = stepsOf(cells[i].tokens)
      if (
        steps.some((step) => step.kind === 'choice' || step.kind === 'ending')
      ) {
        const name = heads[i].length > 0 ? heads[i] : String(routes.length + 1)
        routes.push({ name, steps, image: '' })
      }
    }
  }

  return routes
}

export const parse = parseSeiyaPage

export function parseSeiyaIndex(html: string): Entry[] {
  const out: Entry[] = []
  const seen = new Set<string>()
  let link: string | null = null
  let title = ''

  for (const token of tokens(html)) {
    if (token.type === 'tag') {
      const name = tagName(token.value)
      if (name === 'a') {
        link = attrRaw(token.value, 'href')
        title = ''
      } else if (name === '/a') {
        if (link !== null) {
          const href = link
          link = null
          const cleaned = clean(title)
          const isPage =
            href.endsWith('.html') &&
            href.includes('/') &&
            !href.includes('kouryaku')
          if (isPage && cleaned.length > 0) {
            const url = resolveUrl(SEIYA_INDEX_BASE, href)
            if (!seen.has(url)) {
              seen.add(url)
              out.push({ source: 'seiya-saiga', title: cleaned, url })
            }
          }
        }
      }
    } else if (link !== null) {
      title += token.value
    }
  }

  return out
}

export const parseIndex = parseSeiyaIndex

export const NOISE = [
  'pc版',
  'steam版対応',
  'steam版',
  'forwindowspc',
  'windows版',
  'dl版',
  'パッケージ版',
  '通常版',
  '完全版'
] as const

const ALPHANUMERIC_RE = /[\p{L}\p{N}]/u

export function fold(text: string): string {
  let out = ''
  let depth = 0

  for (const rawChar of text) {
    const code = rawChar.codePointAt(0)!
    const ch =
      code >= 0xff01 && code <= 0xff5e
        ? String.fromCodePoint(code - 0xfee0)
        : rawChar

    if (ch === '(' || ch === '（' || ch === '【' || ch === '［' || ch === '[') {
      depth += 1
    } else if (
      ch === ')' ||
      ch === '）' ||
      ch === '】' ||
      ch === '］' ||
      ch === ']'
    ) {
      depth = Math.max(0, depth - 1)
    } else if (depth > 0) {
      // Skip parenthetical / bracketed annotations.
    } else if (ALPHANUMERIC_RE.test(ch)) {
      out += ch.toLowerCase()
    }
  }

  for (const noise of NOISE) {
    if (out.endsWith(noise)) {
      out = out.slice(0, -noise.length)
    }
  }

  return out
}

function head(text: string): string {
  let cut = text.length
  const waveMatch = /[〜～―~]/.exec(text)
  if (waveMatch) {
    cut = waveMatch.index
  } else {
    const dashIndex = text.indexOf(' -')
    if (dashIndex !== -1) {
      cut = dashIndex
    }
  }
  return fold(text.slice(0, cut))
}

function charCount(text: string): number {
  return [...text].length
}

export function scoreTitle(names: string[], title: string): number {
  const full = fold(title)
  const short = head(title)
  if (full.length === 0) {
    return 0
  }

  let best = 0
  for (const name of names) {
    const mine = fold(name)
    const mineShort = head(name)
    if (charCount(mine) < 2) {
      continue
    }
    let points = 0
    if (mine === full) {
      points = 100
    } else if (mineShort === short && charCount(mineShort) >= 2) {
      points = 90
    } else if (full.startsWith(mine) && charCount(mine) >= 4) {
      points = 70
    } else if (mine.startsWith(full) && charCount(full) >= 4) {
      points = 60
    }
    if (points > best) {
      best = points
    }
  }
  return best
}

export function bestMatch(entries: Entry[], names: string[]): Entry | null {
  let best: Entry | null = null
  let bestScore = 59

  for (const entry of entries) {
    const points = scoreTitle(names, entry.title)
    if (points < 60) {
      continue
    }
    if (
      best === null ||
      points > bestScore ||
      (points === bestScore && entry.title.length < best.title.length)
    ) {
      best = entry
      bestScore = points
    }
  }

  return best ? { ...best } : null
}

export function searchEntries(entries: Entry[], query: string): Entry[] {
  const wanted = fold(query)
  if (wanted.length === 0) {
    return []
  }

  const hits = entries
    .map((entry) => ({ entry, folded: fold(entry.title) }))
    .filter((item) => item.folded.includes(wanted))

  hits.sort((a, b) => {
    const aStarts = a.folded.startsWith(wanted) ? 0 : 1
    const bStarts = b.folded.startsWith(wanted) ? 0 : 1
    if (aStarts !== bStarts) {
      return aStarts - bStarts
    }
    return a.entry.title.length - b.entry.title.length
  })

  const seen = new Set<string>()
  const out: Entry[] = []
  for (const { entry } of hits) {
    if (seen.has(entry.url)) {
      continue
    }
    seen.add(entry.url)
    out.push({ ...entry })
    if (out.length >= 30) {
      break
    }
  }
  return out
}
