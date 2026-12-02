import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { AttentionItem, ManagerSummary, RunIndexEntry } from '@open-mercato/cezar-api-client'

const state = vi.hoisted(() => ({
  attention: {} as Record<string, unknown>,
  runs: [] as unknown[],
  workspaces: [] as unknown[],
  /** `projectId/runId` → workspace id. */
  placeOf: new Map<string, string>(),
  refetch: vi.fn(),
}))

vi.mock('@/api/attention', () => ({ useAttention: () => ({ refetch: state.refetch, ...state.attention }) }))
vi.mock('@/api/queries', () => ({ useRunsIndex: () => ({ data: { runs: state.runs } }) }))
vi.mock('./workspace-index', () => ({
  useWorkspaceIndex: () => ({ workspaces: state.workspaces, goals: new Map(), routines: new Map(), loading: false }),
  placeTasks: () => new Map(),
  placeOf: (_places: unknown, projectId: string, runId: string) => ({
    workspace: (state.workspaces as ManagerSummary[]).find((workspace) => workspace.id === state.placeOf.get(`${projectId}/${runId}`)),
    goal: undefined,
  }),
  isFailingRoutine: () => false,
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
const parked = (id: string, provider: string, profileId: string, title: string) =>
  ({ id, projectId: 'p', title, status: 'waiting', archived: false, parked: { kind: 'auth', provider, profileId } }) as unknown as RunIndexEntry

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
  state.placeOf.clear()
  state.refetch.mockReset()
})

describe('NowPage', () => {
  it('says the list did not load, with a retry, instead of "Nothing needs you"', () => {
    state.attention = { isPending: false, isError: true, error: new Error('offline'), data: undefined }
    renderNow()
    expect(screen.getByText('What needs you did not load')).toBeTruthy()
    expect(screen.queryByText('Nothing needs you.')).toBeNull()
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
  it('groups waiting auth-parked runs by account, skipping archived and other parks', () => {
    const alpha = ws('a', 'Alpha')
    state.workspaces = [alpha]
    state.placeOf.set('p/r1', 'a').set('p/r2', 'a')
    const runs = [
      parked('r1', 'claude', 'work', 'One'),
      { ...parked('r2', 'claude', 'work', 'Two'), titleSummary: 'Two, short' },
      parked('r3', 'codex', 'default', 'Three'),
      { ...parked('r4', 'claude', 'work', 'Archived'), archived: true },
      { ...parked('r5', 'claude', 'work', 'Running'), status: 'running' },
    ] as RunIndexEntry[]
    const groups = signInGroups(runs, new Map())
    expect(groups.map((group) => ({ key: group.key, titles: group.titles, workspaces: group.workspaces.map((w) => w.id) }))).toEqual([
      { key: 'claude:work', titles: ['One', 'Two, short'], workspaces: ['a'] },
      { key: 'codex:default', titles: ['Three'], workspaces: [] },
    ])
  })
})
