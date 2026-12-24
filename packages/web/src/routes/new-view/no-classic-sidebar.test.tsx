import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { workspaceQueryKeys } from '@/api/queries'
import { AppShellContainer } from '@/components/app-shell-container'
import { noteShownView } from './paths'

const mocks = vi.hoisted(() => ({
  compact: false,
}))

vi.mock('@/lib/use-compact-navigation', () => ({
  useCompactNavigation: () => mocks.compact,
}))

vi.mock('@/components/command-palette', () => ({ CommandPalette: () => null }))
vi.mock('@/components/task-palette/task-palette', () => ({ TaskPalette: () => null }))
vi.mock('@/lib/use-task-switch-shortcut', () => ({ TaskSwitchShortcut: () => null }))
vi.mock('./new-view-sidebar', () => ({
  NewViewSidebar: () => <div data-slot="new-view-sidebar-stub">New view sidebar</div>,
  NewViewSidebarFooter: () => <div data-slot="new-view-sidebar-footer-stub" />,
  useWorkspaces: () => ({ workspaces: [{ id: 'w1', name: 'Delivery', projects: 'all', followedTasks: [] }], loading: false }),
}))

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  localStorage.clear()
  noteShownView(false)
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  noteShownView(false)
  vi.unstubAllGlobals()
})

function Probe() {
  const { pathname } = useLocation()
  return <div data-slot="route-probe">{pathname}</div>
}

const ROUTES_REACHABLE_FROM_NEW_VIEW = [
  // New view home & workspace routes
  '/w',
  '/w/now',
  '/w/tasks',
  '/ws/w1',
  '/ws/w1/goals/g1',
  '/ws/w1/routines',
  '/ws/w1/settings',
  // Graph / workflow editor & project workflows
  '/p/cezar/workflows/graph',
  '/p/cezar/workflows',
  '/p/cezar/workflows/quick-task',
  // Global & project settings (agents, usage, connect-phone, general, etc.)
  '/settings',
  '/settings/global/agents',
  '/settings/global/connect-phone',
  '/settings/global/appearance',
  '/p/cezar/settings',
  '/p/cezar/settings/workflows',
  // Task detail & PR views
  '/w/tasks/cezar/r1',
  '/p/cezar/tasks/r1',
  '/p/cezar/github',
  '/p/cezar/github/prs/42',
  // Project pages & usage/dashboard
  '/p/cezar/skills',
  '/p/cezar/git',
  '/p/cezar/terminal',
  '/p/cezar/automations',
  '/p/cezar/tracker',
  '/dashboard',
  '/p/cezar/dashboard',
  '/questions',
] as const

describe('No Classic sidebar in the new view', () => {
  for (const layout of ['desktop', 'phone'] as const) {
    it(`renders every reachable route inside the new-view shell (${layout}) with no Classic sidebar`, () => {
      mocks.compact = layout === 'phone'
      localStorage.setItem('cez-view', 'new')

      for (const route of ROUTES_REACHABLE_FROM_NEW_VIEW) {
        cleanup()
        const client = createQueryClient()
        client.setQueryData(workspaceQueryKeys.uiState, { view: 'new' })
        client.setQueryData(['projects'], { bootProject: 'cezar', projects: [] })

        render(
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[route]}>
              <AppShellContainer>
                <Routes>
                  <Route path="*" element={<Probe />} />
                </Routes>
              </AppShellContainer>
            </MemoryRouter>
          </QueryClientProvider>,
        )

        expect(document.querySelector('[data-slot="new-view-shell"]'), `expected new-view-shell on ${route}`).not.toBeNull()
        // Classic AppShell sidebar & Classic mobile drawer must NEVER render while new view is on.
        expect(document.querySelector('[data-slot="sidebar-content"]'), `Classic sidebar leaked on ${route}`).toBeNull()
        expect(document.querySelector('[data-slot="app-shell"]'), `Classic AppShell leaked on ${route}`).toBeNull()

        const isSettings = route.includes('/settings')
        if (layout === 'desktop' && !isSettings) {
          expect(document.querySelector('[data-slot="new-view-sidebar-stub"]'), `expected new-view sidebar on ${route}`).not.toBeNull()
        }
        if (layout === 'phone' && !isSettings) {
          expect(document.querySelector('[data-slot="new-view-shell"][data-phone-nav]'), `expected compact new-view shell on ${route}`).not.toBeNull()
        }
      }
    })
  }
})
