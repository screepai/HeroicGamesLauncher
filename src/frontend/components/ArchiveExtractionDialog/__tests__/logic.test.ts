import {
  CANCEL_CONFIRM_AFTER_MS,
  middleEllipsis,
  parseNotEnoughSpaceError,
  shouldConfirmCancel,
  summarizeSelection
} from '../logic'

const file = (path: string, size: number) => ({
  path,
  isDirectory: false,
  size,
  children: []
})

describe('summarizeSelection', () => {
  const tree = [
    {
      path: 'Game',
      isDirectory: true,
      size: 0,
      children: [
        file('Game/a.dat', 100),
        file('Game/b.dat', 250),
        {
          path: 'Game/empty',
          isDirectory: true,
          size: 0,
          children: []
        }
      ]
    },
    file('readme.txt', 5)
  ]

  it('counts everything when everything is selected', () => {
    const all = new Set([
      'Game/a.dat',
      'Game/b.dat',
      'Game/empty',
      'readme.txt'
    ])
    expect(summarizeSelection(tree, all)).toEqual({
      selectedFiles: 3,
      selectedBytes: 355,
      totalFiles: 3,
      totalBytes: 355
    })
  })

  it('only counts selected files and never counts empty folders', () => {
    expect(
      summarizeSelection(tree, new Set(['Game/b.dat', 'Game/empty']))
    ).toEqual({
      selectedFiles: 1,
      selectedBytes: 250,
      totalFiles: 3,
      totalBytes: 355
    })
  })

  it('handles an empty selection', () => {
    expect(summarizeSelection(tree, new Set())).toMatchObject({
      selectedFiles: 0,
      selectedBytes: 0
    })
  })
})

describe('middleEllipsis', () => {
  it('leaves short values alone', () => {
    expect(middleEllipsis('Game/data.rpa', 72)).toBe('Game/data.rpa')
  })

  it('keeps the start and the file name end', () => {
    const value = `Lantern Road/${'x'.repeat(100)}/script_final.rpy`
    const result = middleEllipsis(value, 40)
    expect([...result]).toHaveLength(40)
    expect(result.startsWith('Lantern Road')).toBe(true)
    expect(result.endsWith('script_final.rpy')).toBe(true)
    expect(result).toContain('…')
  })

  it('never splits Japanese text or surrogate pairs', () => {
    const value = `ふたりの夜/${'シナリオ'.repeat(30)}/第一章😀.dat`
    const result = middleEllipsis(value, 30)
    expect([...result]).toHaveLength(30)
    expect(result).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
    expect(result.endsWith('.dat')).toBe(true)
  })
})

describe('shouldConfirmCancel', () => {
  it('asks only after the threshold', () => {
    expect(shouldConfirmCancel(null, 1_000_000)).toBe(false)
    expect(shouldConfirmCancel(1000, 1000 + CANCEL_CONFIRM_AFTER_MS)).toBe(
      false
    )
    expect(shouldConfirmCancel(1000, 1001 + CANCEL_CONFIRM_AFTER_MS)).toBe(true)
  })
})

describe('parseNotEnoughSpaceError', () => {
  it('reads the sizes from the backend message', () => {
    expect(
      parseNotEnoughSpaceError(
        new Error('Not enough space: needs 18.2 GB, 9.1 GB free')
      )
    ).toEqual({ needed: '18.2 GB', free: '9.1 GB' })
  })

  it('ignores other errors', () => {
    expect(parseNotEnoughSpaceError(new Error('boom'))).toBeNull()
    expect(parseNotEnoughSpaceError('nope')).toBeNull()
  })
})
