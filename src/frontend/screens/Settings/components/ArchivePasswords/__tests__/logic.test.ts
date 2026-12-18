import { addPassword, movePassword, removePassword } from '../logic'

describe('archive password list', () => {
  it('adds trimmed passwords once', () => {
    expect(addPassword(['a'], ' b ')).toEqual(['a', 'b'])
    expect(addPassword(['a'], 'a')).toEqual(['a'])
    expect(addPassword(['a'], '   ')).toEqual(['a'])
  })

  it('removes by position', () => {
    expect(removePassword(['a', 'b', 'c'], 1)).toEqual(['a', 'c'])
  })

  it('moves entries and ignores the edges', () => {
    expect(movePassword(['a', 'b', 'c'], 1, -1)).toEqual(['b', 'a', 'c'])
    expect(movePassword(['a', 'b', 'c'], 1, 1)).toEqual(['a', 'c', 'b'])
    expect(movePassword(['a', 'b'], 0, -1)).toEqual(['a', 'b'])
    expect(movePassword(['a', 'b'], 1, 1)).toEqual(['a', 'b'])
  })
})
