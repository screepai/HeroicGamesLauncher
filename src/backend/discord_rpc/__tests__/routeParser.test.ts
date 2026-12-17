import { parseRouteFromWindowTitle } from '../routeParser'

describe('parseRouteFromWindowTitle', () => {
  it('extracts route/chapter after hyphen separator', () => {
    expect(
      parseRouteFromWindowTitle('White Album 2 - Closing Chapter', [
        'White Album 2'
      ])
    ).toBe('Closing Chapter')
  })

  it('extracts Japanese bracketed route/chapter labels', () => {
    expect(
      parseRouteFromWindowTitle('サクラノ詩 【Chapter 3 真琴ルート】', [
        'Sakura no Uta',
        'サクラノ詩'
      ])
    ).toBe('Chapter 3 真琴ルート')
  })

  it('strips engine and version noise from segments', () => {
    expect(
      parseRouteFromWindowTitle(
        'Muv-Luv Alternative v1.04 - Chapter 7: Operation 21st [1920x1080]',
        ['Muv-Luv Alternative']
      )
    ).toBe('Chapter 7: Operation 21st')
  })

  it('ignores generic menu/title screens', () => {
    expect(
      parseRouteFromWindowTitle('Fate/stay night - Title Screen', [
        'Fate/stay night'
      ])
    ).toBeNull()
  })

  it('returns null for unrelated desktop windows so non-game titles never leak', () => {
    expect(
      parseRouteFromWindowTitle('Discord - #general', ['Steins;Gate'])
    ).toBeNull()
    expect(
      parseRouteFromWindowTitle('Gmail - Inbox - Mozilla Firefox', [
        'Steins;Gate'
      ])
    ).toBeNull()
  })

  it('extracts route and strips trailing standalone number when fromGameWindow is true', () => {
    const knownTitles = [
      'Happy Weekend',
      'ハッピーウィークエンド',
      'ハピウィク',
      'Hapiwiku'
    ]

    expect(
      parseRouteFromWindowTitle('【Hinata Mizugame 07】', knownTitles, {
        fromGameWindow: true
      })
    ).toBe('Hinata Mizugame')

    expect(
      parseRouteFromWindowTitle('【Hinata Mizugame 07】', knownTitles)
    ).toBeNull()
  })

  it('keeps trailing numbers after chapter-like words and CJK chapter/episode forms', () => {
    expect(parseRouteFromWindowTitle('Some VN - Chapter 2', ['Some VN'])).toBe(
      'Chapter 2'
    )

    expect(
      parseRouteFromWindowTitle('【第3章】', ['Some VN'], {
        fromGameWindow: true
      })
    ).toBe('第3章')

    expect(
      parseRouteFromWindowTitle('【第12話】', ['Some VN'], {
        fromGameWindow: true
      })
    ).toBe('第12話')

    expect(parseRouteFromWindowTitle('Some VN - Ep. 4', ['Some VN'])).toBe(
      'Ep. 4'
    )

    expect(parseRouteFromWindowTitle('Some VN - Day 7', ['Some VN'])).toBe(
      'Day 7'
    )
  })

  it('strips trailing standalone numbers in focused-window mode and preserves original if stripping leaves nothing meaningful', () => {
    expect(
      parseRouteFromWindowTitle('Some VN - Hinata Mizugame 07', ['Some VN'])
    ).toBe('Hinata Mizugame')

    expect(
      parseRouteFromWindowTitle('【A 07】', ['Some VN'], {
        fromGameWindow: true
      })
    ).toBe('A 07')
  })

  it('strips "- Steam" suffixes from window titles', () => {
    expect(
      parseRouteFromWindowTitle('White Album 2 - Closing Chapter - Steam', [
        'White Album 2'
      ])
    ).toBe('Closing Chapter')

    expect(
      parseRouteFromWindowTitle('White Album 2 - Steam', ['White Album 2'])
    ).toBeNull()
  })

  it('strips R18 / R-18 markers without mangling chapter numbers like Chapter 18', () => {
    expect(
      parseRouteFromWindowTitle('Some VN - Route A (R-18)', ['Some VN'])
    ).toBe('Route A')

    expect(
      parseRouteFromWindowTitle('Some VN - Route B [R18+]', ['Some VN'])
    ).toBe('Route B')

    expect(
      parseRouteFromWindowTitle('Some VN 【R-18版】', ['Some VN'])
    ).toBeNull()

    expect(
      parseRouteFromWindowTitle('Some VN - Chapter 18 (R-18)', ['Some VN'])
    ).toBe('Chapter 18')
  })

  it('strips bracketed version strings like [ver.1.02] and (v1.2)', () => {
    expect(
      parseRouteFromWindowTitle('Some VN - Epilogue [ver.1.02]', ['Some VN'])
    ).toBe('Epilogue')

    expect(
      parseRouteFromWindowTitle('Some VN - Prologue (v1.2)', ['Some VN'])
    ).toBe('Prologue')

    expect(
      parseRouteFromWindowTitle('Some VN [ver.1.02a] (1.2.3)', ['Some VN'])
    ).toBeNull()
  })

  it('strips edition, HD, remaster, language, steam, uncensored, full voice, patch, and translation bracket groups', () => {
    expect(
      parseRouteFromWindowTitle(
        'Some VN (HD Remastered Edition) - True Route [English Patch]',
        ['Some VN']
      )
    ).toBe('True Route')

    expect(
      parseRouteFromWindowTitle(
        'Some VN - Common Route (Uncensored) [Full Voice] (Translated)',
        ['Some VN']
      )
    ).toBe('Common Route')

    expect(
      parseRouteFromWindowTitle('Some VN 【English Translation】', ['Some VN'])
    ).toBeNull()

    expect(
      parseRouteFromWindowTitle('Some VN （Steam Edition）', ['Some VN'])
    ).toBeNull()

    expect(
      parseRouteFromWindowTitle(
        '【Hinata Mizugame 07】 [Patched]',
        ['Some VN'],
        {
          fromGameWindow: true
        }
      )
    ).toBe('Hinata Mizugame')
  })
})
