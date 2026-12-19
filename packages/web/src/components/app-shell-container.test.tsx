import { managerFixture } from '@/routes/manager/manager-fixtures'
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { workspaceQueryKeys } from '@/api/queries'
import { ProjectScopeProvider } from '@/api/project-scope-context'
import type {
  HealthResponse,
  ProviderStatusResponse,
  RunRecord,
  SkillsUpdateState,
} from '@open-mercato/cezar-api-client'
import { AppShellContainer, repoChipOf, sidebarProjectId, skillsUpdateMarkerOf } from '@/components/app-shell-container'
import { lastProjectId, rememberLastProject } from '@/lib/manager-location'
import { ThemeProvider } from '@/components/theme-provider'

const fetchMock = vi.fn<typeof fetch>()

beforeEach(() => {
  document.title = 'cezar'
  vi.stubGlobal('fetch', fetchMock)
  // jsdom ships no matchMedia; the shell's breakpoint effect and the theme toggle need one.
  vi.stubGlobal(
    'matchMedia',
    () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  )
  vi.stubGlobal('ResizeObserver', class { observe() {}; unobserve() {}; disconnect() {} })
  Element.prototype.scrollIntoView = vi.fn()
})

afterEach(() => {
  cleanup()
  fetchMock.mockReset()
  vi.unstubAllGlobals()
})

const HEALTH: HealthResponse = {
  version: '0.1.3',
  runtimeId: '00000000-0000-4000-8000-000000000001',
  projects: [],
  bootProject: 'default',
  repoRoot: '/home/me/Projects/cezar',
  repo: { root: '/home/me/Projects/cezar', branch: 'feat/cockpit', remote: 'origin' },
  checks: [],
  defaultRunner: 'claude',
  forge: null,
  capabilities: { localHandoff: true, terminal: false, designMode: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: true, phonePairing: false, singleProject: false, automations: false, webhooks: false, dispatch: false },
}

/** One registered project — the degenerate workspace every existing install upgrades into. */
const PROJECT = {
  id: 'cezar',
  name: 'cezar',
  root: '/home/me/Projects/cezar',
  addedAt: '2026-07-01T00:00:00.000Z',
  lastOpenedAt: '2026-07-20T12:00:00.000Z',
  source: 'local' as const,
  status: 'ok' as const,
  branch: 'main',
}

const TODOS = [
  { id: 't1', summary: 'Review the PR' },
  { id: 't2', summary: 'Rebase the branch' },
]

const PROVIDERS: ProviderStatusResponse = {
  providers: [
    { provider: 'claude', status: 'connected', enabled: true },
    { provider: 'codex', status: 'disconnected', enabled: true },
    { provider: 'opencode', status: 'not-installed', enabled: true },
    { provider: 'cursor', status: 'not-installed', enabled: true },
  ],
}

/** Answer each endpoint the shell reads; anything else 404s loudly rather than silently
 *  resolving to `{}` and making a broken wiring look fine. */
function serve(routes: Record<string, unknown>): void {
  fetchMock.mockImplementation(async (input) => {
    const path = String(input)
    const response =
      path === '/api/v1/providers/status'
        ? (routes[path] ?? PROVIDERS)
        : path === '/api/v1/workspace/ui-state'
          ? (routes[path] ?? {})
          : routes[path]
    if (response === undefined) return new Response(JSON.stringify({ error: 'not found' }), { status: 404 })
    if (response instanceof Response) return response
    return new Response(JSON.stringify(response), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  })
}

function renderShell(entry = '/', client: QueryClient = createQueryClient()) {
  return {
    client,
    ...render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[entry]}>
          <AppShellContainer>
            <p>route content</p>
          </AppShellContainer>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
    ),
  }
}

function renderScopedShell(
  entry: string,
  projectId: string,
  client: QueryClient = createQueryClient(),
) {
  return {
    client,
    ...render(
    <QueryClientProvider client={client}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[entry]}>
          <AppShellContainer>
            <ProjectScopeProvider projectId={projectId}>
              <p>route content</p>
            </ProjectScopeProvider>
          </AppShellContainer>
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
    ),
  }
}

function run(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: 'run-1',
    title: 'Raw task prompt',
    titleSummary: 'Implement page titles',
    workflow: 'quick-task',
    task: 'Implement page titles',
    status: 'running',
    createdAt: '2026-07-21T12:00:00.000Z',
    tokensUsed: 0,
    archived: false,
    steps: [],
    ...overrides,
  }
}

const repoChip = () => document.querySelector('[data-slot="repo-chip"]')
const switcher = () => document.querySelector('[data-slot="project-switcher"]')
/** Health has answered: the footer's status line no longer says it is connecting. */
const healthAnswered = () =>
  document.querySelector('[data-slot="sidebar"] [data-slot="sidebar-status"]')?.textContent !== 'Connecting…'
/** The version chip sits in the sidebar footer's status row (main's placement). */
const versionChip = () => document.querySelector('[data-slot="sidebar"] [data-slot="sidebar-footer"] [data-slot="version-chip"]')
const navBadge = () => document.querySelector('[data-slot="nav-badge"]')

describe('repoChipOf', () => {
  it.each([
    { name: 'a plain root', root: '/home/me/Projects/cezar', expected: 'cezar' },
    { name: 'a trailing slash', root: '/home/me/cezar/', expected: 'cezar' },
    { name: 'a windows path', root: 'C:\\Users\\me\\cezar', expected: 'cezar' },
    { name: 'the filesystem root as a repo', root: '/', expected: null },
  ])('takes the basename of $name', ({ root, expected }) => {
    const chip = repoChipOf({ ...HEALTH, repo: { root, branch: 'main' } })
    expect(chip?.name ?? null).toBe(expected)
  })

  it('is null while health is unknown, and outside a git repo', () => {
    expect(repoChipOf(undefined)).toBeNull()
    expect(repoChipOf({ ...HEALTH, repo: null })).toBeNull()
  })
})

const UPDATE: SkillsUpdateState = {
  status: 'available', available: true, autoUpdateEnabled: true, inherited: true,
  checkedAt: '2026-07-22T00:00:00.000Z', updatedAt: null, scopes: [], needsUpgradeNotes: false,
}

describe('skillsUpdateMarkerOf', () => {
  it.each([
    ['loading', undefined, false],
    ['available', UPDATE, true],
    ['proven available with an error', { ...UPDATE, status: 'error' as const }, true],
    ['current', { ...UPDATE, status: 'current' as const, available: false }, false],
    ['unavailable', { ...UPDATE, status: 'unavailable' as const, available: false }, false],
    ['updating', { ...UPDATE, status: 'updating' as const }, false],
  ])('%s → %s', (_name, state, expected) => {
    expect(skillsUpdateMarkerOf(state)).toBe(expected)
  })
})

describe('sidebar wiring', () => {
  // The global Tasks page is the one non-project page WITH a sidebar: settings pages render no
  // sidebar at all (chromeless, spec 2026-10-13-unified-settings), so there is no tracker row
  // there to keep. Both workspace shapes, since single-project mode changes the nav.
  it.each([
    ['/tasks', false],
    ['/tasks', true],
  ] as const)('keeps the boot tracker on the global Tasks page %s (singleProject=%s)', async (entry, singleProject) => {
    serve({
      '/api/v1/health': { ...HEALTH, capabilities: { ...HEALTH.capabilities, singleProject, followups: false } },
      '/api/v1/projects': { projects: [{ ...PROJECT, tracker: 'linear' }], bootProject: PROJECT.id, projectsDir: '/repos' },
    })
    renderShell(entry)

    expect(await screen.findByRole('link', { name: 'Linear' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }))
    const drawer = await screen.findByRole('dialog', { name: 'Navigation' })
    expect(within(drawer).getByRole('link', { name: 'Linear' })).toBeTruthy()
    fireEvent.click(within(drawer).getByRole('button', { name: 'Close menu' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Navigation' })).toBeNull())
    fireEvent.keyDown(window, { key: 'k', metaKey: true })
    await waitFor(() => expect(document.querySelector('[data-nav-to="/tracker"]')?.textContent).toContain('Linear'))
  })

  it('renders the repo chip from /api/v1/health while the registry is unknown, and the version item', async () => {
    serve({ '/api/v1/health': HEALTH, '/api/v1/todos': [] })
    renderShell()

    await waitFor(() => expect(repoChip()).not.toBeNull())
    // Basename of the root, then the branch — not the whole path.
    expect(repoChip()?.textContent).toBe('cezarfeat/cockpit')
    expect(switcher()).toBeNull()
    expect(versionChip()?.textContent).toContain('v0.1.3')
  })

  it('replaces the repo chip with the project switcher once the registry answers', async () => {
    serve({
      '/api/v1/health': HEALTH,
      '/api/v1/todos': [],
      '/api/v1/projects': { projects: [PROJECT], bootProject: 'cezar', projectsDir: '/repos' },
      '/api/v1/runs': [],
    })
    renderShell()

    await waitFor(() => expect(switcher()).not.toBeNull())
    expect(switcher()?.querySelector('[data-slot="project-switcher-name"]')?.textContent).toBe('cezar')
    expect(switcher()?.querySelector('[data-slot="project-switcher-branch"]')?.textContent).toBe('main')
    expect(repoChip()).toBeNull()
  })

  it('renders the inbox badge from /api/v1/todos', async () => {
    serve({ '/api/v1/health': HEALTH, '/api/v1/todos': TODOS })
    renderShell()

    await waitFor(() => expect(navBadge()).not.toBeNull())
    expect(navBadge()?.textContent).toBe('2')
    expect(screen.getByRole('link', { name: /Inbox/ })).toBeTruthy()
  })

  // #471 — the global inbox is opt-in; the shell must not offer what the server cannot fill.
  it('drops the Inbox nav item and its badge when the server has follow-ups off', async () => {
    serve({
      '/api/v1/health': { ...HEALTH, capabilities: { localHandoff: true, terminal: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: false } },
      '/api/v1/todos': TODOS,
    })
    renderShell()

    await waitFor(() => expect(healthAnswered()).toBe(true))
    expect(screen.queryByRole('link', { name: /Inbox/ })).toBeNull()
    expect(navBadge()).toBeNull()
    // Every other view is untouched — the gate owns exactly one item.
    expect(screen.getByRole('link', { name: /Tasks/ })).toBeTruthy()
    expect(screen.getByRole('link', { name: /Settings/ })).toBeTruthy()
  })

  it('never asks for todos on a server with the inbox off', async () => {
    serve({
      '/api/v1/health': { ...HEALTH, capabilities: { localHandoff: true, terminal: false, tokenMetrics: true, tokenUsageMetrics: true, costMetrics: true, followups: false } },
      '/api/v1/todos': TODOS,
    })
    renderShell()

    await waitFor(() => expect(healthAnswered()).toBe(true))
    // The badge query is keyed on the capability, so it never runs — unlike the /inbox route,
    // nothing here needs the list before health has spoken.
    const asked = fetchMock.mock.calls.map((call) => String(call[0]))
    expect(asked).not.toContain('/api/v1/todos')
  })

  // #801 — the same honesty rule for the opt-in automations capability. Both cases carry a
  // reachable forge, so the ONLY thing deciding the Automations item here is the capability:
  // before the flag, every project with a GitHub remote saw that tab.
  const WITH_FORGE = { ...HEALTH, forge: { kind: 'github' as const, available: true } }

  it('drops the Automations nav item when the server has automations off', async () => {
    serve({ '/api/v1/health': WITH_FORGE, '/api/v1/todos': [] })
    renderShell()

    await waitFor(() => expect(healthAnswered()).toBe(true))
    expect(screen.queryByRole('link', { name: /Automations/ })).toBeNull()
    // The gate owns exactly one item — GitHub is forge-gated, not automations-gated.
    expect(screen.getByRole('link', { name: /GitHub/ })).toBeTruthy()
  })

  // Questions inbox § F: task questions exist with managers off, so the row moves here.
  it('puts Questions in the project sidebar’s Workspace group when managers are off', async () => {
    serve({
      '/api/v1/health': { ...HEALTH, capabilities: { ...HEALTH.capabilities, managers: false } },
      '/api/v1/todos': [],
      '/api/v1/workspace/questions': { open: [], closed: [], counts: { live: 2, older: 0 }, olderAfterDays: 7 },
    })
    renderShell()
    const link = await screen.findByRole('link', { name: 'Questions, 2 waiting' })
    expect(link.getAttribute('href')).toBe('/questions')
    expect(link.closest('nav')?.getAttribute('aria-label')).toBe('Workspace')
  })

  it('keeps Questions out of the project sidebar when managers are on (it is in manager mode)', async () => {
    serve({ '/api/v1/health': { ...HEALTH, capabilities: { ...HEALTH.capabilities, managers: true } }, '/api/v1/todos': [], '/api/v1/workspace/managers': { managers: [] } })
    renderShell()
    await waitFor(() => expect(healthAnswered()).toBe(true))
    expect(screen.queryByRole('link', { name: /^Questions/ })).toBeNull()
  })

  it('keeps Try the new view in the ⋯ popover only, not as a sidebar or rail card', async () => {
    serve({
      '/api/v1/health': { ...HEALTH, capabilities: { ...HEALTH.capabilities, managers: true } },
      '/api/v1/todos': [],
      '/api/v1/workspace/managers': { managers: [] },
    })
    renderShell()
    await waitFor(() => expect(healthAnswered()).toBe(true))
    expect(document.querySelector('[data-slot="try-new-view"]')).toBeNull()
    expect(document.querySelector('[data-slot="rail-try-new-view"]')).toBeNull()
    fireEvent.pointerDown(document.querySelector('[data-slot="sidebar"] [data-slot="sidebar-more"]')!, { button: 0, ctrlKey: false })
    const menu = await screen.findByRole('menu')
    expect(within(menu).getByRole('menuitem', { name: /Try new view/ })).toBeTruthy()
    expect(menu.querySelector('[data-slot="try-new-view-menu-item"]')).not.toBeNull()
  })

  it('shows the Automations nav item once health reports the capability', async () => {
    serve({
      '/api/v1/health': { ...WITH_FORGE, capabilities: { ...HEALTH.capabilities, automations: true } },
      '/api/v1/todos': [],
    })
    renderShell()

    await waitFor(() => expect(healthAnswered()).toBe(true))
    expect(screen.getByRole('link', { name: /Automations/ })).toBeTruthy()
  })

  // #1412 — a recognized remote keeps its GitHub tab while the probe is cold or failing: remote
  // mode has no health push, so a tab hidden on that answer stayed hidden until a reload.
  it.each([
    ['a cold probe', { kind: 'github' as const }],
    ['a failed probe', { kind: 'github' as const, available: false, reason: 'gh timed out' }],
  ])('keeps the GitHub nav item for a recognized remote with %s', async (_label, forge) => {
    serve({ '/api/v1/health': { ...HEALTH, forge }, '/api/v1/todos': [] })
    renderShell()

    await waitFor(() => expect(healthAnswered()).toBe(true))
    expect(screen.getByRole('link', { name: /GitHub/ })).toBeTruthy()
  })

  it('drops the GitHub nav item when no forge remote is recognized', async () => {
    serve({ '/api/v1/health': HEALTH, '/api/v1/todos': [] })
    renderShell()

    await waitFor(() => expect(healthAnswered()).toBe(true))
    expect(screen.queryByRole('link', { name: /GitHub/ })).toBeNull()
  })

  it('renders no badge for an empty inbox', async () => {
    serve({ '/api/v1/health': HEALTH, '/api/v1/todos': [] })
    renderShell()

    await waitFor(() => expect(healthAnswered()).toBe(true))
    // Zero follow-ups is not "0 follow-ups" — a badge reading 0 is noise the spec's chrome
    // rules do not want.
    expect(navBadge()).toBeNull()
  })

  it('shows no chips at all while health has not answered', () => {
    // A never-resolving fetch: the pending state, held.
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}))
    renderShell()

    expect(repoChip()).toBeNull()
    expect(versionChip()).toBeNull()
    expect(navBadge()).toBeNull()
    // …and the app itself is up. The chips being empty is not a loading screen.
    expect(screen.getByText('route content')).toBeTruthy()
    expect(document.querySelector('[data-slot="sidebar"]')).not.toBeNull()
  })

  it('shows no chips when the server is unreachable, and still renders the app', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'))
    renderShell()

    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    // The honest empty state: cezar cannot answer what repo it is on, so it says nothing.
    // It does not invent one, and it does not take the whole cockpit down with it.
    expect(repoChip()).toBeNull()
    expect(versionChip()).toBeNull()
    expect(screen.getByText('route content')).toBeTruthy()
  })

  // CEZ_SINGLE_PROJECT pins this response to the boot row even when the saved registry has more.
  // The shell must collapse from that ordinary one-row response, not grow a second capability
  // branch for navigation: flat nav, one quick-list, repo chip, no group headers.
  it('keeps the sidebar flat when single-project mode pins the registry to the boot project', async () => {
    serve({
      '/api/v1/health': {
        ...HEALTH,
        capabilities: { ...HEALTH.capabilities, singleProject: true },
      },
      '/api/v1/todos': [],
      '/api/v1/projects': { projects: [PROJECT], bootProject: 'cezar', projectsDir: '/home/me/cezar/projects' },
      '/api/v1/runs': [],
      // On the bare root the sidebar is the registry's boot project, named by its id.
      '/api/v1/p/cezar/runs': [],
    })
    renderShell()

    await waitFor(() => expect(switcher()).not.toBeNull())
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy()
    await waitFor(() => expect(document.querySelector('[data-slot="current-tasks"]')).not.toBeNull())
    expect(switcher()?.querySelector('[data-slot="project-switcher-name"]')?.textContent).toBe('cezar')
  })

  describe('off-project pages lead into the last project', () => {
    const TWO = {
      projects: [PROJECT, { ...PROJECT, id: 'shop', name: 'shop', root: '/home/me/Projects/shop', branch: 'dev' }],
      bootProject: 'cezar',
      projectsDir: '/home/me/cezar/projects',
    }
    const routes = {
      '/api/v1/health': { ...HEALTH, bootProject: 'cezar' },
      '/api/v1/todos': [],
      '/api/v1/projects': TWO,
      '/api/v1/workspace/ui-state': {},
      '/api/v1/workspace/runs-index': { runs: [], perProjectLimit: 200, truncated: [], referenceStatuses: {} },
      '/api/v1/p/cezar/runs': [],
      '/api/v1/p/shop/runs': [],
    }
    const tasksRow = () => within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Tasks' })
    afterEach(() => sessionStorage.clear())

    it('scopes the sidebar on /dashboard to the project this tab came from', async () => {
      rememberLastProject('shop')
      serve(routes)
      renderShell('/dashboard')
      await waitFor(() => expect(switcher()?.querySelector('[data-slot="project-switcher-name"]')?.textContent).toBe('shop'))
      expect(tasksRow().getAttribute('href')).toBe('/p/shop/tasks')
      await waitFor(() =>
        expect(document.querySelector('[data-slot="sidebar"] [data-slot="current-tasks-more"]')?.getAttribute('href')).toBe('/p/shop/tasks'),
      )
    })

    it('falls back to the boot project in a tab that was never inside one', async () => {
      serve(routes)
      renderShell('/tasks')
      await waitFor(() => expect(switcher()?.querySelector('[data-slot="project-switcher-name"]')?.textContent).toBe('cezar'))
      expect(tasksRow().getAttribute('href')).toBe('/p/cezar/tasks')
    })

    it('leads the manager sidebar\'s Now to Manager mode\'s own Now, counting managers\' items only', async () => {
      rememberLastProject('shop')
      const attention = (key: string, over: Record<string, unknown>) => ({ key, kind: 'question', title: key, since: '2026-11-23T10:00:00.000Z', counted: true, ...over })
      serve({
        ...routes,
        '/api/v1/health': { ...HEALTH, bootProject: 'cezar', capabilities: { ...HEALTH.capabilities, managers: true } },
        '/api/v1/workspace/managers': { managers: [{ ...managerFixture({ id: 'scout', name: 'Scout' }), followedTasks: [] }] },
        '/api/v1/workspace/attention': {
          items: [attention('mine', { managerId: 'scout', managerName: 'Scout' }), attention('project-only', { kind: 'task', projectId: 'shop', runId: 'r1' })],
          counts: { total: 2, question: 1, approval: 0, task: 1, review: 0, failed: 0, message: 0 },
          revision: 'r', overrides: [], olderAfterDays: 7,
        },
        '/api/v1/p/shop/runs': [run({ status: 'waiting' })],
      })
      renderShell('/manager')
      // Manager mode waits for health to confirm the capability.
      await waitFor(() => expect(document.querySelector('[data-slot="manager-sidebar-now"]')).not.toBeNull())
      const now = document.querySelector('[data-slot="manager-sidebar-now"]')!
      expect(now.closest('nav')?.getAttribute('aria-label')).toBe('Workspace')
      // Never a project's Now (spec 2026-11-23-needs-you-triage).
      expect(now.getAttribute('href')).toBe('/manager/now')
      await waitFor(() => expect(now.querySelector('[data-slot="nav-needs-you-badge"]')?.textContent).toBe('1'))
    })

    it('the phone bar\'s Now badge counts managers\' items in Manager mode and the project\'s list outside it (review of #2444)', async () => {
      vi.stubGlobal('innerWidth', 390)
      rememberLastProject('shop')
      const attention = (key: string, over: Record<string, unknown>) => ({ key, kind: 'question', title: key, since: '2026-11-23T10:00:00.000Z', counted: true, ...over })
      const fixtures = {
        ...routes,
        '/api/v1/health': { ...HEALTH, bootProject: 'cezar', capabilities: { ...HEALTH.capabilities, managers: true } },
        '/api/v1/workspace/managers': { managers: [{ ...managerFixture({ id: 'scout', name: 'Scout' }), followedTasks: [] }] },
        '/api/v1/workspace/attention': {
          items: [
            attention('mine', { managerId: 'scout', managerName: 'Scout' }),
            attention('project-1', { kind: 'task', projectId: 'shop', runId: 'r1' }),
            attention('project-2', { kind: 'review', projectId: 'shop', runId: 'r2' }),
          ],
          counts: { total: 3, question: 1, approval: 0, task: 1, review: 1, failed: 0, message: 0 },
          revision: 'r', overrides: [], olderAfterDays: 7,
        },
      }
      const nowBadge = () => document.querySelector('[data-slot="phone-bottom-bar"] [data-slot="bottom-bar-now-count"]')?.textContent
      serve(fixtures)
      renderShell('/manager')
      await waitFor(() => expect(nowBadge()).toBe('1'))
      cleanup()
      serve(fixtures)
      renderShell('/p/shop/')
      await waitFor(() => expect(nowBadge()).toBe('3'))
    })

    it('remembers the project on screen', async () => {
      serve(routes)
      renderShell('/p/shop/git')
      await waitFor(() => expect(lastProjectId()).toBe('shop'))
    })

    it('ignores a remembered project the registry no longer lists, or lists as missing', () => {
      const registry = { ...TWO, projects: [PROJECT, { ...PROJECT, id: 'gone', status: 'missing' as const }] }
      expect(sidebarProjectId(null, 'shop', registry, 'cezar')).toBe('cezar')
      expect(sidebarProjectId(null, 'gone', registry, 'cezar')).toBe('cezar')
      expect(sidebarProjectId(null, 'shop', TWO, 'cezar')).toBe('shop')
      expect(sidebarProjectId('cezar', 'shop', TWO, 'cezar')).toBe('cezar')
    })
  })

  it('keeps Add project reachable when the registry query fails', async () => {
    // Unserved: the registry answers 404, which is never retried.
    serve({ '/api/v1/health': HEALTH, '/api/v1/todos': [] })
    renderShell()
    await waitFor(() => expect(document.querySelector('[data-slot="sidebar"] [data-slot="sidebar-add-project"]')).not.toBeNull())
    expect(switcher()).toBeNull()
    expect(within(document.querySelector('[data-slot="sidebar"]') as HTMLElement).getByRole('button', { name: 'Add project' })).toBeTruthy()
  })

  it('hides add-project chrome when health reports single-project mode', async () => {
    serve({
      '/api/v1/health': {
        ...HEALTH,
        capabilities: { ...HEALTH.capabilities, singleProject: true },
      },
      '/api/v1/todos': [],
      '/api/v1/projects': { projects: [PROJECT], bootProject: 'cezar', projectsDir: '/home/me/cezar/projects' },
      '/api/v1/runs': [],
    })
    renderShell()

    await waitFor(() => expect(switcher()).not.toBeNull())
    expect(screen.getByRole('link', { name: /New task/ })).toBeTruthy()
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy()
    // The modal popover hides the shell behind it, so the switcher's own footer is checked last.
    fireEvent.click(switcher() as HTMLElement)
    await screen.findByRole('listbox', { name: 'Switch project' })
    expect(screen.queryByRole('button', { name: 'Add project' })).toBeNull()
    expect(screen.getByRole('button', { name: 'New folder' })).toBeTruthy()
  })

  it('offers every registered project in the switcher, grouped under one sidebar', async () => {
    serve({
      '/api/v1/health': HEALTH,
      '/api/v1/todos': [],
      '/api/v1/projects': {
        projects: [PROJECT, { ...PROJECT, id: 'shop', name: 'shop', lastOpenedAt: '2026-07-19T00:00:00.000Z' }],
        bootProject: 'cezar',
        projectsDir: '/home/me/cezar/projects',
      },
      '/api/v1/workspace/ui-state': {},
      '/api/v1/workspace/runs-index': { runs: [], perProjectLimit: 200, truncated: [], referenceStatuses: {} },
      '/api/v1/p/cezar/runs': [],
    })
    renderShell()

    await waitFor(() => expect(switcher()).not.toBeNull())
    // ONE area list, whatever the project count — the groups are gone.
    expect(screen.getByRole('navigation', { name: 'Main' })).toBeTruthy()
    expect(document.querySelectorAll('nav[aria-label="Main"]')).toHaveLength(1)
    fireEvent.click(switcher() as HTMLElement)
    await screen.findByRole('listbox', { name: 'Switch project' })
    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="switcher-project"]')).toHaveLength(2),
    )
    expect(document.querySelector('[data-slot="switcher-project"][data-project="cezar"]')?.hasAttribute('data-current')).toBe(true)
    expect(repoChip()).toBeNull()
  })

  it('lists the unregistered launch folder while it is the project on screen (#1432)', async () => {
    // The registry leaves the launch folder out once it holds other projects (#1057); `serve`
    // still opens the cockpit there, so the shell names it as a "not saved" project.
    const others = [
      { ...PROJECT, id: 'shop', name: 'shop', root: '/home/me/Projects/shop' },
      { ...PROJECT, id: 'docs', name: 'docs', root: '/home/me/Projects/docs' },
    ]
    serve({
      '/api/v1/health': { ...HEALTH, bootProject: 'cezar' },
      '/api/v1/todos': [],
      '/api/v1/projects': { projects: others, bootProject: 'cezar', projectsDir: '/home/me/cezar/projects' },
      '/api/v1/workspace/ui-state': {},
      '/api/v1/workspace/runs-index': { runs: [], perProjectLimit: 200, truncated: [], referenceStatuses: {} },
    })
    renderShell('/p/cezar/')

    await waitFor(() => expect(switcher()).not.toBeNull())
    expect(switcher()?.querySelector('[data-slot="project-switcher-name"]')?.textContent).toBe('cezar')
    expect(switcher()?.querySelector('[data-slot="project-switcher-branch"]')?.textContent).toBe('feat/cockpit')
    fireEvent.click(switcher() as HTMLElement)
    await screen.findByRole('listbox', { name: 'Switch project' })
    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="switcher-project"]')).toHaveLength(3),
    )
    const row = document.querySelector('[data-slot="switcher-project"][data-current]')
    expect(row?.textContent).toContain('cezar')
    expect(row?.querySelector('[data-slot="project-unregistered"]')?.textContent).toBe('not saved')
  })

  it('leaves the unregistered launch folder out while another project is on screen', async () => {
    serve({
      '/api/v1/health': { ...HEALTH, bootProject: 'cezar' },
      '/api/v1/todos': [],
      '/api/v1/projects': {
        projects: [
          { ...PROJECT, id: 'shop', name: 'shop', root: '/home/me/Projects/shop' },
          { ...PROJECT, id: 'docs', name: 'docs', root: '/home/me/Projects/docs' },
        ],
        bootProject: 'cezar',
        projectsDir: '/home/me/cezar/projects',
      },
      '/api/v1/workspace/ui-state': {},
      '/api/v1/workspace/runs-index': { runs: [], perProjectLimit: 200, truncated: [], referenceStatuses: {} },
    })
    renderShell('/p/shop/')

    await waitFor(() => expect(switcher()).not.toBeNull())
    fireEvent.click(switcher() as HTMLElement)
    await screen.findByRole('listbox', { name: 'Switch project' })
    await waitFor(() =>
      expect(document.querySelectorAll('[data-slot="switcher-project"]')).toHaveLength(2),
    )
    expect(document.querySelector('[data-slot="project-unregistered"]')).toBeNull()
  })

  it('does not write a non-boot project run list into the boot cache key', async () => {
    const bootRun = run({ id: 'boot-run', titleSummary: 'Boot task' })
    const shopRun = run({ id: 'shop-run', titleSummary: 'Shop task' })
    serve({
      '/api/v1/health': { ...HEALTH, bootProject: 'cezar' },
      '/api/v1/todos': [],
      '/api/v1/projects': {
        projects: [PROJECT, { ...PROJECT, id: 'shop', name: 'shop', lastOpenedAt: '2026-07-21T00:00:00.000Z' }],
        bootProject: 'cezar',
        projectsDir: '/home/me/cezar/projects',
      },
      '/api/v1/p/cezar/runs': [bootRun],
      '/api/v1/p/shop/runs': [shopRun],
      '/api/v1/workspace/ui-state': {},
    })
    const { client } = renderScopedShell('/p/shop/', 'shop')

    await waitFor(() =>
      expect(client.getQueryData<RunRecord[]>(['shop', 'runs', 'list'])?.map((row) => row.id)).toEqual([
        'shop-run',
      ]),
    )
    expect(client.getQueryData(['default', 'runs', 'list'])).toBeUndefined()
  })

  it('shows the version chip even outside a git repo', async () => {
    serve({ '/api/v1/health': { ...HEALTH, repo: null }, '/api/v1/todos': [] })
    renderShell()

    // Running cezar outside a repo is supported: no repo chip, but the rest of the chrome is
    // real and must not vanish with it.
    await waitFor(() => expect(healthAnswered()).toBe(true))
    expect(versionChip()?.textContent).toContain('v0.1.3')
    expect(repoChip()).toBeNull()
  })

  it('wires the provider query into the AppShell banner slot', async () => {
    serve({
      '/api/v1/health': HEALTH,
      '/api/v1/todos': [],
      '/api/v1/providers/status': {
        providers: [
          { provider: 'claude', status: 'disconnected', enabled: true },
          { provider: 'codex', status: 'not-installed', enabled: true },
          { provider: 'opencode', status: 'disconnected', enabled: true },
        { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    })
    renderShell('/p/cezar/')

    const banner = await screen.findByRole('status')
    expect(banner.textContent).toContain('No agent provider credentials were found.')
    expect(document.querySelector('[data-slot="banner-slot"]')?.contains(banner)).toBe(true)
  })

  it('shows a runtime authentication incident in the global banner slot', async () => {
    serve({
      '/api/v1/health': HEALTH,
      '/api/v1/todos': [],
      '/api/v1/providers/status': {
        providers: [
          { provider: 'claude', status: 'disconnected', enabled: true },
          { provider: 'codex', status: 'connected', enabled: true },
          { provider: 'opencode', status: 'disconnected', enabled: true, authFailureId: 'open-1' },
        { provider: 'cursor', status: 'not-installed', enabled: true },
        ],
      },
    })
    renderShell('/p/cezar/')

    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(
      'Provider authentication failed during a task: OpenCode.',
    )
    expect(document.querySelector('[data-slot="banner-slot"]')?.contains(alert)).toBe(true)
  })

  it('keeps the shell and route content when provider status fails', async () => {
    serve({
      '/api/v1/health': HEALTH,
      '/api/v1/todos': [],
      '/api/v1/providers/status': new Response(JSON.stringify({ error: 'unavailable' }), { status: 500 }),
    })
    const client = createQueryClient()
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retry: false },
    })
    renderShell('/', client)

    await waitFor(() =>
      expect(client.getQueryState(workspaceQueryKeys.providerStatus)?.status).toBe('error'),
    )
    expect(screen.getByText('route content')).toBeTruthy()
    expect(document.querySelector('[data-slot="app-shell"]')).not.toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('keeps the shell and route content when a successful provider response is malformed', async () => {
    const secret = 'unexpected-provider-payload'
    serve({
      '/api/v1/health': HEALTH,
      '/api/v1/todos': [],
      '/api/v1/providers/status': { providers: [null, { provider: 'future', status: secret }] },
    })
    const client = createQueryClient()
    client.setDefaultOptions({
      queries: { ...client.getDefaultOptions().queries, retry: false },
    })
    renderShell('/', client)

    await waitFor(() =>
      expect(client.getQueryState(workspaceQueryKeys.providerStatus)?.status).toBe('error'),
    )
    expect(screen.getByText('route content')).toBeTruthy()
    expect(document.querySelector('[data-slot="app-shell"]')).not.toBeNull()
    expect(screen.queryByRole('status')).toBeNull()
    expect(screen.queryByText(secret)).toBeNull()
  })
})

describe('document title wiring', () => {
  const REGISTRY = {
    projects: [PROJECT],
    bootProject: 'cezar',
    projectsDir: '/home/me/cezar/projects',
  }
  const HEALTH_WITH_BOOT = { ...HEALTH, bootProject: 'cezar' }

  it('combines the selected project with scoped page context', async () => {
    serve({
      '/api/v1/health': HEALTH_WITH_BOOT,
      '/api/v1/todos': [],
      '/api/v1/projects': {
        ...REGISTRY,
        projects: [{ ...PROJECT, id: 'shop', name: 'Storefront' }],
      },
      '/api/v1/runs': [],
    })
    renderShell('/p/shop/git')

    await waitFor(() => expect(document.title).toBe('Storefront — Git · cezar'))
  })

  it('falls back to the boot repository name when the registry is unavailable', async () => {
    serve({ '/api/v1/health': HEALTH_WITH_BOOT, '/api/v1/todos': [], '/api/v1/runs': [] })
    renderShell('/p/cezar/')

    await waitFor(() => expect(document.title).toBe('cezar — Now · cezar'))
  })

  it('keeps global settings and a no-repo task route free of invented project context', async () => {
    serve({
      '/api/v1/health': { ...HEALTH_WITH_BOOT, repo: null },
      '/api/v1/todos': [],
      '/api/v1/projects': REGISTRY,
      '/api/v1/runs': [],
    })
    const global = renderShell('/settings/global/projects')

    await waitFor(() => expect(document.title).toBe('Settings · cezar'))
    global.unmount()

    renderShell('/tasks/missing')
    await waitFor(() => expect(document.title).toBe('cezar'))
  })

  it('updates after in-app navigation without remounting the shell', async () => {
    serve({
      '/api/v1/health': HEALTH_WITH_BOOT,
      '/api/v1/todos': [],
      '/api/v1/projects': REGISTRY,
      '/api/v1/runs': [],
    })
    renderShell('/p/cezar/')

    await waitFor(() => expect(document.title).toBe('cezar — Now · cezar'))
    fireEvent.click(screen.getByRole('link', { name: 'Git' }))
    await waitFor(() => expect(document.title).toBe('cezar — Git · cezar'))
  })

  it('reacts to live project and task title cache updates', async () => {
    const initialRun = run()
    serve({
      '/api/v1/health': HEALTH_WITH_BOOT,
      '/api/v1/todos': [],
      '/api/v1/projects': {
        ...REGISTRY,
        projects: [{ ...PROJECT, id: 'shop', name: 'Storefront' }],
      },
      '/api/v1/runs': [],
      '/api/v1/p/shop/runs': [initialRun],
    })
    const { client } = renderShell('/p/shop/tasks/run-1')

    await waitFor(() =>
      expect(document.title).toBe('Storefront — Implement page titles · cezar'),
    )

    act(() => {
      client.setQueryData(workspaceQueryKeys.projects, {
        ...REGISTRY,
        projects: [{ ...PROJECT, id: 'shop', name: 'Renamed storefront' }],
      })
      client.setQueryData(['shop', 'runs', 'list'], [
        { ...initialRun, titleSummary: 'Rename browser titles' },
      ])
    })

    await waitFor(() =>
      expect(document.title).toBe('Renamed storefront — Rename browser titles · cezar'),
    )
  })
})

// #1410 — health describes the boot folder only. Booted in `$HOME` (never registered) with ONE
// cloned GitHub project, the registry has a single entry, so the shell renders the FLAT nav —
// which must gate GitHub on that project's own remote, not on the boot folder's `forge: null`.
describe('forge follows the active project, not the boot folder (#1410)', () => {
  const GH_OK = { name: 'gh' as const, available: true, version: 'authenticated' }
  const GH_MISSING = { name: 'gh' as const, available: false, hint: 'install the GitHub CLI' }
  const HOME_BOOT: HealthResponse = { ...HEALTH, bootProject: 'home', repo: null, forge: null, checks: [GH_OK] }

  /** Tools is a submenu of the footer's ⋯ menu now. */
  async function toolsNote(): Promise<string | null> {
    fireEvent.pointerDown(document.querySelector('[data-slot="sidebar"] [data-slot="sidebar-more"]')!, { button: 0, ctrlKey: false })
    const menu = await screen.findByRole('menu')
    fireEvent.click(within(menu).getByRole('menuitem', { name: 'Tools' }))
    const sub = await waitFor(() => {
      const content = document.querySelector('[data-slot="tools-menu-content"]')
      expect(content).not.toBeNull()
      return content as HTMLElement
    })
    return sub.querySelector('[data-slot="forge-note"]')?.textContent ?? null
  }

  it('shows the GitHub tab and no "no remote" note for a cloned GitHub project served from a non-repo boot', async () => {
    serve({
      '/api/v1/health': HOME_BOOT,
      '/api/v1/projects': { projects: [{ ...PROJECT, forge: 'github' }], bootProject: 'home', projectsDir: '/repos' },
      '/api/v1/todos': [],
    })
    renderScopedShell('/p/cezar/', 'cezar')

    expect(await screen.findByRole('link', { name: /GitHub/ })).toBeTruthy()
    expect(await toolsNote()).toBeNull()
  })

  it('hides the tab for a project without a GitHub remote even when the boot folder has one', async () => {
    serve({
      '/api/v1/health': { ...HOME_BOOT, forge: { kind: 'github', available: true } },
      '/api/v1/projects': { projects: [{ ...PROJECT, id: 'plain', name: 'plain' }], bootProject: 'home', projectsDir: '/repos' },
      '/api/v1/todos': [],
    })
    renderScopedShell('/p/plain/', 'plain')

    await waitFor(() => expect(healthAnswered()).toBe(true))
    await waitFor(() => expect(screen.getAllByRole('link', { name: /Tasks/ }).length).toBeGreaterThan(0))
    expect(screen.queryByRole('link', { name: /GitHub/ })).toBeNull()
    expect(await toolsNote()).toContain('No GitHub remote detected')
  })

  it('keeps the tab and names the missing gh CLI, not a missing remote, when the host cannot reach GitHub', async () => {
    serve({
      '/api/v1/health': { ...HOME_BOOT, checks: [GH_MISSING] },
      '/api/v1/projects': { projects: [{ ...PROJECT, forge: 'github' }], bootProject: 'home', projectsDir: '/repos' },
      '/api/v1/todos': [],
    })
    renderScopedShell('/p/cezar/', 'cezar')

    // A recognized remote keeps its tab; the GitHub page explains the failure and retries.
    expect(await screen.findByRole('link', { name: /GitHub/ })).toBeTruthy()
    const note = await toolsNote()
    expect(note).toContain('gh auth login')
    expect(note).not.toContain('No GitHub remote detected')
  })
})

describe('app icon badge wiring', () => {
  let mockSetAppBadge: ReturnType<typeof vi.fn>
  let mockClearAppBadge: ReturnType<typeof vi.fn>

  beforeEach(() => {
    mockSetAppBadge = vi.fn().mockResolvedValue(undefined)
    mockClearAppBadge = vi.fn().mockResolvedValue(undefined)
    Object.assign(navigator, {
      setAppBadge: mockSetAppBadge,
      clearAppBadge: mockClearAppBadge,
    })
  })

  afterEach(() => {
    delete (navigator as unknown as { setAppBadge?: unknown }).setAppBadge
    delete (navigator as unknown as { clearAppBadge?: unknown }).clearAppBadge
  })

  it('updates the badge from tasks needing attention and unread manager messages', async () => {
    serve({
      '/api/v1/health': { ...HEALTH, capabilities: { ...HEALTH.capabilities, managers: true } },
      '/api/v1/todos': [],
      '/api/v1/runs': [
        run({ id: 'r1', status: 'waiting' }),
        run({ id: 'r2', status: 'done', finishedAt: '2026-11-17T09:10:00Z', seenAt: undefined }),
      ],
      '/api/v1/workspace/managers': {
        managers: [
          { id: 'm1', name: 'Scout', unread: 2, pendingActions: 0, pendingQuestions: 0, instructions: '', avatar: 0, costUsd: 0 },
        ],
      },
    })
    renderShell('/')

    await waitFor(() => {
      expect(mockSetAppBadge).toHaveBeenCalledWith(3)
    })
  })
})
