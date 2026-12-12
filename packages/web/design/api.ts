import type { QueryClient } from '@tanstack/react-query'

import type { DesignApiRequest, DesignScenarioModule } from './types'

/** Longest simulated wait a scenario's `api` may ask for: a preview must settle quickly. */
export const DESIGN_MAX_WAIT_MS = 3000
/** A request this soon after an interaction in a cell (or its last answer) belongs to that cell. */
const ACTIVE_CELL_MS = 1500
export const CELL_ATTRIBUTE = 'data-cez-design-cell'

interface DesignCell {
  mod: DesignScenarioModule
  queryClient: QueryClient
}

const cells = new Map<string, DesignCell>()
let active: { id: string; at: number } | undefined

/** A rendered scenario whose `api` answers requests; returns the unregister. */
export function registerDesignCell(id: string, cell: DesignCell): () => void {
  cells.set(id, cell)
  return () => {
    if (cells.get(id) === cell) cells.delete(id)
  }
}

export function markActiveCell(id: string, now = Date.now()): void {
  active = { id, at: now }
}

/** One cell (a frame) owns every request; inline cells share the page, so the one just used does. */
function currentCell(now: number): [string, DesignCell] | undefined {
  if (cells.size === 1) return [...cells][0]
  const cell = active && now - active.at <= ACTIVE_CELL_MS ? cells.get(active.id) : undefined
  return cell && active ? [active.id, cell] : undefined
}

export const designWait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(0, ms), DESIGN_MAX_WAIT_MS)))

export function isDesignApiUrl(url: string): boolean {
  return url.startsWith('/api/') || url.includes('/api/v1/')
}

/** `/api/v1/p/<project>/github/prs/42/merge?refresh=1` → `{ path: '/github/prs/42/merge', query }`. */
export function parseDesignApiUrl(url: string): { path: string; query: URLSearchParams } {
  const parsed = new URL(url, 'http://design.invalid')
  const path = parsed.pathname.replace(/^.*?\/api(?:\/v1)?(?:\/p\/[^/]+)?(?=\/|$)/, '') || '/'
  return { path, query: parsed.searchParams }
}

const never = () => new Promise<Response>(() => {})

function abortable(signal: AbortSignal | null | undefined, work: Promise<Response>): Promise<Response> {
  if (!signal) return work
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')), { once: true })
    work.then(resolve, reject)
  })
}

/**
 * Answer an `/api/` request from the scenario's `api`. Without one, or when it returns `undefined`,
 * the request stays pending, so a loading scenario keeps loading and nothing reaches a real server.
 */
export function answerDesignRequest(url: string, init: RequestInit | undefined, now = Date.now()): Promise<Response> {
  const owner = currentCell(now)
  const handler = owner?.[1].mod.api
  if (!owner || !handler) return never()
  const [id, cell] = owner
  let body: unknown = init?.body
  if (typeof body === 'string') {
    try {
      body = JSON.parse(body)
    } catch {
      // Not JSON: the handler gets the text.
    }
  }
  const request: DesignApiRequest = { method: (init?.method ?? 'GET').toUpperCase(), ...parseDesignApiUrl(url), body }
  const work = Promise.resolve()
    .then(() => handler.call(cell.mod, request, { queryClient: cell.queryClient, wait: designWait }))
    .then(
      (result) => {
        if (result === undefined) return never()
        markActiveCell(id)
        return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } })
      },
      (error: unknown) => new Response(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      }),
    )
  return abortable(init?.signal, work)
}

/** Route `/api/` calls to the scenarios and track which inline cell the user is working in. */
export function installDesignFetch(win: Window = window): void {
  const nativeFetch = win.fetch.bind(win)
  const track = (event: Event) => {
    const cell = event.target instanceof Element ? event.target.closest(`[${CELL_ATTRIBUTE}]`) : null
    const id = cell?.getAttribute(CELL_ATTRIBUTE)
    if (id) markActiveCell(id)
  }
  for (const type of ['pointerdown', 'keydown', 'click']) win.document.addEventListener(type, track, true)
  win.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!isDesignApiUrl(url)) return nativeFetch(input, init)
    return answerDesignRequest(url, init ?? (input instanceof Request ? { method: input.method, signal: input.signal } : undefined))
  }
}
