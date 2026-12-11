import { cleanup, render } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

const shell = vi.hoisted(() => ({ phone: false }))

// The page frame is the shell's; only what it is handed matters here. The chat's body is not drawn.
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, leading, actions, slot, children }: { title: ReactNode; leading?: ReactNode; actions?: ReactNode; slot?: string; children?: ReactNode }) =>
    createElement('div', { 'data-page': slot },
      createElement('header', null, leading, createElement('h1', null, title), actions ? createElement('nav', null, actions) : null),
      slot === 'new-view-workspace-chat-page' ? null : children),
  useNewViewPhone: () => shell.phone,
}))
vi.mock('@/api/goals', async (importOriginal) => ({ ...(await importOriginal<object>()), useGoals: () => ({ isLoading: false, data: undefined }) }))
vi.mock('@/routes/manager/manager-avatar', () => ({
  ManagerAvatar: ({ avatar }: { avatar: number }) => createElement('span', { 'data-slot': 'avatar', 'data-avatar': avatar }),
}))
vi.mock('./phone-servers', () => ({ PhoneServerSwitcher: () => null }))
vi.mock('./phone-questions', () => ({
  usePhoneQuestions: () => ({ goals: [], cards: [], loading: false }),
  phoneGoals: () => [],
}))
vi.mock('./todos-model', () => ({ openTodoGroups: () => [] }))
vi.mock('./workspace-index', () => ({
  useWorkspaceIndex: () => ({
    loading: false,
    workspaces: [{ id: 'm1', name: 'Cezar Manager', avatar: 3 }, { id: 'm2', name: 'Paper Studio', avatar: 7 }],
    goals: new Map(),
  }),
}))

import { PhoneWorkspaces } from './phone-workspaces'
import { WorkspaceChatRoute } from './workspace-chat'

afterEach(() => {
  cleanup()
  shell.phone = false
})

const inRouter = (node: ReactNode) => render(createElement(MemoryRouter, null, node))

describe('manager avatars on the phone (item-bc3e83)', () => {
  it('starts every Workspaces row with that manager’s avatar', () => {
    const { container } = inRouter(createElement(PhoneWorkspaces))
    const rows = [...container.querySelectorAll('[data-slot="phone-workspace-row"]')]
    expect(rows.map((row) => row.firstElementChild?.getAttribute('data-avatar'))).toEqual(['3', '7'])
  })

  it('opens a workspace on its goals list, not its chat', () => {
    const { container } = inRouter(createElement(PhoneWorkspaces))
    const row = container.querySelector('[data-slot="phone-workspace-row"]')!
    expect(row.getAttribute('href')).toMatch(/^\/ws\/[^/]+\/goals$/)
  })


  it.each([false, true])('heads the workspace chat with the manager’s avatar left of its name, actions as handed (phone: %s)', (phone) => {
    shell.phone = phone
    const workspace = { id: 'ws-sample', name: 'Sample Workspace', avatar: 5 } as Parameters<typeof WorkspaceChatRoute>[0]['workspace']
    const actions = phone ? undefined : createElement('button', { type: 'button' }, 'Sample action')
    const { container } = inRouter(createElement(WorkspaceChatRoute, { workspace, back: { to: '/w', label: 'Workspaces' }, actions }))
    const header = container.querySelector('[data-page="new-view-workspace-chat-page"] header')!
    expect(header.firstElementChild?.getAttribute('data-avatar')).toBe('5')
    expect(header.querySelector('h1')?.textContent).toBe('Sample Workspace')
    expect(header.querySelector('nav')?.textContent ?? null).toBe(phone ? null : 'Sample action')
  })

})
