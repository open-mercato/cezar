import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { resetViewMemory } from '@/lib/view-memory'
import { readDrawerState } from '@/routes/task-workspace/drawer-state'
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
let historyEvents: unknown[] = []
let terminalSessions: unknown[] = []

beforeEach(() => {
  localStorage.clear()
  gitStatus = { uncommitted: 0, unpushed: 2, behind: 0, ahead: 2 }
  run = RUN
  historyEvents = []
  terminalSessions = []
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
    if (path.startsWith(`/api/v1/runs/${RUN.id}/history-context`)) return json({ contextEvents: [], asOfSeq: historyEvents.length })
    if (path.startsWith(`/api/v1/runs/${RUN.id}/history`)) {
      return json({ events: historyEvents, itemCount: historyEvents.length, liveCursor: 'live-0', asOfSeq: historyEvents.length, hasOlder: false })
    }
    if (path.startsWith(`/api/v1/runs/${RUN.id}/events`)) return json([])
    if (path.startsWith(`/api/v1/runs/${RUN.id}/drafts`)) return json({ surfaces: {} })
    if (path.startsWith(`/api/v1/runs/${RUN.id}/changes`)) return json(CHANGES)
    if (path.startsWith(`/api/v1/runs/${RUN.id}/commits`)) return json({ commits: [] })
    if (path === `/api/v1/runs/${RUN.id}/artifacts`) return json({ artifacts: [], truncated: false })
    if (path.endsWith(`/runs/${RUN.id}/terminal`)) return json({ available: true, sessions: terminalSessions })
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
  it('names the next step — committed, not pushed: Create PR, with the other ways under ▾', async () => {
    renderNewView()
    const bar = await header()
    const button = await bar.findByRole('button', { name: 'Create PR' })
    expect(button.closest('[data-slot="header-git"]')).not.toBeNull()
    expect(bar.getByRole('button', { name: 'More ways to create pr' })).toBeTruthy()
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

const CHAT: unknown[] = [
  { seq: 1, ts: '2026-12-11T08:00:00.000Z', type: 'turn.started', turnId: 'turn_1' },
  { seq: 2, ts: '2026-12-11T08:00:01.000Z', type: 'item.completed', item: { kind: 'message', id: 'item_1', role: 'assistant', text: 'The send button is unified.' } },
  { seq: 3, ts: '2026-12-11T08:00:02.000Z', type: 'user-message', text: 'Thanks!', imageCount: 0 },
]

const ASKED: ApiRun = { ...RUN, status: 'waiting', diffStat: { adds: 42, dels: 8, files: 2 }, steps: [
  { id: 'task', name: 'Do the task', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
  { id: 'gate', name: 'Review', kind: 'agent', status: 'running', iterations: 1, tokensUsed: 0 },
] }

describe('the new view’s simple task header', () => {
  it('keeps the title, Open in… and ⋯; drops the dot, Stop (the composer has it), workflow, step count, ±, + Tag, the state pill and the tab row', async () => {
    run = ASKED
    renderNewView()
    const bar = await header()
    await waitFor(() => expect(bar.getByRole('button', { name: 'More actions' })).toBeTruthy())
    expect(bar.getByText('Unified send button')).toBeTruthy()
    expect(document.querySelector('[data-slot="run-status-dot"]')).toBeNull()
    expect(bar.queryByRole('button', { name: 'Copy branch name cez/abc12345' })).toBeNull()
    expect(bar.queryByRole('button', { name: /^Stop/ })).toBeNull()
    // The question is answered in the chat: no Answer button in the header (item-21aa1d).
    expect(bar.queryByRole('button', { name: 'Answer' })).toBeNull()
    expect(document.querySelector('[data-action="primary:answer"]')).toBeNull()
    const root = document.querySelector<HTMLElement>('[data-slot="run-header"]')!
    expect(root.querySelector('[data-slot="run-meta"]')).toBeNull()
    expect(root.querySelector('[data-slot="step-tally"]')).toBeNull()
    expect(root.querySelector('[data-slot="run-tags"]')).toBeNull()
    expect(root.querySelector('[data-slot="run-tabs"]')).toBeNull()
    expect(root.querySelector('[data-status]')).toBeNull()
    expect(root.textContent).not.toMatch(/quick-task|of 2 done|\+42|Asked/)
  })

  it('draws the thread in the goal chat’s column and bubbles', async () => {
    historyEvents = CHAT
    renderNewView()
    const bubble = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-slot="user-bubble"]')
      if (!node) throw new Error('no bubble yet')
      return node
    })
    expect(bubble.className).toContain('rounded-xl')
    expect(bubble.className).not.toContain('rounded-br-md')
    expect(document.querySelector('[data-route="task-thread"] .max-w-\\[860px\\]')).not.toBeNull()
    expect(document.querySelector<HTMLElement>('[data-slot="assistant-message"]')?.className).toContain('text-sm')
    expect(document.querySelector<HTMLElement>('[data-slot="thread-dock"]')?.style.getPropertyValue('--measure')).toBe('calc(860px - 12 * var(--spacing))')
  })

  it('opens the branch, rename and usage from the title, with nothing under the composer', async () => {
    historyEvents = CHAT
    run = ASKED
    renderNewView()
    const trigger = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-slot="run-title-details"]')
      if (!node) throw new Error('no title yet')
      return node
    })
    expect(document.querySelector('[data-slot="session-usage"]')).toBeNull()
    fireEvent.click(trigger)
    const panel = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-slot="run-title-details-content"]')
      if (!node) throw new Error('no details yet')
      return node
    })
    expect(within(panel).getByRole('button', { name: 'Copy branch name cez/abc12345' })).toBeTruthy()
    expect(within(panel).getByRole('button', { name: 'Rename task' })).toBeTruthy()
    expect(panel.querySelector('[data-slot="task-details"]')?.textContent).toMatch(/Model/)
    // A details card of rows: no usage chips nested inside it.
    expect(panel.querySelector('[data-slot="agent-badge"]')).toBeNull()
  })
})

describe('a goal’s branch (item-879fef)', () => {
  it('docks its own terminal: a toggle outside the tools, Ctrl+`, a collapsed bar with the running command (item-7bc3d4)', async () => {
    terminalSessions = [{ id: 't1', runId: RUN.id, cwd: '/tmp/wt/r1', shell: 'zsh', cols: 80, rows: 24, startedAt: RUN.createdAt, exitCode: null, label: 'yarn dev', busy: true, topic: 't' }]
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/w/tasks/demo/r1']}>
          <Routes>
            <Route path="/w/tasks/:projectId/:id/*" element={<GoalTaskView projectId="demo" view={undefined} backTo="/w/tasks" branch={{ onClose: () => {} }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const toggle = await screen.findByRole('button', { name: 'Terminal' })
    // Not one of the tools: the tool group (the rail) has no Terminal of its own.
    expect(document.querySelector('[data-slot="task-rail"] [data-rail="terminal"]')).toBeNull()
    expect(toggle.closest('[data-slot="task-rail"]')).toBeNull()
    // Collapsed: a bar names what runs; a click opens the terminal, which fills the pane with no tool.
    const bar = await screen.findByRole('button', { name: 'Terminal: yarn dev running. Open the terminal' })
    fireEvent.click(bar)
    const dock = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-slot="branch-terminal"]')
      if (!node) throw new Error('no terminal yet')
      return node
    })
    // Docked under the task chat, at its own height (item-79b9d1).
    await waitFor(() => expect(dock.querySelector('[data-testid="terminal"]')!.hasAttribute('data-fill')).toBe(false))
    expect(document.querySelector('[data-slot="branch-chat"]')).toBeTruthy()
    // A tool opens above it; the terminal stays, docked under it.
    fireEvent.click(screen.getByRole('button', { name: 'Changes' }))
    await waitFor(() => expect(document.querySelector('[data-slot="task-pane"]')!.getAttribute('data-pane')).toBe('changes'))
    expect(document.querySelector('[data-slot="branch-terminal"]')).toBeTruthy()
    // Ctrl+` hides it again, back to the bar.
    fireEvent.keyDown(window, { key: '`', code: 'Backquote', ctrlKey: true })
    await waitFor(() => expect(document.querySelector('[data-slot="branch-terminal"]')).toBeNull())
    expect(document.querySelector('[data-slot="terminal-status-bar"]')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Terminal' }).getAttribute('aria-pressed')).toBe('false')
  })

  it('reopens a branch on the tool it was left with, and on its chat once the tool was closed; a named view wins (item-79b9d1)', async () => {
    const mount = (view?: 'changes' | 'browser') => render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/w/tasks/demo/r1']}>
          <Routes>
            <Route path="/w/tasks/:projectId/:id/*" element={<GoalTaskView projectId="demo" view={view} backTo="/w/tasks" branch={{ onClose: () => {} }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const paneName = () => waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-slot="task-pane"]')
      if (!node) throw new Error('no pane yet')
      return node.getAttribute('data-pane')
    })
    const first = mount()
    expect(await paneName()).toBe('none')
    fireEvent.click(await screen.findByRole('button', { name: 'Assets' }))
    await waitFor(() => expect(document.querySelector('[data-slot="task-pane"]')!.getAttribute('data-pane')).toBe('assets'))
    first.unmount()
    const second = mount()
    expect(await paneName()).toBe('assets')
    fireEvent.click(await screen.findByRole('button', { name: 'Chat' }))
    await waitFor(() => expect(document.querySelector('[data-slot="branch-chat"]')).toBeTruthy())
    second.unmount()
    const third = mount()
    expect(await paneName()).toBe('none')
    third.unmount()
    // A link naming a tool opens that tool, whatever was remembered.
    mount('changes')
    expect(await paneName()).toBe('changes')
  })

  it('reopens the terminal when the branch was left with it open (item-79b9d1)', async () => {
    localStorage.setItem('cez-task-terminal:r1', JSON.stringify({ open: true, height: 300 }))
    // Not the first task of this page load: the classic drawer would start hidden.
    readDrawerState('other')
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/w/tasks/demo/r1']}>
          <Routes>
            <Route path="/w/tasks/:projectId/:id/*" element={<GoalTaskView projectId="demo" view={undefined} backTo="/w/tasks" branch={{ onClose: () => {} }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(document.querySelector('[data-slot="branch-terminal"]')).toBeTruthy())
    expect(document.querySelector('[data-slot="branch-chat"]')).toBeTruthy()
  })

  it('keeps git steps off the strip; Open in…, the branch ⋯ and Close are pinned at its right end (item-5a5a86)', async () => {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/w/tasks/demo/r1']}>
          <Routes>
            <Route path="/w/tasks/:projectId/:id/*" element={<GoalTaskView projectId="demo" view={undefined} backTo="/w/tasks" branch={{ onClose: () => {}, menu: <button type="button" data-slot="test-branch-menu">⋯</button> }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const strip = await header()
    const end = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-slot="strip-end"]')
      if (!node) throw new Error('no strip end yet')
      return node
    })
    // Committed, unpushed work would have shown Create PR here before.
    await waitFor(() => expect(strip.getByRole('button', { name: 'Changes' })).toBeTruthy())
    expect(document.querySelector('[data-slot="run-header"] [data-slot="header-git"]')).toBeNull()
    expect(strip.queryByRole('button', { name: /Create PR/ })).toBeNull()
    const menu = end.querySelector('[data-slot="test-branch-menu"]')!
    const close = within(end).getByRole('button', { name: 'Close the branch' })
    expect(menu).toBeTruthy()
    expect(menu.compareDocumentPosition(close) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(document.querySelector('[data-slot="strip-tools"]')!.contains(strip.getByRole('button', { name: 'Changes' }))).toBe(true)
  })

  it('opens on its task chat; Changes opens from the strip and Chat goes back; Close hands back to the goal (item-79b9d1)', async () => {
    historyEvents = CHAT
    const onClose = vi.fn()
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/w/tasks/demo/r1']}>
          <Routes>
            <Route path="/w/tasks/:projectId/:id/*" element={<GoalTaskView projectId="demo" view={undefined} backTo="/w/tasks" branch={{ onClose }} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const pane = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-slot="task-pane"]')
      if (!node) throw new Error('no pane yet')
      return node
    })
    // No tool opens by itself: the task's own chat, with its composer (item-79b9d1).
    expect(pane.getAttribute('data-pane')).toBe('none')
    const chat = document.querySelector<HTMLElement>('[data-slot="branch-chat"]')!
    await waitFor(() => expect(chat.querySelector('[data-slot="user-bubble"]')).toBeTruthy())
    expect(chat.querySelector('[data-slot="thread-dock"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="task-rail-gutter"]')).toBeNull()
    // One strip under the goal's header: the tools, then the branch's own actions; no title, no way back.
    const strip = await header()
    expect(document.querySelector('[data-slot="run-header"]')!.hasAttribute('data-strip')).toBe(true)
    expect(pane.contains(document.querySelector('[data-slot="run-header"]'))).toBe(true)
    expect(strip.getByRole('button', { name: 'Close the branch' })).toBeTruthy()
    // No ⋯ here: the branch list's row menu acts on the task.
    expect(strip.queryByRole('button', { name: 'More actions' })).toBeNull()
    // Labelled tools, no counts and no line counter in the strip.
    expect(strip.getByRole('button', { name: 'Changes' }).getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(strip.getByRole('button', { name: 'Changes' }))
    await waitFor(() => expect(document.querySelector('[data-slot="task-pane"]')!.getAttribute('data-pane')).toBe('changes'))
    expect(strip.getByRole('button', { name: 'Changes' }).getAttribute('aria-pressed')).toBe('true')
    expect(strip.getByRole('button', { name: 'Chat' }).getAttribute('aria-pressed')).toBe('false')
    expect(document.querySelector('[data-slot="branch-chat"]')).toBeNull()
    expect(strip.getByRole('button', { name: 'Assets' })).toBeTruthy()
    expect(document.querySelector('[data-slot="rail-badge"]')).toBeNull()
    expect(document.querySelector('[data-slot="run-header"] [data-slot="diff-stat"]')).toBeNull()
    // Diff / Commits / Files sit in the Diff toolbar's row, beside the branch chip and its ± stat.
    const toolbar = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-slot="git-toolbar"]')
      if (!node) throw new Error('no toolbar yet')
      return node
    })
    expect(toolbar.querySelector('[data-slot="git-pane-switch"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="branch-git-tabs"]')).toBeNull()
    // Commits has no toolbar of its own: one row of the same shape carries the switch.
    fireEvent.mouseDown(within(toolbar).getByRole('tab', { name: 'Commits' }), { button: 0 })
    const row = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-slot="branch-git-tabs"]')
      if (!node) throw new Error('no row yet')
      return node
    })
    expect(row.querySelector('[data-slot="branch-chip"]')?.textContent).toBe('cez/abc12345')
    expect(row.querySelector('[data-slot="diff-stat"]')?.textContent).toBe('+42 −8')
    expect(within(row).getByRole('tab', { name: 'Commits' }).getAttribute('aria-selected')).toBe('true')
    expect(document.querySelector('[data-slot="run-title-details"]')).toBeNull()
    expect(document.querySelector('[data-slot="run-title-row"]')).toBeNull()
    expect(document.querySelector('[data-slot="goal-task-back"]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Copy branch name cez/abc12345' })).toBeNull()
    // Chat, first in the strip, goes back to the task chat.
    expect(strip.getAllByRole('button')[0]!.textContent).toBe('Chat')
    fireEvent.click(strip.getByRole('button', { name: 'Chat' }))
    await waitFor(() => expect(document.querySelector('[data-slot="branch-chat"]')).toBeTruthy())
    expect(strip.getByRole('button', { name: 'Chat' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Close the branch' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('Classic /tasks/:id is unchanged', () => {
  it('keeps its full header: workflow, step count, ±, + Tag, the state pill and the tab row', async () => {
    run = ASKED
    renderClassic()
    const bar = await header()
    await waitFor(() => expect(document.querySelector('[data-slot="run-meta"]')).not.toBeNull())
    const meta = document.querySelector<HTMLElement>('[data-slot="run-meta"]')!
    expect(meta.textContent).toMatch(/quick-task/)
    expect(meta.querySelector('[data-slot="step-tally"]')?.textContent).toBe('1 of 2 done')
    expect(meta.textContent).toMatch(/\+42/)
    expect(meta.querySelector('[data-slot="run-tags"]')).not.toBeNull()
    expect(bar.getAllByText('Asked').length).toBeGreaterThan(0)
    expect(document.querySelector('[data-slot="run-tabs"]')).not.toBeNull()
  })

  it('keeps Classic’s thread bubbles and reading measure', async () => {
    historyEvents = CHAT
    renderClassic()
    const bubble = await waitFor(() => {
      const node = document.querySelector<HTMLElement>('[data-slot="user-bubble"]')
      if (!node) throw new Error('no bubble yet')
      return node
    })
    expect(bubble.className).toBe('group max-w-[78%] min-w-0 self-end rounded-2xl rounded-br-md bg-muted px-[15px] py-2.5 text-ui leading-[1.55] wrap-anywhere md:max-w-[70%]')
    expect(document.querySelector('[data-route="task-thread"] .max-w-\\[var\\(--measure\\)\\]')).not.toBeNull()
    expect(document.querySelector<HTMLElement>('[data-slot="thread-dock"]')?.getAttribute('style')).toBeNull()
  })

  it('keeps the usage line under the composer', async () => {
    historyEvents = CHAT
    renderClassic()
    await waitFor(() => expect(document.querySelector('[data-slot="session-usage"] [data-slot="run-usage"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="run-title-details"]')).toBeNull()
  })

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

  const rail = () => within(document.querySelector<HTMLElement>('[data-slot="task-rail"]')!)

  it('has no tab row, no cards and no terminal strip: the chat and one icon rail on the right', async () => {
    renderNewView()
    await waitFor(() => expect(stage()).not.toBeNull())
    expect(document.querySelector('[data-slot="layout-cards"]')).toBeNull()
    expect(document.querySelector('[data-slot="chat-first-chat"]')).not.toBeNull()
    await waitFor(() => expect(document.querySelector('[data-slot="task-rail"]')).not.toBeNull())
    // No Status card, no card panel; the rail carries the diff size; Notes is not a view.
    expect(document.querySelector('[data-slot="work-cards"]')).toBeNull()
    expect(card('status')).toBeNull()
    expect(rail().getByRole('button', { name: 'Changes' }).textContent).toMatch(/\+42/)
    expect(rail().getByRole('button', { name: 'Assets' })).toBeTruthy()
    expect(rail().queryByRole('button', { name: 'Notes' })).toBeNull()
    // Desktop: no terminal strip under the chat; the rail opens the terminal.
    expect(document.querySelector('[data-slot="terminal-strip"]')).toBeNull()
    expect(pane()).toBeNull()
  })

  it('a rail item opens its view beside the chat; clicking it again, ✕ and Esc close it', async () => {
    renderNewView()
    await waitFor(() => expect(document.querySelector('[data-slot="task-rail"]')).not.toBeNull())
    fireEvent.click(rail().getByRole('button', { name: 'Changes' }))
    await waitFor(() => expect(pane()?.getAttribute('data-pane')).toBe('changes'))
    expect(document.querySelector('[data-slot="chat-first-chat"]')).not.toBeNull()
    expect(rail().getByRole('button', { name: 'Changes' }).getAttribute('aria-pressed')).toBe('true')

    // Changes, Commits and Files share the pane behind one switch.
    const commits = within(pane()!).getByRole('tab', { name: 'Commits' })
    fireEvent.mouseDown(commits)
    fireEvent.click(commits)
    await waitFor(() => expect(pane()?.getAttribute('data-pane')).toBe('commits'))

    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(pane()).toBeNull())

    fireEvent.click(rail().getByRole('button', { name: 'Changes' }))
    await waitFor(() => expect(pane()).not.toBeNull())
    fireEvent.click(within(pane()!).getByRole('button', { name: 'Close' }))
    await waitFor(() => expect(pane()).toBeNull())
  })

  it('leads the header with the goal as a breadcrumb back, with no Back bar; Handoff notes sit in ⋯', async () => {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/w/tasks/demo/r1']}>
          <Routes>
            <Route path="/w/tasks/:projectId/:id/*" element={<GoalTaskView projectId="demo" view={undefined} backTo="/w/goal" goal={{ title: 'Ship the new view' }} trail={<span data-testid="goal-trail" />} otherGoals={[{ id: 'g2', title: 'Other goal' }]} onMoveToGoal={() => {}} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const bar = await header()
    const back = await bar.findByRole('link', { name: 'Back to the goal’s chat' })
    expect(back.textContent).toContain('Ship the new view')
    expect(back.getAttribute('href')).toBe('/w/goal')
    expect(bar.getByTestId('goal-trail')).toBeTruthy()
    // One row: the Move to… select left with the Back bar.
    expect(document.querySelectorAll('[data-slot="goal-task-back"]')).toHaveLength(1)
    expect(document.querySelector('[data-slot="goal-task-move"]')).toBeNull()

    const trigger = bar.getByRole('button', { name: 'More actions' })
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
    const menu = await within(document.body).findByRole('menu')
    expect(within(menu).getByText('Move to another goal')).toBeTruthy()
    fireEvent.click(within(menu).getByText('Handoff notes'))
    await waitFor(() => expect(pane()?.getAttribute('data-pane')).toBe('notes'))
  })

  it('a deep link opens its pane: /preview is the App', async () => {
    renderNewView('browser')
    await waitFor(() => expect(pane()?.getAttribute('data-pane')).toBe('app'))
  })
})
