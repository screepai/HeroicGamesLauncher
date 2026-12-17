// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import type { Route } from 'common/types/walkthrough'
import {
  BATCH_LINES,
  collectUntranslatedTexts,
  encodeTranslateForm,
  parseTranslateResponse,
  TRANSLATE_URL,
  translateRoutes
} from '../translate'

describe('backend/walkthrough/translate', () => {
  afterEach(() => {
    jest.restoreAllMocks()
  })

  it('encodes multiple query lines in RFC 3986 form format', () => {
    const body = encodeTranslateForm(['椎名雪', 'Save (01)!'])
    expect(body).toBe(`q=${encodeURIComponent('椎名雪')}&q=Save%20%2801%29%21`)
  })

  it('parses both string and nested array translation items', () => {
    expect(
      parseTranslateResponse(['Shiina Yuki', ['Save 01', 'ja']], 2)
    ).toEqual({
      ok: true,
      texts: ['Shiina Yuki', 'Save 01']
    })

    expect(parseTranslateResponse(['Only one'], 2)).toEqual({
      ok: false,
      error: "Translation reply doesn't match"
    })
  })

  it('skips ASCII-only strings and already-translated strings', () => {
    const routes: Route[] = [
      {
        name: '椎名雪',
        image: '',
        steps: [
          {
            kind: 'choice',
            text: 'Already English',
            hint: '※無人',
            image: '',
            spoiler: false
          },
          {
            kind: 'save',
            text: '◆セーブ01',
            hint: '',
            image: '',
            spoiler: false
          }
        ]
      }
    ]

    expect(
      collectUntranslatedTexts(routes, { '◆セーブ01': 'Save 01' })
    ).toEqual(['※無人', '椎名雪'])
  })

  it('batches requests by BATCH_LINES and translates routes with mocked fetch', async () => {
    const steps = Array.from({ length: BATCH_LINES + 5 }, (_, idx) => ({
      kind: 'choice' as const,
      text: `選択肢${idx}`,
      hint: '',
      image: '',
      spoiler: false
    }))
    const routes: Route[] = [{ name: '共通ルート', image: '', steps }]

    const batchSizes: number[] = []
    const fetchSpy = jest
      .spyOn(global, 'fetch')
      .mockImplementation((input, init) => {
        expect(input).toBe(TRANSLATE_URL)
        expect(init?.method).toBe('POST')
        const headers = new Headers(init?.headers)
        expect(headers.get('User-Agent')).toMatch(/^HeroicGamesLauncher\//)
        const rawBody = typeof init?.body === 'string' ? init.body : ''
        const parts = rawBody
          .split('&')
          .map((kv) => decodeURIComponent(kv.slice(2)))
        batchSizes.push(parts.length)
        return Promise.resolve(
          new Response(JSON.stringify(parts.map((p) => `EN:${p}`)), {
            status: 200,
            headers: { 'Content-Type': 'application/json' }
          })
        )
      })

    const result = await translateRoutes(routes)
    expect(result.ok).toBe(true)
    if (!result.ok) return

    // 1 route name + 85 step texts = 86 unique non-ASCII texts -> 80 + 6
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(batchSizes).toEqual([BATCH_LINES, 6])
    expect(result.routes[0].name).toBe('EN:共通ルート')
    expect(result.routes[0].steps[0].text).toBe('EN:選択肢0')
    // Original routes must not be mutated
    expect(routes[0].name).toBe('共通ルート')
  })

  it('batches requests by BATCH_CHARS when UTF-8 byte size exceeds threshold', async () => {
    // Each Japanese char is 3 UTF-8 bytes; 400 chars = 1200 bytes -> 3 items = 3600 >= 3000 bytes
    const longPrefix = 'あ'.repeat(400)
    const routes: Route[] = [
      {
        name: 'Route',
        image: '',
        steps: [0, 1, 2, 3].map((idx) => ({
          kind: 'note' as const,
          text: `${longPrefix}${idx}`,
          hint: '',
          image: '',
          spoiler: false
        }))
      }
    ]

    const batchSizes: number[] = []
    jest.spyOn(global, 'fetch').mockImplementation((_input, init) => {
      const rawBody = typeof init?.body === 'string' ? init.body : ''
      const parts = rawBody
        .split('&')
        .map((kv) => decodeURIComponent(kv.slice(2)))
      batchSizes.push(parts.length)
      return Promise.resolve(
        new Response(JSON.stringify(parts.map((_, i) => `ok-${i}`)), {
          status: 200
        })
      )
    })

    const result = await translateRoutes(routes)
    expect(result.ok).toBe(true)
    expect(batchSizes).toEqual([3, 1])
  })

  it('returns an error without throwing when translation endpoint fails', async () => {
    const routes: Route[] = [
      {
        name: '椎名雪',
        image: '',
        steps: [
          {
            kind: 'choice',
            text: '雪',
            hint: '',
            image: '',
            spoiler: false
          }
        ]
      }
    ]

    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response('Service Unavailable', { status: 503 }))

    const result = await translateRoutes(routes)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.error).toContain('503')
    }
    expect(routes[0].name).toBe('椎名雪')
  })
})
