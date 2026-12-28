import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { createElement, Suspense, type ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ phone: false, loading: false }))

const workspace = { id: 'ws-alpha', name: 'Sample Workspace', avatar: 1, unread: 0, projects: [] }

vi.mock('./new-view-sidebar', () => ({ useWorkspaces: () => ({ workspaces: [workspace], loading: mocks.loading }) }))
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ children }: { children?: ReactNode }) => createElement('div', null, children),
  useNewViewPhone: () => mocks.phone,
  useWorkspaceCrumb: () => ({ title: 'crumb', subtitle: null, leading: null }),
}))
vi.mock('./workspace-chat', () => ({
  WorkspaceChatRoute: ({ workspace: page, actions }: { workspace: { name: string }; actions?: ReactNode }) =>
    createElement('section', { 'data-slot': 'chat-route' }, page.name, actions),
}))
vi.mock('./phone-workspace-goals', () => ({
  PhoneWorkspaceGoals: ({ workspace: page }: { workspace: { name: string } }) => createElement('section', { 'data-slot': 'goals-route' }, page.name),
}))
vi.mock('./workspace-merge-menu', () => ({ WorkspaceMoreMenu: () => createElement('span', { 'data-slot': 'more-menu' }) }))
vi.mock('./cold-routes', () => ({ goalRoute: { Route: () => null }, nowRoute: { Route: () => null } }))
vi.mock('@/api/goals', () => ({ useGoalDetail: () => undefined, useGoalMessages: () => undefined }))
vi.mock('@/api/new-view-setup', () => ({ useSetupPlan: () => ({ data: undefined, isPending: false, fetchStatus: 'idle' }) }))
vi.mock('@/routes/manager/manager-avatar', () => ({ ManagerAvatar: () => null }))

import { NewViewRoutes } from './new-view-routes'

afterEach(() => {
  cleanup()
  mocks.phone = false
})

function Where() {
  const { pathname, search, hash } = useLocation()
  return createElement('output', { 'data-testid': 'where' }, `${pathname}${search}${hash}`)
}

function renderAt(url: string) {
  return render(
    createElement(MemoryRouter, { initialEntries: [url] },
      createElement(Suspense, { fallback: null },
        createElement(Routes, null,
          createElement(Route, { path: '/ws/*', element: createElement('div', null, createElement(NewViewRoutes, { base: 'ws' }), createElement(Where)) }),
          createElement(Route, { path: '/w/*', element: createElement(Where) }),
        ),
      ),
    ),
  )
}

describe('a goal\'s old Checklist URL', () => {
  it('opens the goal page, where its branches are', async () => {
    mocks.phone = true
    renderAt('/ws/ws-alpha/goals/g1/todo')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/ws/ws-alpha/goals/g1'))
  })
})

describe('a workspace opens its goals list on a phone, its chat on desktop', () => {
  it.each([
    [false, '/ws/ws-alpha/chat?goals=all#needs-you', 'chat-route'],
    [true, '/ws/ws-alpha/goals?goals=all#needs-you', 'goals-route'],
  ])('redirects the old overview URL, search and hash kept (phone: %s)', async (phone, target, slot) => {
    mocks.phone = phone
    renderAt('/ws/ws-alpha?goals=all#needs-you')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe(target))
    expect((await screen.findByText('Sample Workspace')).closest(`[data-slot="${slot}"]`)).not.toBeNull()
  })

  it('heads the desktop chat with the workspace menu and settings', async () => {
    const { container } = renderAt('/ws/ws-alpha/chat')
    await screen.findByText('Sample Workspace')
    const route = container.querySelector('[data-slot="chat-route"]')!
    expect(route.querySelector('[data-slot="more-menu"]')).not.toBeNull()
    expect(screen.getByRole('link', { name: 'Settings for Sample Workspace' }).getAttribute('href')).toBe('/ws/ws-alpha/settings')
  })

  // The phone chat's way up is the Workspaces tab to the goals list (new-view-tab-bar.test.tsx).
  it('leaves the workspace menu and settings out of the phone chat header', async () => {
    mocks.phone = true
    const { container } = renderAt('/ws/ws-alpha/chat')
    await screen.findByText('Sample Workspace')
    const route = container.querySelector('[data-slot="chat-route"]')!
    expect(route.querySelector('[data-slot="more-menu"]')).toBeNull()
    expect(screen.queryByRole('link', { name: 'Settings for Sample Workspace' })).toBeNull()
  })

  it('opens the goals list on a phone, the chat on desktop (the sidebar lists goals there)', async () => {
    mocks.phone = true
    renderAt('/ws/ws-alpha/goals')
    expect((await screen.findByText('Sample Workspace')).closest('[data-slot="goals-route"]')).not.toBeNull()
    cleanup()
    mocks.phone = false
    renderAt('/ws/ws-alpha/goals?x=1#needs-you')
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/ws/ws-alpha/chat?x=1#needs-you'))
  })

  it('shows a calm empty state with a way to open or create a manager when the workspace has none', async () => {
    renderAt('/ws/ws-missing')
    expect(await screen.findByText('No manager here')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Open a workspace' }).getAttribute('href')).toBe('/w')
    expect(screen.getByRole('link', { name: 'New workspace' }).getAttribute('href')).toBe('/w/welcome')
  })
})
