import type { GithubPrMergeStateResponse } from '@open-mercato/cezar-api-client'
import { MutationObserver, QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { answerDesignRequest, claimCell, createCellQueryClient, DESIGN_MAX_WAIT_MS, designWait, installDesignFetch, isDesignApiUrl, parseDesignApiUrl, registerDesignCell, takeRequestCell } from '../design/api'
import { createDesignLocks, installSandboxStubs } from '../design/sandbox'
import type { DesignScenarioModule } from '../design/types'
import { queryKeys } from './api/queries'
import mergeBox from './routes/github/github-merge-box.scenarios'

const settled = async <T,>(promise: Promise<T>, ms = 50): Promise<T | 'pending'> =>
  Promise.race([promise, new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), ms))])

describe('design sandbox stubs', () => {
  it('runs Locks API callbacks in order without the browser lock manager', async () => {
    const locks = createDesignLocks()
    const order: string[] = []
    const first = locks.request('k', async () => {
      await new Promise((resolve) => setTimeout(resolve, 5))
      order.push('first')
      throw new Error('boom')
    })
    const second = locks.request('k', { mode: 'exclusive' }, async (lock) => {
      order.push(`second:${lock?.name}`)
      return 'done'
    })
    await expect(first).rejects.toThrow('boom')
    await expect(second).resolves.toBe('done')
    expect(order).toEqual(['first', 'second:k'])
  })

  it('grants shared locks together, answers ifAvailable with null, honours abort and cleans up', async () => {
    const locks = createDesignLocks()
    let release!: () => void
    const holding = new Promise<void>((resolve) => (release = resolve))
    const shared1 = locks.request('k', { mode: 'shared' }, () => holding)
    const shared2 = locks.request('k', { mode: 'shared' }, async (lock) => lock?.mode)
    await expect(shared2).resolves.toBe('shared')
    await expect(locks.request('k', { ifAvailable: true }, async (lock) => lock)).resolves.toBeNull()
    const controller = new AbortController()
    const queued = locks.request('k', { signal: controller.signal }, async () => 'never')
    controller.abort()
    await expect(queued).rejects.toThrow()
    const exclusive = locks.request('k', async (lock) => lock?.mode)
    release()
    await shared1
    await expect(exclusive).resolves.toBe('exclusive')
    expect(locks.size()).toBe(0)
  })

  it('takes undefined options and refuses what the real API refuses', async () => {
    const locks = createDesignLocks()
    await expect(locks.request('k', undefined, async () => 'ok')).resolves.toBe('ok')
    await expect(locks.request('k', { mode: 'shared', steal: true }, async () => 1)).rejects.toMatchObject({ name: 'NotSupportedError' })
    await expect(locks.request('-reserved', async () => 1)).rejects.toMatchObject({ name: 'NotSupportedError' })
    await expect(locks.request('k', { ifAvailable: true, steal: true }, async () => 1)).rejects.toMatchObject({ name: 'NotSupportedError' })
    await expect(locks.request('k', { mode: 'weird' as 'shared' }, async () => 1)).rejects.toBeInstanceOf(TypeError)
    expect(locks.size()).toBe(0)
  })

  it('replaces navigator.locks and a sessionStorage that throws on access', () => {
    const navigator = { locks: { request: () => { throw new DOMException('Access to the Locks API is denied in this context.', 'SecurityError') } } }
    const win = { navigator } as unknown as Window
    Object.defineProperty(win, 'sessionStorage', { configurable: true, get: () => { throw new DOMException('denied', 'SecurityError') } })
    installSandboxStubs(win)
    expect(() => win.navigator.locks.request('k', () => 1)).not.toThrow()
    win.sessionStorage.setItem('a', '1')
    expect(win.sessionStorage.getItem('a')).toBe('1')
  })
})

describe('design simulated API', () => {
  let unregister: (() => void) | undefined
  afterEach(() => {
    unregister?.()
    vi.useRealTimers()
  })

  it('intercepts any /api/ path, relative or absolute, and nothing else', () => {
    for (const url of ['/api/v1/health', '/api/runs', 'http://127.0.0.1:9/api/v1/x', 'https://elsewhere.invalid/api/x']) expect(isDesignApiUrl(url), url).toBe(true)
    for (const url of ['/apiary', 'http://127.0.0.1:9/assets/a.js', 'data:text/plain,/api/']) expect(isDesignApiUrl(url), url).toBe(false)
  })

  it('rejects like native fetch when a Request init is invalid', async () => {
    const uninstall = installDesignFetch(window)
    try {
      let call: Promise<Response> | undefined
      expect(() => (call = window.fetch(new Request('http://127.0.0.1/api/v1/thing'), { method: 'GET', body: 'x' }))).not.toThrow()
      await expect(call).rejects.toBeInstanceOf(TypeError)
    } finally {
      uninstall()
    }
  })

  it('aborts a handler at the cap and drops its later cache writes', async () => {
    vi.useFakeTimers()
    const queryClient = new QueryClient()
    let seen: AbortSignal | undefined
    const mod: DesignScenarioModule = { component: 'X', scenarios: [], api: async (_, ctx) => {
      seen = ctx.signal
      await new Promise((resolve) => setTimeout(resolve, 5000))
      ctx.queryClient.setQueryData(['late'], 'written')
      return { late: true }
    } }
    unregister = registerDesignCell('frame', { mod, queryClient })
    const answer = answerDesignRequest(takeRequestCell(), '/api/v1/slow', undefined)
    await vi.advanceTimersByTimeAsync(DESIGN_MAX_WAIT_MS)
    expect((await answer).status).toBe(500)
    expect(seen?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(5000)
    expect(queryClient.getQueryData(['late'])).toBeUndefined()
  })

  it('turns a handler that throws synchronously into a 500 and clears the cap timer', async () => {
    vi.useFakeTimers()
    const mod: DesignScenarioModule = { component: 'X', scenarios: [], api: () => {
      throw new Error('boom')
    } }
    unregister = registerDesignCell('frame', { mod, queryClient: new QueryClient() })
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const answer = await answerDesignRequest(takeRequestCell(), '/api/v1/x', undefined)
    expect(answer.status).toBe(500)
    // The client sees a generic message; the error itself only reaches the console.
    const text = await answer.text()
    expect(JSON.parse(text)).toEqual({ error: 'design API handler failed' })
    expect(text).not.toContain('boom')
    expect(logged).toHaveBeenCalledWith('[design] API handler failed', expect.any(Error))
    logged.mockRestore()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('aborts the handler when the request itself is cancelled, and drops its writes', async () => {
    vi.useFakeTimers()
    const queryClient = new QueryClient()
    let seen: AbortSignal | undefined
    const mod: DesignScenarioModule = { component: 'X', scenarios: [], api: async (_, ctx) => {
      seen = ctx.signal
      await new Promise((resolve) => setTimeout(resolve, 1000))
      ctx.queryClient.setQueryData(['late'], 'written')
      return {}
    } }
    unregister = registerDesignCell('frame', { mod, queryClient })
    const controller = new AbortController()
    const answer = answerDesignRequest(takeRequestCell(), '/api/v1/slow', { signal: controller.signal })
    answer.catch(() => {})
    await vi.advanceTimersByTimeAsync(10)
    controller.abort()
    expect(seen?.aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(1000)
    expect(queryClient.getQueryData(['late'])).toBeUndefined()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('blocks fetchQuery, defaults and direct cache writes past the cap', async () => {
    vi.useFakeTimers()
    const queryClient = new QueryClient()
    const mod: DesignScenarioModule = { component: 'X', scenarios: [], api: async (_, { queryClient: client }) => {
      await new Promise((resolve) => setTimeout(resolve, 5000))
      await client.fetchQuery({ queryKey: ['fetched'], queryFn: () => 'written' })
      await client.prefetchQuery({ queryKey: ['prefetched'], queryFn: () => 'written' })
      await client.ensureQueryData({ queryKey: ['ensured'], queryFn: () => 'written' })
      client.setQueryDefaults(['fetched'], { staleTime: 1 })
      client.getQueryCache().build(client, { queryKey: ['built'] })
      expect(client.getQueryCache().findAll()).toEqual([])
      return {}
    } }
    unregister = registerDesignCell('frame', { mod, queryClient })
    const answer = answerDesignRequest(takeRequestCell(), '/api/v1/slow', undefined)
    await vi.advanceTimersByTimeAsync(DESIGN_MAX_WAIT_MS)
    expect((await answer).status).toBe(500)
    await vi.advanceTimersByTimeAsync(5000)
    expect(queryClient.getQueryCache().getAll()).toEqual([])
    expect(queryClient.getQueryDefaults(['fetched']).staleTime).toBeUndefined()
  })

  it('strips the API prefix and the project scope', () => {
    const { path, query } = parseDesignApiUrl('http://127.0.0.1:9/api/v1/p/default/github/prs/42/merge-state?refresh=1')
    expect(path).toBe('/github/prs/42/merge-state')
    expect(query.get('refresh')).toBe('1')
    expect(parseDesignApiUrl('/api/v1/health').path).toBe('/health')
  })

  it('answers 500 when a handler takes longer than 3 s in total', async () => {
    vi.useFakeTimers()
    const mod: DesignScenarioModule = { component: 'X', scenarios: [], api: async (_, { wait }) => {
      await wait(2000)
      await wait(2000)
      return { late: true }
    } }
    unregister = registerDesignCell('frame', { mod, queryClient: new QueryClient() })
    const answer = answerDesignRequest(takeRequestCell(), '/api/v1/slow', undefined)
    await vi.advanceTimersByTimeAsync(DESIGN_MAX_WAIT_MS)
    expect((await answer).status).toBe(500)
  })

  it('forwards the body and headers of a Request object', async () => {
    const uninstall = installDesignFetch(window)
    const mod: DesignScenarioModule = { component: 'X', scenarios: [], api: ({ method, body, headers }) => ({ method, body, tag: headers.get('x-tag') }) }
    unregister = registerDesignCell('frame', { mod, queryClient: new QueryClient() })
    try {
      const response = await window.fetch(new Request('http://127.0.0.1/api/v1/thing', { method: 'POST', body: '{"a":1}', headers: { 'x-tag': 'one' } }))
      expect(await response.json()).toEqual({ method: 'POST', body: { a: 1 }, tag: 'one' })
    } finally {
      uninstall()
    }
  })

  it('caps a simulated wait at 3 s', async () => {
    vi.useFakeTimers()
    let done = false
    void designWait(60_000).then(() => (done = true))
    await vi.advanceTimersByTimeAsync(DESIGN_MAX_WAIT_MS)
    expect(done).toBe(true)
  })

  it('leaves a request pending without a handler or when it returns undefined', async () => {
    const mod: DesignScenarioModule = { component: 'X', scenarios: [], api: () => undefined }
    unregister = registerDesignCell('frame', { mod, queryClient: new QueryClient() })
    expect(await settled(answerDesignRequest(takeRequestCell(), '/api/v1/anything', undefined))).toBe('pending')
  })

  it('answers with JSON from the only rendered cell', async () => {
    const mod: DesignScenarioModule = { component: 'X', scenarios: [], api: ({ method, body }) => ({ method, body }) }
    unregister = registerDesignCell('frame', { mod, queryClient: new QueryClient() })
    const response = await answerDesignRequest(takeRequestCell(), '/api/v1/p/default/thing', { method: 'post', body: '{"a":1}' })
    expect(await response.json()).toEqual({ method: 'POST', body: { a: 1 } })
  })
})

describe('design simulated API with several inline cells', () => {
  const unregister: Array<() => void> = []
  afterEach(() => {
    unregister.splice(0).forEach((fn) => fn())
  })
  const install = () => unregister.push(installDesignFetch(window))
  const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0))
  const cell = (id: string, state: string) => {
    const queryClient = createCellQueryClient(id, { queries: { retry: false }, mutations: { retry: false } })
    queryClient.setQueryData(['state'], state)
    const mod: DesignScenarioModule = { component: 'X', scenarios: [], api: (_, ctx) => ({ state: ctx.queryClient.getQueryData(['state']) }) }
    unregister.push(registerDesignCell(id, { mod, queryClient }))
    return queryClient
  }
  const poll = (queryClient: QueryClient) =>
    queryClient.fetchQuery({ queryKey: ['poll'], queryFn: () => window.fetch('/api/v1/p/default/state').then((r) => r.json()) })

  it('answers each request from the cell that made it, not the one last touched', async () => {
    install()
    const ready = cell('ready', 'ready')
    const queued = cell('queued', 'queued')
    // A click in `ready`, then `queued`'s timer poll in the same task and in a later one.
    claimCell('ready')
    await expect(poll(queued)).resolves.toEqual({ state: 'queued' })
    await nextTask()
    claimCell('ready')
    await nextTask()
    await expect(poll(queued)).resolves.toEqual({ state: 'queued' })
    const merge = new MutationObserver(ready, { mutationFn: () => window.fetch('/api/v1/merge', { method: 'POST' }).then((r) => r.json()) })
    await expect(merge.mutate()).resolves.toEqual({ state: 'ready' })
  })

  it('gives a synchronous fetch its own cell even when another cell claimed this task', async () => {
    install()
    cell('ready', 'ready')
    const queued = cell('queued', 'queued')
    claimCell('ready')
    claimCell('queued')
    await expect(poll(queued)).resolves.toEqual({ state: 'queued' })
  })

  it('leaves a fetch after an await pending when this task holds mismatched claims', async () => {
    install()
    const ready = cell('ready', 'ready')
    const queued = cell('queued', 'queued')
    // `ready` claims but returns without a fetch; `queued` fetches only after an await.
    void ready.fetchQuery({ queryKey: ['early'], queryFn: () => 'no fetch' })
    const late = queued.fetchQuery({ queryKey: ['late'], queryFn: async () => {
      await Promise.resolve()
      return window.fetch('/api/v1/p/default/state').then((r) => r.json())
    } })
    expect(await settled(late)).toBe('pending')
  })

  it('answers every fetch of one cell in a task, after awaits too', async () => {
    install()
    cell('ready', 'ready')
    const queued = cell('queued', 'queued')
    const both = queued.fetchQuery({ queryKey: ['two'], queryFn: async () => {
      await Promise.resolve()
      const first = await window.fetch('/api/v1/a').then((r) => r.json())
      const second = await window.fetch('/api/v1/b').then((r) => r.json())
      return [first, second]
    } })
    await expect(both).resolves.toEqual([{ state: 'queued' }, { state: 'queued' }])
  })

  it("never answers a timer's fetch from a cell that claimed an earlier task", async () => {
    install()
    cell('ready', 'ready')
    cell('queued', 'queued')
    // The timer was queued first, so it runs before the claim's own clear would.
    let late: Promise<Response> | undefined
    setTimeout(() => {
      late = window.fetch('/api/v1/p/default/state')
    }, 0)
    claimCell('ready')
    await nextTask()
    expect(await settled(late!)).toBe('pending')
  })

  it("never answers a window message's fetch from a cell that claimed the task before it", async () => {
    install()
    cell('ready', 'ready')
    cell('queued', 'queued')
    let late: Promise<Response> | undefined
    const onMessage = () => {
      late = window.fetch('/api/v1/p/default/state')
    }
    window.addEventListener('message', onMessage)
    claimCell('ready')
    window.dispatchEvent(new MessageEvent('message', { data: 'tick' }))
    window.removeEventListener('message', onMessage)
    expect(await settled(late!)).toBe('pending')
  })

  it('leaves a request no cell made pending once the click that started nothing has passed', async () => {
    install()
    cell('ready', 'ready')
    cell('queued', 'queued')
    claimCell('ready')
    await nextTask()
    expect(await settled(window.fetch('/api/v1/p/default/state'))).toBe('pending')
  })
})

describe('GithubMergeBox simulated API', () => {
  const key = queryKeys.githubMergeState(42)
  const scenarioData = (id: string) => mergeBox.scenarios.find((s) => s.id === id)!.data as GithubPrMergeStateResponse | null
  const client = (data: GithubPrMergeStateResponse | null) => {
    const queryClient = new QueryClient()
    if (data) queryClient.setQueryData(key, data)
    return queryClient
  }
  const ctx = (queryClient: QueryClient) => ({ queryClient, wait: async () => {}, signal: new AbortController().signal })
  const get = (refresh: boolean) => ({ method: 'GET', path: '/github/prs/42/merge-state', query: new URLSearchParams(refresh ? 'refresh=1' : ''), headers: new Headers(), body: undefined })

  it('keeps the loading scenario pending', async () => {
    expect(await mergeBox.api!(get(true), ctx(client(scenarioData('loading'))))).toBeUndefined()
  })

  it('refreshes a queued pull request to merged and finishes pending checks', async () => {
    const queued = (await mergeBox.api!(get(true), ctx(client(scenarioData('queued'))))) as GithubPrMergeStateResponse
    expect(queued.available && queued.mergeState.state).toBe('merged')
    const blocked = (await mergeBox.api!(get(true), ctx(client(scenarioData('blocked'))))) as GithubPrMergeStateResponse
    expect(blocked.available && blocked.mergeState.checks.map((c) => c.state)).toEqual(['failing', 'passing'])
  })

  it('merges a ready pull request with the picked method, and the refetch reads merged', async () => {
    const queryClient = client(scenarioData('ready'))
    const result = await mergeBox.api!({ method: 'POST', path: '/github/prs/42/merge', query: new URLSearchParams(), headers: new Headers(), body: { method: 'rebase' } }, ctx(queryClient))
    expect(result).toMatchObject({ outcome: 'merged', method: 'rebase' })
    const after = (await mergeBox.api!(get(false), ctx(queryClient))) as GithubPrMergeStateResponse
    expect(after.available && after.mergeState.state).toBe('merged')
  })

  it('asks for at most ~1 s on refresh and never more than the cap', async () => {
    const waits: number[] = []
    const queryClient = client(scenarioData('ready'))
    const record = { queryClient, wait: async (ms: number) => void waits.push(ms), signal: new AbortController().signal }
    await mergeBox.api!(get(true), record)
    await mergeBox.api!({ method: 'POST', path: '/github/prs/42/merge', query: new URLSearchParams(), headers: new Headers(), body: { method: 'squash' } }, record)
    expect(waits[0]).toBeLessThanOrEqual(1000)
    expect(Math.max(...waits)).toBeLessThanOrEqual(DESIGN_MAX_WAIT_MS)
  })
})
