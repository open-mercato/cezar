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
// Claims belong to one task: every timer, frame and interaction starts a fresh set (installed by
// `installDesignFetch`), and a fallback timer clears what another task source left behind.
let current: string | undefined
let claimed = new Set<string>()
let clearing = false

/** A new task began: claims made by an earlier one no longer apply. */
export function startDesignTask(): void {
  claimed = new Set()
}

function clearAfterTask(): void {
  if (clearing) return
  clearing = true
  setTimeout(() => {
    claimed = new Set()
    clearing = false
  }, 0)
}

/** `id`'s code (a query or mutation function, a click or key press) ran in this task. */
export function claimCell(id: string): void {
  claimed.add(id)
  clearAfterTask()
}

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

// Every QueryClient method that can change the cache, directly or by running a query.
const QUERY_CLIENT_WRITES = new Set([
  'setQueryData', 'setQueriesData', 'invalidateQueries', 'refetchQueries', 'resetQueries', 'removeQueries', 'cancelQueries', 'clear',
  'fetchQuery', 'prefetchQuery', 'ensureQueryData', 'fetchInfiniteQuery', 'prefetchInfiniteQuery', 'ensureInfiniteQueryData',
  'setQueryDefaults', 'setMutationDefaults', 'setDefaultOptions', 'resumePausedMutations',
])
const QUERY_CLIENT_ASYNC = new Set(['invalidateQueries', 'refetchQueries', 'resetQueries', 'cancelQueries', 'fetchQuery', 'prefetchQuery', 'ensureQueryData', 'fetchInfiniteQuery', 'prefetchInfiniteQuery', 'ensureInfiniteQueryData', 'resumePausedMutations'])

/** A cache that finds nothing and changes nothing: what a handler past the cap gets from `getQueryCache()`. */
const inertCache = new Proxy({}, {
  get: (_, prop) => (prop === 'findAll' || prop === 'getAll' ? () => [] : () => undefined),
})

/**
 * The cell's client as a handler sees it: writes are dropped once `signal` aborts (the cap fired, or
 * the request was cancelled). Only calls made through this proxy are guarded: a cache the handler took
 * with `getQueryCache()`/`getMutationCache()` before the abort is the real one and keeps writing.
 */
function guardedClient(client: QueryClient, signal: AbortSignal): QueryClient {
  return new Proxy(client, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver)
      if (typeof value !== 'function') return value
      if (signal.aborted) {
        const name = String(prop)
        if (QUERY_CLIENT_WRITES.has(name)) return QUERY_CLIENT_ASYNC.has(name) ? () => Promise.resolve(undefined) : () => undefined
        if (name === 'getQueryCache' || name === 'getMutationCache') return () => inertCache
      }
      // QueryClient keeps private fields, so methods must run on the real instance.
      return value.bind(target)
    },
  })
}

function withinCap<T>(run: (signal: AbortSignal) => T | Promise<T>, outer?: AbortSignal | null): Promise<T> {
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  // The request's own abort (a cancelled query) stops the handler too.
  const onOuterAbort = () => controller.abort(outer?.reason ?? new DOMException('Aborted', 'AbortError'))
  if (outer?.aborted) onOuterAbort()
  else outer?.addEventListener('abort', onOuterAbort, { once: true })
  const cap = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new Error(`The simulated request took longer than ${DESIGN_MAX_WAIT_MS / 1000} s.`)
      controller.abort(error)
      reject(error)
    }, DESIGN_MAX_WAIT_MS)
  })
  // A handler that throws synchronously becomes a rejection, so the cap timer is always cleared.
  const work = new Promise<T>((resolve) => resolve(run(controller.signal)))
  return Promise.race([work, cap]).finally(() => {
    clearTimeout(timer)
    outer?.removeEventListener('abort', onOuterAbort)
  })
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
      const result = await withinCap(
        (signal) => handler.call(cell.mod, request, { queryClient: guardedClient(cell.queryClient, signal), wait: designWait, signal }),
        options?.signal,
      )
      return result === undefined ? never() : json(result, 200)
    } catch (error) {
      // The details stay in the console; the response carries no message or stack (CodeQL js/stack-trace-exposure).
      console.error('[design] API handler failed', error)
      return json({ error: 'design API handler failed' }, 500)
    }
  })
  return Promise.resolve(init).then((options) => abortable(options?.signal, work))
}

type TimerHost = { setTimeout: Window['setTimeout']; setInterval: Window['setInterval']; requestAnimationFrame?: Window['requestAnimationFrame']; requestIdleCallback?: Window['requestIdleCallback'] }
const TASK_WRAPPED = Symbol('cezDesignTask')

/** Timers, frames and idle callbacks start a new task: wrap them so claims from an earlier task never apply. */
function installTaskBoundaries(win: Window): () => void {
  const host = win as unknown as TimerHost & Record<PropertyKey, unknown>
  const restore: Array<() => void> = []
  for (const name of ['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback'] as const) {
    const original = host[name] as ((cb: unknown, ...rest: unknown[]) => number) & { [TASK_WRAPPED]?: true } | undefined
    if (typeof original !== 'function' || original[TASK_WRAPPED]) continue
    const wrapped = Object.assign(
      (cb: unknown, ...rest: unknown[]) =>
        original.call(win, typeof cb === 'function' ? (...args: unknown[]) => {
          startDesignTask()
          return (cb as (...a: unknown[]) => unknown)(...args)
        } : cb, ...rest),
      { [TASK_WRAPPED]: true as const },
    )
    host[name] = wrapped
    restore.push(() => {
      host[name] = original
    })
  }
  return () => restore.forEach((fn) => fn())
}

/** Route `/api/` calls to the scenarios, attributing each to the cell that made it; returns the uninstall. */
export function installDesignFetch(win: Window = window): () => void {
  const nativeFetch = win.fetch.bind(win)
  const originalFetch = win.fetch
  const restoreTimers = installTaskBoundaries(win)
  const track = (event: Event) => {
    // A press starts a task of its own; the release and click that follow it belong to the same one.
    if (event.type === 'pointerdown' || event.type === 'keydown') startDesignTask()
    const cell = event.target instanceof Element ? event.target.closest(`[${CELL_ATTRIBUTE}]`) : null
    const id = cell?.getAttribute(CELL_ATTRIBUTE)
    if (id) claimCell(id)
  }
  const types = ['pointerdown', 'pointerup', 'click', 'keydown', 'keyup']
  for (const type of types) win.document.addEventListener(type, track, true)
  // A window `message` (postMessage) is a task of its own too. Every message resets, ours or not, on
  // purpose: a reset only drops claims, so the fallback gets stricter (pending), never wrong.
  win.addEventListener('message', startDesignTask, true)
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
  return () => {
    for (const type of types) win.document.removeEventListener(type, track, true)
    win.removeEventListener('message', startDesignTask, true)
    win.fetch = originalFetch
    restoreTimers()
  }
}
