import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AttentionItem, ManagerSummary, NowSignInRun } from '@open-mercato/cezar-api-client'

const state = vi.hoisted(() => ({
  attention: {} as Record<string, unknown>,
  runs: [] as unknown[],
  workspaces: [] as unknown[],
  workspaceLoading: false,
  confirmedEmpty: false,
  /** `projectId/runId` → workspace id. */
  placeOf: new Map<string, string>(),
  refetch: vi.fn(),
}))

vi.mock('@/api/attention', () => ({ useAttention: () => ({ refetch: state.refetch, ...state.attention }) }))
vi.mock('@/api/new-view-runs', () => ({ useNowRuns: () => ({ data: { signIns: state.runs, failingRoutines: [] } }) }))
vi.mock('./workspace-index', () => ({
  useWorkspaceIndex: () => ({
    workspaces: state.workspaces, goals: new Map(), routines: new Map(),
    loading: state.workspaceLoading, confirmedEmpty: state.confirmedEmpty,
  }),
  placeTasks: () => new Map(),
  placeOf: (_places: unknown, projectId: string, runId: string) => ({
    workspace: (state.workspaces as ManagerSummary[]).find((workspace) => workspace.id === state.placeOf.get(`${projectId}/${runId}`)),
    goal: undefined,
  }),
}))
vi.mock('@/routes/now/use-needs-you-actions', () => ({
  useNeedsYouActions: () => ({ attentionActions: {}, triage: { dismissAll: vi.fn() }, pendingQuestions: new Set(), referenceProjects: [], stopDialog: null }),
}))
vi.mock('@/routes/now/now-attention', () => ({
  AttentionRow: ({ item }: { item: AttentionItem }) => <div data-slot="attention-row">{item.title}</div>,
}))
vi.mock('@/routes/now/now-triage', () => ({
  ProbablyDoneGroup: ({ children }: { children: ReactNode }) => <>{children}</>,
  SwipeRow: ({ children }: { children: ReactNode }) => <>{children}</>,
}))
vi.mock('@/routes/now/now-triage-model', () => ({
  isHidden: () => false,
  itemTarget: (item: AttentionItem) => item.key,
  shortLabel: (text: string) => text,
}))
vi.mock('@/components/reconnect/reconnect-row', () => ({
  SignInRow: ({ provider, profileId, blocks }: { provider: string; profileId: string; blocks: string[] }) => (
    <li data-slot="sign-in-row">{`${provider}:${profileId} ${blocks.join(',')}`}</li>
  ),
}))
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) => (
    <section aria-label={title}>{actions}{children}</section>
  ),
  useNewViewPhone: () => false,
}))

import { NowPage, signInGroups } from './now-page'

const ws = (id: string, name: string) => ({ id, name, jobs: [], connectedProjectIds: [] }) as unknown as ManagerSummary
const item = (over: Partial<AttentionItem>) => ({ key: over.title, kind: 'question', since: '2026-12-01T00:00:00.000Z', counted: true, ...over }) as AttentionItem
const parked = (id: string, provider: NowSignInRun['provider'], profileId: string, title: string): NowSignInRun =>
  ({ id, projectId: 'p', title, provider, profileId })

function renderNow(path = '/w/now') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <NowPage />
    </MemoryRouter>,
  )
}

afterEach(() => {
  cleanup()
  state.attention = {}
  state.runs = []
  state.workspaces = []
  state.workspaceLoading = false
  state.confirmedEmpty = false
  state.placeOf.clear()
  state.refetch.mockReset()
})

describe('NowPage', () => {
  it('links to welcome when the workspace list and Now are both empty', () => {
    state.confirmedEmpty = true
    state.attention = { data: { items: [] } }
    renderNow()
    expect(screen.getByRole('heading', { name: 'Start your first workspace' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'New workspace' }).getAttribute('href')).toBe('/w/welcome')
    expect(screen.queryByText('Nothing needs you.')).toBeNull()
  })

  it('waits for the workspace list before offering setup', () => {
    state.workspaceLoading = true
    renderNow()
    expect(screen.getByText('Loading what needs you…')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'New workspace' })).toBeNull()
  })

  it('only offers setup when an empty workspace list was confirmed', () => {
    state.attention = { data: { items: [] } }
    renderNow()
    expect(screen.queryByRole('link', { name: 'New workspace' })).toBeNull()
  })

  it.each([undefined, { closedAt: '2026-12-01T00:00:00.000Z', reason: 'Done' }])('keeps quiet Now for an existing workspace (closure %j)', (closed) => {
    state.workspaces = [{ ...ws('a', 'Alpha'), closed }]
    state.attention = { data: { items: [] } }
    renderNow()
    expect(screen.getByText('Nothing needs you.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'New workspace' })).toBeNull()
  })

  it('preserves scoped navigation even when the linked workspace is no longer listed', () => {
    state.confirmedEmpty = true
    renderNow('/w/now?ws=missing')
    expect(screen.getByText('Nothing needs you.')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'New workspace' })).toBeNull()
  })

  it.each([false, true])('keeps attention visible without workspaces (settled %s)', (settled) => {
    state.confirmedEmpty = true
    state.attention = { data: { items: [item({ title: 'Review a task', ...(settled ? { settled: { why: 'quiet', detail: 'Settled' } } : {}) })] } }
    renderNow()
    expect(screen.getByText('Review a task')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'New workspace' })).toBeNull()
  })

  it('says the list did not load, with a retry, instead of "Nothing needs you"', () => {
    state.confirmedEmpty = true
    state.attention = { isPending: false, isError: true, error: new Error('offline'), data: undefined }
    renderNow()
    expect(screen.getByText('What needs you did not load')).toBeTruthy()
    expect(screen.queryByText('Nothing needs you.')).toBeNull()
    expect(screen.queryByRole('link', { name: 'New workspace' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(state.refetch).toHaveBeenCalledOnce()
  })

  it('a failed refetch keeps the list it has', () => {
    state.workspaces = [ws('a', 'Alpha')]
    state.attention = { isPending: false, isError: true, error: new Error('offline'), data: { items: [item({ title: 'Answer me', managerId: 'a' })] } }
    renderNow()
    expect(screen.getByText('Answer me')).toBeTruthy()
    expect(screen.queryByText('What needs you did not load')).toBeNull()
  })

  it('narrows to one workspace with ?ws=, and says nothing needs you there', () => {
    state.workspaces = [ws('a', 'Alpha'), ws('b', 'Beta')]
    state.attention = { isPending: false, data: { items: [item({ title: 'Alpha asks', managerId: 'a' }), item({ title: 'Beta asks', managerId: 'b' })] } }
    renderNow('/w/now?ws=a')
    expect(screen.getByText('Alpha asks')).toBeTruthy()
    expect(screen.queryByText('Beta asks')).toBeNull()
    cleanup()
    state.attention = { isPending: false, data: { items: [item({ title: 'Beta asks', managerId: 'b' })] } }
    renderNow('/w/now?ws=a')
    expect(screen.getByText('Nothing needs you.')).toBeTruthy()
    expect(screen.getByText(/Alpha keeps working/)).toBeTruthy()
  })

  it('shows every workspace’s items without a scope', () => {
    state.workspaces = [ws('a', 'Alpha'), ws('b', 'Beta')]
    state.attention = { isPending: false, data: { items: [item({ title: 'Alpha asks', managerId: 'a' }), item({ title: 'Beta asks', managerId: 'b' })] } }
    renderNow()
    expect(screen.getByText('Alpha asks')).toBeTruthy()
    expect(screen.getByText('Beta asks')).toBeTruthy()
  })

  it('keeps a sign-in in scope only when it blocks a task of that workspace', () => {
    state.workspaces = [ws('a', 'Alpha'), ws('b', 'Beta')]
    state.attention = { isPending: false, data: { items: [] } }
    state.runs = [parked('r1', 'claude', 'work', 'Alpha task'), parked('r2', 'codex', 'default', 'Beta task'), parked('r3', 'codex', 'loose', 'Loose task')]
    state.placeOf.set('p/r1', 'a').set('p/r2', 'b')
    renderNow('/w/now?ws=a')
    expect([...document.querySelectorAll('[data-slot="sign-in-row"]')].map((row) => row.textContent)).toEqual(['claude:work “Alpha task”'])
    cleanup()
    // Unscoped, a sign-in no workspace owns shows too.
    renderNow()
    expect(document.querySelectorAll('[data-slot="sign-in-row"]')).toHaveLength(3)
  })
})

describe('signInGroups', () => {
  it('groups waiting auth-parked runs by account', () => {
    const alpha = ws('a', 'Alpha')
    state.workspaces = [alpha]
    state.placeOf.set('p/r1', 'a').set('p/r2', 'a')
    const runs = [
      parked('r1', 'claude', 'work', 'One'),
      parked('r2', 'claude', 'work', 'Two, short'),
      parked('r3', 'codex', 'default', 'Three'),
    ]
    const groups = signInGroups(runs, new Map())
    expect(groups.map((group) => ({ key: group.key, titles: group.titles, workspaces: group.workspaces.map((w) => w.id) }))).toEqual([
      { key: 'claude:work', titles: ['One', 'Two, short'], workspaces: ['a'] },
      { key: 'codex:default', titles: ['Three'], workspaces: [] },
    ])
  })
})
