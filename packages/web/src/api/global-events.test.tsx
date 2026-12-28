import { lifecycleQueryKeys } from './worktree-lifecycle'
import { MemoryRouter } from 'react-router'
import { TaskRow } from '@/routes/dashboard/rows'
import { dashboardTruthRevision, reconcileDashboardTruth } from './dashboard-truth'
import { dashboardLive } from './dashboard-live'
import { QueryClientProvider, QueryObserver, type QueryClient } from '@tanstack/react-query'
import { act, cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createUsageStore, type UsageStore } from './events'
import { managerKeys } from './managers'
import { goalQueryKeys, useGoalMessages } from './goals'
import { resetManagerStreams } from './manager-streams'
import { assistantMessage, managerFixture, userMessage } from '@/routes/manager/manager-fixtures'
import { connectionStatus } from './connection-status'
import { GlobalEventsProvider, POLL_WHILE_DOWN_MS, PROBE_DELAY_MS, PROBE_WHILE_DOWN_MS, RECONCILE_TIMEOUT_MS, RETURN_SILENCE_MS, useGlobalEvents, useRunUsage, useUsage } from './global-events'
import { setApiScope, WORKSPACE_RUN_EVENT_OMITTED_KEYS } from '@open-mercato/cezar-api-client'
import { createQueryClient } from './query-client'
import { queryKeys, useProviderStatus, useRuns, useTodos, workspaceQueryKeys } from './queries'
import { HIDDEN_STREAM_GRACE_MS, RUN_EVENT_BATCH_MS } from './run-events'
import type { ApiRun, ProviderStatusResponse, RunRecord } from '@open-mercato/cezar-api-client'

/**
 * jsdom ships no EventSource at all (it is not in its supported-API set), so there is nothing to
 * spy on — the stub *is* the test double. Same lesson as `matchMedia` in the theme tests: stub the
 * missing global with something controllable rather than skip the behavior that depends on it.
 *
 * It implements only what the hook touches, and adds the levers the hook cannot: emit a message,
 * complete the connection, drop it the two ways a real one drops.
 */
class FakeEventSource {
  static instances: FakeEventSource[] = []
  static get last(): FakeEventSource {
    const instance = FakeEventSource.instances.at(-1)
    if (!instance) throw new Error('no EventSource was constructed')
    return instance
  }

  /** CONNECTING, as a real one starts. */
  readyState = 0
  closeCount = 0
  private readonly listeners = new Map<string, Set<(event: Event) => void>>()

  constructor(readonly url: string, readonly init?: EventSourceInit) {
    FakeEventSource.instances.push(this)
  }

  addEventListener(name: string, fn: (event: Event) => void): void {
    const set = this.listeners.get(name) ?? new Set()
    set.add(fn)
    this.listeners.set(name, set)
  }

  removeEventListener(name: string, fn: (event: Event) => void): void {
    this.listeners.get(name)?.delete(fn)
  }

  close(): void {
    this.readyState = 2
    this.closeCount += 1
  }

  private dispatch(name: string, event: Event): void {
    // act() because a handler writes to the query cache, which re-renders subscribers.
    act(() => {
      for (const fn of this.listeners.get(name) ?? []) fn(event)
    })
  }

  // ---- levers -----------------------------------------------------------------------------

  /** The server accepted the stream. */
  open(): void {
    this.readyState = 1
    this.dispatch('open', new Event('open'))
  }

  /** One `event:`/`data:` frame. */
  emit(name: string, data: string): void {
    this.dispatch(name, new MessageEvent(name, { data }))
  }

  /** A dropped connection the browser will retry on its own. */
  drop(): void {
    this.readyState = 0
    this.dispatch('error', new Event('error'))
  }

  /** A connection the browser gave up on — what a non-2xx from a restarting server produces. */
  fail(): void {
    this.readyState = 2
    this.dispatch('error', new Event('error'))
  }
}

function runRecord(id: string, over: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    title: id,
    workflow: 'quick-task',
    task: 'do it',
    status: 'running',
    createdAt: '2026-07-14T10:00:00.000Z',
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...over,
  }
}

const SAMPLE = { cpuPct: 12, rssBytes: 1024, procCount: 3 }

/** The boot project's id, as `GET /api/v1/health` reports it (`bootProject`). Unscoped, the
 *  workspace stream's filter compares every stamp against it. */
const BOOT = 'boot'

const CONNECTED_PROVIDERS: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'connected', enabled: true },
    { provider: 'codex', status: 'connected', enabled: false },
    { provider: 'opencode', status: 'connected', enabled: true },
    { provider: 'cursor', status: 'not-installed', enabled: true },
  ],
}

/** A `run` frame as the workspace stream sends it (step 2.8): the record with a `project`
 *  stamp riding along, which the parser strips back off before the reducers see it. */
function stampedRun(record: RunRecord, project = BOOT): string {
  return JSON.stringify({ ...record, project })
}

/** A `run` frame exactly as the workspace stream sends it now: the thread-only keys left off. */
function slimRun(record: RunRecord, project = BOOT): string {
  const frame: Record<string, unknown> = { ...record, project }
  for (const key of WORKSPACE_RUN_EVENT_OMITTED_KEYS) delete frame[key]
  return JSON.stringify(frame)
}

async function flushRunEvents(): Promise<void> {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, RUN_EVENT_BATCH_MS + 5))
  })
}

let client: QueryClient
let usage: UsageStore

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

/** Mount the stream and hand back the levers. */
function mount() {
  const view = renderHook(() => useGlobalEvents(usage), { wrapper })
  return { ...view, source: FakeEventSource.last }
}

function setVisibility(state: 'visible' | 'hidden'): void {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true })
  act(() => {
    document.dispatchEvent(new Event('visibilitychange'))
  })
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function deferredResponse() {
  let resolve!: (response: Response) => void
  const promise = new Promise<Response>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

beforeEach(() => {
  FakeEventSource.instances = []
  vi.stubGlobal('EventSource', FakeEventSource)
  // No fetch: every query here is seeded via setQueryData, and an invalidate of a query nothing
  // observes never fetches. A stub that threw would be noise; one that answered would let a
  // refetch, rather than the reducer under test, be what put data in the cache.
  vi.stubGlobal('fetch', vi.fn())
  client = createQueryClient()
  usage = createUsageStore()
  // What the app's first health fetch establishes: which project this unscoped cockpit IS.
  // Without it every stamped frame is dropped (see the scoping describe below).
  client.setQueryData(queryKeys.health, { bootProject: BOOT })
  setVisibility('visible')
})

afterEach(() => {
  cleanup()
  setApiScope(null)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('useGlobalEvents — connection', () => {
  it('opens exactly one stream, at /api/v1/workspace/events', () => {
    mount()
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(FakeEventSource.last.url).toBe('/api/v1/workspace/events?slim=1')
    expect(FakeEventSource.last.init).toEqual({ withCredentials: true })
  })

  it('closes the stream on unmount', () => {
    const { unmount, source } = mount()
    expect(source.closeCount).toBe(0)

    unmount()

    // A dropped reference is a leaked socket *and* a leaked retry loop: EventSource reconnects on
    // its own forever, so nothing but close() ends it.
    expect(source.closeCount).toBe(1)
    expect(source.readyState).toBe(2)
  })

  it('does not construct an EventSource where there is none', () => {
    // Prerender, or any jsdom test that renders <App/> without this stub. The guard is the reason
    // those don't explode.
    vi.stubGlobal('EventSource', undefined)
    expect(() => renderHook(() => useGlobalEvents(usage), { wrapper })).not.toThrow()
    expect(FakeEventSource.instances).toHaveLength(0)
  })
})

describe('useGlobalEvents — reconnect without waiting (relay incident 2026-11-15)', () => {
  afterEach(() => connectionStatus.opened())

  it('counts each failed attempt and clears the count once the stream opens', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    source.drop()
    source.drop()
    expect(connectionStatus.attempt()).toBe(2)
    expect(dashboardLive.isConnected()).toBe(false)
    source.open()
    expect(connectionStatus.attempt()).toBe(0)
    expect(dashboardLive.isConnected()).toBe(true)
  })

  it('a stalled stream reopens within a minute and counts as an attempt', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    act(() => vi.advanceTimersByTime(50_000))
    expect(FakeEventSource.instances).toHaveLength(2)
    expect(source.closeCount).toBe(1)
    expect(connectionStatus.attempt()).toBe(1)
    FakeEventSource.last.open()
    expect(dashboardLive.isConnected()).toBe(true)
  })

  it('the network coming back reopens a dropped stream at once, not after the backoff', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    source.fail()
    expect(FakeEventSource.instances).toHaveLength(1)
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(FakeEventSource.instances).toHaveLength(2)
    // The pending 3 s reopen was replaced, not doubled.
    act(() => vi.advanceTimersByTime(5_000))
    expect(FakeEventSource.instances).toHaveLength(2)
  })

  it('the network coming back leaves a live stream alone', () => {
    const { source } = mount()
    source.open()
    act(() => { window.dispatchEvent(new Event('online')) })
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('a foreground return to a stream silent past a ping reopens it at once', () => {
    // An iOS WebView resumed from the background: the socket died with the app frozen, and still
    // reports OPEN. Before the fix the cockpit waited out the 40 s liveness threshold.
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    vi.setSystemTime(Date.now() + RETURN_SILENCE_MS + 1) // frozen: no timers ran
    setVisibility('hidden')
    setVisibility('visible')
    expect(source.closeCount).toBe(1)
    expect(FakeEventSource.instances).toHaveLength(2)
  })

  it('a foreground return to a stream that heard a ping recently keeps it', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(10_000))
    source.emit('ping', '')
    setVisibility('visible')
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('Retry now reopens the stream immediately and asks health again', async () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    source.fail()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    act(() => connectionStatus.reconnectNow())
    expect(FakeEventSource.instances).toHaveLength(2)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.health })
    // Recovered: the reopened stream is live and the cache reconciles on its open.
    FakeEventSource.last.open()
    expect(dashboardLive.isConnected()).toBe(true)
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.runs.all })
  })

  it('Retry now does nothing once the stream is unmounted', () => {
    const { source, unmount } = mount()
    source.open()
    unmount()
    act(() => connectionStatus.reconnectNow())
    expect(FakeEventSource.instances).toHaveLength(1)
  })
})

describe('useGlobalEvents — liveness watchdog', () => {
  /**
   * The half-open socket: TCP is dead, `readyState` still says CONNECTING/OPEN, and no `error`
   * ever fires — so neither the CLOSED-gated reopen nor the visibility path can see it. The
   * records simply stop updating, in a tab that looks live. Nothing else refetches them (no
   * polling, five-minute staleTime, no refetch on focus), which is how a thread ends up showing
   * a finished task that is still running and refusing every action aimed at that record.
   */
  it('reopens a silently-dead socket that never reached CLOSED', () => {
    vi.useFakeTimers()
    mount()
    expect(FakeEventSource.instances).toHaveLength(1)

    act(() => vi.advanceTimersByTime(55_000)) // past the ~40 s threshold with total silence

    expect(FakeEventSource.instances).toHaveLength(2)
    expect(FakeEventSource.last.url).toBe('/api/v1/workspace/events?slim=1')
  })

  it('a keep-alive alone proves liveness — a quiet workspace is not a dead socket', () => {
    vi.useFakeTimers()
    const { source } = mount()

    // Nothing is running, so no run/todos/usage frames — only the server's 15 s ping.
    act(() => vi.advanceTimersByTime(30_000))
    source.emit('ping', '')
    act(() => vi.advanceTimersByTime(30_000))
    source.emit('ping', '')
    act(() => vi.advanceTimersByTime(30_000))

    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('does not reopen while the tab is hidden — a throttled tab is expected to be quiet', () => {
    vi.useFakeTimers()
    mount()
    setVisibility('hidden')

    act(() => vi.advanceTimersByTime(60_000))

    // `visibilitychange` reconciles and reopens on return instead.
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('stops the watchdog on unmount — no reopen after the effect is torn down', () => {
    vi.useFakeTimers()
    const { unmount } = mount()

    unmount()
    act(() => vi.advanceTimersByTime(60_000))

    expect(FakeEventSource.instances).toHaveLength(1)
  })
})

describe('useGlobalEvents — polling while the stream is down', () => {
  it('reconciles on a timer while a visible stream stays down, and not while it is live', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    for (let i = 0; i < 6; i++) {
      act(() => vi.advanceTimersByTime(15_000))
      source.emit('ping', '')
    }
    expect(invalidate).not.toHaveBeenCalled()

    source.fail() // a proxy that drops SSE: plain HTTP may still work
    act(() => vi.advanceTimersByTime(POLL_WHILE_DOWN_MS + 10_000))
    expect(invalidate).toHaveBeenCalled()
  })
})

describe('useGlobalEvents — probing plain HTTP when the stream drops', () => {
  afterEach(() => connectionStatus.requestSettled(false))

  it('asks once, so an answer from before the drop does not keep saying "paused"', async () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    connectionStatus.requestSettled(true) // the last request, before the server went away
    vi.mocked(fetch).mockRejectedValue(new TypeError('Failed to fetch'))
    source.drop()
    source.drop() // the browser's own retries do not multiply the probe
    expect(fetch).not.toHaveBeenCalled()
    act(() => vi.advanceTimersByTime(PROBE_DELAY_MS))
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain('/health')
    await act(async () => {})
    expect(connectionStatus.answering()).toBe(false)

    act(() => vi.advanceTimersByTime(PROBE_WHILE_DOWN_MS))
    source.drop()
    act(() => vi.advanceTimersByTime(PROBE_DELAY_MS))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('sends no probe for a blip the stream recovers from at once', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    source.drop()
    source.open()
    act(() => vi.advanceTimersByTime(PROBE_DELAY_MS))
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('useGlobalEvents — hidden tab releases its stream (#1753)', () => {
  it('closes the stream after the grace and reconnects with a reconcile on return', () => {
    vi.useFakeTimers()
    const { source } = mount()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    setVisibility('hidden')

    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS - 1))
    expect(source.closeCount).toBe(0)
    act(() => vi.advanceTimersByTime(1))
    expect(source.closeCount).toBe(1)

    setVisibility('visible')
    expect(FakeEventSource.instances).toHaveLength(2)
    act(() => FakeEventSource.last.open())
    expect(invalidate).toHaveBeenCalled() // reconcile on the reopen
  })

  it('keeps the stream when the tab returns inside the grace', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    setVisibility('hidden')
    // A hidden tab still hears the server's 15 s pings.
    for (let waited = 0; waited < HIDDEN_STREAM_GRACE_MS - 1; waited += 10_000) {
      act(() => vi.advanceTimersByTime(Math.min(10_000, HIDDEN_STREAM_GRACE_MS - 1 - waited)))
      source.emit('ping', '{}')
    }
    setVisibility('visible')
    act(() => vi.advanceTimersByTime(5_000))

    expect(source.closeCount).toBe(0)
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('keeps the stream in a hidden tab that still owes run notifications', () => {
    vi.useFakeTimers()
    vi.stubGlobal('Notification', Object.assign(function () {}, { permission: 'granted' }))
    client.setQueryData(workspaceQueryKeys.uiState, { notifications: { enabled: true } })
    const { source } = mount()
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))

    expect(source.closeCount).toBe(0)
  })
})

describe('useGlobalEvents — tab opened hidden (#1782)', () => {
  const hideSilently = (): void => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  }
  const grantNotifications = (): void => {
    vi.stubGlobal('Notification', Object.assign(function () {}, { permission: 'granted' }))
  }

  it('A: releases a stream mounted while hidden, with no visibilitychange', () => {
    vi.useFakeTimers()
    hideSilently()
    const { source } = mount()
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(source.closeCount).toBe(1)
  })

  it('B: releases the new stream when the url changes while hidden', () => {
    vi.useFakeTimers()
    hideSilently()
    let url = '/api/v1/workspace/events'
    const view = renderHook(() => useGlobalEvents(usage, url), { wrapper })
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    url = '/api/v1/workspace/events?x=1'
    view.rerender()
    const second = FakeEventSource.last
    expect(second.url).toBe(url)
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(second.closeCount).toBe(1)
  })

  it('C: keeps the stream while permission is granted and uiState has not loaded, then honours it', () => {
    vi.useFakeTimers()
    grantNotifications()
    const { source } = mount()
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(source.closeCount).toBe(0)
    client.setQueryData(workspaceQueryKeys.uiState, { notifications: { enabled: true } })
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(source.closeCount).toBe(0)
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('C2: releases once uiState loads with notifications off', () => {
    vi.useFakeTimers()
    grantNotifications()
    const { source } = mount()
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(source.closeCount).toBe(0)
    client.setQueryData(workspaceQueryKeys.uiState, { notifications: { enabled: false } })
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(source.closeCount).toBe(1)
  })

  it('releases without waiting for uiState when permission is not granted', () => {
    vi.useFakeTimers()
    vi.stubGlobal('Notification', Object.assign(function () {}, { permission: 'default' }))
    const { source } = mount()
    setVisibility('hidden')
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(source.closeCount).toBe(1)
  })

  it('arms the timer after a bfcache restore into a hidden document', () => {
    vi.useFakeTimers()
    const { source } = mount()
    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    hideSilently()
    const event = new Event('pageshow')
    Object.defineProperty(event, 'persisted', { value: true })
    act(() => {
      window.dispatchEvent(event)
    })
    const reopened = FakeEventSource.last
    expect(reopened).not.toBe(source)
    act(() => vi.advanceTimersByTime(HIDDEN_STREAM_GRACE_MS + 5_000))
    expect(reopened.closeCount).toBe(1)
  })
})

describe('useGlobalEvents — back/forward cache', () => {
  // jsdom has no PageTransitionEvent; a plain Event with `persisted` defined is what the
  // handler reads either way.
  function firePageShow(persisted: boolean): void {
    const event = new Event('pageshow')
    Object.defineProperty(event, 'persisted', { value: persisted })
    act(() => {
      window.dispatchEvent(event)
    })
  }

  it('closes the stream when the document is navigated away (pagehide)', () => {
    const { source } = mount()

    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })

    // The leak this prevents: a bfcached document's open EventSource keeps a real socket, and
    // six parked documents exhaust the per-origin pool — the NEXT page load hangs.
    expect(source.closeCount).toBe(1)
  })

  it('reopens the stream when the document is restored from bfcache', () => {
    mount()

    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    firePageShow(true)

    expect(FakeEventSource.instances).toHaveLength(2)
    expect(FakeEventSource.last.url).toBe('/api/v1/workspace/events?slim=1')
  })

  it('does nothing on the pageshow of a normal load', () => {
    mount()

    firePageShow(false)

    expect(FakeEventSource.instances).toHaveLength(1)
  })
})

describe('useGlobalEvents — run events', () => {
  it('upserts a run into the list cache without refetching', async () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1', { status: 'queued' })))
    await flushRunEvents()

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([
      runRecord('r1', { status: 'queued' }),
    ])
    // The whole point: a live run emits constantly, and none of it may become HTTP traffic.
    expect(fetch).not.toHaveBeenCalled()
  })

  it('updates in place on a second event for the same run — no duplicate row', async () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1', { status: 'queued' })))
    source.emit('run', stampedRun(runRecord('r1', { status: 'running', tokensUsed: 42 })))
    source.emit('run', stampedRun(runRecord('r1', { status: 'done', tokensUsed: 99 })))
    await flushRunEvents()

    const list = client.getQueryData<ApiRun[]>(queryKeys.runs.list())
    expect(list).toHaveLength(1)
    expect(list?.[0]?.status).toBe('done')
    expect(list?.[0]?.tokensUsed).toBe(99)
  })

  it('patches a run detail cache that exists, and creates none that does not', async () => {
    client.setQueryData<ApiRun>(queryKeys.runs.detail('r1'), { ...runRecord('r1'), usage: SAMPLE })
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1', { status: 'done' })))
    source.emit('run', stampedRun(runRecord('r2', { status: 'done' })))
    await flushRunEvents()

    const detail = client.getQueryData<ApiRun>(queryKeys.runs.detail('r1'))
    expect(detail?.status).toBe('done')
    // The live sample the GET attached survives an event that never carried one.
    expect(detail?.usage).toEqual(SAMPLE)
    // r2 was never opened: a summary must not masquerade as a fetched detail.
    expect(client.getQueryData(queryKeys.runs.detail('r2'))).toBeUndefined()
  })

  it('patches a cached row and detail from a slim frame, keeping what the frame leaves out', async () => {
    const steps: RunRecord['steps'] = [{ id: 'agent', name: 'agent', kind: 'agent', status: 'running', iterations: 1, tokensUsed: 5 }]
    const cached = runRecord('r1', { task: 'the prompt', steps, activity: 'monitoring', error: 'old' })
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [cached])
    client.setQueryData<ApiRun>(queryKeys.runs.detail('r1'), { ...cached, usage: SAMPLE })
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'done', tokensUsed: 7 })))
    await flushRunEvents()

    for (const row of [
      client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.[0],
      client.getQueryData<ApiRun>(queryKeys.runs.detail('r1')),
    ]) {
      expect(row).toMatchObject({ status: 'done', tokensUsed: 7, task: 'the prompt', steps })
      expect(row).not.toHaveProperty('activity')
      expect(row).not.toHaveProperty('error')
    }
    expect(client.getQueryData<ApiRun>(queryKeys.runs.detail('r1'))?.usage).toEqual(SAMPLE)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('fetches one run for a slim frame about a run the list never held, and inserts it as a row', async () => {
    vi.useFakeTimers()
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [runRecord('r0')])
    vi.mocked(fetch).mockResolvedValueOnce(json(runRecord('r1', { status: 'queued', task: 'fetched' })))
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'queued' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })

    // One bounded read of the single run, not a whole-list refetch.
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(String(vi.mocked(fetch).mock.calls[0]?.[0])).toContain('/runs/r1')
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.map((row) => row.id))
      .toEqual(['r0', 'r1'])
  })

  it('asks for a new run once, however many slim frames it emits', async () => {
    vi.useFakeTimers()
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [runRecord('r0')])
    const deferred = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)
    const { source } = mount()

    for (const status of ['queued', 'running', 'running'] as const) {
      source.emit('run', slimRun(runRecord('r1', { status })))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
      })
    }

    expect(fetch).toHaveBeenCalledTimes(1)
    await act(async () => deferred.resolve(json(runRecord('r1', { status: 'running' }))))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.map((row) => row.id))
      .toEqual(['r0', 'r1'])
  })

  it('keeps a fetched unknown run on the list it arrived under, not the scope active at resolution', async () => {
    vi.useFakeTimers()
    setApiScope('project-a')
    const projectAKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectAKey, [runRecord('r0')])
    const deferred = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'queued' }), 'project-a'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    // The fetch starts under project-a; switch before its response lands.
    setApiScope('project-b')
    const projectBKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectBKey, [runRecord('b0')])

    await act(async () => deferred.resolve(json(runRecord('r1', { status: 'queued', task: 'fetched' }))))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(client.getQueryData<ApiRun[]>(projectAKey)?.map((row) => row.id)).toEqual(['r0', 'r1'])
    expect(client.getQueryData<ApiRun[]>(projectBKey)?.map((row) => row.id)).toEqual(['b0'])
  })

  it('applies a newer frame that arrives while the unknown run is still hydrating', async () => {
    vi.useFakeTimers()
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [runRecord('r0')])
    const deferred = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'queued' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    // The read is in flight; the run reaches a terminal state before the response resolves.
    source.emit('run', slimRun(runRecord('r1', { status: 'done' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })

    const steps: RunRecord['steps'] = [{ id: 'agent', name: 'agent', kind: 'agent', status: 'running', iterations: 1, tokensUsed: 0 }]
    await act(async () => deferred.resolve(json(runRecord('r1', { status: 'queued', task: 'fetched', steps }))))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    // The hydrated row carries the fetched required keys but the newer frame's status.
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.find((row) => row.id === 'r1'))
      .toMatchObject({ status: 'done', task: 'fetched', steps })
  })

  it('does not resurrect a run deleted while its unknown-run read was in flight', async () => {
    vi.useFakeTimers()
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [runRecord('r0')])
    const deferred = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'queued' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    source.emit('run-deleted', JSON.stringify({ id: 'r1', project: BOOT }))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })

    await act(async () => deferred.resolve(json(runRecord('r1', { status: 'queued', task: 'fetched' }))))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.map((row) => row.id)).toEqual(['r0'])
  })

  it('retries a transient unknown-run read and inserts the row once it answers', async () => {
    vi.useFakeTimers()
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [runRecord('r0')])
    vi.mocked(fetch)
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValueOnce(json(runRecord('r1', { status: 'running', task: 'fetched' })))
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'running' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })

    expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThanOrEqual(2)
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.find((row) => row.id === 'r1'))
      .toMatchObject({ status: 'running', task: 'fetched' })
  })

  it('pins an unknown-run retry to the project the frame arrived in', async () => {
    vi.useFakeTimers()
    setApiScope('project-a')
    const projectAKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectAKey, [runRecord('r0')])
    vi.mocked(fetch)
      .mockRejectedValueOnce(new Error('connection refused'))
      .mockResolvedValueOnce(json(runRecord('r1', { status: 'running', task: 'fetched' })))
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'running' }), 'project-a'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    // The first read failed; the user switches projects before the retry fires.
    setApiScope('project-b')
    const projectBKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectBKey, [runRecord('b0')])
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })

    // The retry must read the captured project, not whatever scope is active now.
    expect(String(vi.mocked(fetch).mock.calls.at(-1)?.[0])).toContain('/p/project-a/runs/r1')
    expect(client.getQueryData<ApiRun[]>(projectAKey)?.map((row) => row.id)).toEqual(['r0', 'r1'])
    expect(client.getQueryData<ApiRun[]>(projectBKey)?.map((row) => row.id)).toEqual(['b0'])
  })

  it('does not overwrite a row another path refreshed while the unknown run was hydrating', async () => {
    vi.useFakeTimers()
    const listKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(listKey, [runRecord('r0')])
    const deferred = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'queued' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    // A reconnect reconcile (or a mutation) lands the row with fresh data while our read is open.
    client.setQueryData<ApiRun[]>(listKey, [runRecord('r0'), runRecord('r1', { status: 'done', task: 'fresh' })])

    await act(async () => deferred.resolve(json(runRecord('r1', { status: 'queued', task: 'stale' }))))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    // The list already owns the row; the older read must not clobber it.
    expect(client.getQueryData<ApiRun[]>(listKey)?.find((row) => row.id === 'r1'))
      .toMatchObject({ status: 'done', task: 'fresh' })
  })

  it('folds a pending frame over a row another path inserted while the unknown run was hydrating', async () => {
    vi.useFakeTimers()
    const listKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(listKey, [runRecord('r0')])
    const deferred = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(deferred.promise)
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'queued' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    // The run failed while the read was open — the frame is held as pending.
    source.emit('run', slimRun(runRecord('r1', { status: 'failed' })))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    // A refetch triggered by createRun lands the row first, with the older queued status.
    client.setQueryData<ApiRun[]>(listKey, [runRecord('r0'), runRecord('r1', { status: 'queued', task: 'refetched' })])

    await act(async () => deferred.resolve(json(runRecord('r1', { status: 'queued', task: 'fetched', steps: [] }))))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })

    // The fetched record must not clobber the refetched one, but the pending frame must still land.
    expect(client.getQueryData<ApiRun[]>(listKey)?.find((row) => row.id === 'r1'))
      .toMatchObject({ status: 'failed', task: 'refetched' })
  })

  it('refetches the captured project list once when unknown-run retries are exhausted', async () => {
    vi.useFakeTimers()
    setApiScope('project-a')
    const projectAKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectAKey, [runRecord('r0')])
    vi.mocked(fetch).mockRejectedValue(new Error('connection refused'))
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('run', slimRun(runRecord('r1', { status: 'failed' }), 'project-a'))
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS + 5)
    })
    // Every attempt is awaited: three failures exhaust the bounded retry schedule.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5_000)
    })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: projectAKey, refetchType: 'active' })
  })

  it('invalidates the changes cache on a run event so an ended run’s final writes appear (#488)', async () => {
    // The Changes tab stops polling the moment a run leaves the active set, so without this the
    // last diff would wait for the next SSE reconnect. A cache the user opened must refresh.
    client.setQueryData(queryKeys.runs.changes('r1'), { files: [], stat: { adds: 0, dels: 0, files: 0 } })
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1', { status: 'done' })))
    await flushRunEvents()

    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.runs.changes('r1') })
  })

  it('does not invalidate a changes cache nobody opened — no background diff fetch', () => {
    // Mirror of the detail-cache guard: a run event for a task whose Changes tab was never viewed
    // must not spawn a fetch for a diff no one is looking at.
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r2', { status: 'done' })))

    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: queryKeys.runs.changes('r2') })
  })

  it('refreshes the cross-project index from ANOTHER project\u2019s run event', async () => {
    // The bug this covers: every non-active project's event was dropped before it touched
    // anything, so the global Tasks page — which spans the whole registry — heard nothing and ran
    // on its poll alone. A renamed or finished task in a project you were not standing in stayed
    // stale on screen until the next tick, and the tick does not run in a hidden tab.
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r9', { status: 'done' }), 'some-other-project'))

    // Debounced: one run emits many events, and a busy workspace emits from everywhere at once.
    expect(invalidate).not.toHaveBeenCalledWith({ queryKey: workspaceQueryKeys.runsIndex })
    await vi.waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: workspaceQueryKeys.runsIndex }),
    )
  })

  it('still refuses to write another project\u2019s run into THIS scope\u2019s list', async () => {
    // The index is cross-project; the scoped caches are not. Widening one must not widen the other.
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r9', { status: 'done' }), 'some-other-project'))

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])
  })

  it('coalesces a burst of run events into ONE index refresh', async () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    for (const status of ['queued', 'running', 'done'] as const) {
      source.emit('run', stampedRun(runRecord('r1', { status })))
    }

    await vi.waitFor(() =>
      expect(invalidate).toHaveBeenCalledWith({ queryKey: workspaceQueryKeys.runsIndex }),
    )
    const indexRefreshes = invalidate.mock.calls.filter(
      (call) => (call[0] as { queryKey: unknown[] }).queryKey?.[1] === 'runs-index',
    )
    expect(indexRefreshes).toHaveLength(1)
    // All tasks refreshes once too: its pages, which carry the tab counts.
    const allTasks = invalidate.mock.calls.filter((call) => (call[0] as { queryKey: unknown[] }).queryKey?.[1] === 'all-tasks')
    expect(allTasks.map((call) => call[0])).toEqual([{ queryKey: [...workspaceQueryKeys.allTasks, 'pages'] }])
  })

  it('invalidates dashboard summaries across scopes but never on usage frames', async () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()
    source.emit('usage', JSON.stringify({ project: 'other', usage: {}, sentAt: '2026-09-18T00:00:00.000Z', samples: [] }))
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(invalidate.mock.calls.some(([options]) => options?.queryKey?.[1] === 'dashboard')).toBe(false)
    source.emit('run', stampedRun(runRecord('r9', { status: 'done' }), 'other'))
    await vi.waitFor(() => expect(invalidate.mock.calls.some(([options]) => options?.queryKey?.[1] === 'dashboard')).toBe(true))
    const options = invalidate.mock.calls.find(([options]) => options?.queryKey?.[1] === 'dashboard')![0]!
    expect(options.predicate!({ queryKey: ['workspace', 'dashboard', 'feed', 'github'] } as never)).toBe(false)
    expect(options.predicate!({ queryKey: ['workspace', 'dashboard', 'automations'] } as never)).toBe(false)
  })

  it('re-reads the code host, its lists and health when a project was updated, maybe in another tab', () => {
    const keys = { code: ['p1', 'code-host'], list: ['p1', 'github', 'pages', 50], runs: ['p1', 'runs'] }
    for (const key of [...Object.values(keys), queryKeys.health]) client.setQueryData(key, {})
    const { source } = mount()
    const stale = (key: readonly unknown[]) => client.getQueryState(key)?.isInvalidated
    source.emit('project-updated', JSON.stringify({ id: 'p1' }))
    expect([stale(keys.code), stale(keys.list), stale(queryKeys.health)]).toEqual([true, true, true])
    expect(stale(keys.runs)).toBe(false)
  })

  it('disables retained task links only for a removed project and restores a re-added project', () => {
    const { source } = mount()
    const row = { ...runRecord('retained'), projectId: 'removed-feed-project', lastActivityAt: '2026-01-01T00:00:00.000Z' }
    render(<MemoryRouter><TaskRow row={row} /><TaskRow row={{ ...row, projectId: 'still-present', title: 'Other project' }} /></MemoryRouter>)
    const link = screen.getByRole('link', { name: 'retained' })
    expect(link.getAttribute('aria-disabled')).toBeNull()
    const beforeRemoval = dashboardTruthRevision()
    source.emit('project-removed', JSON.stringify({ id: row.projectId }))
    expect(link.getAttribute('aria-disabled')).toBe('true')
    expect(link.getAttribute('tabindex')).toBe('-1')
    expect(screen.getByRole('link', { name: 'Other project' }).getAttribute('aria-disabled')).toBeNull()
    act(() => reconcileDashboardTruth(beforeRemoval, [row]))
    expect(link.getAttribute('aria-disabled')).toBe('true')
    act(() => reconcileDashboardTruth(dashboardTruthRevision(), []))
    expect(link.getAttribute('aria-disabled')).toBe('true')
    expect(screen.getByRole('link', { name: 'Other project' }).getAttribute('aria-disabled')).toBeNull()
    source.emit('project-added', JSON.stringify({ project: { id: row.projectId } }))
    expect(link.getAttribute('aria-disabled')).toBeNull()
    source.emit('project-removed', JSON.stringify({ id: row.projectId }))
    expect(link.getAttribute('aria-disabled')).toBe('true')
    act(() => reconcileDashboardTruth(dashboardTruthRevision(), [row]))
    expect(link.getAttribute('aria-disabled')).toBeNull()
  })

  it('keeps cross-project sample freshness and clears removed projects', () => {
    const { source } = mount()
    const sampledAt = '2026-09-18T00:00:00.000Z'
    source.emit('usage', JSON.stringify({ project: 'other', usage: { r9: SAMPLE }, samples: [{ projectId: 'other', runId: 'r9', sampledAt, ...SAMPLE }], sentAt: sampledAt }))
    expect(dashboardLive.getSnapshot().samples.some(s => s.projectId === 'other')).toBe(true)
    expect(usage.get()).toEqual({})
    source.emit('project-removed', JSON.stringify({ id: 'other' }))
    expect(dashboardLive.getSnapshot().samples.some(s => s.projectId === 'other')).toBe(false)
  })

  it('ignores a malformed frame and keeps serving the next one', async () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', 'not json{')
    source.emit('run', '{"no":"id"}')
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])

    source.emit('run', stampedRun(runRecord('r1')))
    await flushRunEvents()
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toHaveLength(1)
  })

  it('drops a deleted run from the list and throws away its detail and diff caches', async () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [runRecord('r1'), runRecord('r2')])
    client.setQueryData(queryKeys.runs.detail('r1'), runRecord('r1'))
    client.setQueryData(queryKeys.runs.diff('r1'), { files: [] })
    const { source } = mount()

    source.emit('run-deleted', JSON.stringify({ id: 'r1', project: BOOT }))
    await flushRunEvents()

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.map((r) => r.id)).toEqual(['r2'])
    // Removed, not emptied: anything still mounted on them must go ask the server and get its 404.
    expect(client.getQueryData(queryKeys.runs.detail('r1'))).toBeUndefined()
    expect(client.getQueryData(queryKeys.runs.diff('r1'))).toBeUndefined()
    expect(client.getQueryData(queryKeys.runs.detail('r2'))).toBeUndefined()
  })
})

describe('useGlobalEvents — routine runs follow their task', () => {
  const routineKey = goalQueryKeys.routines('m1', 'g1')
  const seedRoutines = (outcome: 'queued' | 'running') => client.setQueryData(routineKey, {
    routines: [{ id: 'automation:boot:a1', runs: [{ id: 'run:r1', at: '2026-12-10T09:00:00.000Z', outcome, summary: 'Sample task', destination: { kind: 'task', label: 'Task · Sample task', projectId: BOOT, runId: 'r1' } }] }],
  })
  const routinesStale = () => client.getQueryState(routineKey)?.isInvalidated === true

  it('a queued run’s list goes stale when its task starts', async () => {
    vi.useFakeTimers()
    seedRoutines('queued')
    const { source } = mount()
    source.emit('run', slimRun(runRecord('r1', { status: 'running' })))
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(routinesStale()).toBe(true)
  })

  it('a running run’s list goes stale when its task is deleted, not on an unchanged state', async () => {
    vi.useFakeTimers()
    seedRoutines('running')
    const { source } = mount()
    source.emit('run', slimRun(runRecord('r1', { status: 'running' })))
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(routinesStale()).toBe(false)
    source.emit('run-deleted', JSON.stringify({ id: 'r1', project: BOOT }))
    await act(async () => { await vi.advanceTimersByTimeAsync(400) })
    expect(routinesStale()).toBe(true)
  })
})

describe('useGlobalEvents — todos', () => {
  it('replaces the inbox cache, seeding it even when nothing fetched it', () => {
    const { source } = mount()

    source.emit('todos', JSON.stringify({ project: BOOT, items: [{ id: 't1', summary: 'Review the PR' }] }))
    expect(client.getQueryData(queryKeys.todos)).toEqual([{ id: 't1', summary: 'Review the PR' }])

    // The payload is the whole inbox, so an emptied inbox really empties the badge.
    source.emit('todos', JSON.stringify({ project: BOOT, items: [] }))
    expect(client.getQueryData(queryKeys.todos)).toEqual([])
  })
})

describe('useGlobalEvents — usage', () => {
  it('feeds the usage store and never touches the runs cache', () => {
    const list: ApiRun[] = [runRecord('r1')]
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), list)
    client.setQueryData(queryKeys.runs.detail('r1'), runRecord('r1'))
    const { source } = mount()

    source.emit('usage', JSON.stringify({ project: BOOT, usage: { r1: SAMPLE } }))

    expect(usage.get()).toEqual({ r1: SAMPLE })
    // Identity, not equality: a ~2 s tick that replaced the cached list would re-render every
    // task row in the app forever, and would write telemetry into records that are never persisted.
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toBe(list)
    expect(client.getQueryData<ApiRun>(queryKeys.runs.detail('r1'))?.usage).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores ping — it is a keep-alive, not news', () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('ping', '')

    expect(invalidate).not.toHaveBeenCalled()
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])
    expect(usage.get()).toEqual({})
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('useGlobalEvents — provider status', () => {
  it('patches the provider cache immediately from a workspace provider-status event', () => {
    client.setQueryData(workspaceQueryKeys.providerStatus, CONNECTED_PROVIDERS)
    const { source } = mount()

    source.emit('provider-status', JSON.stringify({
      provider: 'claude',
      status: 'disconnected',
      enabled: true,
      hint: 'Authentication was rejected during a run. Reconnect, then try again.',
    }))

    expect(client.getQueryData<ProviderStatusResponse>(
      workspaceQueryKeys.providerStatus,
    )?.providers[0]).toEqual({
      provider: 'claude',
      status: 'disconnected',
      enabled: true,
      hint: 'Authentication was rejected during a run. Reconnect, then try again.',
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores malformed frames without poisoning the next provider-status event', () => {
    client.setQueryData(workspaceQueryKeys.providerStatus, CONNECTED_PROVIDERS)
    const { source } = mount()

    source.emit('provider-status', 'not json{')
    expect(client.getQueryData(workspaceQueryKeys.providerStatus)).toBe(CONNECTED_PROVIDERS)

    source.emit('provider-status', JSON.stringify({
      provider: 'future',
      status: 'disconnected',
    }))
    expect(client.getQueryData(workspaceQueryKeys.providerStatus)).toBe(CONNECTED_PROVIDERS)

    source.emit('provider-status', JSON.stringify({
      provider: 'codex',
      status: 'disconnected',
      enabled: false,
    }))
    expect(client.getQueryData<ProviderStatusResponse>(
      workspaceQueryKeys.providerStatus,
    )?.providers[1]).toEqual({
      provider: 'codex',
      status: 'disconnected',
      enabled: false,
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('does not invent an unfetched provider cache', () => {
    const { source } = mount()

    source.emit('provider-status', JSON.stringify({
      provider: 'claude',
      status: 'disconnected',
    }))

    expect(client.getQueryData(workspaceQueryKeys.providerStatus)).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('ignores malformed and unknown unfetched provider events without starting a query', () => {
    const { source } = mount()

    source.emit('provider-status', 'not json{')
    source.emit('provider-status', JSON.stringify({ provider: 'future', status: 'disconnected' }))

    expect(client.getQueryData(workspaceQueryKeys.providerStatus)).toBeUndefined()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('cancels a stale initial provider request and refetches after an SSE incident', async () => {
    const initial = deferredResponse()
    const replacement = deferredResponse()
    const staleConnected = {
      providers: [
        { provider: 'claude', status: 'connected', enabled: true },
        { provider: 'codex', status: 'connected', enabled: true },
        { provider: 'opencode', status: 'connected', enabled: true },
      { provider: 'cursor', status: 'not-installed', enabled: true },
      ],
    }
    const latched = {
      providers: [
        {
          provider: 'claude',
          status: 'disconnected',
          enabled: true,
          authFailureId: 'incident-1',
          hint: 'Reconnect, then try again.',
        },
        { provider: 'codex', status: 'connected', enabled: true },
        { provider: 'opencode', status: 'connected', enabled: true },
      { provider: 'cursor', status: 'not-installed', enabled: true },
      ],
    }
    vi.mocked(fetch).mockReturnValueOnce(initial.promise).mockReturnValueOnce(replacement.promise)

    function ProviderProbe() {
      const status = useProviderStatus()
      return <output data-testid="provider-status">{status.data?.providers[0]?.status ?? 'pending'}</output>
    }

    render(
      <QueryClientProvider client={client}>
        <GlobalEventsProvider>
          <ProviderProbe />
        </GlobalEventsProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))

    FakeEventSource.last.emit('provider-status', JSON.stringify({
      provider: 'claude',
      status: 'disconnected',
      authFailureId: 'incident-1',
      hint: 'Reconnect, then try again.',
    }))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    await act(async () => initial.resolve(json(staleConnected)))
    expect(client.getQueryData(workspaceQueryKeys.providerStatus)).toBeUndefined()
    expect(document.querySelector('[data-testid="provider-status"]')?.textContent).not.toBe('connected')

    await act(async () => replacement.resolve(json(latched)))
    await waitFor(() => expect(client.getQueryData<ProviderStatusResponse>(
      workspaceQueryKeys.providerStatus,
    )?.providers[0]).toMatchObject({ status: 'disconnected', authFailureId: 'incident-1' }))
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('coalesces a second uncached provider event into one trailing refetch', async () => {
    const initial = deferredResponse()
    const replacement = deferredResponse()
    const final = deferredResponse()
    const staleConnected = {
      providers: [
        { provider: 'claude', status: 'connected', enabled: true },
        { provider: 'codex', status: 'connected', enabled: true },
        { provider: 'opencode', status: 'connected', enabled: true },
      { provider: 'cursor', status: 'not-installed', enabled: true },
      ],
    }
    const onlyClaudeIncident = {
      providers: [
        { provider: 'claude', status: 'disconnected', enabled: true, authFailureId: 'incident-a' },
        { provider: 'codex', status: 'connected', enabled: true },
        { provider: 'opencode', status: 'connected', enabled: true },
      { provider: 'cursor', status: 'not-installed', enabled: true },
      ],
    }
    const bothIncidents = {
      providers: [
        { provider: 'claude', status: 'disconnected', enabled: true, authFailureId: 'incident-a' },
        { provider: 'codex', status: 'disconnected', enabled: true, authFailureId: 'incident-b' },
        { provider: 'opencode', status: 'connected', enabled: true },
      { provider: 'cursor', status: 'not-installed', enabled: true },
      ],
    }
    vi.mocked(fetch)
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(replacement.promise)
      .mockReturnValueOnce(final.promise)

    function ProviderProbe() {
      useProviderStatus()
      return null
    }

    render(
      <QueryClientProvider client={client}>
        <GlobalEventsProvider>
          <ProviderProbe />
        </GlobalEventsProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))

    FakeEventSource.last.emit('provider-status', JSON.stringify({
      provider: 'claude', status: 'disconnected', authFailureId: 'incident-a',
    }))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    FakeEventSource.last.emit('provider-status', JSON.stringify({
      provider: 'codex', status: 'disconnected', authFailureId: 'incident-b',
    }))
    expect(fetch).toHaveBeenCalledTimes(2)

    await act(async () => initial.resolve(json(staleConnected)))
    expect(fetch).toHaveBeenCalledTimes(2)
    await act(async () => replacement.resolve(json(onlyClaudeIncident)))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
    await act(async () => final.resolve(json(bothIncidents)))

    await waitFor(() => expect(client.getQueryData<ProviderStatusResponse>(
      workspaceQueryKeys.providerStatus,
    )).toEqual(bothIncidents))
    await act(async () => {})
    expect(fetch).toHaveBeenCalledTimes(3)
  })

  it('applies provider status while a different project scope is active', () => {
    setApiScope('other-project')
    client.setQueryData(workspaceQueryKeys.providerStatus, CONNECTED_PROVIDERS)
    const { source } = mount()

    source.emit('provider-status', JSON.stringify({
      provider: 'opencode',
      status: 'disconnected',
      enabled: true,
    }))

    expect(client.getQueryData<ProviderStatusResponse>(
      workspaceQueryKeys.providerStatus,
    )?.providers[2]).toEqual({
      provider: 'opencode',
      status: 'disconnected',
      enabled: true,
    })
  })
})

describe('useGlobalEvents — hosted extension and chat configuration', () => {
  it('invalidates extension inventory and chat configuration caches from SSE', () => {
    const { source } = mount()
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    act(() => {
      source.emit('extension-inventory-changed', JSON.stringify({ changed: true }))
      source.emit('chat-configuration-changed', JSON.stringify({ changed: true }))
    })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['extensions'] })
    expect(invalidate).toHaveBeenCalledWith({ predicate: expect.any(Function) })
    const predicate = invalidate.mock.calls
      .map(([filters]) => filters)
      .find(filters => filters !== undefined && 'predicate' in filters)?.predicate
    expect(predicate?.({ queryKey: ['project-a', 'telegram-inbound'] } as never)).toBe(true)
    expect(predicate?.({ queryKey: ['project-a', 'other'] } as never)).toBe(false)
  })
})

describe('useGlobalEvents — project scoping (multi-project spec, step 3.1)', () => {
  it('drops another project\'s stamped events when unscoped — no cross-project cache bleed', () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('theirs'), 'other-project'))
    source.emit('todos', JSON.stringify({ project: 'other-project', items: [{ id: 't9' }] }))
    source.emit('usage', JSON.stringify({ project: 'other-project', usage: { theirs: SAMPLE } }))

    // The one stream carries every project; only the boot project's news may land here.
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])
    expect(client.getQueryData(queryKeys.todos)).toBeUndefined()
    expect(usage.get()).toEqual({})
  })

  it('drops an unstamped frame — without an owner it belongs to no one', () => {
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    // The pre-workspace wire shape. Applying it unattributed is exactly the bleed the
    // envelope exists to prevent.
    source.emit('run', JSON.stringify(runRecord('r1')))

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])
  })

  it('drops stamped events until health has named the boot project, without crashing', async () => {
    client.removeQueries({ queryKey: queryKeys.health })
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    // Harmless by the doctrine: at boot the authoritative queries are fetching right now.
    source.emit('run', stampedRun(runRecord('r1')))
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])

    // Health answered — from here on the boot project's events flow.
    client.setQueryData(queryKeys.health, { bootProject: BOOT })
    source.emit('run', stampedRun(runRecord('r1')))
    await flushRunEvents()
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toHaveLength(1)
  })

  it('applies the scoped project\'s events — and only those — once a scope is mounted', async () => {
    setApiScope('other-project')
    // Scoped keys: this cache belongs to other-project (queries.ts leads every key with the scope).
    client.setQueryData<ApiRun[]>(queryKeys.runs.list(), [])
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('boot-run'), BOOT))
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toEqual([])

    source.emit('run', stampedRun(runRecord('theirs'), 'other-project'))
    source.emit('usage', JSON.stringify({ project: 'other-project', usage: { theirs: SAMPLE } }))
    await flushRunEvents()

    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.map((r) => r.id)).toEqual(['theirs'])
    expect(usage.get()).toEqual({ theirs: SAMPLE })
  })

  it('drops a queued event when the active project changes before the batch flushes', async () => {
    vi.useFakeTimers()
    setApiScope('project-a')
    const projectAKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectAKey, [])
    const { source } = mount()
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    source.emit('run', stampedRun(runRecord('r1'), 'project-a'))
    setApiScope('project-b')
    const projectBKey = queryKeys.runs.list()
    client.setQueryData<ApiRun[]>(projectBKey, [])

    await act(async () => {
      await vi.advanceTimersByTimeAsync(RUN_EVENT_BATCH_MS)
    })

    await act(async () => {
      await vi.advanceTimersByTimeAsync(450)
    })

    expect(client.getQueryData<ApiRun[]>(projectAKey)).toEqual([])
    expect(client.getQueryData<ApiRun[]>(projectBKey)).toEqual([])
    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['project-a', 'runs'],
      refetchType: 'none',
    })
  })

  it('marks an inactive project cache stale without applying its event to the active scope', async () => {
    setApiScope('project-b')
    const projectAKey = ['project-a', 'runs', 'list'] as const
    client.setQueryData<ApiRun[]>(projectAKey, [runRecord('r1')])
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1', { status: 'done' }), 'project-a'))
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 450))
    })

    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['project-a', 'runs'], refetchType: 'none' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['project-a', 'todos'], refetchType: 'none' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['project-a', 'worktrees'], refetchType: 'none' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['run-history', 'project-a'], refetchType: 'none' })
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['run-history-context', 'project-a'], refetchType: 'none' })
    expect(client.getQueryData<ApiRun[]>(projectAKey)?.[0]?.status).toBe('running')
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())).toBeUndefined()
  })

  it('refetches an inactive cache if that project becomes active before the debounce flushes', async () => {
    vi.useFakeTimers()
    setApiScope('project-b')
    client.setQueryData<ApiRun[]>(['project-a', 'runs', 'list'], [runRecord('r1')])
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.emit('run', stampedRun(runRecord('r1', { status: 'done' }), 'project-a'))
    setApiScope('project-a')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(450)
    })

    expect(invalidate).toHaveBeenCalledWith({
      queryKey: ['project-a', 'runs'],
      refetchType: 'active',
    })
  })
})

describe('a goal thread whose turn ended', () => {
  const thinking = assistantMessage(2, { text: '', streaming: true })
  const reply = assistantMessage(2, { text: 'All set.', streaming: false })
  let served: unknown[]
  let reads: number

  beforeEach(() => {
    resetManagerStreams()
    served = [userMessage(1), thinking]
    reads = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (!String(input instanceof Request ? input.url : input).includes('/goals/g1/messages')) return new Promise<Response>(() => {})
      reads += 1
      return json({ messages: served, hasMore: false })
    }))
  })
  afterEach(() => { vi.useRealTimers() })

  async function openThread() {
    const view = renderHook(() => {
      useGlobalEvents(usage)
      return useGoalMessages('w1', 'g1').data?.messages.at(-1)
    }, { wrapper })
    const source = FakeEventSource.last
    act(() => source.open())
    await waitFor(() => expect(view.result.current).toMatchObject({ streaming: true }))
    return { view, source }
  }

  it('settles from the end-of-turn event, without a read', async () => {
    const { view, source } = await openThread()
    act(() => source.emit('manager-message', JSON.stringify({ managerId: 'w1', goalId: 'g1', message: reply })))
    await waitFor(() => expect(view.result.current).toMatchObject({ text: 'All set.', streaming: false }))
    expect(reads).toBe(1)
  })

  it('settles after a reconnect when the event was missed', async () => {
    const { view, source } = await openThread()
    served = [userMessage(1), reply]
    act(() => { source.drop(); source.open() })
    await waitFor(() => expect(view.result.current).toMatchObject({ text: 'All set.', streaming: false }))
  })

  it('settles when a hidden tab becomes visible again', async () => {
    const { view } = await openThread()
    setVisibility('hidden')
    served = [userMessage(1), reply]
    setVisibility('visible')
    await waitFor(() => expect(view.result.current).toMatchObject({ text: 'All set.', streaming: false }))
  })

  it('settles when its turn ends while the workspace works on another goal', async () => {
    const { view, source } = await openThread()
    client.setQueryData(managerKeys.list, { managers: [managerFixture({ id: 'w1', status: 'working', workingGoalIds: ['g1', 'g2'] })] })
    client.setQueryData(goalQueryKeys.messages('w1', 'g2'), { messages: [], hasMore: false })
    served = [userMessage(1), reply]
    act(() => source.emit('manager-change', JSON.stringify({ id: 'w1', manager: managerFixture({ id: 'w1', status: 'working', workingGoalIds: ['g2'] }) })))
    await waitFor(() => expect(view.result.current).toMatchObject({ streaming: false }))
    expect(client.getQueryState(goalQueryKeys.messages('w1', 'g2'))?.isInvalidated).toBe(false)
  })

  it('refocusing a window replaces a silent stream and leaves a live one alone', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(FakeEventSource.instances).toHaveLength(1)
    vi.setSystemTime(Date.now() + RETURN_SILENCE_MS + 1)
    act(() => { window.dispatchEvent(new Event('focus')) })
    expect(FakeEventSource.instances).toHaveLength(2)
  })
})

describe('useGlobalEvents — reconcile doctrine', () => {
  /** The keys a reconcile must reach. */
  function invalidatedKeys(spy: { mock: { calls: unknown[][] } }): unknown[] {
    return spy.mock.calls.map((call) => (call[0] as { queryKey: unknown }).queryKey)
  }

  it('does not reconcile on the first open — the queries are already fetching', () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const { source } = mount()

    source.open()

    expect(invalidate).not.toHaveBeenCalled()
  })

  it('refetches the authoritative endpoints on reconnect', async () => {
    client.setQueryData(managerKeys.approvals('global'), [])
    const { source } = mount()
    source.open()
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    // The socket dropped; EventSource retried it on its own and got back in. Whatever happened in
    // between never reached this client, so the cache is now a guess.
    await act(async () => { source.drop(); source.open() })

    expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining([
      queryKeys.runs.all, // covers the list and every detail under it
      // The cross-project index behind the global Tasks page. Nothing else here covers it: the
      // scoped caches hold one project, and this spans the workspace.
      workspaceQueryKeys.runsIndex,
      // All tasks' pages and counts: their own prefix, off the ⌘K index.
      workspaceQueryKeys.allTasks,
      queryKeys.todos,
      queryKeys.health, // the repo/branch chip — health is not on the stream (#369)
      queryKeys.worktrees, // the Resources panel's list/total (#483)
      workspaceQueryKeys.providerStatus,
      workspaceQueryKeys.skillsUpdateAll, // its poll stops once a check settles
      managerKeys.list,
      managerKeys.approvals('global'), // pending cards decided while this cockpit was disconnected
      ['run-history', 'default'],
      ['run-history-context', 'default'],
    ]))
  })

  it('refetches extension and chat configuration on reconnect (hosted has no WS replay)', () => {
    const { source } = mount()
    source.open()
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    source.drop()
    source.open()

    expect(invalidatedKeys(invalidate)).toContainEqual(['extensions'])
    // Other predicate-only invalidations run on reconnect too, so ask whether any of them covers it.
    const covered = invalidate.mock.calls.some(([filters]) =>
      filters !== undefined && !('queryKey' in filters) && filters.predicate?.({ queryKey: ['project-a', 'discord-inbound'] } as never) === true)
    expect(covered).toBe(true)
  })

  it('marks cached inactive project and transcript queries stale on reconnect', async () => {
    setApiScope('project-b')
    const projectAListKey = ['project-a', 'runs', 'list'] as const
    const projectAHistoryKey = ['run-history', 'project-a', 'run-1'] as const
    client.setQueryData(projectAListKey, [])
    client.setQueryData(projectAHistoryKey, { pages: [], pageParams: [] })
    const { source } = mount()
    source.open()
    source.drop()
    source.open()

    await waitFor(() => {
      expect(client.getQueryState(projectAListKey)?.isInvalidated).toBe(true)
      expect(client.getQueryState(projectAHistoryKey)?.isInvalidated).toBe(true)
    })
  })

  it('re-reads every routines read model on reconnect: a scheduled fire missed while away', async () => {
    const workspace = goalQueryKeys.routines('ws-a')
    const goal = goalQueryKeys.routines('ws-b', 'goal-1')
    client.setQueryData(workspace, { routines: [] })
    client.setQueryData(goal, { routines: [] })
    const { source } = mount()
    source.open()
    source.drop()
    source.open()

    await waitFor(() => {
      expect(client.getQueryState(workspace)?.isInvalidated).toBe(true)
      expect(client.getQueryState(goal)?.isInvalidated).toBe(true)
    })
  })

  it('flushes the queued run batch before reconnect reconciliation', async () => {
    const initial = deferredResponse()
    const reconciled = deferredResponse()
    vi.mocked(fetch).mockReturnValueOnce(initial.promise).mockReturnValueOnce(reconciled.promise)

    function RunsProbe() {
      useRuns()
      return null
    }

    render(
      <QueryClientProvider client={client}>
        <GlobalEventsProvider>
          <RunsProbe />
        </GlobalEventsProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const source = FakeEventSource.last
    source.open()
    await act(async () => initial.resolve(json([runRecord('r1', { status: 'queued' })])))
    await waitFor(() => expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.[0]?.status).toBe('queued'))

    source.emit('run', stampedRun(runRecord('r1', { status: 'running' })))
    source.drop()
    source.open()
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.[0]?.status).toBe('running')
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))

    // This event arrives after the authoritative request starts but before its older response
    // resolves. The batcher must hold it until the response has been applied.
    source.emit('run', stampedRun(runRecord('r1', { status: 'done' })))
    await act(async () => reconciled.resolve(json([runRecord('r1', { status: 'running' })])))
    await waitFor(() => expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.[0]?.status).toBe('done'))
    await new Promise((resolve) => setTimeout(resolve, RUN_EVENT_BATCH_MS + 10))
    expect(client.getQueryData<ApiRun[]>(queryKeys.runs.list())?.[0]?.status).toBe('done')
  })

  it('does not apply a queued todo snapshot over the authoritative reconcile response', async () => {
    const initial = deferredResponse()
    const reconciled = deferredResponse()
    const afterEvent = deferredResponse()
    vi.mocked(fetch)
      .mockReturnValueOnce(initial.promise)
      .mockReturnValueOnce(reconciled.promise)
      .mockReturnValueOnce(afterEvent.promise)

    function TodosProbe() {
      useTodos()
      return null
    }

    render(
      <QueryClientProvider client={client}>
        <GlobalEventsProvider>
          <TodosProbe />
        </GlobalEventsProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1))
    const source = FakeEventSource.last
    source.open()
    await act(async () => initial.resolve(json([{ id: 'todo-b', summary: 'authoritative' }])) )
    await waitFor(() => expect(client.getQueryData(queryKeys.todos)).toEqual([
      { id: 'todo-b', summary: 'authoritative' },
    ]))

    source.drop()
    source.open()
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2))
    source.emit('todos', JSON.stringify({
      project: BOOT,
      items: [{ id: 'todo-a', summary: 'stale stream snapshot' }],
    }))
    await act(async () => reconciled.resolve(json([{ id: 'todo-b', summary: 'authoritative' }])) )
    await waitFor(() => expect(client.getQueryData(queryKeys.todos)).toEqual([
      { id: 'todo-b', summary: 'authoritative' },
    ]))
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3))
    await act(async () => afterEvent.resolve(json([{ id: 'todo-b', summary: 'authoritative' }])) )
    await waitFor(() => expect(client.getQueryData(queryKeys.todos)).toEqual([
      { id: 'todo-b', summary: 'authoritative' },
    ]))
  })

  it('refetches when a hidden tab comes back', () => {
    const { source } = mount()
    source.open()
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    setVisibility('hidden')
    expect(invalidate).not.toHaveBeenCalled()

    // A phone that slept: the tab was frozen, no error handler ever ran, and the stream may have
    // been dead for an hour. What is on screen is about to be read as true.
    setVisibility('visible')
    expect(invalidatedKeys(invalidate)).toEqual(expect.arrayContaining([
      queryKeys.runs.all,
      // The cross-project index behind the global Tasks page — nothing else here covers it.
      workspaceQueryKeys.runsIndex,
      queryKeys.todos,
      queryKeys.health,
      queryKeys.worktrees,
      workspaceQueryKeys.providerStatus,
      ['run-history', 'default'],
      ['run-history-context', 'default'],
    ]))
  })

  it('reconciles ONCE when a tab comes back to a closed socket — on the reopened socket\'s open', () => {
    const { source } = mount()
    source.open()
    source.fail()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const runsReconciles = () =>
      invalidatedKeys(invalidate).filter((key) => JSON.stringify(key) === JSON.stringify(queryKeys.runs.all)).length

    setVisibility('hidden')
    setVisibility('visible')
    expect(FakeEventSource.instances).toHaveLength(2)
    expect(runsReconciles()).toBe(0)

    FakeEventSource.last.open()
    expect(runsReconciles()).toBe(1)
  })

  it('still reconciles once on a tab return when the reopened socket never opens', async () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    source.fail()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const runsReconciles = () =>
      invalidatedKeys(invalidate).filter((key) => JSON.stringify(key) === JSON.stringify(queryKeys.runs.all)).length

    setVisibility('hidden')
    setVisibility('visible')
    await act(async () => {
      await vi.advanceTimersByTimeAsync(RECONCILE_TIMEOUT_MS - 1)
    })
    expect(runsReconciles()).toBe(0)

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1)
    })
    expect(runsReconciles()).toBe(1)
  })

  it('reconciles ONCE on a bfcache restore', () => {
    const { source } = mount()
    source.open()
    act(() => {
      window.dispatchEvent(new Event('pagehide'))
    })
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    const event = new Event('pageshow')
    Object.defineProperty(event, 'persisted', { value: true })
    act(() => {
      window.dispatchEvent(event)
    })
    FakeEventSource.last.open()

    const runsReconciles = invalidatedKeys(invalidate).filter(
      (key) => JSON.stringify(key) === JSON.stringify(queryKeys.runs.all),
    ).length
    expect(runsReconciles).toBe(1)
  })

  it('stops listening for visibility once unmounted', () => {
    const { unmount, source } = mount()
    source.open()
    const invalidate = vi.spyOn(client, 'invalidateQueries')

    unmount()
    setVisibility('hidden')
    setVisibility('visible')

    expect(invalidate).not.toHaveBeenCalled()
  })
})

describe('useGlobalEvents — recovery', () => {
  it('leaves an ordinary drop to the browser', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()

    // readyState CONNECTING: EventSource is already retrying on its own backoff, and a second
    // stream racing it would be two connections and duplicate events.
    source.drop()
    act(() => void vi.advanceTimersByTime(30_000))

    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('rebuilds a stream the browser gave up on', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()

    // What a restarting server produces: the request is answered with a non-2xx, EventSource closes
    // for good, and nothing would ever reopen it — the cockpit would look live showing stale state.
    source.fail()
    expect(FakeEventSource.instances).toHaveLength(1)

    act(() => void vi.advanceTimersByTime(3_000))
    expect(FakeEventSource.instances).toHaveLength(2)

    // And the rebuilt stream is a reconnect: its open reconciles.
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    FakeEventSource.last.open()
    expect(invalidate).toHaveBeenCalled()
  })

  it('does not reopen after unmount', () => {
    vi.useFakeTimers()
    const { unmount, source } = mount()
    source.fail()
    unmount()

    act(() => void vi.advanceTimersByTime(30_000))
    expect(FakeEventSource.instances).toHaveLength(1)
  })

  it('reopens a dead stream immediately when the tab comes back, without waiting out the backoff', () => {
    vi.useFakeTimers()
    const { source } = mount()
    source.open()
    source.fail()

    setVisibility('visible')

    expect(FakeEventSource.instances).toHaveLength(2)
    expect(FakeEventSource.last.readyState).toBe(0)

    // The pending backoff must not then build a third one on top.
    act(() => void vi.advanceTimersByTime(30_000))
    expect(FakeEventSource.instances).toHaveLength(2)
  })
})

describe('GlobalEventsProvider', () => {
  it('mounts one stream for the whole tree and publishes usage to it', () => {
    function Probe() {
      const all = useUsage()
      const one = useRunUsage('r1')
      return <output data-testid="probe">{`${Object.keys(all).join(',')}|${one?.cpuPct ?? '-'}`}</output>
    }

    const view = render(
      <QueryClientProvider client={client}>
        <GlobalEventsProvider>
          <Probe />
          <Probe />
        </GlobalEventsProvider>
      </QueryClientProvider>,
    )

    // Two consumers, one connection.
    expect(FakeEventSource.instances).toHaveLength(1)
    expect(view.getAllByTestId('probe')[0]?.textContent).toBe('|-')

    FakeEventSource.last.emit('usage', JSON.stringify({ project: BOOT, usage: { r1: SAMPLE } }))

    for (const probe of view.getAllByTestId('probe')) {
      expect(probe.textContent).toBe('r1|12')
    }
  })

  it('renders outside a provider as an idle cockpit, not a crash', () => {
    function Probe() {
      return <output data-testid="probe">{`${Object.keys(useUsage()).length}${useRunUsage('r1') ? '!' : ''}`}</output>
    }
    // Telemetry must never be the reason a tree fails to render.
    const view = render(<Probe />)
    expect(view.getByTestId('probe').textContent).toBe('0')
  })
})


it.each(['event', 'reconnect', 'visibility'])('discards old project/tracker requests after %s', async trigger => {
  const keys = [workspaceQueryKeys.projects, ['tracker', BOOT, 'association']] as const
  const controls = keys.map((queryKey) => {
    let resolveOld!: (value: string) => void
    const old = new Promise<string>((resolve) => { resolveOld = resolve })
    const read = vi.fn().mockReturnValueOnce(old).mockResolvedValue('new')
    const observer = new QueryObserver(client, { queryKey, queryFn: read })
    const unsubscribe = observer.subscribe(() => {})
    return { queryKey, read, resolveOld, unsubscribe }
  })
  try {
    const { source } = mount()
    if (trigger === 'event') source.emit('tracker-changed', JSON.stringify({ project: BOOT }))
    else if (trigger === 'reconnect') { source.open(); source.drop(); source.open() }
    else { setVisibility('hidden'); setVisibility('visible') }
    await waitFor(() => controls.forEach(({ read }) => expect(read).toHaveBeenCalledTimes(2)))
    await act(async () => controls.forEach(({ resolveOld }) => resolveOld('old')))
    controls.forEach(({ queryKey }) => expect(client.getQueryData(queryKey)).toBe('new'))
  } finally { controls.forEach(({ unsubscribe }) => unsubscribe()) }
})


describe('worktree lifecycle SSE invalidations', () => {
  const identity = '11111111-1111-4111-8111-111111111111'
  it('validates payloads, marks only the matching project stale, and never seeds output', async () => {
    vi.useFakeTimers()
    const activeKey = lifecycleQueryKeys.operation(identity)
    const otherKey = lifecycleQueryKeys.operation(identity, 'other-project')
    client.setQueryData(activeKey, {operation:'active'})
    client.setQueryData(otherKey, {operation:'other'})
    const {source} = mount()
    source.emit('worktree-lifecycle', JSON.stringify({projectId:BOOT,worktreeId:'invalid',revision:1}))
    await act(async () => { await vi.advanceTimersByTimeAsync(110) })
    expect(client.getQueryState(activeKey)?.isInvalidated).toBe(false)
    source.emit('worktree-lifecycle', JSON.stringify({projectId:'other-project',worktreeId:identity,operationId:identity,revision:1}))
    await act(async () => { await vi.advanceTimersByTimeAsync(110) })
    expect(client.getQueryState(activeKey)?.isInvalidated).toBe(false)
    expect(client.getQueryState(otherKey)?.isInvalidated).toBe(true)
    source.emit('worktree-lifecycle', JSON.stringify({projectId:BOOT,worktreeId:identity,operationId:identity,revision:2}))
    await act(async () => { await vi.advanceTimersByTimeAsync(110) })
    expect(client.getQueryState(activeKey)?.isInvalidated).toBe(true)
    expect(client.getQueryData(lifecycleQueryKeys.output(identity))).toBeUndefined()
  })
  it('cancels staged output refresh when the global stream unmounts', async () => {
    vi.useFakeTimers()
    const key = lifecycleQueryKeys.operation(identity)
    client.setQueryData(key, {operation:'active'})
    const {source,unmount} = mount()
    source.emit('worktree-lifecycle', JSON.stringify({projectId:BOOT,worktreeId:identity,revision:2}))
    unmount()
    await act(async () => { await vi.advanceTimersByTimeAsync(1100) })
    expect(client.getQueryState(key)?.isInvalidated).toBe(false)
  })
})

describe('useGlobalEvents — artifacts', () => {
  const artifact = (name: string, updatedAt = '2026-10-22T10:00:00.000Z') => ({
    name,
    kind: 'html' as const,
    title: name,
    size: 10,
    updatedAt,
  })
  const frame = (runId: string, names: string[], project: string | undefined = BOOT) =>
    JSON.stringify({ type: 'artifacts', runId, artifacts: names.map((name) => artifact(name)), truncated: false, project })

  it('replaces the cached listing for that run — never merges', () => {
    client.setQueryData(queryKeys.runs.artifacts('r1'), { artifacts: [artifact('old.html')], truncated: true })
    const { source } = mount()

    source.emit('artifacts', frame('r1', ['demo.html', 'notes.md']))

    expect(client.getQueryData(queryKeys.runs.artifacts('r1'))).toEqual({
      artifacts: [artifact('demo.html'), artifact('notes.md')],
      truncated: false,
    })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('keeps the kept versions, and patches an impact control showing that run', () => {
    client.setQueryData(queryKeys.runs.artifacts('r1'), { artifacts: [], truncated: false })
    const subject = {
      run: { id: 'r1', status: 'running', title: 't', createdAt: '2026-10-22T10:00:00.000Z' },
      subject: { kind: 'pr', number: 12, headSha: 'abc' },
      artifacts: [],
      truncated: false,
      stale: false,
    }
    const other = { ...subject, run: { ...subject.run, id: 'r2' } }
    client.setQueryData(queryKeys.runs.impactSubject('pr:12'), subject)
    client.setQueryData(queryKeys.runs.impactSubject('pr:13'), other)
    const { source } = mount()
    const versions = [{ version: 1, updatedAt: '2026-10-22T10:00:00.000Z', files: ['impact.html'] }]
    source.emit(
      'artifacts',
      JSON.stringify({ type: 'artifacts', runId: 'r1', artifacts: [artifact('impact.html')], truncated: false, versions, project: BOOT }),
    )

    expect(client.getQueryData(queryKeys.runs.artifacts('r1'))).toEqual({ artifacts: [artifact('impact.html')], truncated: false, versions })
    expect(client.getQueryData(queryKeys.runs.impactSubject('pr:12'))).toEqual({ ...subject, artifacts: [artifact('impact.html')], versions })
    expect(client.getQueryData(queryKeys.runs.impactSubject('pr:13'))).toEqual(other)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('creates no cache for a run nobody opened, and ignores another project', () => {
    client.setQueryData(queryKeys.runs.artifacts('r1'), { artifacts: [], truncated: false })
    const { source } = mount()

    source.emit('artifacts', frame('r2', ['demo.html']))
    source.emit('artifacts', frame('r1', ['demo.html'], 'some-other-project'))
    source.emit('artifacts', '{not json')

    expect(client.getQueryData(queryKeys.runs.artifacts('r2'))).toBeUndefined()
    expect(client.getQueryData(queryKeys.runs.artifacts('r1'))).toEqual({ artifacts: [], truncated: false })
  })

  it('marks the project Assets page stale for its own project only (Phase 3)', () => {
    client.setQueryData(queryKeys.runs.projectAssets, { assets: [], truncated: false })
    const { source } = mount()
    const state = () => client.getQueryState(queryKeys.runs.projectAssets)

    source.emit('artifacts', frame('r1', ['demo.html'], 'some-other-project'))
    expect(state()?.isInvalidated).toBe(false)

    source.emit('artifacts', frame('r1', ['demo.html']))
    expect(state()?.isInvalidated).toBe(true)
  })
})
