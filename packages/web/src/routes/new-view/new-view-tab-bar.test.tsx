import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { Link, MemoryRouter, useLocation, useNavigate } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'


const mocks = vi.hoisted(() => ({
  phone: true,
  switchView: vi.fn(),
  index: {
    workspaces: [{ id: 'm1', name: 'cezar' }],
    goals: new Map([['m1', [{ id: 'g1', title: 'New view on phones', status: 'active' }]]]),
    routines: new Map(),
    loading: false,
    confirmedEmpty: false,
  },
}))

vi.mock('@/lib/provider-status', () => ({
  parseProviderStatusResponse: () => ({ providers: [] }),
  RUNNER_ORDER: [],
}))
vi.mock('./goal-icon', () => ({ GoalIcon: () => null }))
vi.mock('@/components/command-palette', () => ({
  openCommandPalette: () => {},
  CommandPalette: () => null,
}))
vi.mock('@/lib/use-compact-navigation', () => ({
  useCompactNavigation: () => mocks.phone,
  DESKTOP_NAV_MIN_WIDTH: 1024,
}))
vi.mock('@/lib/phone-app', () => ({
  isCezarShell: () => false,
}))
vi.mock('@/api/queries', () => ({
  useWorkspaceConfig: () => ({ data: { branding: { name: 'cezar', logoUrl: null } } }),
  useRunsIndex: () => ({ data: { runs: [{ state: 'in_progress' }, { state: 'in_progress' }, { state: 'in_progress' }, { state: 'queued' }] } }),
  useHealth: () => ({ data: { capabilities: { phonePairing: false } } }),
}))
vi.mock('@/lib/task-state', () => ({ taskState: (run: { state: string }) => run.state }))
vi.mock('@/api/host-usage', () => ({ useHostTransport: () => 'remote' }))
vi.mock('@/components/theme-toggle', () => ({ ThemeToggle: () => null }))
vi.mock('@/api/phones', () => ({ usePhones: () => ({ data: undefined }) }))
vi.mock('./for-you', () => ({ useForYou: () => ({ decide: [], tryIt: [], count: 8, loading: false, error: null }) }))
vi.mock('./add-repo', () => ({ AddRepoMenu: ({ trigger }: { trigger: ReactNode }) => trigger }))
vi.mock('./view-preference', () => ({ useSwitchView: () => mocks.switchView }))
vi.mock('./phone-say', () => ({
  PhoneSay: ({ open }: { open?: boolean }) => (open ? createElement('div', { 'data-slot': 'phone-say-sheet' }) : null),
}))
vi.mock('@/api/new-view-runs', () => ({
  ScopedRunReferences: { Provider: ({ children }: { children: ReactNode }) => children },
}))
vi.mock('./cold-routes', () => ({
}))
vi.mock('./new-view-sidebar', () => ({
  NewViewSidebar: () => null,
  NewViewSidebarFooter: () => null,
  useWorkspaces: () => ({ workspaces: [{ id: 'm1', name: 'cezar' }], loading: false }),
}))
const goal = { id: 'g1', title: 'New view on phones', status: 'active' }
vi.mock('./workspace-index', () => ({
  useWorkspaceIndex: () => mocks.index,
  // Task p1/r1 belongs to goal g1 in workspace m1.
  placeTasks: (runs: { projectId: string; id: string }[]) => new Map(runs.filter((run) => run.projectId === 'p1' && run.id === 'r1')
    .map((run) => [`${run.projectId}/${run.id}`, { workspace: { id: 'm1' }, goal: { id: 'g1' } }])),
}))
vi.mock('./todos-model', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  openTodoGroups: () => [{ workspace: { id: 'm1' }, open: 8, done: 1, goals: [{ goal, open: 4, done: 1, rows: [{ needsYou: true }] }] }],
  goalTodoItems: () => [{ done: false }, { done: false }, { done: false }, { done: false }, { done: true }],
}))

import { NewViewPage, NewViewShell } from './new-view-shell'
import { PhoneMore } from './phone-more'

afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  mocks.phone = true
})

/** Shows where the router is, and lets a test follow an in-page link. */
function Page() {
  const { pathname, search } = useLocation()
  const navigate = useNavigate()
  return createElement('div', null,
    createElement('button', { type: 'button', id: 'go-back', onClick: () => void navigate(-1) }, 'back'),
    createElement('output', { 'data-testid': 'at' }, `${pathname}${search}`),
    createElement(Link, { to: '/ws/m1/goals/g1?item=i1', id: 'to-goal' }, 'goal'),
    createElement(Link, { to: '/w/tasks/p1/r1', id: 'to-task' }, 'task'),
  )
}

/** The More page on `/w/more`, any other page's header elsewhere. */
function MoreOrPage() {
  const { pathname } = useLocation()
  return pathname === '/w/more'
    ? createElement('div', null, createElement(PhoneMore), createElement('output', { 'data-testid': 'at' }, pathname))
    : createElement(NewViewPage, { title: 'Page' }, createElement(Page))
}

function renderShell(path: string, children: ReactNode = createElement(Page)) {
  return render(
    createElement(MemoryRouter, { initialEntries: [path] }, createElement(NewViewShell, null, children)),
  )
}

const bar = () => screen.queryByRole('navigation', { name: 'App' })
const tab = (id: string) => document.querySelector<HTMLAnchorElement>(`[data-slot="new-view-tab-${id}"]`)!
const at = () => screen.getByTestId('at').textContent
const tap = (element: Element) => act(() => { fireEvent.click(element) })

describe('NewViewTabBar', () => {
  it('reads For you · Tasks · Workspaces · + with the open and running counts', () => {
    renderShell('/w/for-you')
    const nav = bar()!
    expect([...nav.querySelectorAll('a')].map((link) => link.textContent)).toEqual(['For you8', 'Tasks3', 'Workspaces'])
    expect(within(nav).getByRole('button', { name: 'Do something' })).not.toBeNull()
    expect(tab('todos').getAttribute('href')).toBe('/w/for-you')
    expect(tab('tasks').getAttribute('href')).toBe('/w/tasks')
    expect(tab('workspaces').getAttribute('href')).toBe('/w/workspaces')
    expect(tab('todos').getAttribute('aria-current')).toBe('page')
    expect(tab('todos').getAttribute('aria-label')).toBe('For you, 8 things need you')
  })

  it('paints the current tab’s pill prototype B’s neutral grey, never the primary tint', () => {
    renderShell('/w/for-you')
    const pill = tab('todos').querySelector('svg')!.getAttribute('class')!
    // Prototype B's #2a2d3d / #c9d2ff live in the --tab-pill tokens (design guardian: no raw hex).
    expect(pill).toContain('bg-tab-pill')
    expect(pill).toContain('text-tab-pill-foreground')
    expect(pill).not.toMatch(/\bbg-primary|\btext-primary/)
    expect(tab('tasks').querySelector('svg')!.getAttribute('class')).not.toContain('bg-tab-pill')
  })

  it.each([
    ['/w/for-you', 'todos'],
    ['/w/now', 'todos'],
    ['/w/tasks', 'tasks'],
    ['/w/workspaces', 'workspaces'],
    ['/ws/m1/chat', 'workspaces'],
    ['/ws/m1/goals/g1', 'workspaces'],
  ])('marks %s as the %s tab', (path, id) => {
    renderShell(path)
    expect(tab(id).getAttribute('aria-current')).toBe('page')
  })

  it('names the place a tap opens, one level up, never the current page; Tasks becomes Branches in a goal (item-4beeca)', () => {
    renderShell('/w/workspaces')
    expect(tab('workspaces').textContent).toBe('Workspaces')
    cleanup()
    sessionStorage.clear()
    renderShell('/ws/m1/goals')
    expect(tab('workspaces').textContent).toBe('Workspaces')
    expect(tab('workspaces').getAttribute('href')).toBe('/w/workspaces')
    cleanup()
    sessionStorage.clear()
    renderShell('/ws/m1/chat')
    expect(tab('workspaces').textContent).toBe('cezar')
    expect(tab('workspaces').getAttribute('href')).toBe('/ws/m1/goals')
    expect(tab('tasks').textContent).toBe('Tasks3')
    cleanup()
    sessionStorage.clear()
    renderShell('/ws/m1/goals/g1')
    expect(tab('workspaces').textContent).toBe('cezar')
    expect(tab('workspaces').getAttribute('href')).toBe('/ws/m1/goals')
    // A goal's tab counts its branches (item-879fef); the fixture's tasks have none.
    expect(tab('tasks').textContent).toBe('Branches')
    expect(tab('tasks').getAttribute('href')).toBe('/ws/m1/goals/g1')
    cleanup()
    sessionStorage.clear()
    renderShell('/w/tasks/p1/r1')
    expect(tab('workspaces').textContent).toBe('New view on phones')
    expect(tab('workspaces').getAttribute('href')).toBe('/ws/m1/goals/g1')
  })

  it('in a goal the Branches tab opens its branches sheet; no two tabs share a name (item-0f5839)', () => {
    renderShell('/ws/m1/goals/g1')
    const names = ['todos', 'tasks', 'workspaces'].map((id) => tab(id).querySelector('.truncate')!.textContent)
    expect(names).toEqual(['For you', 'Branches', 'cezar'])
    expect(new Set(names).size).toBe(3)
    tap(tab('tasks'))
    expect(at()).toBe('/ws/m1/goals/g1')
    expect(tab('tasks').getAttribute('aria-current')).toBe('page')
    expect(tab('workspaces').getAttribute('aria-current')).toBeNull()
  })

  it('opening the Checklist pushes, so Back or closing the sheet returns to the goal, not past it', () => {
    render(createElement(MemoryRouter, { initialEntries: ['/ws/m1/chat', '/ws/m1/goals/g1'], initialIndex: 1 }, createElement(NewViewShell, null, createElement(Page))))
    tap(tab('tasks'))
    expect(tab('tasks').getAttribute('aria-current')).toBe('page')
    tap(document.getElementById('go-back')!)
    expect(at()).toBe('/ws/m1/goals/g1')
    expect(tab('tasks').getAttribute('aria-current')).toBeNull()
  })

  it('gives every tab the same fixed slot, whatever its label (item-0f5839)', () => {
    for (const path of ['/w/for-you', '/ws/m1/chat', '/ws/m1/goals/g1']) {
      renderShell(path)
      for (const id of ['todos', 'tasks', 'workspaces']) {
        expect(tab(id).className, `${path} ${id}`).toContain('flex-[1_1_0]')
        expect(tab(id).className, `${path} ${id}`).not.toMatch(/flex-\[1\.7\]/)
      }
      cleanup()
      sessionStorage.clear()
    }
  })

  it('goes up one level when the Workspaces tab is tapped again', () => {
    renderShell('/ws/m1/goals/g1')
    tap(tab('workspaces'))
    expect(at()).toBe('/ws/m1/goals')
    tap(tab('workspaces'))
    expect(at()).toBe('/w/workspaces')
    expect(tab('workspaces').textContent).toBe('Workspaces')
  })

  it('keeps each tab’s own stack, and the goal in the bar while visiting For you', () => {
    renderShell('/w/tasks')
    tap(document.getElementById('to-task')!)
    expect(at()).toBe('/w/tasks/p1/r1')
    tap(tab('todos'))
    expect(at()).toBe('/w/for-you')
    tap(document.getElementById('to-goal')!)
    expect(at()).toBe('/ws/m1/goals/g1?item=i1')
    tap(tab('todos'))
    expect(at()).toBe('/w/for-you')
    expect(tab('workspaces').textContent).toBe('New view on phones')
    tap(tab('workspaces'))
    expect(at()).toBe('/ws/m1/goals/g1?item=i1')
    tap(tab('workspaces'))
    tap(tab('workspaces'))
    tap(tab('tasks'))
    // Out of the goal: Tasks is Tasks again, still on the task left open there.
    expect(at()).toBe('/w/tasks/p1/r1')
  })

  it('puts + on every phone screen and opens the global Do something sheet, first run included', () => {
    for (const path of ['/w/for-you', '/w/tasks', '/w/workspaces', '/ws/m1/chat', '/ws/m1/goals/g1', '/w/welcome', '/w/more']) {
      renderShell(path)
      expect(document.querySelector('[data-slot="phone-say-sheet"]'), path).toBeNull()
      tap(within(bar()!).getByRole('button', { name: 'Do something' }))
      expect(document.querySelector('[data-slot="phone-say-sheet"]'), path).not.toBeNull()
      cleanup()
    }
  })

  it('keeps the phone header to the title and ⋯: no Back on a goal, a workspace, a task or a tab root (item-a85792)', () => {
    for (const path of ['/ws/m1/goals/g1', '/ws/m1/chat', '/w/tasks/p1/r1', '/w/for-you']) {
      renderShell(path, createElement(NewViewPage, { title: 'Page', back: { to: '/w/workspaces', label: 'Back to Workspaces' } }))
      const header = document.querySelector('[data-slot="new-view-header"]')!
      expect(header.querySelector('[data-slot="new-view-back"]'), path).toBeNull()
      expect(within(header as HTMLElement).getByRole('link', { name: 'More' }), path).toBeTruthy()
      cleanup()
      sessionStorage.clear()
    }
  })

  it.each([
    ['For you', '/w/for-you', false],
    ['Tasks', '/w/tasks', false],
    ['a goal', '/ws/m1/goals/g1', true],
    ['a task', '/w/tasks/p1/r1', false],
    ['a goal’s task', '/ws/m1/goals/g1/tasks/p1/r1', true],
  ])('opens the full More page from ⋯ on %s, and Back returns there (item-5cbbfd)', (_name, path, inWorkspace) => {
    renderShell(path, createElement(MoreOrPage))
    const more = within(document.querySelector('[data-slot="new-view-header"]')!).getByRole('link', { name: 'More' })
    tap(more)
    expect(at()).toBe('/w/more')
    expect(document.querySelector('[data-slot="new-view-more-tab"]')).not.toBeNull()
    // The ⋯ does not link More to itself.
    expect(within(document.querySelector('[data-slot="new-view-header"]')!).queryByRole('link', { name: 'More' })).toBeNull()
    const rows = [...document.querySelectorAll('[data-slot="new-view-body"] a, [data-slot="new-view-body"] button')].map((row) => row.textContent)
    const full = ['Switch to Classic viewYou can come back any time', 'Agents and accounts', 'Search everything', 'Settings for cezar', 'Add a repo to cezar', 'Global settings', 'New workspace']
    expect(rows).toEqual(inWorkspace ? ['Workspace chat', 'Done goals', 'Routines', ...full] : full)
    expect(document.querySelector('[data-slot="more-screen-actions"]')?.textContent?.startsWith('This workspace · cezar') ?? false).toBe(inWorkspace)
    tap(document.querySelector('[data-slot="new-view-back"]')!)
    expect(at()).toBe(path)
  })

  it('keeps Switch to Classic view first on the page ⋯ opens', () => {
    renderShell('/w/for-you', createElement(MoreOrPage))
    tap(within(document.querySelector('[data-slot="new-view-header"]')!).getByRole('link', { name: 'More' }))
    tap(document.querySelector('[data-slot="more-switch-classic"]')!)
    expect(mocks.switchView).toHaveBeenCalledWith('classic')
  })

  it('links every More row where it did', () => {
    renderShell('/ws/m1/chat', createElement(MoreOrPage))
    tap(within(document.querySelector('[data-slot="new-view-header"]')!).getByRole('link', { name: 'More' }))
    const href = (text: string) => [...document.querySelectorAll('a')].find((anchor) => anchor.textContent === text)?.getAttribute('href')
    expect(href('Workspace chat')).toBe('/ws/m1/chat')
    expect(href('Done goals')).toBe('/ws/m1/done')
    expect(href('Routines')).toBe('/ws/m1/routines')
    // All tasks opens from a goal's task list and the Tasks tab, never from More.
    expect(href('All tasks')).toBeUndefined()
    expect(href('Agents and accounts')).toBe('/settings/global/agents')
    expect(href('Settings for cezar')).toBe('/ws/m1/settings')
    expect(href('Global settings')).toBe('/settings/global')
    expect(href('New workspace')).toBe('/w/welcome')
  })

  it('sets --phone-bar on the phone shell and keeps main from scrolling sideways', () => {
    renderShell('/ws/m1/chat')
    const shell = document.querySelector<HTMLElement>('[data-slot="new-view-shell"]')!
    expect(shell.style.getPropertyValue('--phone-bar')).toBe('3.5rem')
    expect(document.querySelector('[data-slot="main"]')!.className).toContain('overflow-x-hidden')
  })

  it('does not grow a tab bar or --phone-bar on desktop', () => {
    mocks.phone = false
    renderShell('/ws/m1/chat')
    expect(bar()).toBeNull()
    expect(document.querySelector<HTMLElement>('[data-slot="new-view-shell"]')!.style.getPropertyValue('--phone-bar')).toBe('')
  })

  it('stays off settings, which draw their own chrome', () => {
    renderShell('/settings/global')
    expect(bar()).toBeNull()
    expect(document.querySelector<HTMLElement>('[data-slot="new-view-shell"]')!.style.getPropertyValue('--phone-bar')).toBe('')
  })
})
