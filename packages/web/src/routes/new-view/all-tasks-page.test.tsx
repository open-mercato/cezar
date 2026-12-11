import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RunIndexEntry, RunsIndexCounts, RunsIndexResponse } from '@open-mercato/cezar-api-client'

const mocks = vi.hoisted(() => ({
  pages: {} as Record<string, RunsIndexResponse>,
  calls: [] as unknown[],
  phone: false,
  toasts: [] as { message: string; action?: { label: string; onClick?: () => void } }[],
}))

vi.mock('@/api/queries', () => ({
  useRunsIndexPages: (query: { state?: string }, enabled = true) => {
    mocks.calls.push(query)
    const page = enabled ? mocks.pages[query.state ?? 'all'] : undefined
    return { data: page ? { pages: [page] } : undefined, isPending: false, isError: false, hasNextPage: false, isFetchingNextPage: false, fetchNextPage: vi.fn() }
  },
  useProjects: () => ({ data: { projects: [{ id: 'shop', name: 'Storefront' }] } }),
  rememberReferenceStatuses: () => {},
  workspaceQueryKeys: { runsIndex: ['workspace', 'runs-index'] },
}))
vi.mock('@tanstack/react-query', async (original) => ({ ...(await original<typeof import('@tanstack/react-query')>()), useQueryClient: () => ({ invalidateQueries: vi.fn() }) }))
vi.mock('./workspace-index', () => ({ useWorkspaceIndex: () => ({ workspaces: [], goals: new Map(), routines: new Map(), loading: false, confirmedEmpty: false }) }))
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, subtitle, actions, children }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; children: ReactNode }) => <main><h1>{title}</h1><p>{subtitle}</p>{actions}{children}</main>,
  useNewViewPhone: () => mocks.phone,
}))
vi.mock('@/components/reference-conflict-action', () => ({ TaskReferenceChip: ({ reference }: { reference: { number?: number } }) => <span>#{reference.number}</span> }))
vi.mock('@/components/ui/toaster', () => ({ toast: (message: string, opts: { action?: { label: string; onClick?: () => void } } = {}) => { mocks.toasts.push({ message, ...(opts.action ? { action: opts.action } : {}) }); return 1 } }))
vi.mock('@/components/reference-status', () => ({ ReferenceStatusProvider: ({ children }: { children: ReactNode }) => <>{children}</> }))

import { AllTasksPage, rowActionKinds, useRowActions } from './all-tasks-page'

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
})

const open = (url = '/w/tasks') => render(<MemoryRouter initialEntries={[url]}><AllTasksPage /></MemoryRouter>)

describe('AllTasksPage', () => {
  it('puts waiting rows in a Needs you strip above the days, with a quiet goal label and server tab counts', () => {
    const waiting = run('ask', { status: 'waiting', taskState: 'waiting_on_you', goal: { id: 'g1', title: 'Faster checkout' } })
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
  it('offers Answer, Retry, Cancel or Run again, then Open', () => {
    expect(rowActionKinds('waiting_on_you').map((action) => action.kind)).toEqual(['answer', 'open'])
    expect(rowActionKinds('failed').map((action) => action.kind)).toEqual(['retry', 'open'])
    expect(rowActionKinds('in_progress').map((action) => action.kind)).toEqual(['cancel', 'open'])
    expect(rowActionKinds('done').map((action) => action.kind)).toEqual(['again', 'open'])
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

  it('sends a pending cancel when the page unmounts inside the Undo window', () => {
    vi.useFakeTimers()
    try {
      const send = vi.fn(async () => ({ results: [] }))
      const { result, unmount } = renderHook(() => useRowActions(() => {}, send as never, vi.fn() as never))
      act(() => result.current.cancel(run('busy')))
      unmount()
      expect(send).toHaveBeenCalledWith('cancel', ['busy'], 'shop')
      vi.advanceTimersByTime(5_000)
      expect(send).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
