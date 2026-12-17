// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import type { Step } from './types/walkthrough'

export interface WalkthroughProgress {
  checked: string[]
  currentRoute?: number
  updatedAt: string
}

function shortTextHash(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    hash ^= code & 0xff
    hash = Math.imul(hash, 0x01000193)
    if (code > 0xff) {
      hash ^= (code >>> 8) & 0xff
      hash = Math.imul(hash, 0x01000193)
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

export function stepId(
  routeIndex: number,
  stepIndex: number,
  step: Pick<Step, 'text'>
): string {
  return `${routeIndex}:${stepIndex}:${shortTextHash(step.text)}`
}
