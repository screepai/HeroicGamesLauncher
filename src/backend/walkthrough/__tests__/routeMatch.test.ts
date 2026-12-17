import type {
  VndbCharacter,
  VndbCharacterRole,
  VndbCharactersResult
} from 'common/types/vndb'
import type { Route } from 'common/types/walkthrough'

jest.mock('backend/logger', () => ({
  logWarning: jest.fn(),
  logInfo: jest.fn(),
  logError: jest.fn(),
  LogPrefix: { Backend: 'Backend' }
}))

const mockGetVndbGameMatch = jest.fn<unknown, unknown[]>()
jest.mock('backend/vndb', () => ({
  getVndbGameMatch: (...args: unknown[]) => mockGetVndbGameMatch(...args)
}))

const mockGetVndbCharacters = jest.fn<
  Promise<VndbCharactersResult>,
  unknown[]
>()
jest.mock('backend/vndb/characters', () => ({
  getVndbCharacters: (...args: unknown[]) => mockGetVndbCharacters(...args)
}))

const mockGetGameInfo = jest.fn<unknown, unknown[]>()
jest.mock('backend/storeManagers', () => ({
  libraryManagerMap: {
    sideload: { getGameInfo: (...args: unknown[]) => mockGetGameInfo(...args) },
    steam: { getGameInfo: (...args: unknown[]) => mockGetGameInfo(...args) }
  }
}))

import {
  findRouteForGame,
  resetWalkthroughCaches,
  selectWalkthrough,
  translateWalkthrough
} from '../index'
import { matchWalkthroughRoute, normalizeRouteLabel } from '../routeMatch'
import { TRANSLATE_URL } from '../translate'

function makeRoute(name: string): Route {
  return {
    name,
    image: '',
    steps: [
      {
        kind: 'choice',
        text: 'Pick option',
        hint: '',
        image: '',
        spoiler: false
      }
    ]
  }
}

function makeCharacter(
  id: string,
  name: string,
  original: string | null,
  role: VndbCharacterRole = 'main'
): VndbCharacter {
  return {
    id,
    name,
    original,
    role,
    spoiler: 0,
    description: null,
    hasDescriptionSpoilers: false,
    imageNsfw: false
  }
}

// Real route names from seiya-saiga Happy Weekend (VNDB v55002) walkthrough
const HAPPY_WEEKEND_ROUTES: Route[] = [
  makeRoute('椎名雪'),
  makeRoute('水瓶陽向'),
  makeRoute('花咲小春'),
  makeRoute('和泉秋奈')
]

const HAPPY_WEEKEND_CHARACTERS: VndbCharacter[] = [
  makeCharacter('c1', 'Yuki Shiina', '椎名 雪', 'main'),
  makeCharacter('c2', 'Hinata Mizugame', '水瓶 陽向', 'main'),
  makeCharacter('c3', 'Koharu Hanasaki', '花咲 小春', 'main'),
  makeCharacter('c4', 'Akina Izumi', '和泉 秋奈', 'main')
]

const HAPPY_WEEKEND_URL = 'https://seiya-saiga.com/game/hook/happyweekend.html'

const HAPPY_WEEKEND_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>ハッピーウィークエンド</title></head>
<body>
<table>
  <tr>
    <td bgcolor="#ccffff">椎名雪</td>
    <td bgcolor="#ccffff">水瓶陽向</td>
    <td bgcolor="#ccffff">花咲小春</td>
    <td bgcolor="#ccffff">和泉秋奈</td>
  </tr>
  <tr>
    <td><input type="checkbox">雪を選ぶ</td>
    <td><input type="checkbox">陽向を選ぶ</td>
    <td><input type="checkbox">小春を選ぶ</td>
    <td><input type="checkbox">秋奈を選ぶ</td>
  </tr>
</table>
</body>
</html>`

function inputToUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input
  if (input instanceof URL) return input.toString()
  return input.url
}

describe('backend/walkthrough/routeMatch', () => {
  describe('normalizeRouteLabel', () => {
    it('applies NFKC, lowercases, strips spaces/punctuation and route words without mangling names', () => {
      expect(normalizeRouteLabel('Kazusa Route')).toBe('kazusa')
      expect(normalizeRouteLabel("Kazusa's True Ending")).toBe('kazusatrue')
      expect(normalizeRouteLabel('水瓶　陽向ルート')).toBe('水瓶陽向')
      expect(normalizeRouteLabel('花咲小春√')).toBe('花咲小春')
      expect(normalizeRouteLabel('Wendy Route')).toBe('wendy')
      expect(normalizeRouteLabel('Ending')).toBe('')
    })
  })

  describe('matchWalkthroughRoute', () => {
    it('matches Happy Weekend real route names via VNDB characters', () => {
      expect(
        matchWalkthroughRoute(
          HAPPY_WEEKEND_ROUTES,
          'Hinata Mizugame',
          HAPPY_WEEKEND_CHARACTERS
        )
      ).toBe(1)

      expect(
        matchWalkthroughRoute(
          HAPPY_WEEKEND_ROUTES,
          'Koharu Route',
          HAPPY_WEEKEND_CHARACTERS
        )
      ).toBe(2)

      expect(
        matchWalkthroughRoute(
          HAPPY_WEEKEND_ROUTES,
          'Yuki',
          HAPPY_WEEKEND_CHARACTERS
        )
      ).toBe(0)

      expect(
        matchWalkthroughRoute(
          HAPPY_WEEKEND_ROUTES,
          'Izumi Ending',
          HAPPY_WEEKEND_CHARACTERS
        )
      ).toBe(3)
    })

    it('returns null for non-character labels like Chapter 3', () => {
      expect(
        matchWalkthroughRoute(
          HAPPY_WEEKEND_ROUTES,
          'Chapter 3',
          HAPPY_WEEKEND_CHARACTERS
        )
      ).toBeNull()
    })

    it('matches Japanese given-name-only routes via character original given part', () => {
      const givenOnlyRoutes = [
        makeRoute('雪ルート'),
        makeRoute('陽向ルート'),
        makeRoute('小春ルート'),
        makeRoute('秋奈ルート')
      ]

      expect(
        matchWalkthroughRoute(
          givenOnlyRoutes,
          'Hinata Mizugame',
          HAPPY_WEEKEND_CHARACTERS
        )
      ).toBe(1)
      expect(
        matchWalkthroughRoute(
          givenOnlyRoutes,
          'Koharu Route',
          HAPPY_WEEKEND_CHARACTERS
        )
      ).toBe(2)
    })

    it('matches direct Japanese route names without needing characters', () => {
      expect(matchWalkthroughRoute(HAPPY_WEEKEND_ROUTES, '水瓶陽向√', [])).toBe(
        1
      )
      expect(
        matchWalkthroughRoute(HAPPY_WEEKEND_ROUTES, '花咲小春ルート', [])
      ).toBe(2)
    })

    it('matches direct English route names such as Nook guides', () => {
      const nookRoutes = [
        makeRoute('Common Route'),
        makeRoute('Kazusa Route'),
        makeRoute('Setsuna Route')
      ]

      expect(matchWalkthroughRoute(nookRoutes, 'Kazusa True', [])).toBe(1)
      expect(matchWalkthroughRoute(nookRoutes, 'Setsuna Ending', [])).toBe(2)
      expect(matchWalkthroughRoute(nookRoutes, 'Common', [])).toBe(0)
    })

    it('returns null on direct-name ties and never guesses', () => {
      const tiedRoutes = [makeRoute('Kazusa Good'), makeRoute('Kazusa Bad')]
      expect(matchWalkthroughRoute(tiedRoutes, 'Kazusa', [])).toBeNull()
    })

    it('returns null on character-matching ties', () => {
      const sisterRoutes = [...HAPPY_WEEKEND_ROUTES, makeRoute('水瓶そら')]
      const sisterCharacters = [
        ...HAPPY_WEEKEND_CHARACTERS,
        makeCharacter('c5', 'Sora Mizugame', '水瓶 そら', 'main')
      ]

      // Shared family name between two main characters -> tie -> null
      expect(
        matchWalkthroughRoute(sisterRoutes, 'Mizugame', sisterCharacters)
      ).toBeNull()

      // Full name disambiguates between sisters
      expect(
        matchWalkthroughRoute(sisterRoutes, 'Hinata Mizugame', sisterCharacters)
      ).toBe(1)

      // One character matching two routes equally -> tie -> null
      const splitRoutes = [
        makeRoute('水瓶陽向 (Good)'),
        makeRoute('水瓶陽向 (Bad)')
      ]
      expect(
        matchWalkthroughRoute(
          splitRoutes,
          'Hinata Mizugame',
          HAPPY_WEEKEND_CHARACTERS
        )
      ).toBeNull()
    })

    it('prefers main/primary roles over side/appears roles', () => {
      const routes = [makeRoute('水瓶陽向'), makeRoute('水瓶そら')]
      const characters = [
        makeCharacter('c2', 'Hinata Mizugame', '水瓶 陽向', 'primary'),
        makeCharacter('c5', 'Sora Mizugame', '水瓶 そら', 'side')
      ]

      expect(matchWalkthroughRoute(routes, 'Mizugame', characters)).toBe(0)
    })

    it('does not falsely match numeric route names against Chapter numbers', () => {
      const routes = [makeRoute('1'), makeRoute('2'), makeRoute('3')]
      expect(matchWalkthroughRoute(routes, 'Chapter 3', [])).toBeNull()
    })

    it('returns null for empty inputs', () => {
      expect(
        matchWalkthroughRoute([], 'Hinata', HAPPY_WEEKEND_CHARACTERS)
      ).toBeNull()
      expect(
        matchWalkthroughRoute(
          HAPPY_WEEKEND_ROUTES,
          '   ',
          HAPPY_WEEKEND_CHARACTERS
        )
      ).toBeNull()
    })
  })

  describe('findRouteForGame', () => {
    beforeEach(() => {
      resetWalkthroughCaches()
      mockGetVndbGameMatch.mockReset()
      mockGetVndbCharacters.mockReset()
      mockGetGameInfo.mockReset()
    })

    afterEach(() => {
      jest.restoreAllMocks()
    })

    it('reuses cached walkthrough with no network refetch and resolves Happy Weekend routes', async () => {
      const fetchSpy = jest
        .spyOn(global, 'fetch')
        .mockImplementation((input) => {
          const url = inputToUrl(input)
          if (url === HAPPY_WEEKEND_URL) {
            return Promise.resolve(
              new Response(HAPPY_WEEKEND_HTML, { status: 200 })
            )
          }
          return Promise.resolve(new Response('Not Found', { status: 404 }))
        })

      mockGetVndbGameMatch.mockReturnValue({
        appName: 'hw-app',
        runner: 'sideload',
        title: 'Happy Weekend',
        vndbId: 'v55002',
        vndbTitle: 'Happy Weekend',
        originalTitle: 'ハッピーウィークエンド'
      })
      mockGetVndbCharacters.mockResolvedValue({
        vnId: 'v55002',
        characters: HAPPY_WEEKEND_CHARACTERS
      })

      const picked = await selectWalkthrough(
        'hw-app',
        'sideload',
        HAPPY_WEEKEND_URL
      )
      expect(picked.ok).toBe(true)
      expect(fetchSpy).toHaveBeenCalledTimes(1)

      // Cached path: zero additional network fetches
      expect(
        await findRouteForGame('hw-app', 'sideload', 'Hinata Mizugame')
      ).toBe(1)
      expect(await findRouteForGame('hw-app', 'sideload', 'Koharu Route')).toBe(
        2
      )
      expect(
        await findRouteForGame('hw-app', 'sideload', 'Chapter 3')
      ).toBeNull()

      expect(fetchSpy).toHaveBeenCalledTimes(1)
      expect(mockGetVndbCharacters).toHaveBeenCalledWith('v55002')
    })

    it('still matches cached Japanese routes after machine translation', async () => {
      jest.spyOn(global, 'fetch').mockImplementation((input, init) => {
        const url = inputToUrl(input)
        if (url === HAPPY_WEEKEND_URL) {
          return Promise.resolve(
            new Response(HAPPY_WEEKEND_HTML, { status: 200 })
          )
        }
        if (url === TRANSLATE_URL) {
          const body = typeof init?.body === 'string' ? init.body : ''
          const count = body.split('&').length
          // Simulate literal/garbled machine translation that doesn't match romanized names
          return Promise.resolve(
            new Response(
              JSON.stringify(Array.from({ length: count }, (_, i) => `T${i}`)),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
          )
        }
        return Promise.resolve(new Response('Not Found', { status: 404 }))
      })

      mockGetVndbGameMatch.mockReturnValue({
        appName: 'hw-app',
        runner: 'sideload',
        title: 'Happy Weekend',
        vndbId: 'v55002',
        vndbTitle: 'Happy Weekend'
      })
      mockGetVndbCharacters.mockResolvedValue({
        vnId: 'v55002',
        characters: HAPPY_WEEKEND_CHARACTERS
      })

      await selectWalkthrough('hw-app', 'sideload', HAPPY_WEEKEND_URL)
      const translated = await translateWalkthrough(HAPPY_WEEKEND_URL)
      expect(translated.ok).toBe(true)

      expect(
        await findRouteForGame('hw-app', 'sideload', 'Hinata Mizugame')
      ).toBe(1)
    })

    it('never throws when VNDB lookups fail', async () => {
      jest.spyOn(global, 'fetch').mockImplementation((input) => {
        const url = inputToUrl(input)
        if (url === HAPPY_WEEKEND_URL) {
          return Promise.resolve(
            new Response(HAPPY_WEEKEND_HTML, { status: 200 })
          )
        }
        return Promise.resolve(new Response('Not Found', { status: 404 }))
      })

      await selectWalkthrough('hw-app', 'sideload', HAPPY_WEEKEND_URL)
      mockGetVndbGameMatch.mockImplementation(() => {
        throw new Error('store unavailable')
      })

      await expect(
        findRouteForGame('hw-app', 'sideload', 'Hinata Mizugame')
      ).resolves.toBeNull()
    })
  })
})
