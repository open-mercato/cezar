import type { GithubPrMergeStateResponse } from '@open-mercato/cezar-api-client'
import { QueryClient } from '@tanstack/react-query'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { answerDesignRequest, DESIGN_MAX_WAIT_MS, designWait, parseDesignApiUrl, registerDesignCell } from '../design/api'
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

  it('strips the API prefix and the project scope', () => {
    const { path, query } = parseDesignApiUrl('http://127.0.0.1:9/api/v1/p/default/github/prs/42/merge-state?refresh=1')
    expect(path).toBe('/github/prs/42/merge-state')
    expect(query.get('refresh')).toBe('1')
    expect(parseDesignApiUrl('/api/v1/health').path).toBe('/health')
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
    expect(await settled(answerDesignRequest('/api/v1/anything', undefined))).toBe('pending')
  })

  it('answers with JSON from the only rendered cell', async () => {
    const mod: DesignScenarioModule = { component: 'X', scenarios: [], api: ({ method, body }) => ({ method, body }) }
    unregister = registerDesignCell('frame', { mod, queryClient: new QueryClient() })
    const response = await answerDesignRequest('/api/v1/p/default/thing', { method: 'post', body: '{"a":1}' })
    expect(await response.json()).toEqual({ method: 'POST', body: { a: 1 } })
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
  const ctx = (queryClient: QueryClient) => ({ queryClient, wait: async () => {} })
  const get = (refresh: boolean) => ({ method: 'GET', path: '/github/prs/42/merge-state', query: new URLSearchParams(refresh ? 'refresh=1' : ''), body: undefined })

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
    const result = await mergeBox.api!({ method: 'POST', path: '/github/prs/42/merge', query: new URLSearchParams(), body: { method: 'rebase' } }, ctx(queryClient))
    expect(result).toMatchObject({ outcome: 'merged', method: 'rebase' })
    const after = (await mergeBox.api!(get(false), ctx(queryClient))) as GithubPrMergeStateResponse
    expect(after.available && after.mergeState.state).toBe('merged')
  })

  it('asks for at most ~1 s on refresh and never more than the cap', async () => {
    const waits: number[] = []
    const queryClient = client(scenarioData('ready'))
    const record = { queryClient, wait: async (ms: number) => void waits.push(ms) }
    await mergeBox.api!(get(true), record)
    await mergeBox.api!({ method: 'POST', path: '/github/prs/42/merge', query: new URLSearchParams(), body: { method: 'squash' } }, record)
    expect(waits[0]).toBeLessThanOrEqual(1000)
    expect(Math.max(...waits)).toBeLessThanOrEqual(DESIGN_MAX_WAIT_MS)
  })
})
