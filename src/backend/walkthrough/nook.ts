// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import type { Entry, Route, Step } from 'common/types/walkthrough'
import { fetchJson } from './http'
import { attrRaw, clean, tagName, tokens } from './parse'

export const NOOK_API = 'https://www.nookgaming.com/wp-json/wp/v2/posts'

export interface NookWpPost {
  id?: number
  link?: string
  title?: { rendered?: string }
  content?: { rendered?: string }
}

export function isNookUrl(url: string): boolean {
  return url.toLowerCase().includes('nookgaming.com')
}

export function nookImage(tag: string): string | null {
  const url = attrRaw(tag, 'src')
  if (!url) {
    return null
  }
  let path: string | null = null
  if (url.startsWith('https://nookgaming.com/')) {
    path = url.slice('https://nookgaming.com/'.length)
  } else if (url.startsWith('https://www.nookgaming.com/')) {
    path = url.slice('https://www.nookgaming.com/'.length)
  }
  if (!path || !path.startsWith('wp-content/uploads/')) {
    return null
  }
  const image = path.slice('wp-content/uploads/'.length)
  const allowedChars = /^[A-Za-z0-9/_.+-]*$/.test(image) && !image.includes('+')
  const validExt = /\.(?:jpg|jpeg|png|webp)$/i.test(image)
  if (!allowedChars || image.includes('..') || !validExt) {
    return null
  }
  return `https://nookgaming.com/${path}`
}

export function nookTitles(rendered: string): string[] {
  const title = clean(rendered)
  const at = title.indexOf('Walkthrough')
  const head = at >= 0 ? title.slice(0, at) : title
  const tail = at >= 0 ? title.slice(at) : ''
  const out: string[] = []
  const trimmedHead = head.replace(/[\s–—\-|:]+$/u, '')
  if (trimmedHead.length > 0) {
    out.push(trimmedHead)
  }
  const pipeIndex = tail.indexOf('|')
  if (pipeIndex >= 0) {
    const alt = tail.slice(pipeIndex + 1).trim()
    if (alt.length > 0) {
      out.push(alt)
    }
  }
  return out
}

export function parseNookPosts(posts: NookWpPost[]): Entry[] {
  const out: Entry[] = []
  for (const post of posts) {
    const link = post.link ?? ''
    const renderedTitle = post.title?.rendered ?? ''
    const cleanedTitle = clean(renderedTitle)
    if (
      !link.toLowerCase().includes('walkthrough') ||
      !/walkthrough\s*&\s*guide/i.test(cleanedTitle)
    ) {
      continue
    }
    for (const title of nookTitles(renderedTitle)) {
      out.push({ source: 'nookgaming', title, url: link })
    }
  }
  return out
}

export type NookIndexResult =
  | { ok: true; entries: Entry[] }
  | { ok: false; error: string }

export async function fetchNookIndex(): Promise<NookIndexResult> {
  const out: Entry[] = []
  for (let page = 1; page <= 20; page += 1) {
    const url = `${NOOK_API}?search=walkthrough&_fields=id,title,link&per_page=100&page=${page}`
    const reply = await fetchJson<NookWpPost[]>(url)
    if (!reply.ok) {
      if (reply.status === 400) {
        break
      }
      return { ok: false, error: reply.error }
    }
    const totalPages = Number.parseInt(
      reply.headers.get('X-WP-TotalPages') ?? '1',
      10
    )
    const posts = Array.isArray(reply.data) ? reply.data : []
    out.push(...parseNookPosts(posts))
    if (page >= (Number.isNaN(totalPages) ? 1 : totalPages)) {
      break
    }
  }
  return { ok: true, entries: out }
}

export type NookPageResult =
  | { ok: true; title?: string; routes: Route[] }
  | { ok: false; error: string }

export async function fetchNookPage(url: string): Promise<NookPageResult> {
  const trimmed = url.replace(/\/+$/, '')
  const slug = trimmed.split('/').pop() ?? ''
  if (!slug) {
    return { ok: false, error: 'Invalid NookGaming walkthrough URL' }
  }
  const apiUrl = `${NOOK_API}?slug=${encodeURIComponent(slug)}&_fields=id,title,link,content`
  const reply = await fetchJson<NookWpPost[]>(apiUrl)
  if (!reply.ok) {
    return { ok: false, error: reply.error }
  }
  const post = Array.isArray(reply.data) ? reply.data[0] : undefined
  const html = post?.content?.rendered
  if (!html) {
    return { ok: false, error: 'Walkthrough not found' }
  }
  const title = post.title?.rendered
    ? nookTitles(post.title.rendered)[0]
    : undefined
  return { ok: true, title, routes: parseNook(html) }
}

function isPrompt(text: string): boolean {
  return text.endsWith(':') && [...text].length <= 12
}

function endsRoute(text: string): boolean {
  const lower = text.replace(/:+$/, '').trim().toLowerCase()
  return (
    lower.endsWith('ending') ||
    lower.endsWith(' end') ||
    lower.endsWith('route')
  )
}

type NookMode = 'heading' | 'choice' | 'note' | 'bold' | null

function finishNook(
  mode: NookMode,
  textRef: { value: string },
  current: Route | null
): void {
  const line = clean(textRef.value)
  textRef.value = ''
  if (!mode || !current) {
    return
  }
  if (
    mode === 'heading' ||
    line.length === 0 ||
    (mode === 'note' && isPrompt(line))
  ) {
    return
  }
  const bracket = line.startsWith('[') && line.endsWith(']')
  let kind: Step['kind']
  if (mode === 'choice' && bracket && line.toLowerCase().includes('save')) {
    kind = 'save'
  } else if ((mode === 'choice' || mode === 'note') && bracket) {
    kind = 'heading'
  } else if (mode === 'bold') {
    kind = 'heading'
  } else {
    kind = mode
  }
  current.steps.push({ kind, text: line, hint: '', image: '', spoiler: false })
}

function finishBold(textRef: { value: string }, current: Route | null): void {
  const line = clean(textRef.value)
  const short = [...line].length <= 60 && !isPrompt(line)
  finishNook(short ? 'bold' : 'note', textRef, current)
}

function closeNook(current: Route | null, routes: Route[]): Route | null {
  if (current && current.steps.some((step) => step.kind === 'choice')) {
    routes.push(current)
  }
  return null
}

export function parseNook(html: string): Route[] {
  const routes: Route[] = []
  let current: Route | null = null
  const textRef = { value: '' }
  let mode: NookMode = null
  let bold = 0
  let plain = false
  let image = ''

  const reviewCardAt = html.indexOf('data-nook-review-card')
  const slice = reviewCardAt >= 0 ? html.slice(0, reviewCardAt) : html

  for (const token of tokens(slice)) {
    if (token.type === 'text') {
      if (mode !== null) {
        textRef.value += token.value
        if (bold === 0 && clean(token.value).length > 0) {
          plain = true
        }
      }
      continue
    }

    const name = tagName(token.value)
    if (name === 'strong' || name === 'b') {
      bold += 1
    } else if (name === '/strong' || name === '/b') {
      bold = Math.max(0, bold - 1)
    } else if (name === '/p' && mode === 'note' && !plain && current !== null) {
      const line = clean(textRef.value)
      mode = null
      if (endsRoute(line) && [...line].length <= 60) {
        textRef.value = ''
        const unused = !current.steps.some((step) => step.kind === 'choice')
        if (!unused) {
          current = closeNook(current, routes)
        }
        current = {
          name: line.replace(/:+$/, '').trim(),
          steps: [],
          image
        }
        image = ''
      } else {
        finishBold(textRef, current)
      }
    } else if (
      name === 'h2' ||
      name === 'h3' ||
      name === 'h4' ||
      name === 'h5'
    ) {
      finishNook(mode, textRef, current)
      mode = 'heading'
    } else if (
      name === '/h2' ||
      name === '/h3' ||
      name === '/h4' ||
      name === '/h5'
    ) {
      const headingName = clean(textRef.value)
      textRef.value = ''
      mode = null
      if (headingName.length > 0) {
        current = closeNook(current, routes)
        current = { name: headingName, steps: [], image }
        image = ''
      }
    } else if (name === 'li') {
      finishNook(mode, textRef, current)
      mode = 'choice'
      image = ''
    } else if (name === 'img') {
      const found = nookImage(token.value)
      if (found) {
        image = found
      }
    } else if (
      name === '/li' ||
      name === 'ul' ||
      name === 'ol' ||
      name === '/ul' ||
      name === '/ol' ||
      name === '/p'
    ) {
      finishNook(mode, textRef, current)
      mode = null
    } else if (name === 'p') {
      finishNook(mode, textRef, current)
      mode = 'note'
      plain = false
    } else if (name === 'br') {
      textRef.value += ' '
    }
  }

  finishNook(mode, textRef, current)
  closeNook(current, routes)
  return routes
}
