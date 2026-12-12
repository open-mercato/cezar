import { QueryClient, type DefaultOptions } from '@tanstack/react-query'

import type { DesignApiRequest, DesignScenarioModule } from './types'

/** Longest a scenario's `api` may take for one answer: a preview must settle quickly. */
export const DESIGN_MAX_WAIT_MS = 3000
export const CELL_ATTRIBUTE = 'data-cez-design-cell'

interface DesignCell {
  mod: DesignScenarioModule
  queryClient: QueryClient
}

const cells = new Map<string, DesignCell>()

/** A rendered scenario whose `api` answers requests; returns the unregister. */
export function registerDesignCell(id: string, cell: DesignCell): () => void {
  cells.set(id, cell)
  return () => {
    if (cells.get(id) === cell) cells.delete(id)
  }
}

// Inline cells share one page and one `fetch`, so a request is attributed to the cell whose code
// started it. While a cell's query or mutation function runs synchronously, its fetch belongs to
// that cell exactly. A fetch after an await falls back to the cells that started work in this task
// (those functions, or a click): only when they are all the same cell, else it stays pending.
// Claims clear before the next task, so a timer in one cell never reads another cell's state.
let current: string | undefined
let claimed = new Set<string>()
let clearing = false

function clearAfterTask(): void {
  if (clearing) return
  clearing = true
  setTimeout(() => {
    claimed = new Set()
    clearing = false
  }, 0)
}

export function claimCell(id: string): void {
  claimed.add(id)
  clearAfterTask()
}

/** A click or key press in a cell, for handlers that call the API without React Query. */
export const claimInteraction = claimCell

/** Run `fn` as `id`'s code: a fetch it makes synchronously belongs to `id`, later ones fall back to the claim. */
export function runInCell<T>(id: string, fn: () => T): T {
  claimCell(id)
  const previous = current
  current = id
  try {
    return fn()
  } finally {
    current = previous
  }
}

/** The cell a request starting now belongs to, or `undefined` when that is ambiguous. */
export function takeRequestCell(): [string, DesignCell] | undefined {
  if (cells.size === 1) return [...cells][0]
  const id = current ?? (claimed.size === 1 ? [...claimed][0] : undefined)
  const cell = id ? cells.get(id) : undefined
  return id && cell ? [id, cell] : undefined
}

type Fn = ((...args: never[]) => unknown) & { __cezDesignCell?: string }

function inCell<T extends Fn | undefined>(id: string, fn: T): T {
  if (typeof fn !== 'function' || fn.__cezDesignCell === id) return fn
  const wrapped = ((...args: never[]) => runInCell(id, () => fn(...args))) as Fn
  wrapped.__cezDesignCell = id
  return wrapped as T
}

/** A scenario's query client: every query and mutation function it runs claims its cell. */
export function createCellQueryClient(id: string, defaultOptions: DefaultOptions): QueryClient {
  const client = new QueryClient({ defaultOptions })
  const queries = client.defaultQueryOptions.bind(client)
  const mutations = client.defaultMutationOptions.bind(client)
  client.defaultQueryOptions = ((options) => {
    const defaulted = queries(options)
    return { ...defaulted, queryFn: inCell(id, defaulted.queryFn as Fn | undefined) as typeof defaulted.queryFn }
  }) as typeof client.defaultQueryOptions
  client.defaultMutationOptions = ((options) => {
    const defaulted = mutations(options)
    return { ...defaulted, mutationFn: inCell(id, defaulted.mutationFn as Fn | undefined) as typeof defaulted.mutationFn }
  }) as typeof client.defaultMutationOptions
  return client
}

/** Simulated latency for a scenario's `api`. */
export const designWait = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(0, ms), DESIGN_MAX_WAIT_MS)))

/** Any URL whose path is under `/api/`, relative or absolute (any origin): nothing reaches a real server. */
export function isDesignApiUrl(url: string): boolean {
  try {
    return new URL(url, 'http://design.invalid').pathname.startsWith('/api/')
  } catch {
    return false
  }
}

/** `/api/v1/p/<project>/github/prs/42/merge?refresh=1` → `{ path: '/github/prs/42/merge', query }`. */
export function parseDesignApiUrl(url: string): { path: string; query: URLSearchParams } {
  const parsed = new URL(url, 'http://design.invalid')
  const path = parsed.pathname.replace(/^.*?\/api(?:\/v1)?(?:\/p\/[^/]+)?(?=\/|$)/, '') || '/'
  return { path, query: parsed.searchParams }
}

const never = () => new Promise<Response>(() => {})
const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function abortable(signal: AbortSignal | null | undefined, work: Promise<Response>): Promise<Response> {
  if (!signal) return work
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException('Aborted', 'AbortError'))
  return new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason ?? new DOMException('Aborted', 'AbortError')), { once: true })
    work.then(resolve, reject)
  })
}

const QUERY_CLIENT_WRITES = new Set(['setQueryData', 'setQueriesData', 'invalidateQueries', 'refetchQueries', 'resetQueries', 'removeQueries', 'cancelQueries', 'clear'])

/** The cell's client as a handler sees it: writes are dropped once `signal` aborts (the cap fired). */
function guardedClient(client: QueryClient, signal: AbortSignal): QueryClient {
  return new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (typeof value !== 'function') return value
      if (signal.aborted && QUERY_CLIENT_WRITES.has(String(prop))) return () => undefined
      // QueryClient keeps private fields, so methods must run on the real instance.
      return value.bind(target)
    },
  })
}

function withinCap<T>(run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  const cap = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`The simulated request took longer than ${DESIGN_MAX_WAIT_MS / 1000} s.`)
      controller.abort(error)
      reject(error)
    }, DESIGN_MAX_WAIT_MS)
  })
  return Promise.race([run(controller.signal), cap]).finally(() => clearTimeout(timer))
}

export interface DesignRequestInit {
  method?: string
  headers?: HeadersInit
  body?: unknown
  signal?: AbortSignal | null
}

/**
 * Answer an `/api/` request from its cell's scenario `api`. Without an owning cell or a handler, or
 * when the handler returns `undefined`, the request stays pending (a loading scenario keeps loading,
 * and nothing reaches a real server). A handler slower than 3 s in total answers 500.
 */
export function answerDesignRequest(
  owner: [string, DesignCell] | undefined,
  url: string,
  init: DesignRequestInit | Promise<DesignRequestInit> | undefined,
): Promise<Response> {
  const handler = owner?.[1].mod.api
  if (!owner || !handler) return never()
  const [, cell] = owner
  const work = Promise.resolve(init).then(async (options) => {
    let body = options?.body
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body)
      } catch {
        // Not JSON: the handler gets the text.
      }
    }
    const request: DesignApiRequest = {
      method: (options?.method ?? 'GET').toUpperCase(),
      ...parseDesignApiUrl(url),
      headers: new Headers(options?.headers),
      body,
    }
    try {
      const result = await withinCap((signal) =>
        Promise.resolve(handler.call(cell.mod, request, { queryClient: guardedClient(cell.queryClient, signal), wait: designWait, signal })))
      return result === undefined ? never() : json(result, 200)
    } catch (error) {
      return json({ error: error instanceof Error ? error.message : String(error) }, 500)
    }
  })
  return Promise.resolve(init).then((options) => abortable(options?.signal, work))
}

/** Route `/api/` calls to the scenarios, attributing each to the cell that made it. */
export function installDesignFetch(win: Window = window): void {
  const nativeFetch = win.fetch.bind(win)
  const track = (event: Event) => {
    const cell = event.target instanceof Element ? event.target.closest(`[${CELL_ATTRIBUTE}]`) : null
    const id = cell?.getAttribute(CELL_ATTRIBUTE)
    if (id) claimInteraction(id)
  }
  for (const type of ['pointerdown', 'pointerup', 'click', 'keydown', 'keyup']) win.document.addEventListener(type, track, true)
  win.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    if (!isDesignApiUrl(url)) return nativeFetch(input, init)
    // Taken now, synchronously: the claim belongs to the task that called fetch.
    const owner = takeRequestCell()
    if (input instanceof Request) {
      let request: Request
      try {
        request = init ? new Request(input, init) : input
      } catch (error) {
        // Native fetch rejects on an invalid init; it never throws synchronously.
        return Promise.reject(error)
      }
      return answerDesignRequest(owner, url, request.clone().text().then((body) => ({
        method: request.method,
        headers: request.headers,
        body: body || undefined,
        signal: request.signal,
      })))
    }
    return answerDesignRequest(owner, url, init)
  }
}
