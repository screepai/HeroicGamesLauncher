import { engineKeys, getRecommendedCodecs } from '../vnEngineNames'

describe('vnEngineNames', () => {
  it('maps detection and VNWiki spellings to the same keys', () => {
    expect(engineKeys('Buriko General Interpreter')).toEqual(new Set(['bgi']))
    expect(engineKeys('BGI/Ethornell')).toEqual(new Set(['bgi']))
    expect(engineKeys('InnocentGrey/Kirikiri')).toEqual(
      new Set(['innocentgrey', 'kirikiri'])
    )
    expect(engineKeys('KiriKiri Engine')).toEqual(new Set(['kirikiri']))
  })

  it('returns VNWiki codec combinations for listed engines only', () => {
    expect(getRecommendedCodecs('KiriKiri')).toEqual(['wmp11', 'quartz2'])
    expect(getRecommendedCodecs('Artemis Engine')).toEqual([
      'mf',
      'quartz2',
      'lavfilters'
    ])
    expect(getRecommendedCodecs('SiglusEngine')).toEqual([])
    expect(getRecommendedCodecs(undefined)).toEqual([])
  })
})
