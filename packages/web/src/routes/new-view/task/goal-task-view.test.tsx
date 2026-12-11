import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { resetViewMemory } from '@/lib/view-memory'
import type { ApiRun, GitStatusResponse, HealthResponse } from '@open-mercato/cezar-api-client'

vi.mock('@/routes/task-workspace/terminal-drawer', () => ({
  TerminalDrawer: ({ fill }: { fill?: boolean }) => <section data-testid="terminal" data-fill={fill ? '' : undefined} />,
}))

const { GoalTaskView } = await import('../goal/goal-task-view')
const { TaskWorkspaceRoute } = await import('@/routes/task-workspace/task-workspace')

const RUN: ApiRun = {
  id: 'r1',
  title: 'Unified send button',
  titleSummary: 'Unified send button',
  workflow: 'quick-task',
  task: 'Unify the send button.',
  status: 'review',
  createdAt: '2026-12-11T08:00:00.000Z',
  tokensUsed: 0,
  archived: false,
  worktreePath: '/tmp/wt/r1',
  branch: 'cez/abc12345',
  baseBranch: 'main',
  seenAt: '2026-12-11T09:00:00.000Z',
  diffStat: { adds: 42, dels: 8, files: 2 },
  steps: [{ id: 'task', name: 'Do the task', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, sessionId: 's-1' }],
}

const HEALTH = {
  version: '0.0.0-test',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  projects: [],
  bootProject: 'demo',
  repoRoot: '/repo',
  repo: { root: '/repo', branch: 'main', remote: 'git@github.com:acme/demo.git' },
  checks: [],
  defaultRunner: 'claude',
  forge: { kind: 'github', available: true },
  capabilities: {
    localHandoff: true, terminal: true, designMode: true, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true,
    followups: false, phonePairing: false, singleProject: false, automations: false, webhooks: false, dispatch: false,
  },
} as HealthResponse

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

const CHANGES = {
  files: [
    { path: 'packages/web/src/components/composer.tsx', status: 'modified', adds: 31, dels: 8, binary: false, patch: '' },
    { path: 'packages/web/src/components/send-button.tsx', status: 'added', adds: 11, dels: 0, binary: false, patch: '' },
  ],
  stat: { adds: 42, dels: 8, files: 2 },
}

let gitStatus: GitStatusResponse = { uncommitted: 0, unpushed: 2, behind: 0, ahead: 2 }
let run: ApiRun = RUN

beforeEach(() => {
  localStorage.clear()
  gitStatus = { uncommitted: 0, unpushed: 2, behind: 0, ahead: 2 }
  run = RUN
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(2000)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const path = String(input)
    const method = init.method ?? 'GET'
    if (method !== 'GET' && !path.endsWith('/layouts') && !path.endsWith('/ui-state')) return json({ error: 'nope' }, 404)
    if (path === `/api/v1/runs/${RUN.id}`) return json(run)
    if (path === '/api/v1/runs') return json([run])
    if (path === '/api/v1/health') return json(HEALTH)
    if (path === '/api/v1/repo') return json({ info: HEALTH.repo, status: [], log: [], branches: [], checkedOutElsewhere: {}, baseBranch: 'main' })
    if (path === '/api/v1/projects') return json({ projects: [], bootProject: 'demo', projectsDir: '/p' })
    if (path === '/api/v1/providers/status') return json({ providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
    if (path === `/api/v1/runs/${RUN.id}/git/status`) return json(gitStatus)
    if (path.startsWith(`/api/v1/runs/${RUN.id}/history`)) return json({ events: [], olderCursor: null, newerCursor: null })
    if (path.startsWith(`/api/v1/runs/${RUN.id}/events`)) return json([])
    if (path.startsWith(`/api/v1/runs/${RUN.id}/drafts`)) return json({ surfaces: {} })
    if (path.startsWith(`/api/v1/runs/${RUN.id}/changes`)) return json(CHANGES)
    if (path.startsWith(`/api/v1/runs/${RUN.id}/commits`)) return json({ commits: [] })
    if (path === `/api/v1/runs/${RUN.id}/artifacts`) return json({ artifacts: [], truncated: false })
    if (path.endsWith('/layouts')) return json({ layouts: null })
    if (path === '/api/v1/workspace/ui-state') return json({})
    return json({ error: `unstubbed: ${path}` }, 404)
  }))
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  resetViewMemory()
})

function renderNewView(view?: 'changes' | 'browser') {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={['/w/tasks/demo/r1']}>
        <Routes>
          <Route path="/w/tasks/:projectId/:id/*" element={<GoalTaskView projectId="demo" view={view} backTo="/w/tasks" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function renderClassic() {
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={['/tasks/r1']}>
        <Routes>
          <Route path="/tasks/:id" element={<TaskWorkspaceRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const header = async () => within(await waitFor(() => {
  const node = document.querySelector<HTMLElement>('[data-slot="run-header"]')
  if (!node) throw new Error('no header yet')
  return node
}))

describe('the new view’s header git button (spec 2026-12-11-chat-first-task-view § 1)', () => {
  it('names the next step — committed, not pushed: Push and create PR, with the other ways under ▾', async () => {
    renderNewView()
    const bar = await header()
    const button = await bar.findByRole('button', { name: 'Push and create PR' })
    expect(button.closest('[data-slot="header-git"]')).not.toBeNull()
    expect(bar.getByRole('button', { name: 'More ways to push and create pr' })).toBeTruthy()
  })

  it('uncommitted work: Commit and push', async () => {
    gitStatus = { uncommitted: 3, unpushed: null, behind: 0, ahead: 0 }
    renderNewView()
    expect(await (await header()).findByRole('button', { name: 'Commit and push' })).toBeTruthy()
  })

  it('shows no git button while the task runs', async () => {
    run = { ...RUN, status: 'running' }
    renderNewView()
    const bar = await header()
    await waitFor(() => expect(bar.getByRole('button', { name: 'More actions' })).toBeTruthy())
    expect(document.querySelector('[data-slot="header-git"]')).toBeNull()
    expect(bar.queryByRole('button', { name: /create PR/i })).toBeNull()
  })
})

describe('Classic /tasks/:id is unchanged', () => {
  it('keeps the stock header git button and today’s tab strip', async () => {
    renderClassic()
    const bar = await header()
    expect(await bar.findByRole('button', { name: 'Create PR' })).toBeTruthy()
    expect(document.querySelector('[data-slot="header-git"]')).toBeNull()
    await waitFor(() => expect(document.querySelector('[data-slot="layout-cards"]')).not.toBeNull())
    const tabs = [...document.querySelectorAll('[data-slot="layout-card"]')].map((tab) => tab.textContent?.replace(/\s+/g, ' ').trim())
    expect(tabs).toEqual(['Chat', 'Changes2', 'Commits', 'Files', 'Preview', 'Assets', 'Terminal'])
  })
})

describe('the chat-first task page (spec 2026-12-11-chat-first-task-view § 2)', () => {
  const stage = () => document.querySelector<HTMLElement>('[data-arrangement="chat-first"]')
  const card = (name: string) => document.querySelector<HTMLElement>(`[data-slot="work-card"][data-card="${name}"]`)
  const pane = () => document.querySelector<HTMLElement>('[data-slot="task-pane"]')

  it('has no tab row: the chat in the middle, the work cards on the right, the terminal as a strip', async () => {
    renderNewView()
    await waitFor(() => expect(stage()).not.toBeNull())
    expect(document.querySelector('[data-slot="layout-cards"]')).toBeNull()
    expect(document.querySelector('[data-slot="layout-card"]')).toBeNull()
    expect(document.querySelector('[data-slot="chat-first-chat"]')).not.toBeNull()
    await waitFor(() => expect(card('status')).not.toBeNull())
    expect(card('changes')?.textContent).toMatch(/\+42/)
    expect(card('app')?.textContent).toMatch(/stopped/)
    expect(document.querySelector('[data-slot="terminal-strip"]')).not.toBeNull()
    expect(pane()).toBeNull()
  })

  it('a card opens its view beside the chat; the cards fold into a rail; ✕ and Esc close it', async () => {
    renderNewView()
    await waitFor(() => expect(card('changes')).not.toBeNull())
    fireEvent.click(card('changes')!)
    await waitFor(() => expect(pane()?.getAttribute('data-pane')).toBe('changes'))
    // The chat stays, narrowed; the cards became the rail.
    expect(document.querySelector('[data-slot="chat-first-chat"]')).not.toBeNull()
    expect(document.querySelector('[data-slot="work-cards"]')).toBeNull()
    const rail = within(document.querySelector<HTMLElement>('[data-slot="task-rail"]')!)
    expect(rail.getByRole('button', { name: 'Changes' }).getAttribute('aria-pressed')).toBe('true')
    expect(rail.getByRole('button', { name: 'Assets' })).toBeTruthy()
    expect(rail.getByRole('button', { name: 'Notes' })).toBeTruthy()

    // Changes, Commits and Files share the pane behind one switch.
    const commits = within(pane()!).getByRole('tab', { name: 'Commits' })
    fireEvent.mouseDown(commits)
    fireEvent.click(commits)
    await waitFor(() => expect(pane()?.getAttribute('data-pane')).toBe('commits'))

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(pane()).toBeNull())
    expect(document.querySelector('[data-slot="work-cards"]')).not.toBeNull()

    fireEvent.click(card('changes')!)
    await waitFor(() => expect(pane()).not.toBeNull())
    fireEvent.click(within(pane()!).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(pane()).toBeNull())
  })

  it('a deep link opens its pane: /preview is the App', async () => {
    renderNewView('browser')
    await waitFor(() => expect(pane()?.getAttribute('data-pane')).toBe('app'))
  })
})
