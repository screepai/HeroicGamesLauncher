jest.mock('electron', () => ({
  app: { getVersion: () => '3.0.0' }
}))
jest.mock('backend/logger', () => ({
  logWarning: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))

import { cleanVndbDescription, normalizeVndbCharacters } from '../characters'

describe('backend/vndb/characters', () => {
  it('masks spoiler blocks by default and cleans BBCode tags', () => {
    const raw =
      'A [b]cheerful[/b] student from [url=https://vndb.org/v4]Hikarizaka[/url]. [spoiler]Secret ending twist.[/spoiler]'
    const hidden = cleanVndbDescription(raw, false)
    expect(hidden.hasSpoilers).toBe(true)
    expect(hidden.text).toBe(
      'A cheerful student from Hikarizaka. [spoiler hidden]'
    )

    const revealed = cleanVndbDescription(raw, true)
    expect(revealed.text).toBe(
      'A cheerful student from Hikarizaka. Secret ending twist.'
    )
  })

  it('sorts characters by role priority and flags NSFW portraits & spoilers', () => {
    const list = normalizeVndbCharacters('v4', [
      {
        id: 'c3',
        name: 'Side Friend',
        vns: [{ id: 'v4', role: 'side', spoiler: 0 }],
        image: { url: 'https://t.vndb.org/ch/3.jpg', sexual: 0, violence: 0 }
      },
      {
        id: 'c1',
        name: 'Tomoya Okazaki',
        original: '岡崎 朋也',
        vns: [{ id: 'v4', role: 'main', spoiler: 0 }],
        image: { url: 'https://t.vndb.org/ch/1.jpg', sexual: 0, violence: 0 }
      },
      {
        id: 'c2',
        name: 'Mystery Heroine',
        vns: [{ id: 'v4', role: 'primary', spoiler: 2 }],
        image: { url: 'https://t.vndb.org/ch/2.jpg', sexual: 1.5, violence: 0 }
      }
    ])

    expect(list.map((c) => c.id)).toEqual(['c1', 'c2', 'c3'])
    expect(list[0].role).toBe('main')
    expect(list[0].imageNsfw).toBe(false)
    expect(list[1].spoiler).toBe(2)
    expect(list[1].imageNsfw).toBe(true)
  })
})

describe('VNDB character cache', () => {
  afterEach(() => {
    jest.restoreAllMocks()
    jest.useRealTimers()
  })

  it('evicts the least recently used novel and expires entries even on repeated reads', async () => {
    jest.useFakeTimers()
    const { getVndbCharacters } = await import('../characters')
    const fetchCharacters = jest
      .spyOn(global, 'fetch')
      .mockImplementation(() =>
        Promise.resolve(new Response(JSON.stringify({ results: [] })))
      )

    for (let i = 1; i <= 32; i++) await getVndbCharacters('v' + i)
    jest.advanceTimersByTime(20 * 60 * 1000)
    await getVndbCharacters('v1')
    await getVndbCharacters('v33')
    await getVndbCharacters('v1')
    expect(fetchCharacters).toHaveBeenCalledTimes(33)
    await getVndbCharacters('v2')
    expect(fetchCharacters).toHaveBeenCalledTimes(34)

    jest.advanceTimersByTime(10 * 60 * 1000)
    await getVndbCharacters('v1')
    expect(fetchCharacters).toHaveBeenCalledTimes(35)
    await getVndbCharacters('v1', { forceRefresh: true })
    expect(fetchCharacters).toHaveBeenCalledTimes(36)
  })
})
