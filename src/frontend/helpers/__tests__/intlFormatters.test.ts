import {
  getDateTimeFormat,
  getLanguageLabel,
  getNumberFormat,
  getRelativeTimeFormat
} from '../intlFormatters'

describe('intlFormatters', () => {
  it('returns the same instance for equal locale and options', () => {
    expect(getNumberFormat('en', { maximumFractionDigits: 1 })).toBe(
      getNumberFormat('en', { maximumFractionDigits: 1 })
    )
    expect(getRelativeTimeFormat('en', { numeric: 'auto' })).toBe(
      getRelativeTimeFormat('en', { numeric: 'auto' })
    )
    expect(getDateTimeFormat('en', { dateStyle: 'medium' })).toBe(
      getDateTimeFormat('en', { dateStyle: 'medium' })
    )
  })

  it('keeps different locales and options apart', () => {
    expect(getNumberFormat('en')).not.toBe(getNumberFormat('de'))
    expect(getNumberFormat('en', { style: 'percent' })).not.toBe(
      getNumberFormat('en')
    )
    expect(getNumberFormat('de').format(1234.5)).toBe('1.234,5')
  })

  it('does not construct a formatter on repeated calls', () => {
    getNumberFormat('fr', { maximumFractionDigits: 2 })
    const spy = jest.spyOn(Intl, 'NumberFormat')
    for (let i = 0; i < 50; i++) {
      getNumberFormat('fr', { maximumFractionDigits: 2 })
    }
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it('labels languages, caching the display names per locale', () => {
    expect(getLanguageLabel('ja', 'en')).toBe('Japanese')
    expect(getLanguageLabel('ja', 'en_US')).toBe('Japanese')
    expect(getLanguageLabel('unknown', 'en')).toBe('Unknown language')
    const spy = jest.spyOn(Intl, 'DisplayNames')
    getLanguageLabel('fr', 'en')
    getLanguageLabel('de', 'en')
    expect(spy).not.toHaveBeenCalled()
    spy.mockRestore()
  })

  it('falls back to the code when it cannot be named', () => {
    expect(getLanguageLabel('not a code!!', 'en')).toBe('not a code!!')
  })
})
