import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { queryKeys } from '@/api/queries'
import { LinkScope } from '@/lib/project-router'
import { resetViewMemory } from '@/lib/view-memory'
import type { ApiRun, HealthResponse } from '@open-mercato/cezar-api-client'

import { TaskNotesRoute } from '../task-thread/task-notes'
import { reviveState, type ViewId } from './layout-state'

// The terminal needs xterm and a PTY; this suite is about the layout, so the view stands in and
// says how it was mounted (a column fills, the drawer docks).
vi.mock('./terminal-drawer', () => ({
  TerminalDrawer: ({ scope, fill }: { scope: { runId: string | null }; fill?: boolean }) => (
    <section data-testid="terminal" data-run={scope.runId ?? undefined} data-fill={fill ? '' : undefined} />
  ),
}))
vi.mock('../workflow-graph/task-graph', () => ({
  TaskGraphView: ({ run }: { run: { id: string } }) => <div data-testid="graph-view" data-run={run.id} />,
}))

const assetsLoaded = vi.hoisted(() => vi.fn())
vi.mock('../task-assets/assets-view', async (importOriginal) => {
  assetsLoaded()
  return importOriginal()
})

const { TaskWorkspaceRoute, classifyReference, RUN_STALLED_MS } = await import('./task-workspace')

let hostLayouts: Record<string, unknown> = {}
/** `GET /runs/r1/artifacts` (spec 2026-10-22-html-artifacts-and-impact). */
let hostArtifacts: { artifacts: unknown[]; truncated: boolean } = { artifacts: [], truncated: false }
/** `~/.cezar/ui-state.json`: where layouts saved for every task live (`savedLayouts`). */
let hostUiState: Record<string, unknown> = {}

beforeEach(() => {
  localStorage.clear()
  hostLayouts = {}
  hostUiState = {}
  hostArtifacts = { artifacts: [], truncated: false }
  // jsdom lays nothing out; give the strip room so it does not fold every card into `…`.
  vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(2000)
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  localStorage.clear()
  resetViewMemory()
})

const RUN: ApiRun = {
  id: 'r1',
  title: 'do the thing plz',
  titleSummary: 'Do the thing',
  workflow: 'quick-task',
  task: 'Summarize what this project does.',
  status: 'review',
  createdAt: '2026-07-15T08:00:00.000Z',
  tokensUsed: 0,
  archived: false,
  worktreePath: '/tmp/wt/r1',
  branch: 'cez/abc12345',
  baseBranch: 'main',
  seenAt: '2026-07-15T09:00:00.000Z',
  steps: [
    { id: 'task', name: 'Do the task', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, sessionId: 's-1' },
  ],
}

const health = (terminal: boolean): HealthResponse => ({
  version: '0.0.0-test',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  projects: [],
  bootProject: 'default',
  repoRoot: '/repo',
  repo: { root: '/repo', branch: 'main', remote: 'git@github.com:acme/demo.git' },
  checks: [],
  defaultRunner: 'claude',
  forge: { kind: 'github', available: true },
  capabilities: {
    localHandoff: true,
    terminal,
    designMode: true,
    tokenMetrics: true,
    tokenUsageMetrics: true,
    costMetrics: true,
    followups: false,
    phonePairing: false,
    singleProject: false,
    automations: false,
    webhooks: false,
    extensions: true,
    dispatch: false,
  },
})

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** What `GET /extensions/placements?location=task` answers (spec 2026-11-07-extension-placements); absent → not available. */
type TaskPlacements = { extensionId: string; name: string; status: string; error?: string; panels: { id: string; title: string; location: 'task' }[]; commands: { id: string; title: string; location: 'task' }[] }[]

function stubFetch({ terminal = true, run = RUN, placements }: { terminal?: boolean; run?: ApiRun; placements?: TaskPlacements } = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input)
      const method = init.method ?? 'GET'
      if (method === 'GET' && path === `/api/v1/runs/${RUN.id}`) return jsonResponse(run)
      if (method === 'GET' && path === '/api/v1/extensions/placements?location=task') {
        return jsonResponse({ available: placements !== undefined, extensions: placements ?? [] })
      }
      const panel = /^\/api\/v1\/extensions\/([^/]+)\/panels\/([^/?]+)\?runId=(.+)$/.exec(path)
      if (panel) {
        if (panel[2] === 'broken') return jsonResponse({ error: 'extension panel timed out' }, 400)
        return jsonResponse({ id: panel[2], title: `Notes for ${panel[3]}`, blocks: [{ type: 'status', label: 'Run', value: panel[3] }], actions: [{ id: 'summarize', label: 'Summarize from panel' }] })
      }
      if (method === 'POST' && path.endsWith('/invoke')) return jsonResponse({ ok: true, message: `Summarized ${JSON.parse(String(init.body)).runId}` })
      if (method === 'GET' && path === '/api/v1/health') return jsonResponse(health(terminal))
      if (method === 'GET' && path === '/api/v1/providers/status') {
        return jsonResponse({ providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
      }
      if (method === 'GET' && path === `/api/v1/runs/${RUN.id}/handoff`) return new Response('Synthetic handoff notes')
      if (method === 'GET' && path.startsWith(`/api/v1/runs/${RUN.id}/history`)) {
        return jsonResponse({ events: [], olderCursor: null, newerCursor: null })
      }
      if (method === 'GET' && path.startsWith(`/api/v1/runs/${RUN.id}/events`)) return jsonResponse([])
      if (method === 'GET' && path.startsWith(`/api/v1/runs/${RUN.id}/drafts`)) return jsonResponse({ surfaces: {} })
      if (method === 'GET' && path.startsWith(`/api/v1/runs/${RUN.id}/changes`)) {
        return jsonResponse({ files: [], stat: { adds: 0, dels: 0, files: 0 } })
      }
      if (method === 'GET' && path.startsWith(`/api/v1/runs/${RUN.id}/commits`)) return jsonResponse({ commits: [] })
      if (method === 'GET' && path === `/api/v1/runs/${RUN.id}/artifacts`) return jsonResponse(hostArtifacts)
      if (method === 'GET' && path.startsWith(`/api/v1/runs/${RUN.id}/files`)) {
        return jsonResponse({ type: 'dir', path: '', entries: [] })
      }
      const layouts = /^\/api\/v1\/runs\/([^/]+)\/layouts$/.exec(path)
      if (layouts) {
        const runId = decodeURIComponent(layouts[1]!)
        if (method === 'GET') return jsonResponse({ layouts: hostLayouts[runId] ?? null })
        if (method === 'PUT') {
          hostLayouts[runId] = JSON.parse(String(init.body ?? '{}'))
          return jsonResponse({ layouts: hostLayouts[runId] })
        }
      }
      if (path === '/api/v1/workspace/ui-state') {
        if (method === 'PUT') hostUiState = { ...hostUiState, ...JSON.parse(String(init.body ?? '{}')) }
        return jsonResponse(hostUiState)
      }
      if (method === 'GET' && path === '/api/v1/runs') return jsonResponse([run])
      if (method === 'GET' && path === '/api/v1/repo') return jsonResponse(health(terminal).repo)
      return jsonResponse({ error: `unstubbed: ${path}` }, 404)
    }),
  )
}

function renderWorkspace(view?: ViewId) {
  const path = view === undefined ? '/tasks/:id' : `/tasks/:id/${view}`
  const entry = view === undefined ? '/tasks/r1' : `/tasks/r1/${view}`
  return render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={[entry]}>
        <Routes>
          <Route path={path} element={<TaskWorkspaceRoute view={view} />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

it('defers loading Assets until its view is opened', async () => {
  expect(assetsLoaded).not.toHaveBeenCalled()
  stubFetch()
  const mounted = renderWorkspace()
  await ready()
  expect(assetsLoaded).not.toHaveBeenCalled()
  mounted.unmount()
  renderWorkspace('assets')
  await ready()
  await waitFor(() => expect(assetsLoaded).toHaveBeenCalledTimes(1))
})

const text = (element: Element | null | undefined) => element?.textContent?.replace(/\s+/g, ' ').trim()
const cardNames = () => Array.from(document.querySelectorAll('[data-slot="layout-card"]')).map(text)
// The view tab that shows, else the saved layout the Layout menu names.
const activeCard = () =>
  text(document.querySelector('[data-slot="layout-card"][data-active]')) ??
  document.querySelector('[data-action="layouts"][data-active-layout]')?.getAttribute('data-active-layout') ??
  undefined
const terminalTab = () => document.querySelector<HTMLElement>('[data-slot="layout-card"][data-fixed="terminal"]')

const openLayoutMenu = () => fireEvent.keyDown(screen.getByRole('button', { name: /^Layout/ }), { key: 'Enter' })
const columnViews = () =>
  Array.from(document.querySelectorAll('[data-slot="workspace-layout"][data-active] [data-slot="workspace-column"]')).map((column) => column.getAttribute('data-view'))

async function ready() {
  await waitFor(() => expect(document.querySelector('[data-route="task-workspace"]')).not.toBeNull())
  await waitFor(() => expect(activeCard()).toBeDefined())
  expect(document.querySelector('[data-route="task-workspace"]')?.className).toContain('min-w-0')
}

async function pickTile(view: ViewId) {
  const tile = () => document.querySelector<HTMLElement>(`[data-slot="view-tiles-stage"] [data-view="${view}"]`)
  await waitFor(() => expect(tile()).not.toBeNull())
  fireEvent.click(tile()!)
}

describe('the finished task header on Changes', () => {
  const prUrl = 'https://github.com/acme/demo/pull/2636'
  const finished: ApiRun = {
    ...RUN,
    titleSummary: 'Auto-reviewing PR with autofix',
    status: 'done',
    finishedAt: RUN.seenAt,
    pullRequestUrl: prUrl,
    steps: [...RUN.steps, { ...RUN.steps[0]!, id: 'continue', name: 'Continue' }],
  }
  const visibleTabs = ['Chat', 'Changes', 'Commits', 'Files', 'Preview', 'Assets', 'Terminal']

  it.each([
    { layout: 'Classic', entry: '/tasks/r1/changes', path: '/tasks/:id/changes', newView: false },
    { layout: 'standalone New View', entry: '/w/tasks/demo/r1/changes', path: '/w/tasks/:projectId/:id/changes', newView: true },
    {
      layout: 'goal-embedded New View',
      entry: '/ws/work/goals/goal/tasks/demo/r1/changes',
      path: '/ws/:workspaceId/goals/:goalId/tasks/:projectId/:id/changes',
      newView: true,
    },
  ])('shows the expected task controls in $layout', async ({ entry, path, newView }) => {
    if (newView) localStorage.setItem('cez:run-header-collapsed', '1')
    stubFetch({ run: finished })
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={[entry]}>
          <LinkScope projectId="demo">
            <Routes>
              <Route path={path} element={<TaskWorkspaceRoute view="changes" />} />
              <Route path="/w/tasks/:projectId/:id/notes" element={<TaskNotesRoute />} />
            </Routes>
          </LinkScope>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(activeCard()).toBe('Changes'))
    const header = within(document.querySelector<HTMLElement>('[data-slot="run-header"]')!)
    const controls = [
      header.queryByRole('button', { name: 'Full view' }),
      header.queryByRole('button', { name: /^(Collapse|Expand) header$/ }),
      header.queryByRole('button', { name: 'Open PR' }),
      header.queryByRole('button', { name: /^Continue$/ }),
      header.queryByRole('button', { name: 'Workflow: Continue, step 2 of 2' }),
      header.queryByRole('link', { name: 'Notes' }),
    ]
    expect(controls.map(Boolean)).toEqual(Array(6).fill(!newView))
    expect(Boolean(header.queryByRole('button', { name: /^(Show|Hide) run details$/ }))).toBe(!newView)
    expect(cardNames()).toEqual(visibleTabs)
    expect(await header.findByRole('button', { name: 'Open in…' })).toBeTruthy()
    const more = header.getByRole('button', { name: 'More actions' })
    expect(header.getByRole('link', { name: /^Open the pull request for Auto-reviewing PR with autofix/ }).getAttribute('href')).toBe(prUrl)
    expect(document.querySelector('[data-slot="run-header-details"]')?.className).not.toContain('md:hidden')

    if (!newView) return
    fireEvent.pointerDown(more)
    let menu = within(await screen.findByRole('menu'))
    fireEvent.click(menu.getByRole('menuitem', { name: /^Continue$/ }))
    await waitFor(() => expect(activeCard()).toBe('Chat'))
    expect(columnViews()).toContain('session')

    fireEvent.pointerDown(more)
    menu = within(await screen.findByRole('menu'))
    fireEvent.click(menu.getByRole('menuitem', { name: /^Notes$/ }))
    expect(await screen.findByText('Synthetic handoff notes')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Notes' })).toBeNull()
    expect(localStorage.getItem('cez:run-header-collapsed')).toBe('1')
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/continue'))).toBe(false)
  })
})

describe('a task record that does not arrive', () => {
  it('draws the caller\'s summary from the first frame while the record loads, then the task (#2924 loading)', async () => {
    stubFetch({ run: RUN })
    const answered = vi.mocked(fetch).getMockImplementation()!
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    vi.mocked(fetch).mockImplementation((input, init) =>
      String(input) === `/api/v1/runs/${RUN.id}` ? held.then(() => answered(input, init)) : answered(input, init))
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/tasks/r1']}>
          <Routes>
            <Route path="/tasks/:id" element={<TaskWorkspaceRoute pending={(notice) => <div data-testid="summary">{notice ?? 'no notice'}</div>} />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByTestId('summary').textContent).toBe('no notice')
    expect(document.querySelector('[data-slot="loading-state"]')).toBeNull()
    release()
    await waitFor(() => expect(document.querySelector('[data-route="task-workspace"][data-run-id="r1"]')).not.toBeNull())
    expect(screen.queryByTestId('summary')).toBeNull()
  })

  it('a slow record keeps the summary and adds the slow line with Retry under it', async () => {
    stubFetch({ run: RUN })
    const answered = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation((input, init) =>
      String(input) === `/api/v1/runs/${RUN.id}` ? new Promise<Response>(() => {}) : answered(input, init))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter initialEntries={['/tasks/r1']}>
            <Routes>
              <Route path="/tasks/:id" element={<TaskWorkspaceRoute pending={(notice) => <div data-testid="summary">{notice}</div>} />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      )
      await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
      expect(within(screen.getByTestId('summary')).getByText(/Still loading this task/)).toBeTruthy()
      expect(within(screen.getByTestId('summary')).getByRole('button', { name: 'Retry' })).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('replaces the skeleton with a message and Retry, and opens once the record answers', async () => {
    stubFetch({ run: { ...RUN, status: 'queued' } })
    const answered = vi.mocked(fetch).getMockImplementation()!
    let hold = true
    vi.mocked(fetch).mockImplementation((input, init) =>
      hold && String(input) === `/api/v1/runs/${RUN.id}` ? new Promise<Response>(() => {}) : answered(input, init))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      renderWorkspace()
      await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
      expect(screen.getByText(/Still loading this task — it may be starting or switching agents/)).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
    hold = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(document.querySelector('[data-route="task-workspace"][data-run-id="r1"]')).not.toBeNull())
  })

  it('in the new view a read that never answers turns into an error with Retry instead of spinning forever', async () => {
    stubFetch({ run: RUN })
    const answered = vi.mocked(fetch).getMockImplementation()!
    let hold = true
    vi.mocked(fetch).mockImplementation((input, init) =>
      hold && String(input) === `/api/v1/runs/${RUN.id}` ? new Promise<Response>(() => {}) : answered(input, init))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter initialEntries={['/tasks/r1']}>
            <Routes>
              <Route path="/tasks/:id" element={<TaskWorkspaceRoute pending={(notice) => <div data-testid="summary">{notice}</div>} />} />
            </Routes>
          </MemoryRouter>
        </QueryClientProvider>,
      )
      await act(async () => { await vi.advanceTimersByTimeAsync(RUN_STALLED_MS) })
      expect(screen.getByText('Could not load this task')).toBeTruthy()
      expect(screen.queryByText(/Still loading/)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
    hold = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(document.querySelector('[data-route="task-workspace"][data-run-id="r1"]')).not.toBeNull())
  })

  it('Classic keeps the slow-start line past the stall window (#2847)', async () => {
    stubFetch({ run: RUN })
    const answered = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation((input, init) =>
      String(input) === `/api/v1/runs/${RUN.id}` ? new Promise<Response>(() => {}) : answered(input, init))
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      renderWorkspace()
      await act(async () => { await vi.advanceTimersByTimeAsync(RUN_STALLED_MS) })
      expect(screen.getByText(/Still loading this task — it may be starting or switching agents/)).toBeTruthy()
      expect(screen.queryByText('Could not load this task')).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a failed read says so and offers Retry', async () => {
    stubFetch({ run: RUN })
    const answered = vi.mocked(fetch).getMockImplementation()!
    let fail = true
    vi.mocked(fetch).mockImplementation((input, init) =>
      fail && String(input) === `/api/v1/runs/${RUN.id}` ? Promise.resolve(new Response(JSON.stringify({ error: 'boom' }), { status: 500, headers: { 'content-type': 'application/json' } })) : answered(input, init))
    renderWorkspace()
    expect(await screen.findByText('Could not load this task', undefined, { timeout: 5_000 })).toBeTruthy()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(document.querySelector('[data-route="task-workspace"][data-run-id="r1"]')).not.toBeNull())
  })
})

describe('the task workspace (main)', () => {
  it('opens on Chat, with the layout strip in place of the route tabs', async () => {
    stubFetch()
    renderWorkspace()
    await ready()

    // Changes second; Terminal last, as a tab that toggles the drawer.
    expect(cardNames()).toEqual(['Chat', 'Changes', 'Commits', 'Files', 'Preview', 'Assets', 'Terminal'])
    expect(activeCard()).toBe('Chat')
    // One strip, never both: the old route links are gone from the header.
    expect(screen.queryByRole('link', { name: 'Changes' })).toBeNull()
    // Opening the task saves nothing: the host has never been written to.
    expect(hostLayouts.r1).toBeUndefined()
  })

  it('holding ⌘ prints each tab’s number on it; a quick ⌘ press or letting go hides them', async () => {
    vi.stubGlobal('navigator', { ...navigator, platform: 'MacIntel' })
    stubFetch()
    renderWorkspace()
    await ready()
    const hints = () => Array.from(document.querySelectorAll('[data-slot="tab-key-hint"]')).map(text)

    fireEvent.keyDown(window, { key: 'Meta', metaKey: true })
    fireEvent.keyUp(window, { key: 'Meta' })
    await new Promise((resolve) => setTimeout(resolve, 450))
    expect(hints()).toEqual([])

    fireEvent.keyDown(window, { key: 'Meta', metaKey: true })
    // The six views, then Notes — saved layouts are not numbered.
    await waitFor(() => expect(hints()).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']))
    fireEvent.keyUp(window, { key: 'Meta' })
    await waitFor(() => expect(hints()).toEqual([]))
    vi.unstubAllGlobals()
  })

  it('shows no tab numbers while a palette or dialog has the keyboard — ⌘N would not switch', async () => {
    vi.stubGlobal('navigator', { ...navigator, platform: 'MacIntel' })
    stubFetch()
    renderWorkspace()
    await ready()
    const hints = () => document.querySelectorAll('[data-slot="tab-key-hint"]').length

    // Held while a dialog is already up: nothing.
    const dialog = document.body.appendChild(Object.assign(document.createElement('div'), { role: 'dialog' }))
    dialog.setAttribute('role', 'dialog')
    fireEvent.keyDown(window, { key: 'Meta', metaKey: true })
    await new Promise((resolve) => setTimeout(resolve, 450))
    expect(hints()).toBe(0)
    fireEvent.keyUp(window, { key: 'Meta' })
    dialog.remove()

    // Held, hints up — then ⌘K opens a palette: they go.
    fireEvent.keyDown(window, { key: 'Meta', metaKey: true })
    await waitFor(() => expect(hints()).toBeGreaterThan(0))
    document.body.appendChild(dialog)
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    await waitFor(() => expect(hints()).toBe(0))
    fireEvent.keyUp(window, { key: 'Meta' })
    dialog.remove()
    vi.unstubAllGlobals()
  })

  it('off a Mac, shows no tab numbers while the terminal has focus — Ctrl chords are the shell’s there', async () => {
    vi.stubGlobal('navigator', { ...navigator, platform: 'Linux x86_64' })
    stubFetch()
    renderWorkspace()
    await ready()
    const hints = () => document.querySelectorAll('[data-slot="tab-key-hint"]').length
    const term = document.body.appendChild(Object.assign(document.createElement('div'), { className: 'xterm' }))
    const helper = term.appendChild(document.createElement('textarea'))
    helper.focus()

    fireEvent.keyDown(window, { key: 'Control', ctrlKey: true })
    await new Promise((resolve) => setTimeout(resolve, 450))
    expect(hints()).toBe(0)
    fireEvent.keyUp(window, { key: 'Control' })

    term.remove()
    fireEvent.keyDown(window, { key: 'Control', ctrlKey: true })
    await waitFor(() => expect(hints()).toBeGreaterThan(0))
    fireEvent.keyUp(window, { key: 'Control' })
    vi.unstubAllGlobals()
  })

  it('offers no Terminal anywhere when the cockpit allows no shell', async () => {
    stubFetch({ terminal: false })
    renderWorkspace()
    await ready()

    expect(cardNames()).not.toContain('Terminal')
    expect(screen.queryByRole('button', { name: /terminal/i })).toBeNull()
    // ⌥-click splits Chat into the working arrangement; its Split view opens the tile picker.
    fireEvent.click(document.querySelector<HTMLElement>('[data-fixed="changes"]')!, { altKey: true })
    await waitFor(() => expect(columnViews()).toEqual(['session', 'changes']))
    const splits = screen.getAllByRole('button', { name: 'Split view' })
    fireEvent.click(splits[splits.length - 1]!)
    await waitFor(() => expect(document.querySelector('[data-slot="view-tiles-stage"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="view-tiles-stage"] [data-view="terminal"]')).toBeNull()
    // The Preview needs no shell: it is offered either way.
    expect(document.querySelector('[data-slot="view-tiles-stage"] [data-view="browser"]')).not.toBeNull()
  })

  it('opens the Preview deep link on the real Preview, with its saved tabs and Design Mode', async () => {
    hostLayouts.r1 = {
      layouts: [
        {
          name: 'Browser',
          columns: [{ view: 'browser', width: 100, browser: { tabs: ['http://localhost:3000/', ''], active: 1 } }],
        },
      ],
      active: 'Chat',
    }
    stubFetch()
    renderWorkspace('browser')
    await ready()

    await waitFor(() => expect(activeCard()).toBe('Preview'))
    expect(columnViews()).toEqual(['browser'])
    expect(document.querySelectorAll('[data-slot="browser-tab"]')).toHaveLength(2)
    expect(document.querySelector('[data-slot="browser-design-toggle"]')).not.toBeNull()
  })

  it('puts a terminal beside the chat in a layout, saved on the host', async () => {
    stubFetch()
    renderWorkspace()
    await ready()

    fireEvent.click(document.querySelector<HTMLElement>('[data-fixed="changes"]')!, { altKey: true })
    await waitFor(() => expect(columnViews()).toEqual(['session', 'changes']))
    const splits = screen.getAllByRole('button', { name: 'Split view' })
    fireEvent.click(splits[splits.length - 1]!)
    await pickTile('terminal')
    await waitFor(() => expect(columnViews()).toEqual(['session', 'changes', 'terminal']))

    const terminal = await screen.findByTestId('terminal')
    expect(terminal.dataset.fill).toBe('')
    expect(terminal.dataset.run).toBe('r1')
    expect(terminalTab()?.hasAttribute('data-on')).toBe(true)

    await waitFor(() => {
      const saved = reviveState(hostLayouts.r1 ?? null)
      const built = saved.layouts.find((layout) => layout.name === saved.active)
      expect(built?.columns.map((column) => column.view)).toEqual(['session', 'changes', 'terminal'])
    })
  })

  it('opens the Terminal tab as a view of its own, like Preview — a click never adds it to what shows', async () => {
    stubFetch()
    renderWorkspace()
    await ready()

    fireEvent.click(terminalTab()!)
    await waitFor(() => expect(activeCard()).toBe('Terminal'))
    expect(columnViews()).toEqual(['terminal'])
    expect((await screen.findByTestId('terminal')).dataset.fill).toBe('')

    // ⌥-click is the way to put it beside a view.
    fireEvent.click(document.querySelector<HTMLElement>('[data-fixed="session"]')!)
    await waitFor(() => expect(activeCard()).toBe('Chat'))
    fireEvent.click(terminalTab()!, { altKey: true })
    await waitFor(() => expect(columnViews()).toEqual(['session', 'terminal']))

    // A column's "Move to bottom" docks the same shells as the drawer.
    fireEvent.click(screen.getByRole('button', { name: 'Move to bottom' }))
    await waitFor(() => expect(columnViews()).not.toContain('terminal'))
    expect((await screen.findByTestId('terminal')).dataset.fill).toBeUndefined()
  })

  it('drops the Terminal tab beside the view it was opened from when the Terminal itself shows', async () => {
    stubFetch()
    renderWorkspace()
    await ready()
    fireEvent.click(document.querySelector<HTMLElement>('[data-fixed="changes"]')!)
    await waitFor(() => expect(activeCard()).toBe('Changes'))
    fireEvent.click(terminalTab()!)
    await waitFor(() => expect(activeCard()).toBe('Terminal'))

    const data = new Map<string, string>()
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
      get types() {
        return [...data.keys()]
      },
      effectAllowed: 'all',
      dropEffect: 'none',
    }
    fireEvent.dragStart(terminalTab()!, { dataTransfer })
    const right = await waitFor(() => {
      const zones = document.querySelectorAll('[data-slot="view-drop-zones"] [data-drop-zone="insert"]')
      expect(zones.length).toBe(2)
      return zones[1]!
    })
    fireEvent.dragOver(right, { dataTransfer })
    fireEvent.drop(right, { dataTransfer })
    await waitFor(() => expect(columnViews()).toEqual(['changes', 'terminal']))

    // ⌥-click from the Terminal does the same.
    fireEvent.click(terminalTab()!)
    await waitFor(() => expect(activeCard()).toBe('Terminal'))
    fireEvent.click(terminalTab()!, { altKey: true })
    await waitFor(() => expect(columnViews()).toEqual(['changes', 'terminal']))
  })

  it('gives a lone view its bar — the split only: no name, no view switcher, no close', async () => {
    stubFetch()
    renderWorkspace()
    await ready()
    const header = await waitFor(() => document.querySelector<HTMLElement>('[data-slot="workspace-column-header"]')!)
    expect(header.textContent).not.toContain('Chat')
    expect(header.querySelector('[data-action="split-view"]')).not.toBeNull()
    expect(header.querySelector('[data-action="change-view"]')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Close Chat' })).toBeNull()

    // Splitting the Chat tab builds the working arrangement; the Chat tab stays one view.
    fireEvent.click(screen.getByRole('button', { name: 'Split view' }))
    await pickTile('files')
    await waitFor(() => expect(activeCard()).toBe('Custom'))
    expect(columnViews()).toEqual(['session', 'files'])
    expect(document.querySelectorAll('[data-action="change-view"]')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Close Chat' })).not.toBeNull()
  })

  it('docks the drawer under any layout, and the ` key toggles it', async () => {
    stubFetch()
    renderWorkspace('changes')
    await ready()
    await waitFor(() => expect(activeCard()).toBe('Changes'))
    expect(screen.queryByTestId('terminal')).toBeNull()

    fireEvent.keyDown(window, { key: '`' })
    const drawer = await screen.findByTestId('terminal')
    expect(drawer.dataset.fill).toBeUndefined()
    // The tab is lit while the drawer is up; the view that shows stays.
    expect(terminalTab()?.hasAttribute('data-on')).toBe(true)
    expect(activeCard()).toBe('Changes')
    fireEvent.keyDown(window, { key: '`' })
    await waitFor(() => expect(screen.queryByTestId('terminal')).toBeNull())
  })

  it('folds tabs until the row stops overflowing, so the Layout menu is never pushed out of the strip', async () => {
    // jsdom lays nothing out: a 300px row whose content is 100px per card plus its two buttons.
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(300)
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      if (this.getAttribute('data-slot') !== 'layout-cards') return 0
      return this.querySelectorAll('[data-slot="layout-card"]').length * 100 + 60
    })
    stubFetch()
    renderWorkspace()
    await ready()

    await waitFor(() => expect(cardNames().length).toBeLessThanOrEqual(2))
    expect(activeCard()).toBe('Chat')
    expect(screen.getByRole('button', { name: /more views/ })).not.toBeNull()
    expect(screen.getByRole('button', { name: /^Layout/ })).not.toBeNull()
  })

  it('opens /terminal as its own card', async () => {
    stubFetch()
    renderWorkspace('terminal')
    expect((await screen.findByTestId('terminal')).dataset.fill).toBe('')
    await waitFor(() => expect(activeCard()).toBe('Terminal'))
    expect(terminalTab()?.getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps a left layout mounted, hidden, so going back to Changes does not rebuild it', async () => {
    stubFetch()
    renderWorkspace()
    await ready()
    const visible = () => document.querySelector('[data-slot="workspace-layout"][data-active]')
    const select = (view: ViewId) =>
      fireEvent.click(document.querySelector(`[data-slot="layout-card"][data-fixed="${view}"]`) as HTMLElement)

    select('changes')
    await waitFor(() => expect(columnViews()).toEqual(['changes']))
    const changes = visible()

    select('session')
    await waitFor(() => expect(columnViews()).toEqual(['session']))
    expect(changes?.isConnected).toBe(true)
    expect(changes?.hasAttribute('data-active')).toBe(false)

    select('changes')
    await waitFor(() => expect(columnViews()).toEqual(['changes']))
    expect(visible()).toBe(changes)
  })

  it('sends the \\ key to the layout on screen, never to a kept one hidden behind it', async () => {
    stubFetch()
    renderWorkspace()
    await ready()
    // ⌥-click builds a split layout, whose windows carry Split view buttons.
    fireEvent.click(document.querySelector<HTMLElement>('[data-fixed="changes"]')!, { altKey: true })
    await waitFor(() => expect(columnViews()).toEqual(['session', 'changes']))

    fireEvent.click(document.querySelector<HTMLElement>('[data-slot="layout-card"][data-fixed="changes"]')!)
    await waitFor(() => expect(columnViews()).toEqual(['changes']))
    const hidden = () => document.querySelector('[data-slot="workspace-layout"]:not([data-active])')
    // The split layout is kept, hidden, with its Split view buttons still in the DOM.
    expect(hidden()?.querySelector('[data-action="split-view"]')).not.toBeNull()

    // The key splits the layout on screen — the hidden one sits later in the DOM, so a stage-wide
    // lookup would have pressed ITS last Split view instead.
    fireEvent.keyDown(document.body, { key: '\\' })
    await waitFor(() =>
      expect(document.querySelector('[data-slot="workspace-layout"][data-active] [data-slot="view-tiles-stage"]')).not.toBeNull(),
    )
  })

  it('gives each task its own Changes view — the previous task\'s diff never renders under the next', async () => {
    // Both tasks open on Changes. A guard: one ChangesView reused across them would let its
    // deferred diff hand the second task's first render the first task's files.
    const onChanges = { layouts: [{ name: 'Chat', columns: [{ view: 'session', width: 100 }] }, { name: 'Changes', columns: [{ view: 'changes', width: 100 }] }], active: 'Changes' }
    hostLayouts = { r1: onChanges, r2: onChanges }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
        const path = String(input)
        const run = /^\/api\/v1\/runs\/(r[12])(\/.*)?$/.exec(path)
        if (path === '/api/v1/health') return jsonResponse(health(true))
        if (path === '/api/v1/runs') return jsonResponse([RUN, { ...RUN, id: 'r2' }])
        if (path === '/api/v1/repo') return jsonResponse(health(true).repo)
        if (!run) return jsonResponse({ error: `unstubbed: ${path}` }, 404)
        const [, id, rest = ''] = run
        if (rest === '') return jsonResponse({ ...RUN, id })
        if (rest === '/layouts') return jsonResponse({ layouts: (init.method ?? 'GET') === 'GET' ? hostLayouts[id!] : JSON.parse(String(init.body)) })
        if (rest.startsWith('/drafts')) return jsonResponse({ surfaces: {} })
        if (rest.startsWith('/changes')) return jsonResponse({ files: [], stat: { adds: 0, dels: 0, files: 0 } })
        return jsonResponse([])
      }),
    )
    let navigate: (to: string) => void = () => {}
    function Navigator() {
      const go = useNavigate()
      navigate = (to) => void go(to)
      return null
    }
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/tasks/r1']}>
          <Navigator />
          <Routes>
            <Route path="/tasks/:id" element={<TaskWorkspaceRoute />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const changesView = () => document.querySelector('[data-route="task-changes"]')
    await waitFor(() => expect(changesView()).not.toBeNull())
    const first = changesView()

    navigate('/tasks/r2')
    await waitFor(() => expect(document.querySelector('[data-route="task-workspace"]')?.getAttribute('data-run-id')).toBe('r2'))
    await waitFor(() => expect(changesView()).not.toBeNull())
    expect(changesView()).not.toBe(first)
  })

  it('never keeps a Preview layout once left — a hidden page would keep running', async () => {
    stubFetch()
    renderWorkspace()
    await ready()
    fireEvent.click(document.querySelector('[data-slot="layout-card"][data-fixed="browser"]') as HTMLElement)
    await waitFor(() => expect(columnViews()).toEqual(['browser']))
    const preview = document.querySelector('[data-slot="workspace-layout"][data-active]')

    fireEvent.click(document.querySelector('[data-slot="layout-card"][data-fixed="session"]') as HTMLElement)
    await waitFor(() => expect(columnViews()).toEqual(['session']))
    expect(preview?.isConnected).toBe(false)
  })

  it('splits the screen when a view tab is dropped beside the chat', async () => {
    stubFetch()
    renderWorkspace()
    await ready()

    const tab = document.querySelector('[data-slot="layout-card"][data-fixed="changes"]') as HTMLElement
    const data = new Map<string, string>()
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
      get types() {
        return [...data.keys()]
      },
      effectAllowed: 'all',
      dropEffect: 'none',
    }
    fireEvent.dragStart(tab, { dataTransfer })
    const zones = await waitFor(() => {
      const found = document.querySelectorAll('[data-slot="view-drop-zones"] [data-drop-zone="insert"]')
      expect(found.length).toBe(2)
      return found
    })
    fireEvent.dragOver(zones[1]!, { dataTransfer })
    fireEvent.drop(zones[1]!, { dataTransfer })

    // The fixed Chat card stays one view; the pair is the task's working arrangement, not a new layout.
    await waitFor(() => expect(activeCard()).toBe('Custom'))
    expect(document.querySelector('[data-slot="view-drop-zones"]')).toBeNull()
    await waitFor(() => {
      const saved = reviveState(hostLayouts.r1 ?? null)
      const built = saved.layouts.find((layout) => layout.name === 'Custom')
      expect(built?.columns.map((column) => column.view)).toEqual(['session', 'changes'])
    })
  })

  it('saves a layout only when the user names it, for every task, and opens it from the Layout menu', async () => {
    hostUiState = { savedLayouts: [{ name: 'Debug', columns: [{ view: 'files', width: 60 }, { view: 'terminal', width: 40 }] }] }
    stubFetch()
    renderWorkspace()
    await ready()

    // Splitting names nothing: the task's working arrangement, and still one saved layout.
    fireEvent.click(document.querySelector<HTMLElement>('[data-fixed="changes"]')!, { altKey: true })
    await waitFor(() => expect(activeCard()).toBe('Custom'))
    expect(hostUiState.savedLayouts).toHaveLength(1)

    openLayoutMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: /Save current view as layout/ }))
    const field = await screen.findByRole('textbox', { name: 'Layout name' })
    expect((field as HTMLInputElement).value).toBe('Chat + Changes')
    // A view tab's name is not a layout's.
    fireEvent.change(field, { target: { value: 'Changes' } })
    expect(screen.getByRole('button', { name: 'Save' }).hasAttribute('disabled')).toBe(true)
    fireEvent.change(field, { target: { value: 'Review' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(activeCard()).toBe('Review'))
    await waitFor(() =>
      expect(hostUiState.savedLayouts).toEqual([
        { name: 'Debug', columns: [{ view: 'files', width: 60 }, { view: 'terminal', width: 40 }] },
        { name: 'Review', columns: [{ view: 'session', width: 50 }, { view: 'changes', width: 50 }] },
      ]),
    )

    // A layout saved elsewhere opens here with its own arrangement.
    openLayoutMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: /Debug/ }))
    await waitFor(() => expect(activeCard()).toBe('Debug'))
    expect(columnViews()).toEqual(['files', 'terminal'])

    openLayoutMenu()
    fireEvent.click(await screen.findByRole('button', { name: 'Delete saved layout Review' }))
    await waitFor(() => expect(hostUiState.savedLayouts).toEqual([expect.objectContaining({ name: 'Debug' })]))

    // The menu stays open after a ×. The row's × is pointer-only; Delete on the focused row does
    // the same from the keyboard.
    fireEvent.keyDown(await screen.findByRole('menuitem', { name: /Debug/ }), { key: 'Delete' })
    await waitFor(() => expect(hostUiState.savedLayouts).toEqual([]))
  })
})

describe('the task workspace — unknown run', () => {
  it('"Back to tasks" goes to the task list — `/` is the Now page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'not found' }, 404)),
    )
    renderWorkspace()
    const link = await screen.findByRole('link', { name: 'Back to tasks' })
    expect(link.getAttribute('href')).toBe('/tasks')
  })
})

describe('classifyReference', () => {
  it('claims task paths and commit shas, and leaves prose alone', () => {
    expect(classifyReference('src/app.ts:12')).toEqual({ view: 'files', value: 'src/app.ts' })
    expect(classifyReference('/tmp/wt/r1/src/a.ts', '/tmp/wt/r1')).toEqual({ view: 'files', value: 'src/a.ts' })
    expect(classifyReference('3f7eaf02')).toEqual({ view: 'commits', value: '3f7eaf02' })
    expect(classifyReference('/etc/passwd')).toBeNull()
    expect(classifyReference('e.g')).toBeNull()
  })
})

describe('the extensions view (spec 2026-11-07-extension-placements)', () => {
  const TASK_EXTENSION: TaskPlacements[number] = {
    extensionId: 'example', name: 'Example', status: 'running',
    panels: [{ id: 'notes', title: 'Notes', location: 'task' }],
    commands: [{ id: 'summarize', title: 'Summarize this task', location: 'task' }],
  }
  const extensionsTab = () => document.querySelector<HTMLElement>('[data-slot="layout-card"][data-fixed="extensions"]')
  const requests = () => (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map(([url]) => String(url))

  it('is not offered when no enabled extension contributes to it', async () => {
    stubFetch()
    renderWorkspace()
    await ready()
    await waitFor(() => expect(requests()).toContain('/api/v1/extensions/placements?location=task'))

    expect(cardNames()).toEqual(['Chat', 'Changes', 'Commits', 'Files', 'Preview', 'Assets', 'Terminal'])
    expect(extensionsTab()).toBeNull()
    // ⌥-click splits Chat; its Split view opens the tile picker.
    fireEvent.click(document.querySelector<HTMLElement>('[data-fixed="changes"]')!, { altKey: true })
    await waitFor(() => expect(columnViews()).toEqual(['session', 'changes']))
    const splits = screen.getAllByRole('button', { name: 'Split view' })
    fireEvent.click(splits[splits.length - 1]!)
    await waitFor(() => expect(document.querySelector('[data-slot="view-tiles-stage"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="view-tiles-stage"] [data-view="extensions"]')).toBeNull()
    expect(document.querySelector('[data-slot="view-tiles-stage"] [data-view="browser"]')).not.toBeNull()
  })

  it('joins the strip after Terminal (keeping its 9 key) and the tiles beside Preview, once an extension contributes', async () => {
    stubFetch({ placements: [TASK_EXTENSION] })
    renderWorkspace()
    await ready()

    await waitFor(() => expect(cardNames()).toEqual(['Chat', 'Changes', 'Commits', 'Files', 'Preview', 'Assets', 'Terminal', 'Extensions']))
    fireEvent.click(document.querySelector<HTMLElement>('[data-fixed="changes"]')!, { altKey: true })
    await waitFor(() => expect(columnViews()).toEqual(['session', 'changes']))
    const splits = screen.getAllByRole('button', { name: 'Split view' })
    fireEvent.click(splits[splits.length - 1]!)
    await waitFor(() => expect(document.querySelector('[data-slot="view-tiles-stage"]')).not.toBeNull())
    const tiles = [...document.querySelectorAll('[data-slot="view-tiles-stage"] [data-view]')].map((tile) => tile.getAttribute('data-view'))
    expect(tiles.indexOf('extensions')).toBe(tiles.indexOf('browser') + 2) // Assets remains between Preview and Extensions.
    expect(tiles.indexOf('terminal')).toBe(tiles.indexOf('extensions') + 1)
  })

  it('renders each task panel as a card loaded with the run id, and runs header commands with it', async () => {
    stubFetch({ placements: [TASK_EXTENSION] })
    renderWorkspace()
    await ready()
    await waitFor(() => expect(extensionsTab()).not.toBeNull())

    fireEvent.click(extensionsTab()!)

    await waitFor(() => expect(columnViews()).toEqual(['extensions']))
    const card = await screen.findByRole('region', { name: 'Notes for r1' })
    expect(card.closest('[data-extension-panel]')?.getAttribute('data-extension-panel')).toBe('example/notes')
    expect(requests()).toContain('/api/v1/extensions/example/panels/notes?runId=r1')

    const command = document.querySelector<HTMLElement>('[data-slot="workspace-column-header"] [data-extension-command="example/summarize"]')
    expect(command?.textContent).toBe('Summarize this task')
    fireEvent.click(command!)
    const outcome = await screen.findByText('Summarized r1')
    expect(outcome.closest('[aria-live="polite"]')).not.toBeNull()
    const invoke = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.find(([url]) => String(url).endsWith('/invoke'))
    expect(String(invoke?.[0])).toBe('/api/v1/extensions/example/commands/summarize/invoke')
    expect(JSON.parse(String((invoke?.[1] as RequestInit).body))).toEqual({ runId: 'r1' })

    // A panel's own action carries the run too.
    fireEvent.click(within(card).getByRole('button', { name: 'Summarize from panel' }))
    await waitFor(() => expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => String(url).endsWith('/invoke'))).toHaveLength(2))
  })

  it('keeps a failed extension and a broken panel inside their own cards', async () => {
    stubFetch({
      placements: [
        { extensionId: 'dead', name: 'Dead', status: 'failed', error: 'worker exited with code 1', panels: [{ id: 'x', title: 'X', location: 'task' }], commands: [{ id: 'never', title: 'Never offered', location: 'task' }] },
        { ...TASK_EXTENSION, panels: [{ id: 'broken', title: 'Broken', location: 'task' }, ...TASK_EXTENSION.panels] },
      ],
    })
    renderWorkspace()
    await ready()
    await waitFor(() => expect(extensionsTab()).not.toBeNull())
    fireEvent.click(extensionsTab()!)

    await screen.findByRole('region', { name: 'Notes for r1' })
    const alerts = (await screen.findAllByRole('alert')).map((alert) => alert.textContent)
    // A stopped worker is a status (no re-announcement on every mount); a failed load is an alert.
    expect(screen.getAllByRole('status').map((status) => status.textContent)).toContain('Dead: worker exited with code 1')
    expect(alerts).toContain('Example: extension panel timed out')
    expect(screen.getByRole('button', { name: 'Retry panel' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open Settings → Extensions' }).getAttribute('href')).toBe('/settings/global/extensions?project=default&extension=dead')
    expect(document.querySelector('[data-extension-command="dead/never"]')).toBeNull()
    expect(document.querySelector('[data-extension-command="example/summarize"]')).not.toBeNull()
  })

  it('shows an honest empty state for a saved layout naming the view when nothing contributes', async () => {
    hostLayouts.r1 = { layouts: [{ name: 'Extensions', columns: [{ view: 'extensions', width: 100 }] }], active: 'Extensions' }
    stubFetch()
    renderWorkspace()
    // No `ready()`: the view's own tab is not on the strip, so no card is active — that is the point.
    await waitFor(() => expect(document.querySelector('[data-route="task-workspace"]')).not.toBeNull())

    await waitFor(() => expect(columnViews()).toEqual(['extensions']))
    expect(await screen.findByRole('heading', { name: 'No extension panels for this task' })).toBeTruthy()
    expect(extensionsTab()).toBeNull()
  })

  it('opens /extensions as its own card', async () => {
    stubFetch({ placements: [TASK_EXTENSION] })
    renderWorkspace('extensions')
    await screen.findByRole('region', { name: 'Notes for r1' })
    await waitFor(() => expect(activeCard()).toBe('Extensions'))
  })
})

describe('the task workspace — Assets (spec 2026-10-22-html-artifacts-and-impact)', () => {
  const DEMO = { name: 'demo.html', kind: 'html', title: 'Dry-run demo', size: 10, updatedAt: '2026-10-22T10:00:00.000Z' }
  const NOTES = { name: 'notes.md', kind: 'markdown', title: 'Notes', size: 10, updatedAt: '2026-10-22T11:00:00.000Z' }
  const badge = () => document.querySelector('[data-fixed="assets"] [data-slot="tab-badge"]')?.textContent ?? null

  it('deep-links to the Assets view, framing the published page, with a count on its tab', async () => {
    stubFetch()
    hostArtifacts = { artifacts: [DEMO], truncated: false }
    renderWorkspace('assets' as ViewId)
    await ready()
    await waitFor(() => expect(document.querySelector('iframe[title="Dry-run demo"]')).not.toBeNull())
    expect(activeCard()).toBe('Assets1')
    expect(badge()).toBe('1')
  })

  it('the listing the SSE frame replaces bumps the tab badge live', async () => {
    stubFetch()
    hostArtifacts = { artifacts: [DEMO], truncated: false }
    const client = createQueryClient()
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/tasks/r1']}>
          <Routes>
            <Route path="/tasks/:id" element={<TaskWorkspaceRoute />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await ready()
    await waitFor(() => expect(badge()).toBe('1'))
    act(() => {
      client.setQueryData(queryKeys.runs.artifacts('r1'), { artifacts: [DEMO, NOTES], truncated: false })
    })
    await waitFor(() => expect(badge()).toBe('2'))
  })

  it('shows no badge while the run has published nothing', async () => {
    stubFetch()
    renderWorkspace()
    await ready()
    await waitFor(() => expect(document.querySelector('[data-fixed="assets"]')).not.toBeNull())
    expect(badge()).toBeNull()
  })
})

describe('the grouped view strip (design 2026-11, Proposal 3)', () => {
  const RUN_WITH_DIFF: ApiRun = { ...RUN, diffStat: { adds: 68, dels: 15, files: 3 } }
  const stubWithRun = (record: ApiRun) => {
    stubFetch()
    const base = vi.mocked(fetch)
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input)
      if ((init.method ?? 'GET') === 'GET' && (path === `/api/v1/runs/${record.id}` || path === '/api/v1/runs')) {
        return jsonResponse(path === '/api/v1/runs' ? [record] : record)
      }
      return base(input, init)
    }))
  }

  it("reads Chat | Changes · Commits · Files | Notes · Preview · Assets · Terminal — main's 1–9 order", async () => {
    stubFetch()
    renderWorkspace()
    await ready()
    const strip = document.querySelector('[data-slot="layout-cards"]') as HTMLElement
    const row = [...strip.querySelectorAll('[data-strip-item], [data-strip-separator]')].map((node) =>
      node.hasAttribute('data-strip-separator') ? '|' : text(node),
    )
    expect(row).toEqual(['Chat', '|', 'Changes', 'Commits', 'Files', '|', 'Notes', 'Preview', 'Assets', 'Terminal'])
    expect(strip.querySelectorAll('[role="separator"]')).toHaveLength(2)
  })

  it('the Changes tab counts the files the run changed; nothing while it changed none', async () => {
    stubWithRun(RUN_WITH_DIFF)
    renderWorkspace()
    await ready()
    const changes = document.querySelector('[data-slot="layout-card"][data-fixed="changes"]') as HTMLElement
    expect(changes.querySelector('[data-slot="tab-badge"]')?.textContent).toBe('3')
    cleanup()
    stubFetch()
    renderWorkspace()
    await ready()
    expect(document.querySelector('[data-fixed="changes"] [data-slot="tab-badge"]')).toBeNull()
  })

  it('a grouped tab still carries the view drag payload, and ⌥-click still opens it beside', async () => {
    stubFetch()
    renderWorkspace()
    await ready()
    const files = document.querySelector('[data-slot="layout-card"][data-fixed="files"]') as HTMLElement
    expect(files.getAttribute('draggable')).toBe('true')
    const data = new Map<string, string>()
    const dataTransfer = {
      setData: (type: string, value: string) => data.set(type, value),
      getData: (type: string) => data.get(type) ?? '',
      get types() {
        return [...data.keys()]
      },
      effectAllowed: 'all',
      dropEffect: 'none',
    }
    fireEvent.dragStart(files, { dataTransfer })
    expect(data.get('text/cez-view')).toBe('files')
    fireEvent.dragEnd(files, { dataTransfer })
    fireEvent.click(document.querySelector<HTMLElement>('[data-fixed="graph"], [data-fixed="commits"]')!, { altKey: true })
    await waitFor(() => expect(activeCard()).toBe('Custom'))
    expect(columnViews()).toEqual(['session', 'commits'])
  })

  it('on a phone the row scrolls, every tab on it, instead of folding into …', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      addEventListener: () => {},
      removeEventListener: () => {},
    }))
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(300)
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockImplementation(function (this: Element) {
      if (this.getAttribute('data-slot') !== 'layout-cards') return 0
      return this.querySelectorAll('[data-slot="layout-card"]').length * 100 + 60
    })
    stubFetch()
    renderWorkspace()
    await ready()
    await waitFor(() => expect(cardNames()).toEqual(['Chat', 'Changes', 'Commits', 'Files', 'Preview', 'Assets', 'Terminal']))
    expect(screen.queryByRole('button', { name: /more views/ })).toBeNull()
    const strip = document.querySelector('[data-slot="layout-cards"]') as HTMLElement
    expect(strip.className).toContain('overflow-x-auto')
    expect(strip.querySelector('[data-slot="strip-fade"]')).not.toBeNull()
  })
})

describe('the built-in Review layout', () => {
  it('is offered in every task, marked built-in, and opens Chat beside Changes', async () => {
    stubFetch()
    renderWorkspace()
    await ready()
    expect(activeCard()).toBe('Chat')
    openLayoutMenu()
    const row = await screen.findByRole('menuitem', { name: /Review/ })
    expect(row.getAttribute('data-layout-kind')).toBe('built-in')
    expect(row.querySelector('[data-slot="layout-built-in"]')?.textContent).toBe('Built-in')
    fireEvent.click(row)
    await waitFor(() => expect(activeCard()).toBe('Review'))
    expect(columnViews()).toEqual(['session', 'changes'])
    // A choice the user made is the task's saved state, as any layout switch is; nothing new.
    await waitFor(() => expect(reviveState(hostLayouts.r1 ?? null).active).toBe('Review'))
    expect(hostUiState.savedLayouts).toBeUndefined()
  })

  it('is never the default of a never-opened task: Chat alone, even on a wide window', async () => {
    // Owner review (2026-11-12): Changes is opened by the user, not for them.
    vi.stubGlobal('innerWidth', 1400)
    stubFetch()
    renderWorkspace()
    await ready()
    expect(activeCard()).toBe('Chat')
    expect(columnViews()).toEqual(['session'])
    // Merely opening the task writes nothing: the host still has never heard of it.
    expect(hostLayouts.r1).toBeUndefined()
  })

  it('a task with saved layouts keeps them — the default is for the first visit only', async () => {
    vi.stubGlobal('innerWidth', 1400)
    hostLayouts.r1 = { layouts: [{ name: 'Files', columns: [{ view: 'files', width: 100 }] }], active: 'Files' }
    stubFetch()
    renderWorkspace()
    await ready()
    expect(activeCard()).toBe('Files')
  })

  it('a user layout saved under the same name stands in for it; deleting that brings it back', async () => {
    hostUiState = { savedLayouts: [{ name: 'Review', columns: [{ view: 'files', width: 50 }, { view: 'changes', width: 50 }] }] }
    stubFetch()
    renderWorkspace()
    await ready()
    openLayoutMenu()
    const rows = await screen.findAllByRole('menuitem', { name: /Review/ })
    expect(rows).toHaveLength(1)
    expect(rows[0]!.getAttribute('data-layout-kind')).toBe('saved')
    fireEvent.click(await screen.findByRole('button', { name: 'Delete saved layout Review' }))
    await waitFor(() => expect(hostUiState.savedLayouts).toEqual([]))
    await waitFor(() => expect(screen.getByRole('menuitem', { name: /Review/ }).getAttribute('data-layout-kind')).toBe('built-in'))
  })

  it('can be hidden on this browser, and shown again — never deleted', async () => {
    stubFetch()
    renderWorkspace()
    await ready()
    openLayoutMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: /Review/ }))
    await waitFor(() => expect(activeCard()).toBe('Review'))
    openLayoutMenu()
    fireEvent.click(await screen.findByRole('button', { name: 'Hide built-in layout Review' }))
    // Gone from the saved list; the card this task already opened stays its own ("This task").
    await waitFor(() => expect(screen.getByRole('menuitem', { name: /^Review/ }).getAttribute('data-layout-kind')).toBe('task'))
    expect(localStorage.getItem('cez:hidden-layouts')).toBe('["Review"]')
    // A fresh task opens on Chat, hidden or not.
    cleanup()
    hostLayouts = {}
    stubFetch()
    renderWorkspace()
    await ready()
    expect(activeCard()).toBe('Chat')
    openLayoutMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Show built-in layouts' }))
    openLayoutMenu()
    expect((await screen.findByRole('menuitem', { name: /Review/ })).getAttribute('data-layout-kind')).toBe('built-in')
    expect(localStorage.getItem('cez:hidden-layouts')).toBeNull()
  })
})
