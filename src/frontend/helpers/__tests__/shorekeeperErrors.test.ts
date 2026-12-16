import type { TFunction } from 'i18next'
import { describeShorekeeperError } from '../shorekeeperErrors'

// Returns the key plus interpolation so tests can assert which mapping fired.
const t = ((key: string, def: string, opts?: { name?: string }) =>
  opts?.name ? `${key}|${opts.name}` : key) as unknown as TFunction

const describe_ = (msg: string) => describeShorekeeperError(new Error(msg), t)

describe('describeShorekeeperError', () => {
  it('maps unreachable errors and strips the IPC prefix', () => {
    expect(
      describe_(
        "Error invoking remote method 'shorekeeper.x': TypeError: fetch failed"
      )
    ).toBe('translation:shorekeeper.error.unreachable')
  })

  it('maps unauthorized errors', () => {
    expect(describe_('Server responded 401')).toBe(
      'translation:shorekeeper.error.unauthorized'
    )
  })

  it('maps password errors', () => {
    expect(describe_('Error: password is required or incorrect')).toBe(
      'translation:shorekeeper.error.archivePassword'
    )
    expect(describe_('Wrong password')).toBe(
      'translation:shorekeeper.error.archivePassword'
    )
  })

  it('maps a named destination conflict, even if the name says network', () => {
    expect(
      describe_(
        'Error invoking remote method \'x\': Error: Destination folder "My network VN" already exists'
      )
    ).toBe('translation:shorekeeper.error.destinationExists|My network VN')
  })

  it('does not treat a destination conflict as unauthorized', () => {
    expect(describe_('Destination folder "Game 403" already exists')).toBe(
      'translation:shorekeeper.error.destinationExists|Game 403'
    )
  })

  it('maps an unnamed destination conflict but leaves other conflicts alone', () => {
    expect(describe_('Destination folder already exists')).toBe(
      'translation:shorekeeper.error.destinationExistsGeneric'
    )
    expect(describe_('Save conflict')).toBe('Save conflict')
    expect(describe_('EEXIST: file already exists, mkdir /x')).toBe(
      'EEXIST: file already exists, mkdir /x'
    )
  })

  it('maps missing extractor', () => {
    expect(describe_('No supported archive extractor found')).toBe(
      'translation:shorekeeper.error.noExtractor'
    )
  })

  it('falls back to the message, then to a generic failure', () => {
    expect(describe_('Something odd')).toBe('Something odd')
    expect(describeShorekeeperError('', t)).toBe(
      'translation:shorekeeper.panel.failed'
    )
  })
})
