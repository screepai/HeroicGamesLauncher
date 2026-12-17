// Engine names are spelled differently by VNWiki, VNDB and Heroic's own
// engine detection ("BGI/Ethornell" vs "Buriko General Interpreter").

const ENGINE_ALIASES: Record<string, string> = {
  'buriko general interpreter': 'bgi',
  ethornell: 'bgi',
  'kirikiri z': 'kirikiri',
  kirikiri2: 'kirikiri',
  krkr: 'kirikiri',
  siglusengine: 'siglus',
  'yu ris': 'yuris'
}

function normalizeEngineName(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .replace(/engine$/, '')
    .trim()
}

/** Canonical keys for an engine name; combined names like "A/B" yield both. */
export function engineKeys(value: string): Set<string> {
  const keys = new Set<string>()
  for (const part of value.split('/')) {
    const key = normalizeEngineName(part)
    if (key) keys.add(ENGINE_ALIASES[key] ?? key)
  }
  return keys
}

// "Common Codec Combinations" from VNWiki's Special Codecs guide
// (https://www.vnwiki.xyz/linux/special-codecs.html), keyed by engine.
const VNWIKI_ENGINE_CODECS: Record<string, string[]> = {
  kirikiri: ['wmp11', 'quartz2'],
  artemis: ['mf', 'quartz2', 'lavfilters']
}

/** VNWiki's recommended vn_winestuff codecs for an engine, if it lists any. */
export function getRecommendedCodecs(engine?: string | null): string[] {
  if (!engine) return []
  for (const key of engineKeys(engine)) {
    const codecs = VNWIKI_ENGINE_CODECS[key]
    if (codecs) return codecs
  }
  return []
}
