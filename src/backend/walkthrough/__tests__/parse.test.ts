// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodeHtml, detectCharset, redirectOf, resolveUrl } from '../http'
import {
  bestMatch,
  fold,
  parseSeiyaIndex,
  parseSeiyaPage,
  searchEntries
} from '../parse'

const FIXTURES_DIR = join(__dirname, 'fixtures')

describe('backend/walkthrough/parse', () => {
  const kouryakuBytes = new Uint8Array(
    readFileSync(join(FIXTURES_DIR, 'kouryaku-excerpt.html'))
  )
  const happyWeekendBytes = new Uint8Array(
    readFileSync(join(FIXTURES_DIR, 'happyweekend-excerpt.html'))
  )

  describe('charset detection and decoding', () => {
    it('detects Shift_JIS from the kouryaku index and EUC-JP from a game page', () => {
      expect(detectCharset(kouryakuBytes)).toBe('shift_jis')
      expect(detectCharset(happyWeekendBytes)).toBe('euc-jp')

      const indexHtml = decodeHtml(kouryakuBytes, 'euc-jp')
      expect(indexHtml).toContain('ハッピーウィークエンド')

      const pageHtml = decodeHtml(happyWeekendBytes, 'shift_jis')
      expect(pageHtml).toContain('椎名雪')
      expect(pageHtml).toContain('雪END')
    })

    it('falls back to the provided charset when meta charset is absent', () => {
      // Strip the <HEAD>...</HEAD> block so no meta charset exists in the buffer
      const kouryakuBodyStart = Buffer.from(kouryakuBytes).indexOf('<body>')
      const kouryakuNoMeta = kouryakuBytes.subarray(kouryakuBodyStart)
      expect(detectCharset(kouryakuNoMeta)).toBeNull()
      expect(decodeHtml(kouryakuNoMeta, 'shift_jis')).toContain(
        'ハッピーウィークエンド'
      )

      const pageBodyStart = Buffer.from(happyWeekendBytes).indexOf('<body>')
      const pageNoMeta = happyWeekendBytes.subarray(pageBodyStart)
      expect(detectCharset(pageNoMeta)).toBeNull()
      expect(decodeHtml(pageNoMeta, 'euc-jp')).toContain('水瓶陽向')
    })

    it('parses meta-refresh redirects and resolves relative URLs', () => {
      const html =
        '<meta http-equiv="refresh" content="0;URL=hook/happyweekend.html">'
      expect(redirectOf(html)).toBe('hook/happyweekend.html')
      expect(
        resolveUrl(
          'https://seiya-saiga.com/game/kouryaku.html',
          'hook/happyweekend.html'
        )
      ).toBe('https://seiya-saiga.com/game/hook/happyweekend.html')
      expect(
        resolveUrl(
          'https://seiya-saiga.com/game/',
          'http://seiya-saiga.com/game/hook/happyweekend.html'
        )
      ).toBe('https://seiya-saiga.com/game/hook/happyweekend.html')
    })
  })

  describe('parseSeiyaIndex', () => {
    it('extracts game entries including hook/happyweekend.html as ハッピーウィークエンド', () => {
      const html = decodeHtml(kouryakuBytes, 'shift_jis')
      const entries = parseSeiyaIndex(html)

      expect(entries).toHaveLength(3)
      expect(entries).toContainEqual({
        source: 'seiya-saiga',
        title: 'ハッピーウィークエンド',
        url: 'https://seiya-saiga.com/game/hook/happyweekend.html'
      })
      expect(entries).toContainEqual({
        source: 'seiya-saiga',
        title: '虜ノ焔～淫欲の炎に満ちた地下闘技場～',
        url: 'https://seiya-saiga.com/game/guilty/torikonohomura.html'
      })
      expect(entries).toContainEqual({
        source: 'seiya-saiga',
        title: 'ワナクリ2',
        url: 'https://seiya-saiga.com/game/dessertsoft/wannabecreators2.html'
      })
    })

    it('skips kouryaku links, root-level links, and duplicates', () => {
      const html = `
        <a href="kouryaku.html">Index</a>
        <a href="top.html">Top</a>
        <a href="hook/happyweekend.html">ハッピーウィークエンド</a>
        <a href="hook/happyweekend.html">Duplicate</a>
      `
      const entries = parseSeiyaIndex(html)
      expect(entries).toEqual([
        {
          source: 'seiya-saiga',
          title: 'ハッピーウィークエンド',
          url: 'https://seiya-saiga.com/game/hook/happyweekend.html'
        }
      ])
    })
  })

  describe('parseSeiyaPage', () => {
    it('parses the Happy Weekend excerpt into routes with steps, hints, saves, and endings', () => {
      const html = decodeHtml(happyWeekendBytes, 'euc-jp')
      const routes = parseSeiyaPage(html)

      expect(routes).toHaveLength(2)
      expect(routes[0].name).toBe('椎名雪')
      expect(routes[1].name).toBe('水瓶陽向')

      const yukiSteps = routes[0].steps
      expect(yukiSteps).toContainEqual({
        kind: 'save',
        text: '◆セーブ01',
        hint: '',
        image: '',
        spoiler: false
      })
      expect(yukiSteps).toContainEqual({
        kind: 'choice',
        text: '■ダイニング│椎名雪1',
        hint: '',
        image: '',
        spoiler: false
      })
      expect(yukiSteps).toContainEqual({
        kind: 'choice',
        text: '■おしゃれ街',
        hint: '※無人',
        image: '',
        spoiler: false
      })
      expect(yukiSteps).toContainEqual({
        kind: 'ending',
        text: '雪END',
        hint: '',
        image: '',
        spoiler: false
      })

      const hinataSteps = routes[1].steps
      expect(hinataSteps).toContainEqual({
        kind: 'save',
        text: '◆セーブ01から',
        hint: '',
        image: '',
        spoiler: false
      })
      expect(hinataSteps).toContainEqual({
        kind: 'ending',
        text: '陽向END',
        hint: '',
        image: '',
        spoiler: false
      })
    })
  })

  describe('fold, bestMatch, and searchEntries', () => {
    it('normalizes full-width characters, brackets, punctuation, and NOISE suffixes', () => {
      expect(fold('ハッピー・ウィークエンド（PC版）')).toBe(
        'ハッピーウィークエンド'
      )
      expect(fold('Happy Weekend Steam版対応')).toBe('happyweekend')
      expect(fold('ＡＢＣ－１２３ 【通常版】')).toBe('abc123')
      expect(fold('タイトル 完全版')).toBe('タイトル')
    })

    it('matches Happy Weekend using mixed English, Japanese, and alias names', () => {
      const html = decodeHtml(kouryakuBytes, 'shift_jis')
      const entries = parseSeiyaIndex(html)

      const matched = bestMatch(entries, [
        'Happy Weekend',
        'ハッピーウィークエンド',
        'ハピウィク'
      ])
      expect(matched).toEqual({
        source: 'seiya-saiga',
        title: 'ハッピーウィークエンド',
        url: 'https://seiya-saiga.com/game/hook/happyweekend.html'
      })
    })

    it('matches by head title before subtitles and searches with prefix priority', () => {
      const html = decodeHtml(kouryakuBytes, 'shift_jis')
      const entries = parseSeiyaIndex(html)

      expect(bestMatch(entries, ['虜ノ焔'])).toEqual({
        source: 'seiya-saiga',
        title: '虜ノ焔～淫欲の炎に満ちた地下闘技場～',
        url: 'https://seiya-saiga.com/game/guilty/torikonohomura.html'
      })

      const searchResults = searchEntries(entries, 'ハッピー')
      expect(searchResults).toHaveLength(1)
      expect(searchResults[0].title).toBe('ハッピーウィークエンド')
    })
  })
})
