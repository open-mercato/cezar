import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type { ProjectListEntry, RunIndexEntry } from '@open-mercato/cezar-api-client'
import { ListViewProvider, useListView } from '@/components/list-view'
import { __clearRememberedStatusesForTests, workspaceQueryKeys } from '@/api/queries'
import { Toaster, resetToasts } from '@/components/ui/toaster'
import { deriveAttention } from '@/lib/attention'

import { clearManagerOrigins } from '@/lib/managers'

import { tasksScroll } from '@/lib/global-tasks'

import { GlobalTasksRoute } from './global-tasks'
import { ManagerBackLink } from './manager/manager-back-link'
import { resolveConflictsPrompt } from './task-thread/run-actions'

// Every row derives its attention once per render, which makes the call count a render count for
// the rows without reaching into React internals.
vi.mock('@/lib/attention', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/attention')>()
  return { ...actual, deriveAttention: vi.fn(actual.deriveAttention) }
})

/**
 * The global Tasks page, wired to stubbed `/api/v1/projects` + `/api/v1/workspace/runs-index`.
 *
 * The behaviors worth a DOM test rather than a unit one: the rows link into each task's OWN
 * project (this page renders outside every scope, so a scoped link would silently point at the
 * wrong repo), the tag chips are a real multi-select, and the truncation notice is not silent.
 */

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
  // Reference statuses are remembered for the LIFETIME OF THE TAB, deliberately (a re-keyed batch
  // must not blank the chips) — which in vitest means one case's statuses would otherwise be
  // remembered by the next one in this file.
  __clearRememberedStatusesForTests()
  // Saved list scroll offsets live in sessionStorage.
  sessionStorage.clear()
})

const PROJECTS: ProjectListEntry[] = [
  {
    id: 'api',
    name: 'API',
    root: '/repos/api',
    addedAt: '2026-07-01T10:00:00Z',
    lastOpenedAt: '2026-07-01T10:00:00Z',
    source: 'local',
    status: 'ok',
    tags: ['storefront'],
    repoUrl: 'https://github.com/acme/api',
  },
  {
    id: 'web',
    name: 'Web',
    root: '/repos/web',
    addedAt: '2026-07-01T10:00:00Z',
    lastOpenedAt: '2026-07-01T10:00:00Z',
    source: 'local',
    status: 'ok',
    tags: ['storefront'],
  },
  {
    id: 'infra',
    name: 'Infra',
    root: '/repos/infra',
    addedAt: '2026-07-01T10:00:00Z',
    lastOpenedAt: '2026-07-01T10:00:00Z',
    source: 'local',
    status: 'ok',
  },
]

const RUNS: RunIndexEntry[] = [
  {
    projectId: 'api',
    id: 'a1',
    title: 'Add checkout endpoint',
    status: 'running',
    createdAt: '2026-07-14T10:00:00Z',
    lastActivityAt: '2026-07-14T10:00:00Z',
    archived: false,
    workflow: 'quick-task',
    branch: 'feat/checkout',
    // Several at once: opened on an issue, about one PR, having created another.
    pullRequestUrl: 'https://github.com/acme/api/pull/42',
    referencedPullRequestUrl: 'https://github.com/acme/api/pull/40',
    referencedIssueUrl: 'https://github.com/acme/api/issues/12',
    markerRefs: { pr: 40, issue: 12 },
  },
  {
    projectId: 'web',
    id: 'w1',
    title: 'Checkout page',
    status: 'review',
    createdAt: '2026-07-14T09:00:00Z',
    lastActivityAt: '2026-07-14T09:00:00Z',
    archived: false,
    workflow: 'plan-first',
    issueNumber: 7,
    referencedIssueUrl: 'https://github.com/acme/web/issues/7',
  },
  {
    projectId: 'infra',
    id: 'i1',
    title: 'Bump the runner',
    status: 'done',
    createdAt: '2026-07-14T08:00:00Z',
    lastActivityAt: '2026-07-14T08:00:00Z',
    archived: false,
    workflow: 'quick-task',
  },
]

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

let sent: { method: string; path: string; body?: unknown }[] = []

function stubFetch({
  runs = RUNS,
  projects = PROJECTS,
  truncated = [] as string[],
  indexStatus = 200,
  archiveStatus = 200,
  archiveHangs = false,
  costMetrics = true,
  refStatus,
  indexStatuses,
  managers,
}: {
  runs?: RunIndexEntry[]
  projects?: ProjectListEntry[]
  truncated?: string[]
  indexStatus?: number
  archiveStatus?: number
  /** The archive POST never answers — what isolates the optimistic patch from the refetch. */
  archiveHangs?: boolean
  costMetrics?: boolean
  /** Per-project chip status, as the forge would answer it. Absent = the forge is unreachable,
   *  which is the only honest default here: no `gh`, no statuses, neutral chips. */
  refStatus?: Record<
    string,
    { prs?: Record<number, string>; issues?: Record<number, string>; conflicts?: number[] }
  >
  /** What the runs-index itself already knew — the free, no-round-trip path. */
  indexStatuses?: Record<string, { prs: Record<number, string>; issues: Record<number, string> }>
  /** Set: managers are on, and the list answers these. */
  managers?: { id: string; name: string; followedTasks: string[] }[]
} = {}) {
  sent = []
  seenAt = undefined
  // Stateful, like the real server: an archive really flips the flag, so the invalidation
  // refetch answers with the moved row rather than putting the old one back.
  let index = runs.map((run) => ({ ...run }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = String(input)
      const method = init.method ?? 'GET'
      sent.push({
        method,
        path,
        body: init.body === undefined ? undefined : JSON.parse(String(init.body)),
      })
      if (path === '/api/v1/providers/status') {
        return jsonResponse({ providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
      }
      // The FULL record, which this page's index row deliberately is not: the conflict panel's
      // action fetches it (per project, on open) to learn whether the task can be spoken to.
      const detail = /^\/api\/v1\/p\/([^/]+)\/runs\/([^/]+)$/.exec(path)
      if (detail && method === 'GET') {
        const [, projectId, id] = detail
        const found = index.find((run) => run.projectId === projectId && run.id === id)
        if (!found) return jsonResponse({ error: 'not found' }, 404)
        return jsonResponse({ ...found, task: found.title, tokensUsed: 0, steps: [{ id: 'task', name: 'Do the task', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, sessionId: 'sess-1' }] })
      }
      const message = /^\/api\/v1\/p\/([^/]+)\/runs\/([^/]+)\/(messages|continue)$/.exec(path)
      if (message && method === 'POST') return jsonResponse({ ok: true })
      if (path === '/api/v1/health') {
        // Only the slice `usageMetricVisibility` reads — the host's cost/token gate.
        return jsonResponse({ capabilities: { costMetrics, tokenUsageMetrics: true, managers: managers !== undefined } })
      }
      if (path === '/api/v1/workspace/managers' && managers) return jsonResponse({ managers })
      if (path === '/api/v1/projects') {
        return jsonResponse({ projects, bootProject: 'api', projectsDir: '/repos' })
      }
      if (path === '/api/v1/workspace/runs-index') {
        if (indexStatus !== 200) return jsonResponse({ error: 'workspace unreadable' }, indexStatus)
        return jsonResponse({
          runs: index.map((run) => (seenAt === undefined ? run : { ...run, seenAt })),
          perProjectLimit: 200,
          truncated,
          // Statuses the server already had, riding along with the rows — see `indexedStatuses`.
          referenceStatuses: indexStatuses ?? {},
        })
      }
      const status = /^\/api\/v1\/p\/([^/]+)\/github\/ref-status/.exec(path)
      if (status) {
        const answer = refStatus?.[status[1]!]
        // `recheckAfterMs` is the server's call on when to ask again — part of the shape, so the
        // fixture carries it.
        if (!answer) return jsonResponse({ available: false, reason: 'gh CLI not found', recheckAfterMs: 300_000 })
        return jsonResponse({
          available: true,
          prs: answer.prs ?? {},
          issues: answer.issues ?? {},
          ...(answer.conflicts ? { conflicts: answer.conflicts } : {}),
          recheckAfterMs: null,
        })
      }
      const receipt = /^\/api\/v1\/p\/([^/]+)\/runs\/([^/]+)\/(read|unread)$/.exec(path)
      if (receipt && method === 'POST') {
        const [, projectId, id, route] = receipt
        index = index.map((run) => {
          if (run.projectId !== projectId || run.id !== id) return run
          if (route === 'unread') {
            const { seenAt: _dropped, ...rest } = run
            return rest
          }
          return { ...run, seenAt: '2026-07-14T12:00:00Z' }
        })
        return jsonResponse(index.find((run) => run.id === id))
      }
      const archive = /^\/api\/v1\/p\/([^/]+)\/runs\/([^/]+)\/archive$/.exec(path)
      if (archive && method === 'POST') {
        if (archiveHangs) return new Promise<Response>(() => {})
        if (archiveStatus !== 200) return jsonResponse({ error: 'still running' }, archiveStatus)
        const [, projectId, id] = archive
        const archived = (JSON.parse(String(init.body)) as { archived: boolean }).archived
        index = index.map((run) =>
          run.projectId === projectId && run.id === id ? { ...run, archived } : run,
        )
        return jsonResponse(index.find((run) => run.id === id))
      }
      return jsonResponse({ error: `unexpected ${path}` }, 404)
    }),
  )
}

function renderPage(client = createQueryClient(), entry = '/tasks') {
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <ListViewProvider>
          <GlobalTasksRoute />
          <Toaster />
          <LocationProbe />
        </ListViewProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** Makes the URL assertable — the filters ARE the URL, so this is the state under test. */
function LocationProbe() {
  const location = useLocation()
  return <span data-testid="search">{location.search}</span>
}

const search = () => screen.getByTestId('search').textContent ?? ''

/** Reads the SHARED Active/Archived context — the one the sidebar and the per-project table use. */
function SharedViewProbe() {
  const [view] = useListView()
  return <span data-testid="shared-view">{view}</span>
}

/** Set by the receipt test: what the index answers as `seenAt` on its NEXT read. */
let seenAt: string | undefined

const unreadMarkers = () => [...document.querySelectorAll('[data-slot="unread-marker"]')]

const rowIds = () =>
  [...document.querySelectorAll('[data-slot="global-task-row"]')].map(
    (row) => row.getAttribute('data-run-id') ?? '',
  )

describe('global tasks page', () => {
  it('lists every project’s tasks and links each into its OWN project', async () => {
    stubFetch()
    renderPage()

    await screen.findByText('Add checkout endpoint')
    expect(rowIds()).toEqual(['a1', 'w1', 'i1'])
    // The whole reason this page cannot use the scope-aware Link: each row leaves for a
    // different project.
    expect(screen.getByRole('link', { name: 'Add checkout endpoint' }).getAttribute('href')).toBe(
      '/p/api/tasks/a1',
    )
    expect(screen.getByRole('link', { name: 'Checkout page' }).getAttribute('href')).toBe(
      '/p/web/tasks/w1',
    )
    // The title truncates in its cell; the native title reveals it whole.
    expect(screen.getByRole('link', { name: 'Add checkout endpoint' }).getAttribute('title')).toBe('Add checkout endpoint')
  })

  it('keeps the Active/Archived switch reachable at phone width', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Add checkout endpoint')
    // No ancestor of the switch is display:none below `md` — archived tasks must stay restorable on a phone.
    let el: HTMLElement | null = screen.getByRole('group', { name: 'Which tasks' })
    while (el) {
      expect(el.className.split(/\s+/)).not.toContain('hidden')
      el = el.parentElement
    }
  })


  it('filters by tag across projects, and toggles back off', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Add checkout endpoint')

    const storefront = screen.getByRole('button', { name: /storefront/ })
    fireEvent.click(storefront)
    // One tag, two repos — which is the entire point of tagging connected repositories.
    await waitFor(() => expect(rowIds()).toEqual(['a1', 'w1']))
    expect(storefront.getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(storefront)
    await waitFor(() => expect(rowIds()).toEqual(['a1', 'w1', 'i1']))
  })

  it('narrows to one manager\'s tasks from the URL, as a removable "Started by" facet', async () => {
    stubFetch({
      runs: [...RUNS, { ...RUNS[2]!, id: 'i2', title: 'Old runner bump', status: 'failed', archived: true }],
      managers: [
        { id: 'mobile', name: 'Mobile app creator', followedTasks: ['web/w1', 'infra/i1', 'infra/i2'] },
        { id: 'idle', name: 'Idle', followedTasks: [] },
      ],
    })
    renderPage(createQueryClient(), '/tasks?manager=mobile')
    await screen.findByText('Checkout page')
    await waitFor(() => expect(rowIds()).toEqual(['w1', 'i1']))
    const facet = document.querySelector<HTMLButtonElement>('[data-slot="facet-manager"]')!
    expect(facet.textContent).toBe('Started byMobile app creator')

    // The archived one is behind the table's own Archived view.
    fireEvent.click(within(screen.getByRole('group', { name: 'Which tasks' })).getByRole('button', { name: 'Archived' }))
    await waitFor(() => expect(rowIds()).toEqual(['i2']))
    expect(search()).toBe('?manager=mobile&archived=1')

    fireEvent.click(screen.getByRole('button', { name: /^Clear/ }))
    await waitFor(() => expect(search()).toBe('?archived=1'))
    // A manager with no tasks offers nothing to filter by.
    Element.prototype.scrollIntoView ??= () => {}
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-slot="facet-manager"]')!)
    const menu = await screen.findByTestId('facet-manager-menu')
    expect(menu.textContent).toContain('Mobile app creator')
    expect(menu.textContent).not.toContain('Idle')
  })

  it('leads back to the manager, and its rows carry the way back to this list and to it', async () => {
    onTestFinished(() => clearManagerOrigins())
    stubFetch({ managers: [{ id: 'mobile', name: 'Mobile app creator', followedTasks: ['web/w1', 'infra/i1'] }] })
    function Task() {
      const location = useLocation()
      return <ManagerBackLink runId={location.pathname.split('/').at(-1)!} />
    }
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter initialEntries={['/tasks?manager=mobile']}>
          <ListViewProvider>
            <main data-slot="main">
              <Routes>
                <Route path="/tasks" element={<GlobalTasksRoute />} />
                <Route path="/p/:projectId/tasks/:id" element={<Task />} />
              </Routes>
            </main>
            <LocationProbe />
          </ListViewProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const back = await screen.findByRole('link', { name: 'Back to Mobile app creator' })
    expect(back.getAttribute('href')).toBe('/manager/mobile')
    await waitFor(() => expect(rowIds()).toEqual(['w1', 'i1']))

    const main = document.querySelector<HTMLElement>('[data-slot="main"]')!
    main.scrollTop = 420
    fireEvent.scroll(main)
    fireEvent.click(screen.getByRole('link', { name: 'Bump the runner' }))
    // The task's header: Mobile app creator › Tasks started.
    const crumbs = await screen.findByRole('navigation', { name: 'Breadcrumb' })
    expect(within(crumbs).getByRole('link', { name: 'Back to Mobile app creator' }).getAttribute('href')).toBe('/manager/mobile')
    main.scrollTop = 0
    fireEvent.click(within(crumbs).getByRole('link', { name: 'Back to tasks started by Mobile app creator' }))
    await waitFor(() => expect(rowIds()).toEqual(['w1', 'i1']))
    expect(search()).toBe('?manager=mobile')
    await waitFor(() => expect(main.scrollTop).toBe(420))
  })

  it('offers no way back to a manager for an unfiltered list', async () => {
    stubFetch({ managers: [{ id: 'mobile', name: 'Mobile app creator', followedTasks: ['web/w1'] }] })
    renderPage()
    await screen.findByText('Checkout page')
    expect(document.querySelector('[data-slot="global-tasks-manager-back"]')).toBeNull()
  })

  it('leads back to the manager, and its rows carry the way back to this list', async () => {
    stubFetch({ managers: [{ id: 'mobile', name: 'Mobile app creator', followedTasks: ['web/w1', 'infra/i1'] }] })
    const client = createQueryClient()
    function StateProbe() {
      const location = useLocation()
      return <span data-testid="state">{JSON.stringify(location.state)}</span>
    }
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={['/tasks?manager=mobile']}>
          <ListViewProvider>
            <Routes>
              <Route path="/tasks" element={<GlobalTasksRoute />} />
              <Route path="*" element={<StateProbe />} />
            </Routes>
          </ListViewProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const back = await screen.findByRole('link', { name: 'Back to Mobile app creator' })
    expect(back.getAttribute('href')).toBe('/manager/mobile')
    await waitFor(() => expect(rowIds()).toEqual(['w1', 'i1']))
    fireEvent.click(screen.getByRole('link', { name: 'Checkout page' }))
    expect(JSON.parse(screen.getByTestId('state').textContent!)).toEqual({
      manager: { id: 'mobile', name: 'Mobile app creator', tasks: '/tasks?manager=mobile' },
    })
  })

  it('comes back at the scroll position it was left at', async () => {
    stubFetch({ managers: [{ id: 'mobile', name: 'Mobile app creator', followedTasks: ['web/w1', 'infra/i1'] }] })
    tasksScroll.save('?manager=mobile', 240)
    render(
      <QueryClientProvider client={createQueryClient()}>
        {/* The initial entry is a POP: what browser Back lands on. */}
        <MemoryRouter initialEntries={['/tasks?manager=mobile']}>
          <ListViewProvider>
            <main data-slot="main">
              <GlobalTasksRoute />
            </main>
          </ListViewProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    await screen.findByText('Checkout page')
    await waitFor(() => expect(document.querySelector<HTMLElement>('[data-slot="main"]')!.scrollTop).toBe(240))
  })

  it('offers no way back to a manager on an unfiltered list', async () => {
    stubFetch({ managers: [{ id: 'mobile', name: 'Mobile app creator', followedTasks: ['web/w1'] }] })
    renderPage()
    await screen.findByText('Checkout page')
    expect(document.querySelector('[data-slot="global-tasks-manager-back"]')).toBeNull()
  })

  it('finds the repos nobody has tagged yet', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Add checkout endpoint')

    fireEvent.click(screen.getByRole('button', { name: /Untagged/ }))
    await waitFor(() => expect(rowIds()).toEqual(['i1']))
  })

  it('ORs two tag chips rather than intersecting them', async () => {
    stubFetch({
      projects: [
        { ...PROJECTS[0]!, tags: ['storefront'] },
        { ...PROJECTS[1]!, tags: ['frontend'] },
        PROJECTS[2]!,
      ],
    })
    renderPage()
    await screen.findByText('Add checkout endpoint')

    fireEvent.click(screen.getByRole('button', { name: /storefront/ }))
    fireEvent.click(screen.getByRole('button', { name: /frontend/ }))
    await waitFor(() => expect(rowIds()).toEqual(['a1', 'w1']))
  })

  it('searches across title, project and branch', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Add checkout endpoint')

    const search = screen.getAllByLabelText('Search tasks across projects')[0]!
    fireEvent.change(search, { target: { value: 'web checkout' } })
    await waitFor(() => expect(rowIds()).toEqual(['w1']))

    // Branch has no column here — dropping it gave the width to the task title — but pasting a
    // branch name to find the task that made it still works, exactly as it does in the
    // per-project table whose Branch column is folded by default.
    expect(document.querySelector('[data-slot="global-tasks-table"]')!.textContent).not.toContain(
      'feat/checkout',
    )
    fireEvent.change(search, { target: { value: 'feat/checkout' } })
    await waitFor(() => expect(rowIds()).toEqual(['a1']))
  })

  it('groups by tag, fanning a task out under every tag its project carries', async () => {
    stubFetch({
      projects: [{ ...PROJECTS[0]!, tags: ['backend', 'storefront'] }, PROJECTS[1]!, PROJECTS[2]!],
    })
    renderPage()
    await screen.findByText('Add checkout endpoint')

    fireEvent.click(within(screen.getByRole('group', { name: 'Group tasks by' })).getByText('Tag'))

    await waitFor(() => {
      const keys = [...document.querySelectorAll('[data-slot="task-group"]')].map((group) =>
        group.getAttribute('data-group-key'),
      )
      expect(keys).toEqual(['storefront', 'backend', ' untagged'])
    })
    const storefront = document.querySelector('[data-group-key="storefront"]')!
    expect(
      [...storefront.querySelectorAll('[data-slot="global-task-row"]')].map((row) =>
        row.getAttribute('data-run-id'),
      ),
    ).toEqual(['a1', 'w1'])
  })

  // The subtask accordion (#1110), same contract as the per-project table: a dispatched child
  // folds behind its parent's chip, collapsed by default, and a live search overrides the fold
  // so a match can never hide under a collapsed parent.
  describe('dispatched subtasks fold behind their parent', () => {
    const DISPATCHED: RunIndexEntry = {
      projectId: 'api',
      id: 'a2',
      title: 'Review the checkout endpoint',
      status: 'running',
      createdAt: '2026-07-14T10:30:00Z',
      lastActivityAt: '2026-07-14T10:30:00Z',
      archived: false,
      workflow: 'quick-task',
      dispatch: { rootRunId: 'a1', parentRunId: 'a1', kind: 'review' },
    }
    const toggle = () =>
      document.querySelector<HTMLButtonElement>('[data-run-id="a1"] [data-slot="subtask-toggle"]')

    it('hides the child until the parent’s chip is clicked, and folds it back on the next click', async () => {
      stubFetch({ runs: [...RUNS, DISPATCHED] })
      renderPage()
      await screen.findByText('Add checkout endpoint')

      // Collapsed on arrival: the child is not a row, the parent wears the count.
      expect(rowIds()).toEqual(['a1', 'w1', 'i1'])
      expect(toggle()?.textContent).toBe('1 subtask')
      expect(toggle()?.getAttribute('aria-expanded')).toBe('false')

      fireEvent.click(toggle()!)
      expect(rowIds()).toEqual(['a1', 'a2', 'w1', 'i1'])
      expect(
        document.querySelector('[data-run-id="a2"]')?.getAttribute('data-depth'),
      ).toBe('1')
      expect(toggle()?.getAttribute('aria-expanded')).toBe('true')

      fireEvent.click(toggle()!)
      expect(rowIds()).toEqual(['a1', 'w1', 'i1'])
    })

    it('a live search overrides the fold so a nested match stays visible', async () => {
      stubFetch({ runs: [...RUNS, DISPATCHED] })
      renderPage()
      await screen.findByText('Add checkout endpoint')

      const input = screen.getAllByLabelText('Search tasks across projects')[0]!
      fireEvent.change(input, { target: { value: 'checkout endpoint' } })
      await waitFor(() => expect(rowIds()).toEqual(['a1', 'a2']))

      // Clearing the search folds the untouched accordion back to its default.
      fireEvent.change(input, { target: { value: '' } })
      await waitFor(() => expect(rowIds()).toEqual(['a1', 'w1', 'i1']))
    })
  })

  describe('filters live in the URL', () => {
    it('restores a filtered, grouped view from the query string alone', async () => {
      // The refresh case: a reload re-enters the route with only the URL to go on.
      stubFetch()
      renderPage(createQueryClient(), '/tasks?tag=storefront&status=running&group=tag')
      await screen.findByText('Add checkout endpoint')

      expect(rowIds()).toEqual(['a1'])
      expect(
        screen.getByRole('button', { name: /storefront/ }).getAttribute('aria-pressed'),
      ).toBe('true')
      expect(
        within(screen.getByRole('group', { name: 'Group tasks by' }))
          .getByText('Tag')
          .getAttribute('aria-pressed'),
      ).toBe('true')
    })

    it('writes each facet into the URL as it is picked', async () => {
      stubFetch()
      renderPage()
      await screen.findByText('Add checkout endpoint')
      expect(search()).toBe('')

      fireEvent.click(screen.getByRole('button', { name: /storefront/ }))
      await waitFor(() => expect(search()).toBe('?tag=storefront'))

      fireEvent.click(
        within(screen.getByRole('group', { name: 'Group tasks by' })).getByText('Project'),
      )
      await waitFor(() => expect(search()).toBe('?tag=storefront&group=project'))

      // Releasing the grouping drops the key rather than spelling out a default.
      fireEvent.click(
        within(screen.getByRole('group', { name: 'Group tasks by' })).getByText('Project'),
      )
      await waitFor(() => expect(search()).toBe('?tag=storefront'))
    })

    it('carries the search box into the URL, debounced', async () => {
      stubFetch()
      renderPage()
      await screen.findByText('Add checkout endpoint')

      const box = screen.getAllByLabelText('Search tasks across projects')[0]!
      fireEvent.change(box, { target: { value: 'checkout' } })
      // Typed immediately, in the URL a beat later — a history write per keystroke is what
      // browsers rate-limit.
      expect((box as HTMLInputElement).value).toBe('checkout')
      await waitFor(() => expect(search()).toBe('?q=checkout'))
      expect(rowIds()).toEqual(['a1', 'w1'])
    })

    it('counts the grouping in the Clear badge, not just the facets', async () => {
      stubFetch()
      renderPage()
      await screen.findByText('Add checkout endpoint')

      fireEvent.click(screen.getByRole('button', { name: /storefront/ }))
      await waitFor(() => expect(screen.getByRole('button', { name: /^Clear/ }).textContent).toContain('(1)'))

      fireEvent.click(
        within(screen.getByRole('group', { name: 'Group tasks by' })).getByText('Tag'),
      )
      // One tag plus a grouping is two things applied — the badge said (1) before.
      await waitFor(() => expect(screen.getByRole('button', { name: /^Clear/ }).textContent).toContain('(2)'))
    })

    it('clears the grouping too — Clear is the one way back to a plain list', async () => {
      stubFetch()
      renderPage()
      await screen.findByText('Add checkout endpoint')

      const groupBy = () => within(screen.getByRole('group', { name: 'Group tasks by' }))
      // Grouping alone, no filters: the button must still be offered.
      fireEvent.click(groupBy().getByText('Project'))
      await waitFor(() => expect(search()).toBe('?group=project'))
      const clear = await screen.findByRole('button', { name: /^Clear/ })

      fireEvent.click(clear)
      await waitFor(() => expect(search()).toBe(''))
      await waitFor(() => {
        const groups = document.querySelectorAll('[data-slot="task-group"]')
        expect(groups).toHaveLength(1)
        expect(groups[0]!.getAttribute('data-group-key')).toBe('all')
      })
    })

    it('empties the URL when the filters are cleared', async () => {
      stubFetch()
      renderPage()
      await screen.findByText('Add checkout endpoint')

      fireEvent.click(screen.getByRole('button', { name: /storefront/ }))
      await waitFor(() => expect(search()).toBe('?tag=storefront'))

      fireEvent.click(screen.getByRole('button', { name: /^Clear/ }))
      await waitFor(() => expect(search()).toBe(''))
      expect(rowIds()).toEqual(['a1', 'w1', 'i1'])
    })

    it('adds and removes the archived flag, leaving active as the bare default', async () => {
      stubFetch({ runs: RUNS.map((run) => (run.id === 'i1' ? { ...run, archived: true } : run)) })
      renderPage()
      await screen.findByText('Add checkout endpoint')
      // Active is the default, so a normal link carries no key for it.
      expect(search()).toBe('')

      fireEvent.click(screen.getByRole('button', { name: 'Archived' }))
      await waitFor(() => expect(search()).toBe('?archived=1'))
      await waitFor(() => expect(rowIds()).toEqual(['i1']))

      fireEvent.click(screen.getByRole('button', { name: 'Active' }))
      await waitFor(() => expect(search()).toBe(''))
      await waitFor(() => expect(rowIds()).toEqual(['a1', 'w1']))
    })

    it('restores the archived view from the URL alone', async () => {
      stubFetch({ runs: RUNS.map((run) => (run.id === 'i1' ? { ...run, archived: true } : run)) })
      renderPage(createQueryClient(), '/tasks?archived=1')
      await screen.findByText('Bump the runner')

      expect(rowIds()).toEqual(['i1'])
      expect(screen.getByRole('button', { name: 'Archived' }).getAttribute('aria-pressed')).toBe(
        'true',
      )
    })

    it('keeps the view alongside the filters rather than dropping one for the other', async () => {
      stubFetch()
      renderPage(createQueryClient(), '/tasks?archived=1')
      // The chips come from the registry, so wait for it rather than for the URL, which is
      // already what it will be.
      const storefront = await screen.findByRole('button', { name: /storefront/ })
      expect(search()).toBe('?archived=1')

      // A filter change re-encodes the whole state; the view must survive it, and vice versa.
      fireEvent.click(storefront)
      await waitFor(() => expect(search()).toBe('?tag=storefront&archived=1'))

      fireEvent.click(screen.getByRole('button', { name: 'Active' }))
      await waitFor(() => expect(search()).toBe('?tag=storefront'))
    })

    it('publishes the view to the shared filter context, so other surfaces agree', async () => {
      // The context is what keeps this page, the per-project table and the sidebar quick-list
      // answering one question. Here the URL is the authority and the context follows it.
      stubFetch()
      render(
        <QueryClientProvider client={createQueryClient()}>
          <MemoryRouter initialEntries={['/tasks?archived=1']}>
            <ListViewProvider>
              <GlobalTasksRoute />
              <SharedViewProbe />
            </ListViewProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      )

      await waitFor(() => expect(screen.getByTestId('shared-view').textContent).toBe('archived'))
    })

    it('keeps the untagged bucket readable in a shared link', async () => {
      stubFetch()
      renderPage()
      await screen.findByText('Add checkout endpoint')

      fireEvent.click(screen.getByRole('button', { name: /Untagged/ }))
      await waitFor(() => expect(search()).toBe('?untagged=1'))
      expect(rowIds()).toEqual(['i1'])
    })
  })

  it('releases the grouping when its button is pressed again', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Add checkout endpoint')

    const groupBy = () => within(screen.getByRole('group', { name: 'Group tasks by' }))
    // No "None" button to hunt for — the pressed one is the off switch.
    expect(groupBy().queryByText('None')).toBeNull()

    fireEvent.click(groupBy().getByText('Project'))
    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="task-group"]').length).toBeGreaterThan(1),
    )
    expect(groupBy().getByText('Project').getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(groupBy().getByText('Project'))
    await waitFor(() => {
      const groups = document.querySelectorAll('[data-slot="task-group"]')
      expect(groups).toHaveLength(1)
      expect(groups[0]!.getAttribute('data-group-key')).toBe('all')
    })
    expect(groupBy().getByText('Project').getAttribute('aria-pressed')).toBe('false')
  })

  it('clears every facet at once', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Add checkout endpoint')

    fireEvent.click(screen.getByRole('button', { name: /storefront/ }))
    await waitFor(() => expect(rowIds()).toEqual(['a1', 'w1']))

    fireEvent.click(screen.getByRole('button', { name: /^Clear/ }))
    await waitFor(() => expect(rowIds()).toEqual(['a1', 'w1', 'i1']))
  })

  it('shows the PR / issue chip each task actually references', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Add checkout endpoint')

    // `a1` carries several — the plural case has its own test; here, the strongest leads.
    const prs = screen.getAllByRole('link', { name: /pull request for Add checkout endpoint/ })
    expect(prs[0]!.getAttribute('href')).toBe('https://github.com/acme/api/pull/42')
    expect(prs[0]!.textContent).toContain('#42')

    const issue = screen.getByRole('link', { name: /issue for Checkout page/ })
    expect(issue.getAttribute('href')).toBe('https://github.com/acme/web/issues/7')
    expect(issue.textContent).toContain('#7')
  })

  it('shows every reference a task has, not just the strongest', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Add checkout endpoint')

    const row = document.querySelector('[data-slot="global-task-row"][data-run-id="a1"]')!
    // The row itself paints the STRONGEST one — the width belongs to the task title — and the
    // rest are one hover away behind the `+N`.
    expect([...row.querySelectorAll('a[data-slot$="-chip"]')].map((chip) => chip.getAttribute('href'))).toEqual([
      'https://github.com/acme/api/pull/42',
    ])
    expect(row.querySelector('[data-slot="reference-overflow"]')?.textContent).toBe('+2')
  })

  it('collapses a pathological pile of references into a named +N', async () => {
    stubFetch({
      runs: [
        {
          ...RUNS[0]!,
          // Four distinct references — one past what the cell paints.
          pullRequestUrl: 'https://github.com/acme/api/pull/42',
          referencedPullRequestUrl: 'https://github.com/acme/api/pull/40',
          referencedIssueUrl: 'https://github.com/acme/api/issues/12',
          issueNumber: 99,
          markerRefs: { pr: 40, issue: 12 },
        },
      ],
    })
    renderPage()
    await screen.findByText('Add checkout endpoint')

    expect(document.querySelectorAll('a[data-slot$="-chip"]')).toHaveLength(1)
    const overflow = screen.getByRole('button', { name: /Show all 4 references/ })
    expect(overflow.textContent).toBe('+3')

    // Collapsed, never unreachable: opening it lists EVERY reference as a real link.
    fireEvent.click(overflow)
    const list = await screen.findByText('References')
    const chips = [...list.parentElement!.querySelectorAll('[data-slot$="-chip"]')]
    expect(chips.map((chip) => chip.textContent?.trim())).toEqual([
      '#42',
      '#40',
      'Issue #12',
      'Issue #99',
    ])
    expect(chips[2]!.getAttribute('href')).toBe('https://github.com/acme/api/issues/12')
    // Known only by number, but the project's own repo makes it a real link too — every
    // reference in the list is clickable.
    expect(chips[3]!.getAttribute('href')).toBe('https://github.com/acme/api/issues/99')
  })

  it('links a reference known only by number, from the project’s own repo', async () => {
    stubFetch({ runs: [{ ...RUNS[0]!, pullRequestUrl: undefined, referencedPullRequestUrl: undefined, referencedIssueUrl: undefined, markerRefs: undefined, prNumber: 5127 }] })
    renderPage()
    await screen.findByText('Add checkout endpoint')

    const chip = document.querySelector('[data-slot="pr-chip"]')!
    expect(chip.tagName).toBe('A')
    expect(chip.getAttribute('href')).toBe('https://github.com/acme/api/pull/5127')
  })

  it('paints no issue chip for a number another repo demonstrably owns (#819)', async () => {
    // The reported record, on the surface that has a repo for every row: the auto-namer seeded
    // `issueNumber` from a transcript working on open-mercato, so rebuilding it against this
    // project's repo would link `acme/api/issues/4143` — a confident 404. The candidate carrying
    // 4143 under another repo is the proof, and no chip beats a wrong chip.
    stubFetch({
      runs: [
        {
          ...RUNS[0]!,
          pullRequestUrl: undefined,
          referencedPullRequestUrl: undefined,
          referencedIssueUrl: undefined,
          markerRefs: undefined,
          issueNumber: 4143,
          referencedIssueCandidates: ['https://github.com/open-mercato/open-mercato/issues/4143'],
        },
      ],
    })
    renderPage()
    await screen.findByText('Add checkout endpoint')

    expect(document.querySelector('[data-slot="issue-chip"]')).toBeNull()
    expect(screen.queryByText(/4143/)).toBeNull()
  })

  it('paints no PR chip for a number another repo demonstrably owns (#854)', async () => {
    // Same record, PR half: an `om-auto-fix-pr` task driving open-mercato's #1977 from inside the
    // cezar project seeds that number here, and this is the surface that has a repo for every row
    // — so without the guard it is the one that would link `acme/api/pull/1977` and 404.
    stubFetch({
      runs: [
        {
          ...RUNS[0]!,
          pullRequestUrl: undefined,
          referencedPullRequestUrl: undefined,
          referencedIssueUrl: undefined,
          markerRefs: undefined,
          prNumber: 1977,
          referencedPrCandidates: ['https://github.com/open-mercato/open-mercato/pull/1977'],
        },
      ],
    })
    renderPage()
    await screen.findByText('Add checkout endpoint')

    expect(document.querySelector('[data-slot="pr-chip"]')).toBeNull()
    expect(screen.queryByText(/1977/)).toBeNull()
  })

  it('leaves a number-only reference inert when its project has no known repo', async () => {
    // Inert text beats a link that goes somewhere invented.
    stubFetch({
      projects: PROJECTS.map((project) => ({ ...project, repoUrl: undefined })),
      runs: [{ ...RUNS[0]!, pullRequestUrl: undefined, referencedPullRequestUrl: undefined, referencedIssueUrl: undefined, markerRefs: undefined, prNumber: 5127 }],
    })
    renderPage()
    await screen.findByText('Add checkout endpoint')

    expect(document.querySelector('[data-slot="pr-chip"]')!.tagName).toBe('SPAN')
  })

  it('paints chips from the INDEX, without waiting on a ref-status answer', async () => {
    // The statuses ride along with the rows that carry the references, so the chips are coloured
    // in the same paint as the table rather than a round trip later. `refStatus` is deliberately
    // left unset: the lazy route answers "gh CLI not found" here, so a coloured chip can ONLY
    // have come from the index. (The refresh request still goes out — this removes the wait
    // before first paint, not the cadence that keeps a status current.)
    stubFetch({ indexStatuses: { api: { prs: { 42: 'merged' }, issues: {} } } })
    renderPage()
    await screen.findByText('Add checkout endpoint')

    await waitFor(() =>
      expect(document.querySelector('[data-slot="pr-chip"]')?.getAttribute('data-status')).toBe('merged'),
    )
  })

  it('still asks about references the index had nothing warm for', async () => {
    // Cache-only on the server means a cold reference is simply absent — the lazy route stays the
    // thing that actually goes and looks.
    stubFetch({
      indexStatuses: { api: { prs: { 42: 'merged' }, issues: {} } },
      refStatus: { web: { issues: { 7: 'open' } } },
    })
    renderPage()
    await screen.findByText('Checkout page')

    await waitFor(() =>
      expect(
        document.querySelector('[data-run-id="w1"] [data-slot="issue-chip"]')?.getAttribute('data-status'),
      ).toBe('open'),
    )
  })

  it('paints each chip with the state of the thing it points at', async () => {
    // The whole point of the feature: a row's `#42` says whether that PR is merged, red, or
    // waiting on a human — without opening it.
    stubFetch({
      refStatus: {
        api: { prs: { 42: 'merged', 40: 'checks-failing' }, issues: { 12: 'completed' } },
        web: { issues: { 7: 'open' } },
      },
    })
    renderPage()
    await screen.findByText('Add checkout endpoint')

    await waitFor(() => {
      expect(document.querySelector('[data-slot="pr-chip"]')?.getAttribute('data-status')).toBe('merged')
    })
    // The web row's issue belongs to ANOTHER project — its status must come from that project's
    // answer, not from whichever one the page happens to be standing in.
    const webRow = document.querySelector('[data-run-id="w1"]')
    expect(webRow?.querySelector('[data-slot="issue-chip"]')?.getAttribute('data-status')).toBe('open')
  })

  it('asks each project once, for both kinds at a time', async () => {
    stubFetch({ refStatus: { api: { prs: { 42: 'ready' } } } })
    renderPage()
    await screen.findByText('Add checkout endpoint')

    await waitFor(() => {
      expect(sent.filter((request) => request.path.includes('/github/ref-status')).length).toBeGreaterThan(0)
    })
    const asked = sent.filter((request) => request.path.includes('/github/ref-status'))
    // Two projects hold references (api, web); infra's row has none, so it is never asked.
    expect(asked.length).toBe(2)
    const api = asked.find((request) => request.path.includes('/p/api/'))!
    // Sorted, so re-sorting or re-filtering the table hits the same cache entry.
    expect(api.path).toContain('prs=40%2C42')
    expect(api.path).toContain('issues=12')
  })

  it('paints a conflict here exactly as the task’s own page does, and offers the same fix', async () => {
    // The inconsistency this closes: the chip was already the shared component, but the ACTION
    // was the task page's alone — so the same pull request offered a way out on one screen and
    // not on the other. The record the delivery needs is fetched here, per project, and only once
    // the panel is open: this page's index row is deliberately too slim to answer it.
    stubFetch({ refStatus: { api: { prs: { 42: 'ready', 40: 'ready' }, conflicts: [42] } } })
    renderPage()
    await screen.findByText('Add checkout endpoint')

    const chip = await waitFor(() => {
      const found = document.querySelector('[data-slot="pr-chip"][data-conflicting="true"]')
      if (!found) throw new Error('the chip has not learned about the conflict yet')
      return found as HTMLElement
    })
    // Its own colour, not the green its `ready` status would have painted.
    expect(chip.className).toContain('text-conflict')

    fireEvent.focus(chip)
    // Re-queried each try: while the run record loads, a disabled placeholder carries the same name.
    const button = await waitFor(() => {
      const found = screen.getByRole('button', { name: 'Resolve conflicts' })
      expect(found.hasAttribute('disabled')).toBe(false)
      return found
    })
    fireEvent.click(button)

    // Into the RUN'S OWN project — `queryScope()` would have named the boot project here, which
    // is the whole reason this page sends through the project-explicit seam.
    await waitFor(() => {
      const posted = sent.find((request) => request.method === 'POST' && request.path.includes('/messages'))
      expect(posted?.path).toBe('/api/v1/p/api/runs/a1/messages')
      expect(posted?.body).toMatchObject({ text: resolveConflictsPrompt(42) })
    })
  })

  it('leaves every chip neutral when the forge cannot be reached', async () => {
    // "We could not ask" must never be paintable as "nothing is wrong".
    stubFetch()
    renderPage()
    await screen.findByText('Add checkout endpoint')

    expect(document.querySelector('[data-slot="pr-chip"]')?.getAttribute('data-status')).toBeNull()
  })

  describe('the +N reference list', () => {
    const manyRefs = () => [
      {
        ...RUNS[0]!,
        pullRequestUrl: 'https://github.com/acme/api/pull/42',
        referencedPullRequestUrl: 'https://github.com/acme/api/pull/40',
        referencedIssueUrl: 'https://github.com/acme/api/issues/12',
        markerRefs: { pr: 40, issue: 12 },
      },
    ]
    const overflow = () => screen.getByRole('button', { name: /Show all 3 references/ })
    const listed = () =>
      [...document.querySelectorAll('[data-slot="reference-overflow-list"] [data-slot$="-chip"]')]

    it('opens on hover, and stays open while the pointer travels into it', async () => {
      stubFetch({ runs: manyRefs() })
      renderPage()
      await screen.findByText('Add checkout endpoint')

      fireEvent.pointerEnter(overflow(), { pointerType: 'mouse' })
      await waitFor(() => expect(listed()).toHaveLength(3))

      // Leaving the trigger starts a close; entering the list cancels it, which is the only way
      // the links are reachable at all.
      fireEvent.pointerLeave(overflow(), { pointerType: 'mouse' })
      const list = document.querySelector('[data-slot="reference-overflow-list"]')!
      fireEvent.pointerEnter(list, { pointerType: 'mouse' })
      await new Promise((resolve) => setTimeout(resolve, 350))
      expect(listed()).toHaveLength(3)
    })

    it('closes once the pointer leaves both', async () => {
      stubFetch({ runs: manyRefs() })
      renderPage()
      await screen.findByText('Add checkout endpoint')

      fireEvent.pointerEnter(overflow(), { pointerType: 'mouse' })
      await waitFor(() => expect(listed()).toHaveLength(3))

      fireEvent.pointerLeave(overflow(), { pointerType: 'mouse' })
      await waitFor(() => expect(listed()).toHaveLength(0))
    })

    it('ignores the hover a TAP fires, so touch gets one clean open from the click', async () => {
      // A tap fires `pointerenter` before `click`. Without the guard the list would open under
      // the finger and then be toggled shut again by the click that follows.
      stubFetch({ runs: manyRefs() })
      renderPage()
      await screen.findByText('Add checkout endpoint')

      fireEvent.pointerEnter(overflow(), { pointerType: 'touch' })
      expect(listed()).toHaveLength(0)

      fireEvent.click(overflow())
      await waitFor(() => expect(listed()).toHaveLength(3))
    })

    it('opens on click for the keyboard too', async () => {
      stubFetch({ runs: manyRefs() })
      renderPage()
      await screen.findByText('Add checkout endpoint')

      fireEvent.click(overflow())
      await waitFor(() => expect(listed()).toHaveLength(3))
    })
  })

  describe('cost, CPU and memory', () => {
    it('shows a running task’s live sample and its cost', async () => {
      stubFetch({
        runs: [
          {
            ...RUNS[0]!,
            status: 'running',
            costUsd: 0.31,
            usage: { cpuPct: 84, rssBytes: 612 * 1024 * 1024, procCount: 3 },
          },
        ],
      })
      renderPage()
      await screen.findByText('Add checkout endpoint')

      expect(screen.getByText('$0.31')).toBeTruthy()
      const cpu = document.querySelector('[data-usage="cpu"]')!
      expect(cpu.textContent).toBe('84%')
      expect(cpu.getAttribute('data-usage-kind')).toBe('live')
      expect(document.querySelector('[data-usage="mem"]')!.textContent).toBe('612 MB')
    })

    it('falls back to the persisted peak once the run is finished', async () => {
      // The live sample stops existing with the process tree; without the peaks a finished row
      // could say nothing at all about what it took to run.
      stubFetch({
        runs: [{ ...RUNS[2]!, peakRssBytes: 900 * 1024 * 1024, peakProcCount: 4 }],
      })
      renderPage()
      await screen.findByText('Bump the runner')

      const mem = document.querySelector('[data-usage="mem"]')!
      expect(mem.textContent).toBe('peak 900 MB')
      expect(mem.getAttribute('data-usage-kind')).toBe('peak')
      // CPU has no persisted peak, so it says nothing rather than inventing one.
      expect(document.querySelector('[data-usage="cpu"]')!.getAttribute('data-usage-kind')).toBe(
        'none',
      )
    })

    it('never paints a finished run’s stale sample as live', async () => {
      stubFetch({
        runs: [
          {
            ...RUNS[2]!,
            status: 'done',
            usage: { cpuPct: 99, rssBytes: 1024, procCount: 1 },
          },
        ],
      })
      renderPage()
      await screen.findByText('Bump the runner')

      expect(document.querySelector('[data-usage="cpu"]')!.getAttribute('data-usage-kind')).toBe(
        'none',
      )
    })

    it('drops the Cost column when the host hides cost metrics', async () => {
      stubFetch({ costMetrics: false, runs: [{ ...RUNS[0]!, costUsd: 0.31 }] })
      renderPage()
      await screen.findByText('Add checkout endpoint')

      expect(screen.queryByText('Cost')).toBeNull()
      expect(screen.queryByText('$0.31')).toBeNull()
    })
  })

  describe('read / unread', () => {
    // A finished, unopened task — the state the marker exists for.
    const unreadRun = () => [
      { ...RUNS[2]!, status: 'done' as const, finishedAt: '2026-07-14T09:00:00Z' },
    ]

    it('marks a task read in its OWN project, clearing the unread marker', async () => {
      stubFetch({ runs: unreadRun() })
      renderPage()
      await screen.findByText('Bump the runner')
      expect(document.querySelectorAll('[data-slot="unread-marker"]')).toHaveLength(1)

      fireEvent.click(screen.getByRole('button', { name: /Mark Bump the runner read/ }))

      await waitFor(() =>
        expect(sent.find((request) => request.method === 'POST')?.path).toBe(
          '/api/v1/p/infra/runs/i1/read',
        ),
      )
      await waitFor(() => expect(document.querySelectorAll('[data-slot="unread-marker"]')).toHaveLength(0))
    })

    it('takes the receipt back again', async () => {
      stubFetch({
        runs: [{ ...unreadRun()[0]!, seenAt: '2026-07-14T09:00:01Z' }],
      })
      renderPage()
      await screen.findByText('Bump the runner')
      expect(document.querySelectorAll('[data-slot="unread-marker"]')).toHaveLength(0)

      fireEvent.click(screen.getByRole('button', { name: /Mark Bump the runner unread/ }))

      await waitFor(() =>
        expect(sent.find((request) => request.method === 'POST')?.path).toBe(
          '/api/v1/p/infra/runs/i1/unread',
        ),
      )
      await waitFor(() => expect(document.querySelectorAll('[data-slot="unread-marker"]')).toHaveLength(1))
    })

    it('is absent where there is no read state to change', async () => {
      // `a1` is still running — nothing to have read yet, and a button that did nothing would
      // say otherwise.
      stubFetch()
      renderPage()
      await screen.findByText('Add checkout endpoint')

      const running = document.querySelector('[data-slot="global-task-row"][data-run-id="a1"]')!
      expect(running.querySelector('[data-action^="mark-"]')).toBeNull()
    })
  })

  it('archives a finished task in its OWN project and drops it from Active', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Bump the runner')

    // `i1` is done; `a1` is running, so it has no archive button at all.
    const row = document.querySelector('[data-slot="global-task-row"][data-run-id="a1"]')!
    expect(row.querySelector('[data-action="archive-run"]')).toBeNull()

    fireEvent.click(
      document
        .querySelector('[data-slot="global-task-row"][data-run-id="i1"]')!
        .querySelector<HTMLButtonElement>('[data-action="archive-run"]')!,
    )

    // The request names the run's own project, not the boot one.
    await waitFor(() =>
      expect(sent.find((request) => request.method === 'POST')).toEqual({
        method: 'POST',
        path: '/api/v1/p/infra/runs/i1/archive',
        body: { archived: true, surface: 'all_tasks' },
      }),
    )
    await waitFor(() => expect(rowIds()).toEqual(['a1', 'w1']))
  })

  it('moves the finished subtasks out of Active with their parent before the server answers (#1752)', async () => {
    const child = (id: string, status: RunIndexEntry['status']): RunIndexEntry => ({
      ...RUNS[2]!,
      id,
      title: `Subtask ${id}`,
      status,
      dispatch: { rootRunId: 'i1', parentRunId: 'i1', kind: 'review' },
    })
    stubFetch({ runs: [...RUNS, child('i2', 'done'), child('i3', 'running')], archiveHangs: true })
    renderPage()
    await screen.findByText('Bump the runner')

    fireEvent.click(
      document
        .querySelector('[data-slot="global-task-row"][data-run-id="i1"]')!
        .querySelector<HTMLButtonElement>('[data-action="archive-run"]')!,
    )

    // The finished child leaves with its parent; the running one stays, now a top-level row.
    await waitFor(() => expect(rowIds()).toEqual(['a1', 'w1', 'i3']))
  })

  it('restores an archived task from the Archived tab', async () => {
    stubFetch({ runs: RUNS.map((run) => (run.id === 'i1' ? { ...run, archived: true } : run)) })
    renderPage()
    await screen.findByText('Add checkout endpoint')

    fireEvent.click(screen.getByRole('button', { name: 'Archived' }))
    await waitFor(() => expect(rowIds()).toEqual(['i1']))

    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-action="unarchive-run"]')!)
    await waitFor(() =>
      expect(sent.find((request) => request.method === 'POST')?.body).toEqual({ archived: false, surface: 'all_tasks' }),
    )
    await waitFor(() => expect(rowIds()).toEqual([]))
  })

  it('puts a refused archive back and shows the server’s reason', async () => {
    stubFetch({ archiveStatus: 409 })
    renderPage()
    await screen.findByText('Bump the runner')

    fireEvent.click(
      document
        .querySelector('[data-slot="global-task-row"][data-run-id="i1"]')!
        .querySelector<HTMLButtonElement>('[data-action="archive-run"]')!,
    )

    await waitFor(() => expect(screen.getByRole('status').textContent).toContain('still running'))
    // Rolled back: the row is still in the Active list.
    await waitFor(() => expect(rowIds()).toEqual(['a1', 'w1', 'i1']))
  })

  it('picks up a read receipt made elsewhere, without a page refresh', async () => {
    // The reported bug: open an unread task from here, come back, and it was still bold until a
    // refresh. `useMarkRunSeen` invalidates the workspace index (queries.test.tsx pins that);
    // this is the other half — an invalidated index really is re-read when the page remounts.
    const unread: RunIndexEntry = {
      ...RUNS[2]!,
      status: 'done',
      finishedAt: '2026-07-14T09:00:00Z',
    }
    stubFetch({ runs: [unread] })
    const client = createQueryClient()
    const { unmount } = renderPage(client)
    await waitFor(() => expect(unreadMarkers()).toHaveLength(1))

    // The thread stamps the receipt server-side and invalidates the index.
    seenAt = '2026-07-14T09:00:01Z'
    await act(async () => {
      await client.invalidateQueries({ queryKey: workspaceQueryKeys.runsIndex })
    })
    unmount()

    renderPage(client)
    await waitFor(() => expect(unreadMarkers()).toHaveLength(0))
  })

  it('offers no project filter — a project name is a link to its own page', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Add checkout endpoint')

    expect(document.querySelector('[data-slot="facet-project"]')).toBeNull()
    expect(screen.getByRole('link', { name: 'API' }).getAttribute('href')).toBe('/p/api/')

    // Grouping by project turns each heading into the same door.
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Group tasks by' })).getByText('Project'),
    )
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="group-project-link"]')?.getAttribute('href'),
      ).toBe('/p/api/'),
    )
  })

  it('says which projects the index had to cap instead of showing a short list silently', async () => {
    stubFetch({ truncated: ['api'] })
    renderPage()

    const notice = await screen.findByText(/Showing the 200 most recently active tasks per project/)
    // Named by its registry name, not its slug.
    expect(notice.textContent).toContain('API')
  })

  it('sorts by recent activity by default, and by creation (Created) from the toolbar', async () => {
    // The server sends last-activity order; i1 was created last-but-one yet finished most recently.
    const [a1, w1, i1] = RUNS as [RunIndexEntry, RunIndexEntry, RunIndexEntry]
    stubFetch({ runs: [{ ...i1, finishedAt: '2026-07-14T11:00:00Z', lastActivityAt: '2026-07-14T11:00:00Z' }, a1, w1] })
    renderPage()

    await screen.findByText('Bump the runner')
    const sortBy = within(document.querySelector('[data-slot="sort-by"]') as HTMLElement)
    expect(sortBy.getByRole('button', { name: 'Recent' }).getAttribute('aria-pressed')).toBe('true')
    expect(rowIds()).toEqual(['i1', 'a1', 'w1'])
    expect(screen.getByRole('columnheader', { name: 'Updated' })).toBeTruthy()
    expect(search()).toBe('')

    fireEvent.click(sortBy.getByRole('button', { name: 'Created' }))

    expect(rowIds()).toEqual(['a1', 'w1', 'i1'])
    expect(screen.getByRole('columnheader', { name: 'Created' })).toBeTruthy()
    expect(search()).toBe('?sort=created')
  })

  it('points at Settings when the workspace has no tags at all', async () => {
    stubFetch({ projects: PROJECTS.map((project) => ({ ...project, tags: undefined })) })
    renderPage()

    const hint = await screen.findByText(/Tag connected repositories in/)
    // …and it is a real door, not a sentence naming a place the reader has to go find.
    expect(
      hint.querySelector('a[href="/settings/global/projects"]')?.textContent,
    ).toBe('Settings → Projects')
  })

  it('renders the server’s error rather than an empty table', async () => {
    stubFetch({ indexStatus: 500 })
    renderPage()

    // The query retries a 5xx once with a backoff, so this settles later than the happy paths.
    expect(
      await screen.findByText('Tasks across projects did not load', {}, { timeout: 5000 }),
    ).toBeTruthy()
    // A cause line and one action, never a dead end (checklist: errors get a retry).
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })
})

describe('global tasks page — cost of a long list', () => {
  const many = (count: number, over: Partial<RunIndexEntry> = {}): RunIndexEntry[] =>
    Array.from({ length: count }, (_, index) => ({
      projectId: 'api',
      id: `bulk-${index}`,
      title: `Bulk task ${index}`,
      status: 'done' as const,
      createdAt: new Date(Date.parse('2026-07-14T10:00:00Z') - index * 60_000).toISOString(),
      lastActivityAt: new Date(Date.parse('2026-07-14T10:00:00Z') - index * 60_000).toISOString(),
      archived: false,
      workflow: 'quick-task',
      ...over,
    }))

  const runsIndexInterval = (client: ReturnType<typeof createQueryClient>) => {
    const query = client.getQueryCache().find({ queryKey: workspaceQueryKeys.runsIndex })
    const interval = query?.observers[0]?.options.refetchInterval
    return typeof interval === 'function' ? interval(query as never) : interval
  }

  it('mounts only the rows near the viewport once a table passes the window threshold', async () => {
    stubFetch({ runs: many(150) })
    renderPage()
    await waitFor(() => expect(rowIds().length).toBeGreaterThan(0))
    expect(rowIds().length).toBeLessThan(150)
    expect(rowIds()[0]).toBe('bulk-0')
    expect(document.querySelector('[data-row-spacer]')).not.toBeNull()
    expect(document.querySelector('[data-slot="global-tasks-table"] table')?.getAttribute('aria-rowcount')).toBe('151')
    expect(document.querySelector('[data-slot="global-task-row"]')?.getAttribute('aria-rowindex')).toBe('2')
  })

  it('mounts every row of a table under the threshold', async () => {
    stubFetch({ runs: many(60) })
    renderPage()
    await waitFor(() => expect(rowIds()).toHaveLength(60))
    expect(document.querySelector('[data-row-spacer]')).toBeNull()
  })

  it('does not poll the index while nothing on it carries a live usage sample', async () => {
    stubFetch({ runs: many(3) })
    const client = createQueryClient()
    renderPage(client)
    await waitFor(() => expect(rowIds()).toHaveLength(3))
    expect(runsIndexInterval(client)).toBe(false)
  })

  it('keeps polling the index while a row carries a live usage sample — its CPU and Mem cells read it', async () => {
    stubFetch({ runs: many(3, { status: 'running', usage: { cpuPct: 5, rssBytes: 1024, procCount: 1 } }) })
    const client = createQueryClient()
    renderPage(client)
    await waitFor(() => expect(rowIds()).toHaveLength(3))
    expect(runsIndexInterval(client)).toBe(15_000)
  })
})

describe('global tasks page — row memoization', () => {
  const rowRenders = vi.mocked(deriveAttention)

  it('re-renders only the row whose run changed when the index reshapes untagged rows', async () => {
    // The default workspace: no project carries tags. `toGlobalTasks` must hand every row the same
    // tags array, or the memo's identity check fails for all of them whenever the index changes.
    stubFetch({ projects: PROJECTS.map((project) => ({ ...project, tags: undefined })) })
    const client = createQueryClient()
    renderPage(client)
    await screen.findByText('Add checkout endpoint')

    const key = workspaceQueryKeys.runsIndex
    const data = client.getQueryData<{ runs: RunIndexEntry[] }>(key)!
    rowRenders.mockClear()
    await act(async () => {
      client.setQueryData(key, {
        ...data,
        runs: data.runs.map((run) => (run.id === 'a1' ? { ...run, title: 'Renamed' } : run)),
      })
    })
    await screen.findByText('Renamed')

    // Only a1 changed. The untagged rows around it keep their run identity through the cache's
    // structural sharing, so they must not re-render.
    expect(rowRenders.mock.calls.map(([run]) => (run as RunIndexEntry).id)).toEqual(['a1'])
  })
})

describe('global tasks page — who started a task', () => {
  const AUTOMATED: RunIndexEntry[] = [
    ...RUNS,
    {
      projectId: 'api',
      id: 'a2',
      title: 'Nightly dependency sweep',
      status: 'done',
      createdAt: '2026-07-14T07:00:00Z',
      lastActivityAt: '2026-07-14T07:00:00Z',
      archived: false,
      workflow: 'quick-task',
      automationId: 'auto-nightly',
    },
    {
      // Dispatched by the nightly run: no provenance of its own, filed with its root.
      projectId: 'api',
      id: 'a3',
      title: 'Sweep: bump lodash',
      status: 'done',
      createdAt: '2026-07-14T07:05:00Z',
      lastActivityAt: '2026-07-14T07:05:00Z',
      archived: false,
      workflow: 'quick-task',
      dispatch: { rootRunId: 'a2', parentRunId: 'a2' },
    },
  ]

  afterEach(() => localStorage.clear())

  it('hides automation tasks by default, and shows them on request', async () => {
    stubFetch({ runs: AUTOMATED })
    renderPage()
    await screen.findByText('Add checkout endpoint')
    expect(rowIds()).toEqual(['a1', 'w1', 'i1'])
    const origin = document.querySelector('[data-slot="task-origin"]') as HTMLElement
    expect(within(origin).getByRole('button', { name: /Regular/ }).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(within(origin).getByRole('button', { name: /Automations/ }))
    await waitFor(() => expect(rowIds()).toEqual(['a2']))
    // The dispatched child rides with its root, folded under it like any subtask.
    expect(document.querySelector('[data-run-id="a2"]')?.textContent).toMatch(/1 subtask/)

    fireEvent.click(within(origin).getByRole('button', { name: /All/ }))
    await waitFor(() => expect(rowIds()).toEqual(['a1', 'w1', 'i1', 'a2']))
  })

  it('remembers the choice across visits', async () => {
    stubFetch({ runs: AUTOMATED })
    const first = renderPage()
    await screen.findByText('Add checkout endpoint')
    fireEvent.click(
      within(document.querySelector('[data-slot="task-origin"]') as HTMLElement).getByRole('button', {
        name: /Automations/,
      }),
    )
    await waitFor(() => expect(rowIds()).toEqual(['a2']))
    first.unmount()

    stubFetch({ runs: AUTOMATED })
    renderPage()
    await screen.findByText('Nightly dependency sweep')
    expect(rowIds()).toEqual(['a2'])
    // A preference, not a narrowing: it stays out of the shareable URL.
    expect(search()).toBe('')
  })

  it('says why a view is empty when only the origin split hides its rows', async () => {
    stubFetch({ runs: AUTOMATED.filter((run) => run.projectId === 'api' && run.id !== 'a1') })
    renderPage()
    await screen.findByText('No regular tasks here')
    fireEvent.click(screen.getByRole('button', { name: 'Show all tasks' }))
    await waitFor(() => expect(rowIds()).toEqual(['a2']))
  })
})


/**
 * The status grammar (redesign 2026-11, Proposal 7) applied to the cross-project row — the
 * per-project table's rules, so the two tables can never disagree about what a status looks like.
 */
describe('global tasks page — status grammar', () => {
  const row = (id: string) => document.querySelector(`[data-slot="global-task-row"][data-run-id="${id}"]`)!

  it('takes the dot tone from the attention model and keeps a word only for open states', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Add checkout endpoint')

    // Running: violet pulse, with its word — cezar is working.
    const running = row('a1').querySelector('[data-slot="pill"]')!
    expect(running.textContent).toContain(deriveAttention(RUNS[0]!).label)
    expect(running.querySelector('[data-slot="status-dot"]')?.getAttribute('data-tone')).toBe('violet')
    // Review: blue, waiting on a person — never violet, never green.
    const review = row('w1').querySelector('[data-slot="pill"]')!
    expect(review.textContent).toContain('needs review')
    expect(review.querySelector('[data-slot="status-dot"]')?.getAttribute('data-tone')).toBe('info')
  })

  it('leaves a done row calm: a green check mark, no pill, no word', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Bump the runner')

    const done = row('i1') as HTMLElement
    expect(done.querySelector('[data-slot="pill"]')).toBeNull()
    const quiet = done.querySelector('[data-slot="status-quiet"] [data-slot="status-mark"]')
    expect(quiet?.getAttribute('data-state')).toBe('done')
    expect(quiet?.getAttribute('data-tone')).toBe('success')
    expect(quiet?.getAttribute('role')).toBe('img')
    expect(quiet?.getAttribute('aria-label')).toBe('done')
    // Active view: the mark alone — the word is the Archived view's.
    expect(done.querySelector('[data-slot="status-mark-label"]')).toBeNull()
    // The title link keeps its name and is DESCRIBED by the state, so keyboard users hear it.
    expect(within(done).getByRole('link', { name: 'Bump the runner', description: 'done' })).toBeTruthy()
  })

  it('prints the word beside the mark in the Archived view, where a failed and a done row would otherwise share a shape-less dot', async () => {
    stubFetch({
      runs: [
        { ...RUNS[2]!, archived: true },
        { ...RUNS[0]!, id: 'a9', title: 'Broke it', status: 'failed', archived: true },
      ],
    })
    renderPage(createQueryClient(), '/tasks?archived=1')
    await screen.findByText('Broke it')

    const status = (id: string) => row(id).querySelector('[data-slot="status-quiet"]')!
    expect(status('i1').textContent).toBe('done')
    expect(status('a9').textContent).toBe('failed')
    expect(status('a9').querySelector('[data-slot="status-mark"]')?.getAttribute('data-state')).toBe('failed')
    expect(status('i1').querySelector('[data-slot="status-mark"]')?.getAttribute('data-state')).toBe('done')
    expect(within(row('a9') as HTMLElement).getByRole('img', { name: 'failed' })).toBeTruthy()
    expect(within(row('a9') as HTMLElement).getByRole('link', { name: 'Broke it', description: 'failed' })).toBeTruthy()
  })

  it('reveals the row actions on hover or focus rather than painting a column of icons', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Bump the runner')

    const controls = row('i1').querySelector('[data-slot="row-controls"]')!
    expect(controls.className).toContain('opacity-0')
    expect(controls.className).toContain('group-hover/row:opacity-100')
    expect(controls.className).toContain('group-focus-within/row:opacity-100')
    // Still in the DOM, so the keyboard reaches them.
    expect(controls.querySelector('[data-action="archive-run"]')).toBeTruthy()
  })

  it('offers its views and filters through the cockpit controls — no native select anywhere', async () => {
    stubFetch()
    renderPage()
    await screen.findByText('Add checkout endpoint')
    expect(document.querySelector('select')).toBeNull()
    expect(screen.getByRole('button', { name: 'Active' }).getAttribute('aria-pressed')).toBe('true')
  })
})
