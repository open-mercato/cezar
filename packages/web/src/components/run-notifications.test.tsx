import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, cleanup, render } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { managerKeys } from '@/api/managers'
import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import type { RunRecord, RunStatus, WorkspaceUiState } from '@open-mercato/cezar-api-client'
import { RunNotifications } from './run-notifications'

/** A sign-in park: the wait that still needs the user (a turn-end park is off, `isOffPark`). */
const SIGN_IN = { kind: 'auth' as const, provider: 'claude' as const, profileId: 'main', at: '2026-07-14T05:00:00.000Z' }


/**
 * The notification trigger's wiring (R6 Step 1.7): cache observation → Notification.
 *
 * UNIT-PINNED ON PURPOSE: the `Notification` constructor is stubbed. Headless Chromium has the
 * API but never displays anything and Playwright cannot observe a constructed notification, so
 * an e2e assertion would be a stub test with extra steps — the honest pin is here, against the
 * real cache-subscription path (`setQueryData` is exactly what the SSE layer calls).
 */

let clients: QueryClient[] = []

/** The toggle lives in the GLOBAL ui-state since step 3.5 — seed the workspace key, which is
 *  the only one `RunNotifications` reads. */
function makeClient(uiState: WorkspaceUiState): QueryClient {
  const client = createQueryClient()
  client.setQueryData(workspaceQueryKeys.uiState, uiState)
  clients.push(client)
  return client
}

function run(over: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'r1',
    title: 'Normalize the agent-event protocol',
    workflow: 'default',
    task: 'normalize the protocol',
    status: 'running',
    createdAt: '2026-07-14T10:00:00.000Z',
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...over,
  }
}

/** A Notification stand-in: records constructions, throws never. */
function stubNotification(permission: NotificationPermission = 'granted') {
  const constructed: Array<{ title: string; options?: NotificationOptions; onclick?: () => void; closed?: boolean }> = []
  function FakeNotification(this: { onclick?: () => void; close: () => void }, title: string, options?: NotificationOptions) {
    const entry: (typeof constructed)[number] = { title, options }
    constructed.push(entry)
    Object.defineProperty(entry, 'onclick', { get: () => this.onclick, enumerable: false })
    this.close = () => {
      entry.closed = true
    }
  }
  ;(FakeNotification as unknown as { permission: string }).permission = permission
  vi.stubGlobal('Notification', FakeNotification)
  return constructed
}

/** Same override pattern as global-events.test.tsx; the own property is removed in afterEach. */
function hideTab(hidden = true) {
  Object.defineProperty(document, 'visibilityState', {
    value: hidden ? 'hidden' : 'visible',
    configurable: true,
  })
}

function Where() {
  return <output data-testid="where">{useLocation().pathname}</output>
}

/** Mount the trigger, seed the run list, then apply the same patch the SSE layer would. */
function mount(uiState: WorkspaceUiState, seed: RunRecord[]) {
  // Queries would otherwise fire real fetches for ui-state/runs — keep them honestly pending.
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  const client = makeClient(uiState)
  client.setQueryData(queryKeys.runs.list(), seed)
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/p/x/queue']}>
        <RunNotifications />
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const where = () => document.querySelector('[data-testid=where]')?.textContent
  const patch = (runs: RunRecord[]) => act(() => client.setQueryData(queryKeys.runs.list(), runs))
  return { client, patch, where }
}

afterEach(() => {
  cleanup()
  for (const client of clients) client.clear()
  clients = []
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  // Drop the visibility override so the next test starts from happy-dom's own 'visible'.
  delete (document as unknown as Record<string, unknown>).visibilityState
})

describe('RunNotifications', () => {
  it('clicking a notification focuses the window, opens that run and closes it (#1761)', () => {
    const constructed = stubNotification('granted')
    const focus = vi.spyOn(window, 'focus').mockImplementation(() => {})
    hideTab()
    const { patch, where } = mount({ notifications: { enabled: true } }, [run({ status: 'running' })])
    patch([run({ status: 'review' })])

    act(() => constructed[0]?.onclick?.())

    expect(focus).toHaveBeenCalled()
    expect(where()).toBe('/tasks/r1')
    expect(constructed[0]?.closed).toBe(true)
  })

  it('notifies when a run enters a sign-in wait while the tab is hidden', () => {
    const constructed = stubNotification('granted')
    hideTab()
    const { patch } = mount({ notifications: { enabled: true } }, [run({ status: 'running' })])

    patch([run({ status: 'waiting', parked: SIGN_IN })])

    expect(constructed).toEqual([
      {
        title: 'Normalize the agent-event protocol',
        options: { body: 'Task sign-in needed', tag: 'cezar-run-r1' },
      },
    ])
  })

  it('review and failed transitions notify too — one per run, tagged for replacement', () => {
    const constructed = stubNotification('granted')
    hideTab()
    const { patch } = mount({ notifications: { enabled: true } }, [
      run({ id: 'a', status: 'running' }),
      run({ id: 'b', status: 'running' }),
    ])

    patch([run({ id: 'a', status: 'review' }), run({ id: 'b', status: 'failed' })])

    expect(constructed.map((n) => [n.options?.tag, n.options?.body])).toEqual([
      ['cezar-run-a', 'Task needs review'],
      ['cezar-run-b', 'Task failed'],
    ])
  })

  it('the seeded list never notifies — a run already waiting at mount is the dot’s job', () => {
    const constructed = stubNotification('granted')
    hideTab()
    mount({ notifications: { enabled: true } }, [run({ status: 'waiting', parked: SIGN_IN })])
    expect(constructed).toEqual([])
  })

  it('the toggle gates: disabled (and the default OFF) stays silent', () => {
    const constructed = stubNotification('granted')
    hideTab()
    for (const uiState of [{}, { notifications: { enabled: false } }] as WorkspaceUiState[]) {
      const { patch } = mount(uiState, [run({ status: 'running' })])
      patch([run({ status: 'waiting', parked: SIGN_IN })])
    }
    expect(constructed).toEqual([])
  })

  it('a visible tab stays silent', () => {
    const constructed = stubNotification('granted')
    hideTab(false)
    const { patch } = mount({ notifications: { enabled: true } }, [run({ status: 'running' })])
    patch([run({ status: 'waiting', parked: SIGN_IN })])
    expect(constructed).toEqual([])
  })

  it('permission denied degrades to silence — no construction, no throw', () => {
    const constructed = stubNotification('denied')
    hideTab()
    const { patch } = mount({ notifications: { enabled: true } }, [run({ status: 'running' })])
    patch([run({ status: 'waiting', parked: SIGN_IN })])
    expect(constructed).toEqual([])
  })

  it('no Notification API at all degrades to silence', () => {
    vi.stubGlobal('Notification', undefined)
    hideTab()
    const { patch } = mount({ notifications: { enabled: true } }, [run({ status: 'running' })])
    expect(() => patch([run({ status: 'waiting', parked: SIGN_IN })])).not.toThrow()
  })

  it('a constructor that throws (Android Chrome) is swallowed — the courtesy never crashes the app', () => {
    hideTab()
    const Throwing = vi.fn(() => {
      throw new Error('Use ServiceWorkerRegistration.showNotification() instead.')
    })
    ;(Throwing as unknown as { permission: string }).permission = 'granted'
    vi.stubGlobal('Notification', Throwing)
    const { patch } = mount({ notifications: { enabled: true } }, [run({ status: 'running' })])
    expect(() => patch([run({ status: 'waiting', parked: SIGN_IN })])).not.toThrow()
    expect(Throwing).toHaveBeenCalledOnce()
  })

  it('statuses are tracked while disabled, so enabling later never replays old transitions', async () => {
    const constructed = stubNotification('granted')
    hideTab()
    const { client, patch } = mount({ notifications: { enabled: false } }, [
      run({ status: 'running' }),
    ])

    // The transition happens with the toggle off…
    patch([run({ status: 'waiting', parked: SIGN_IN })])
    expect(constructed).toEqual([])

    // …then the user enables (Settings PUT lands in the same cache). The macrotask flush lets
    // the query observer's deferred notification re-render the component with the new flag.
    act(() => client.setQueryData(workspaceQueryKeys.uiState, { notifications: { enabled: true } }))
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)))

    // A token tick re-announces the unchanged waiting state — still no notification, because
    // the transition was observed (and remembered) while the toggle was off.
    patch([run({ status: 'waiting', parked: SIGN_IN, tokensUsed: 42 })])
    expect(constructed).toEqual([])

    // A REAL new transition after enabling does notify.
    patch([run({ status: 'running', tokensUsed: 50 })])
    patch([run({ status: 'review', tokensUsed: 51 })])
    expect(constructed.map((n) => n.options?.body)).toEqual(['Task needs review'])
  })

  it('ignores unrelated cache updates (a detail query moving is not the run list)', () => {
    const constructed = stubNotification('granted')
    hideTab()
    const { client } = mount({ notifications: { enabled: true } }, [run({ status: 'running' })])
    act(() => client.setQueryData(queryKeys.runs.detail('r1'), run({ status: 'waiting', parked: SIGN_IN })))
    expect(constructed).toEqual([])
  })
})

describe('a click on a notification', () => {
  function stubClickable() {
    const made: Array<{ title: string; onclick: (() => void) | null; close: () => void }> = []
    function FakeNotification(this: { title: string; onclick: (() => void) | null; close: () => void }, title: string) {
      this.title = title
      this.onclick = null
      this.close = vi.fn()
      made.push(this)
    }
    ;(FakeNotification as unknown as { permission: string }).permission = 'granted'
    vi.stubGlobal('Notification', FakeNotification)
    return made
  }

  afterEach(() => history.replaceState(null, '', '/'))

  it('opens a manager’s chat, and only once with the server raising the OS one', () => {
    const made = stubClickable()
    vi.spyOn(window, 'focus').mockImplementation(() => {})
    hideTab()
    const manager = { id: 'm1', name: 'Release watcher', pendingActions: 0, pendingQuestions: 0, important: 0, unread: 0 }
    const { client, where } = mount({ notifications: { enabled: true } }, [])
    act(() => client.setQueryData(managerKeys.list, { managers: [manager] }))
    act(() => client.setQueryData(managerKeys.list, { managers: [{ ...manager, pendingActions: 1 }] }))
    expect(made.map((n) => n.title)).toEqual(['Release watcher'])
    act(() => made[0]!.onclick!())
    expect(where()).toBe('/manager/m1')

    // A local cockpit's server notifies the OS itself; the tab must not double it.
    act(() => client.setQueryData(queryKeys.health, { capabilities: { managerSystemNotifications: true } }))
    act(() => client.setQueryData(managerKeys.list, { managers: [{ ...manager, pendingActions: 2 }] }))
    expect(made).toHaveLength(1)
  })

  it('raises the disk guard warning once when it appears, and opens Settings → Worktrees', () => {
    const made = stubClickable()
    vi.spyOn(window, 'focus').mockImplementation(() => {})
    hideTab()
    const { client, where } = mount({ notifications: { enabled: true } }, [])
    const health = (guardWarning?: string) => ({
      capabilities: {},
      disk: { freeBytes: 0, totalBytes: 1, level: 'ok', ...(guardWarning ? { guardWarning } : {}) },
    })
    act(() => client.setQueryData(queryKeys.health, health()))
    act(() => client.setQueryData(queryKeys.health, health('Disk almost full — 21.0 GB in task worktrees')))
    act(() => client.setQueryData(queryKeys.health, health('Disk almost full — 21.0 GB in task worktrees')))
    expect(made.map((n) => n.title)).toEqual(['Disk almost full'])
    act(() => made[0]!.onclick!())
    expect(where()).toBe('/settings/global/behaviour')
  })

  it('a disk guard warning already showing at the first observation stays silent', () => {
    const made = stubClickable()
    hideTab()
    const { client } = mount({ notifications: { enabled: true } }, [])
    act(() => client.setQueryData(queryKeys.health, { capabilities: {}, disk: { freeBytes: 0, totalBytes: 1, level: 'ok', guardWarning: 'Disk almost full — 1.0 GB in task worktrees' } }))
    expect(made).toHaveLength(0)
  })
})

// Type-level guard: the statuses this suite drives are real RunStatus members.
const _statuses: RunStatus[] = ['running', 'waiting', 'review', 'failed']
void _statuses
