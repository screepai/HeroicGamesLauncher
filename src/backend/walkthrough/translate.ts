// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import type { Route } from 'common/types/walkthrough'
import { postFormJson } from './http'

export const TRANSLATE_URL =
  'https://translate.googleapis.com/translate_a/t?client=gtx&sl=ja&tl=en'
export const BATCH_CHARS = 3000
export const BATCH_LINES = 80

function encodeRfc3986(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`
  )
}

export function encodeTranslateForm(texts: string[]): string {
  return texts.map((text) => `q=${encodeRfc3986(text)}`).join('&')
}

export function parseTranslateResponse(
  reply: unknown,
  expectedCount: number
): { ok: true; texts: string[] } | { ok: false; error: string } {
  if (!Array.isArray(reply)) {
    return { ok: false, error: 'Unexpected translation reply' }
  }
  const texts = reply.map((item) => {
    if (typeof item === 'string') {
      return item
    }
    if (Array.isArray(item) && typeof item[0] === 'string') {
      return item[0]
    }
    return ''
  })
  if (texts.length !== expectedCount) {
    return { ok: false, error: "Translation reply doesn't match" }
  }
  return { ok: true, texts }
}

function isAsciiOnly(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) > 0x7f) {
      return false
    }
  }
  return true
}

export function collectUntranslatedTexts(
  routes: Route[],
  existingEnglish: Record<string, string> = {}
): string[] {
  const unique = new Set<string>()
  for (const route of routes) {
    unique.add(route.name)
    for (const step of route.steps) {
      unique.add(step.text)
      unique.add(step.hint)
    }
  }
  return [...unique]
    .filter(
      (text) =>
        text.length > 0 &&
        !isAsciiOnly(text) &&
        !Object.prototype.hasOwnProperty.call(existingEnglish, text)
    )
    .sort()
}

export function applyTranslations(
  routes: Route[],
  english: Record<string, string>
): Route[] {
  const lookup = (text: string): string => {
    if (!text) {
      return text
    }
    return Object.prototype.hasOwnProperty.call(english, text)
      ? english[text]
      : text
  }
  return routes.map((route) => ({
    ...route,
    name: lookup(route.name),
    steps: route.steps.map((step) => ({
      ...step,
      text: lookup(step.text),
      hint: lookup(step.hint)
    }))
  }))
}

export type TranslateRoutesResult =
  | { ok: true; english: Record<string, string>; routes: Route[] }
  | { ok: false; error: string }

export async function translateRoutes(
  routes: Route[],
  existingEnglish: Record<string, string> = {}
): Promise<TranslateRoutesResult> {
  const missing = collectUntranslatedTexts(routes, existingEnglish)
  const merged: Record<string, string> = { ...existingEnglish }

  let batch: string[] = []
  let size = 0

  for (let i = 0; i < missing.length; i += 1) {
    const text = missing[i]
    batch.push(text)
    size += Buffer.byteLength(text, 'utf8')
    const isLast = i + 1 === missing.length
    if (size < BATCH_CHARS && batch.length < BATCH_LINES && !isLast) {
      continue
    }

    const reply = await postFormJson<unknown>(
      TRANSLATE_URL,
      encodeTranslateForm(batch)
    )
    if (!reply.ok) {
      return { ok: false, error: reply.error }
    }
    const parsed = parseTranslateResponse(reply.data, batch.length)
    if (!parsed.ok) {
      return { ok: false, error: parsed.error }
    }

    for (let j = 0; j < batch.length; j += 1) {
      const translated = parsed.texts[j].trim()
      if (translated.length > 0) {
        merged[batch[j]] = translated
      }
    }

    batch = []
    size = 0
  }

  return {
    ok: true,
    english: merged,
    routes: applyTranslations(routes, merged)
  }
}
