// Adapted from Shiori (https://github.com/lennmoe/shiori), MIT License, Copyright (c) 2026 len.

import { app } from 'electron'

const DEFAULT_TIMEOUT_MS = 20_000
const MAX_REDIRECTS = 3

const hostQueues = new Map<string, Promise<unknown>>()

export function getUserAgent(): string {
  const version =
    typeof app?.getVersion === 'function' ? app.getVersion() : '0.0.0'
  return `HeroicGamesLauncher/${version}`
}

export async function enqueueForHost<T>(
  url: string,
  task: () => Promise<T>
): Promise<T> {
  let host = 'default'
  try {
    host = new URL(url).host.toLowerCase()
  } catch {
    // Keep default bucket if URL is malformed.
  }

  const previous = hostQueues.get(host) ?? Promise.resolve()
  const current = previous.catch(() => undefined).then(task)
  const tracked = current.finally(() => {
    if (hostQueues.get(host) === tracked) {
      hostQueues.delete(host)
    }
  })
  hostQueues.set(host, tracked)
  return current
}

export function detectCharset(bytes: Uint8Array): string | null {
  const head = new TextDecoder('latin1')
    .decode(bytes.subarray(0, Math.min(bytes.length, 2048)))
    .toLowerCase()
  const match = /charset\s*=\s*['"]?([a-z0-9_-]+)/.exec(head)
  if (!match) {
    return null
  }
  const label = match[1]
  try {
    return new TextDecoder(label).encoding
  } catch {
    return null
  }
}

export function decodeHtml(
  bytes: Uint8Array,
  fallback: 'euc-jp' | 'shift_jis' | 'utf-8' = 'euc-jp'
): string {
  const encoding = detectCharset(bytes) ?? fallback
  try {
    return new TextDecoder(encoding).decode(bytes)
  } catch {
    return new TextDecoder(fallback).decode(bytes)
  }
}

export function redirectOf(html: string): string | null {
  const lower = html.toLowerCase()
  const at = lower.indexOf('http-equiv="refresh"')
  if (at === -1) {
    return null
  }
  const urlOffset = lower.indexOf('url=', at)
  if (urlOffset === -1) {
    return null
  }
  const start = urlOffset + 4
  const tail = html.slice(start)
  const endMatch = /["'>]/.exec(tail)
  if (!endMatch) {
    return null
  }
  const target = tail.slice(0, endMatch.index).trim()
  return target.length > 0 ? target : null
}

export function resolveUrl(base: string, link: string): string {
  if (link.startsWith('http://') || link.startsWith('https://')) {
    return link.replace(/^http:\/\//, 'https://')
  }
  const slashIndex = base.lastIndexOf('/')
  const folder = slashIndex >= 0 ? base.slice(0, slashIndex + 1) : base
  return `${folder}${link}`
}

function formatError(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'AbortError') {
      return 'Request timed out'
    }
    return error.message
  }
  return String(error)
}

export type HttpResponseResult =
  | { ok: true; response: Response }
  | { ok: false; error: string }

async function politeFetch(
  url: string,
  init: RequestInit = {},
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<HttpResponseResult> {
  return enqueueForHost(url, async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    try {
      const headers = new Headers(init.headers)
      if (!headers.has('User-Agent')) {
        headers.set('User-Agent', getUserAgent())
      }
      const response = await fetch(url, {
        ...init,
        headers,
        signal: controller.signal
      })
      return { ok: true as const, response }
    } catch (error) {
      return { ok: false as const, error: formatError(error) }
    } finally {
      clearTimeout(timer)
    }
  })
}

export type FetchHtmlResult =
  | { ok: true; html: string; url: string }
  | { ok: false; error: string }

export async function fetchHtml(
  url: string,
  fallbackCharset: 'euc-jp' | 'shift_jis' | 'utf-8' = 'euc-jp',
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<FetchHtmlResult> {
  let currentUrl = url
  for (let hop = 0; hop < MAX_REDIRECTS; hop += 1) {
    const res = await politeFetch(currentUrl, { method: 'GET' }, timeoutMs)
    if (!res.ok) {
      return res
    }
    if (!res.response.ok) {
      return {
        ok: false,
        error: `HTTP ${res.response.status} fetching ${currentUrl}`
      }
    }
    try {
      const buffer = new Uint8Array(await res.response.arrayBuffer())
      const html = decodeHtml(buffer, fallbackCharset)
      const next = redirectOf(html)
      if (next) {
        currentUrl = resolveUrl(currentUrl, next)
        continue
      }
      return { ok: true, html, url: currentUrl }
    } catch (error) {
      return { ok: false, error: formatError(error) }
    }
  }
  return { ok: false, error: 'Too many redirects' }
}

export type FetchJsonResult<T> =
  | { ok: true; data: T; status: number; headers: Headers }
  | { ok: false; error: string; status?: number }

export async function fetchJson<T>(
  url: string,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<FetchJsonResult<T>> {
  const res = await politeFetch(url, { method: 'GET' }, timeoutMs)
  if (!res.ok) {
    return res
  }
  if (!res.response.ok) {
    return {
      ok: false,
      status: res.response.status,
      error: `HTTP ${res.response.status} fetching ${url}`
    }
  }
  try {
    const data = (await res.response.json()) as T
    return {
      ok: true,
      data,
      status: res.response.status,
      headers: res.response.headers
    }
  } catch (error) {
    return { ok: false, error: formatError(error), status: res.response.status }
  }
}

export async function postFormJson<T>(
  url: string,
  body: string,
  timeoutMs = DEFAULT_TIMEOUT_MS
): Promise<FetchJsonResult<T>> {
  const res = await politeFetch(
    url,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8'
      },
      body
    },
    timeoutMs
  )
  if (!res.ok) {
    return res
  }
  if (!res.response.ok) {
    return {
      ok: false,
      status: res.response.status,
      error: `HTTP ${res.response.status} posting ${url}`
    }
  }
  try {
    const data = (await res.response.json()) as T
    return {
      ok: true,
      data,
      status: res.response.status,
      headers: res.response.headers
    }
  } catch (error) {
    return { ok: false, error: formatError(error), status: res.response.status }
  }
}
