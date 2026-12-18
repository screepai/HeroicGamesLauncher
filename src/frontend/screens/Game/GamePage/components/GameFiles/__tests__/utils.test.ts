import type { GameFileEntry } from 'common/types/gameFiles'
import {
  applySelection,
  buildCrumbs,
  cleanIpcError,
  formatBytes,
  formatRelativeTime,
  isGameRunningError,
  isSameOrInside,
  joinRel,
  parentRel,
  parseCopySummary,
  parseUndoError,
  stemLength,
  validateName
} from '../utils'

const entry = (name: string, isDir = false): GameFileEntry => ({
  name,
  relPath: name,
  isDir,
  size: 1,
  mtimeMs: 0
})

describe('paths', () => {
  it('joins and splits relative paths', () => {
    expect(joinRel('', 'a')).toBe('a')
    expect(joinRel('a/b', 'c')).toBe('a/b/c')
    expect(parentRel('a/b/c')).toBe('a/b')
    expect(parentRel('a')).toBe('')
  })

  it('knows when a path is inside another', () => {
    expect(isSameOrInside('a', 'a')).toBe(true)
    expect(isSameOrInside('a', 'a/b')).toBe(true)
    expect(isSameOrInside('a', 'ab')).toBe(false)
    expect(isSameOrInside('', 'a')).toBe(false)
  })

  it('builds breadcrumbs from the root', () => {
    expect(buildCrumbs('', 'Game')).toEqual([{ label: 'Game', relPath: '' }])
    expect(buildCrumbs('data/patch', 'Game')).toEqual([
      { label: 'Game', relPath: '' },
      { label: 'data', relPath: 'data' },
      { label: 'patch', relPath: 'data/patch' }
    ])
  })
})

describe('formatting', () => {
  it('formats sizes', () => {
    expect(formatBytes(0, 'en')).toBe('0 B')
    expect(formatBytes(1536, 'en')).toBe('1.5 KB')
    expect(formatBytes(5 * 1024 * 1024, 'en')).toBe('5 MB')
  })

  it('formats relative time', () => {
    const now = Date.UTC(2026, 0, 10, 12)
    expect(formatRelativeTime(now - 3 * 3600 * 1000, now, 'en')).toBe(
      '3 hours ago'
    )
    expect(formatRelativeTime(now - 2 * 86400 * 1000, now, 'en')).toBe(
      '2 days ago'
    )
    expect(formatRelativeTime('not a date', now, 'en')).toBe('')
  })
})

describe('validateName', () => {
  it('rejects bad names', () => {
    expect(validateName('  ', [])).toBe('empty')
    expect(validateName('..', [])).toBe('dots')
    expect(validateName('a/b', [])).toBe('invalid')
    expect(validateName('x'.repeat(300), [])).toBe('tooLong')
  })

  it('rejects clashes ignoring case, but not the current name', () => {
    expect(validateName('Patch', ['patch', 'other'])).toBe('exists')
    expect(validateName('patch', ['patch'], 'patch')).toBeNull()
    expect(validateName('PATCH', ['patch'], 'patch')).toBeNull()
    expect(validateName('new', ['patch'], 'patch')).toBeNull()
  })

  it('selects the stem when renaming a file', () => {
    expect(stemLength('script.rpy', false)).toBe(6)
    expect(stemLength('.hidden', false)).toBe(7)
    expect(stemLength('data.d', true)).toBe(6)
  })
})

describe('backend messages', () => {
  it('lists the paths an undo refused to touch', () => {
    const parsed = parseUndoError(
      'Cannot undo "Copy x" because the following path(s) changed since the operation: a/b.rpa, c.txt'
    )
    expect(parsed.paths).toEqual(['a/b.rpa', 'c.txt'])
    expect(parsed.message).toContain('Cannot undo')
  })

  it('keeps other undo errors as they are', () => {
    expect(parseUndoError('Operation not found: x')).toEqual({
      message: 'Operation not found: x',
      paths: []
    })
  })

  it('reads counts from a copy summary', () => {
    expect(
      parseCopySummary('Copy 3 items into "data" (9 new, 3 overwritten)')
    ).toEqual({ created: 9, replaced: 3 })
    expect(parseCopySummary('Copy "a" into game root (2 new)')).toEqual({
      created: 2,
      replaced: 0
    })
    expect(parseCopySummary('Create folder "x"')).toBeNull()
  })

  it('spots the running-game error', () => {
    expect(
      isGameRunningError('Cannot modify game files while the game is running')
    ).toBe(true)
    expect(isGameRunningError('Target already exists: a')).toBe(false)
  })

  it('strips the Electron wrapper from thrown errors', () => {
    expect(
      cleanIpcError(
        new Error(
          "Error invoking remote method 'gameFiles.sources': Error: boom"
        )
      )
    ).toBe('boom')
  })
})

describe('applySelection', () => {
  const list = [entry('a'), entry('b'), entry('c'), entry('d')]
  const none = { selected: [], anchor: null }

  it('selects one row', () => {
    expect(
      applySelection(list, none, 'b', { ctrl: false, shift: false })
    ).toEqual({ selected: ['b'], anchor: 'b' })
  })

  it('toggles with ctrl', () => {
    const first = applySelection(list, none, 'a', { ctrl: true, shift: false })
    const second = applySelection(list, first, 'c', {
      ctrl: true,
      shift: false
    })
    expect(second.selected).toEqual(['a', 'c'])
    const third = applySelection(list, second, 'a', {
      ctrl: true,
      shift: false
    })
    expect(third.selected).toEqual(['c'])
  })

  it('extends a range from the anchor', () => {
    const first = applySelection(list, none, 'b', { ctrl: false, shift: false })
    const range = applySelection(list, first, 'd', {
      ctrl: false,
      shift: true
    })
    expect(range).toEqual({ selected: ['b', 'c', 'd'], anchor: 'b' })
    const back = applySelection(list, range, 'a', { ctrl: false, shift: true })
    expect(back.selected).toEqual(['a', 'b'])
  })
})
