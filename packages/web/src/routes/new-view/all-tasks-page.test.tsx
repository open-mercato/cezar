import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RunIndexEntry, RunsIndexCounts, RunsIndexResponse } from '@open-mercato/cezar-api-client'

const mocks = vi.hoisted(() => ({
  pages: {} as Record<string, RunsIndexResponse>,
  calls: [] as unknown[],
  phone: false,
  toasts: [] as { message: string; tone?: string; action?: { label: string; onClick?: () => void } }[],
  hook: {} as Record<string, unknown>,
  fetchNextPage: vi.fn(),
  refresh: vi.fn(async () => {}),
  reopen: vi.fn(async () => ({})),
}))

vi.mock('@/api/queries', () => ({
  useRunsIndexPages: (query: { state?: string }, enabled = true) => {
    mocks.calls.push(query)
    const page = enabled ? mocks.pages[query.state ?? 'all'] : undefined
    const hook = (query as { limit?: string }).limit === '8' ? {} : mocks.hook
    return { data: page ? { pages: [page] } : undefined, isPending: false, isError: false, error: null, hasNextPage: false, isFetchingNextPage: false, fetchNextPage: mocks.fetchNextPage, refetch: vi.fn(), ...hook }
  },
  useProjects: () => ({ data: { projects: [{ id: 'shop', name: 'Storefront', repoUrl: 'https://github.com/acme/shop' }] } }),
  rememberReferenceStatuses: () => {},
  refreshAllTasks: mocks.refresh,
}))
vi.mock('@/api/client', () => ({ bulkRunAction: vi.fn(async () => ({ results: [] })), continueProjectRun: mocks.reopen }))
vi.mock('./task-hand-off', () => ({ TaskHandOffButton: () => <button type="button">Hand off…</button> }))
vi.mock('@tanstack/react-query', async (original) => ({ ...(await original<typeof import('@tanstack/react-query')>()), useQueryClient: () => ({ invalidateQueries: vi.fn() }) }))
vi.mock('./workspace-index', () => ({ useWorkspaceIndex: () => ({ workspaces: [], goals: new Map(), routines: new Map(), loading: false, confirmedEmpty: false }) }))
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, subtitle, actions, children }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode }) => <main><h1>{title}</h1><p>{subtitle}</p>{actions}{children}</main>,
  useNewViewPhone: () => mocks.phone,
}))
vi.mock('@/components/reference-conflict-action', () => ({ TaskReferenceChip: ({ reference }: { reference: { number?: number } }) => <span>#{reference.number}</span> }))
vi.mock('@/components/ui/toaster', () => ({ toast: (message: string, opts: { tone?: string; action?: { label: string; onClick?: () => void } } = {}) => { mocks.toasts.push({ message, ...(opts.tone ? { tone: opts.tone } : {}), ...(opts.action ? { action: opts.action } : {}) }); return 1 } }))
vi.mock('@/components/reference-status', () => ({ ReferenceStatusProvider: ({ children }: { children: ReactNode }) => <>{children}</> }))

import { AllTasksPage, rowActionKinds, useRowActions } from './all-tasks-page'

/** A sign-in park: the wait that still needs the user (a turn-end park is off, `isOffPark`). */
const SIGN_IN = { kind: 'auth' as const, provider: 'claude' as const, profileId: 'main', at: '2026-07-14T05:00:00.000Z' }


const counts = (over: Partial<RunsIndexCounts> = {}): RunsIndexCounts => ({ all: 3, needs: 1, running: 1, queued: 0, failed: 0, code: 1, ...over })
const run = (id: string, extra: Partial<RunIndexEntry> = {}): RunIndexEntry => ({
  projectId: 'shop', id, title: `Synthetic ${id}`, status: 'done', taskState: 'done', archived: false, workflow: 'quick-task',
  createdAt: new Date().toISOString(), lastActivityAt: new Date().toISOString(), ...extra,
})
const page = (runs: RunIndexEntry[], over: Partial<RunsIndexResponse> = {}): RunsIndexResponse => ({ runs, referenceStatuses: {}, perProjectLimit: 0, truncated: [], counts: counts(), nextCursor: null, hasMore: false, ...over })

afterEach(() => {
  cleanup()
  mocks.pages = {}
  mocks.calls = []
  mocks.phone = false
  mocks.toasts = []
  mocks.hook = {}
  mocks.fetchNextPage.mockClear()
  mocks.reopen.mockClear()
})

function Where() {
  const location = useLocation()
  return <output data-testid="where">{`${location.pathname}${location.search}`}</output>
}
const open = (url = '/w/tasks') => render(
  <MemoryRouter initialEntries={[url]}>
    <Routes>
      <Route path="/w/tasks" element={<><AllTasksPage /><Where /></>} />
      <Route path="*" element={<Where />} />
    </Routes>
  </MemoryRouter>,
)
const where = () => screen.getByTestId('where').textContent

describe('AllTasksPage', () => {
  it('puts waiting rows in a Needs you strip above the days, with a quiet goal label and server tab counts', () => {
    const waiting = run('ask', { status: 'waiting', parked: SIGN_IN, taskState: 'waiting_on_you', goal: { id: 'g1', title: 'Faster checkout' } })
    mocks.pages.all = page([run('busy', { status: 'running', taskState: 'in_progress', runner: 'claude', agentProfileName: 'Work', model: 'opus' }), waiting, run('done')])
    mocks.pages.needs = page([waiting])
    open()

    const strip = screen.getByRole('region', { name: 'Needs you' })
    expect(within(strip).getByText('Synthetic ask')).toBeTruthy()
    expect(within(strip).getByText('Faster checkout')).toBeTruthy()
    const today = screen.getByRole('region', { name: 'Today' })
    expect(within(today).queryByText('Synthetic ask')).toBeNull()
    // Agent and model only on the running row.
    expect(within(today).getByText(/Work · opus/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Needs you 1/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /Code changes 1/ })).toBeTruthy()
  })

  it('unfolds a dispatch tree from its N tasks link', () => {
    mocks.pages.all = page([run('lead'), run('kid', { dispatch: { rootRunId: 'lead', parentRunId: 'lead' } })])
    open()
    expect(screen.queryByText('Synthetic kid')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '2 tasks' }))
    expect(screen.getByText('Synthetic kid')).toBeTruthy()
  })

  it('sends tab, search and filters to the server and shows removable chips only when set', () => {
    mocks.pages.failed = page([])
    open('/w/tasks?tab=failed&q=coupon&project=shop')
    expect(mocks.calls).toContainEqual(expect.objectContaining({ state: 'failed', q: 'coupon', project: 'shop' }))
    expect(screen.getByText('Storefront')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Remove project Storefront' })).toBeTruthy()
    expect(screen.getByText(/Nothing matches/)).toBeTruthy()
  })

  it('lists one Code changes row per PR with its state and CI', () => {
    mocks.pages.code = page([run('pr', { prNumber: 41 })], { referenceStatuses: { shop: { prs: { 41: 'changes-requested' }, issues: {}, prChecks: { 41: 'failing' } } } })
    open('/w/tasks?tab=code')
    const row = screen.getByText('Synthetic pr').closest('[data-slot="all-tasks-code-row"]') as HTMLElement
    expect(within(row).getByText(/Changes requested/)).toBeTruthy()
    expect(within(row).getByText('✕ checks')).toBeTruthy()
  })
})

describe('row actions', () => {
  it('offers Answer, Retry (failed only), Cancel or Continue, then Open', () => {
    expect(rowActionKinds('waiting_on_you').map((action) => action.kind)).toEqual(['answer', 'open'])
    expect(rowActionKinds('failed').map((action) => action.kind)).toEqual(['retry', 'open'])
    expect(rowActionKinds('in_progress').map((action) => action.kind)).toEqual(['cancel', 'open'])
    expect(rowActionKinds('done').map((action) => action.kind)).toEqual(['continue', 'open'])
    expect(rowActionKinds('cancelled').map((action) => action.kind)).toEqual(['continue', 'open'])
  })

  it('cancels only after the Undo window, and Undo takes it back', async () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn(async () => ({ results: [] }))
      const { result } = renderHook(() => useRowActions(() => {}, send as never, vi.fn() as never))
      act(() => result.current.cancel(run('busy')))
      expect(result.current.cancelled.has('shop/busy')).toBe(true)
      await act(async () => { vi.advanceTimersByTime(5_000) })
      expect(send).toHaveBeenCalledWith('cancel', ['busy'], 'shop')

      send.mockClear()
      act(() => result.current.cancel(run('other')))
      const undo = mocks.toasts.at(-1)?.action
      expect(undo?.label).toBe('Undo')
      act(() => undo!.onClick!())
      expect(result.current.cancelled.has('shop/other')).toBe(false)
      await act(async () => { vi.advanceTimersByTime(5_000) })
      expect(send).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('sends a Cancel the user did not undo even after the page unmounts', async () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn(async () => ({ results: [{ id: 'left', status: 'ok' as const }] }))
      const { result, unmount } = renderHook(() => useRowActions(() => {}, send as never, vi.fn() as never))
      act(() => result.current.cancel(run('left')))
      unmount()
      await act(async () => { vi.advanceTimersByTime(5_000) })
      expect(send).toHaveBeenCalledWith('cancel', ['left'], 'shop')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows a per-run failure from the bulk response', async () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn(async () => ({ results: [{ id: 'stuck', status: 'skipped' as const, reason: 'already finished' }] }))
      const { result } = renderHook(() => useRowActions(() => {}, send as never, vi.fn() as never))
      act(() => result.current.cancel(run('stuck')))
      await act(async () => { vi.advanceTimersByTime(5_000) })
      await act(async () => {})
      expect(mocks.toasts.at(-1)).toMatchObject({ message: 'Could not cancel “Synthetic stuck”: already finished', tone: 'danger' })
      expect(result.current.cancelled.has('shop/stuck')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('AllTasksPage states and actions', () => {
  it('shows the error state when the first load fails, with a Try again', () => {
    mocks.hook = { isError: true, error: new Error('server is down') }
    open()
    expect(screen.getByText('Tasks did not load')).toBeTruthy()
    expect(screen.getByText('server is down')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('keeps the loaded list when a refetch fails', () => {
    mocks.pages.all = page([run('kept')])
    mocks.hook = { isError: true, error: new Error('blip') }
    open()
    expect(screen.queryByText('Tasks did not load')).toBeNull()
    expect(screen.getByText('Synthetic kept')).toBeTruthy()
  })

  it('hover Retry on a failed row reopens the run', async () => {
    mocks.pages.all = page([run('broke', { status: 'failed', taskState: 'failed' })])
    open()
    const row = screen.getAllByText('Synthetic broke')[0]!.closest('[data-slot="all-tasks-row"]') as HTMLElement
    await act(async () => { fireEvent.click(within(row).getByRole('button', { name: 'Retry' })) })
    expect(mocks.reopen).toHaveBeenCalledWith('shop', 'broke')
    expect(mocks.toasts.at(-1)?.message).toBe('Retrying “Synthetic broke”')
  })

  it('Continue on a finished row opens the task page instead of retrying', () => {
    mocks.pages.all = page([run('finished')])
    open()
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
    expect(mocks.reopen).not.toHaveBeenCalled()
    expect(where()).toBe('/w/tasks/shop/finished')
  })

  it('loads the next page when the sentinel scrolls into view', () => {
    const observed: { callback: IntersectionObserverCallback }[] = []
    class FakeObserver {
      constructor(callback: IntersectionObserverCallback) { observed.push({ callback }) }
      observe() {}
      disconnect() {}
    }
    vi.stubGlobal('IntersectionObserver', FakeObserver)
    try {
      mocks.pages.all = page([run('first')], { hasMore: true, nextCursor: 'c1' })
      mocks.hook = { hasNextPage: true }
      open()
      expect(screen.queryByText(/That's everything/)).toBeNull()
      act(() => observed.at(-1)!.callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver))
      expect(mocks.fetchNextPage).toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("says That's everything once the last page loaded, counting top-level rows only", () => {
    mocks.pages.all = page([run('lead'), run('kid', { dispatch: { rootRunId: 'lead', parentRunId: 'lead' } }), run('solo')])
    open()
    expect(screen.getByText(/That's everything · 2 tasks/)).toBeTruthy()
  })

  it('lifts a tree into Needs you when a dispatch child waits, with that child shown', () => {
    const lead = run('lead', { status: 'running', taskState: 'in_progress' })
    const kid = run('kid', { status: 'waiting', parked: SIGN_IN, taskState: 'waiting_on_you', dispatch: { rootRunId: 'lead', parentRunId: 'lead' } })
    mocks.pages.all = page([lead, kid])
    mocks.pages.needs = page([lead, kid])
    open()
    const strip = screen.getByRole('region', { name: 'Needs you' })
    expect(within(strip).getByText('Synthetic lead')).toBeTruthy()
    expect(within(strip).getByText('Synthetic kid')).toBeTruthy()
  })

  it('lets the user collapse a tree a search opened, and show all its children', () => {
    mocks.pages.all = page([
      run('lead'),
      run('match', { title: 'Synthetic coupon fix', dispatch: { rootRunId: 'lead', parentRunId: 'lead' } }),
      run('other', { dispatch: { rootRunId: 'lead', parentRunId: 'lead' } }),
    ])
    open('/w/tasks?q=coupon')
    expect(screen.getByText('Synthetic coupon fix')).toBeTruthy()
    expect(screen.queryByText('Synthetic other')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Show all 2 dispatched tasks' }))
    expect(screen.getByText('Synthetic other')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /3 tasks/ }))
    expect(screen.queryByText('Synthetic coupon fix')).toBeNull()
  })

  it('says how busy the slots are on a queued row', () => {
    mocks.pages.queued = page([run('wait', { status: 'queued', taskState: 'queued' })], { slots: { busy: 4, total: 4 } })
    open('/w/tasks?tab=queued')
    expect(screen.getByText('Waits for a free slot (4 of 4 busy)')).toBeTruthy()
  })

  it('drops the All goals pill once the workspace filter changes', () => {
    mocks.pages.all = page([])
    open('/w/tasks?from=ws1~g1&ws=ws1')
    fireEvent.click(screen.getByRole('button', { name: 'Remove workspace ws1' }))
    expect(where()).not.toContain('from=')
  })

  it('does not take a PR number that names another repository into Code changes', () => {
    mocks.pages.code = page([run('elsewhere', { prRefs: [{ number: 9, url: 'https://github.com/other/lib/pull/9', origin: 'created', at: new Date().toISOString() }] })], { referenceStatuses: { shop: { prs: { 9: 'merged' }, issues: {} } } })
    open('/w/tasks?tab=code')
    const row = screen.getByText('Synthetic elsewhere').closest('[data-slot="all-tasks-code-row"]') as HTMLElement
    expect(within(row).queryByText(/Merged/)).toBeNull()
  })

  it('shows a task once on Code changes even when two pages both carry it', () => {
    mocks.pages.code = { ...page([run('moved', { prNumber: 7 })]), runs: [run('moved', { prNumber: 7 }), run('moved', { prNumber: 7 })] }
    open('/w/tasks?tab=code')
    expect(screen.getAllByText('Synthetic moved')).toHaveLength(1)
  })

  it('offers "All N that need you" only when the strip does not already show them all', () => {
    const lead = run('lead', { status: 'running', taskState: 'in_progress' })
    const kids = ['a', 'b', 'c'].map((id) => run(`kid-${id}`, { status: 'waiting', parked: SIGN_IN, taskState: 'waiting_on_you', dispatch: { rootRunId: 'lead', parentRunId: 'lead' } }))
    mocks.pages.all = page([lead, ...kids], { counts: counts({ needs: 3 }) })
    mocks.pages.needs = page([lead, ...kids])
    open()
    expect(screen.queryByRole('button', { name: /that need you/ })).toBeNull()
  })
})

describe('pending cancels', () => {
  it('sends a waiting Cancel with keepalive when the page is hidden for good', async () => {
    const send = vi.fn(async () => ({ results: [{ id: 'closing', status: 'ok' as const }] }))
    const { result } = renderHook(() => useRowActions(() => {}, send as never, vi.fn() as never))
    act(() => result.current.cancel(run('closing')))
    await act(async () => { window.dispatchEvent(new Event('pagehide')) })
    expect(send).toHaveBeenCalledWith('cancel', ['closing'], 'shop', { keepalive: true })
  })
})
