import { processBelongsToInstallDir } from '../windowTitle'

describe('processBelongsToInstallDir', () => {
  it('matches a Windows executable path inside the install directory', () => {
    expect(
      processBelongsToInstallDir(
        'F:\\games\\vn\\Happy Weekend\\game.exe',
        'F:\\games\\vn\\Happy Weekend'
      )
    ).toBe(true)

    expect(
      processBelongsToInstallDir(
        'f:\\GAMES\\VN\\happy weekend\\bin\\game.exe',
        'F:\\games\\vn\\Happy Weekend\\'
      )
    ).toBe(true)
  })

  it('does not match a sibling folder sharing the same prefix', () => {
    expect(
      processBelongsToInstallDir(
        'F:\\games\\vn\\Happy Weekend 2\\game.exe',
        'F:\\games\\vn\\Happy Weekend'
      )
    ).toBe(false)

    expect(
      processBelongsToInstallDir(
        '/home/u/Games/Happy Weekend 2/game.exe',
        '/home/u/Games/Happy Weekend'
      )
    ).toBe(false)
  })

  it('matches Wine Z:-drive cmdlines against a Linux install directory', () => {
    expect(
      processBelongsToInstallDir(
        'Z:\\home\\u\\Games\\Happy Weekend\\game.exe',
        '/home/u/Games/Happy Weekend'
      )
    ).toBe(true)

    expect(
      processBelongsToInstallDir(
        'z:\\home\\u\\games\\happy weekend\\game.exe',
        '/home/u/Games/Happy Weekend/'
      )
    ).toBe(true)

    expect(
      processBelongsToInstallDir(
        '/usr/bin/wine64\0Z:\\home\\u\\Games\\Happy Weekend\\game.exe\0--fullscreen',
        '/home/u/Games/Happy Weekend'
      )
    ).toBe(true)
  })

  it('keeps native Linux path matching case-sensitive', () => {
    expect(
      processBelongsToInstallDir(
        '/home/u/Games/Happy Weekend/game.exe',
        '/home/u/Games/Happy Weekend'
      )
    ).toBe(true)

    expect(
      processBelongsToInstallDir(
        '/home/u/Games/happy weekend/game.exe',
        '/home/u/Games/Happy Weekend'
      )
    ).toBe(false)
  })

  it('returns false for unrelated or empty paths', () => {
    expect(
      processBelongsToInstallDir(
        'C:\\Program Files\\Discord\\Discord.exe',
        'F:\\games\\vn\\Happy Weekend'
      )
    ).toBe(false)

    expect(
      processBelongsToInstallDir(
        '/usr/bin/firefox',
        '/home/u/Games/Happy Weekend'
      )
    ).toBe(false)

    expect(processBelongsToInstallDir('', '/home/u/Games/Happy Weekend')).toBe(
      false
    )
    expect(
      processBelongsToInstallDir('/home/u/Games/Happy Weekend/game.exe', '')
    ).toBe(false)
  })
})
