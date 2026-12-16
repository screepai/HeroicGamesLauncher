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
})
