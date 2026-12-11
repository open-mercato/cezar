import { cleanup, render } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The page frame is the shell's; only what it is handed matters here.
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, leading, children }: { title: ReactNode; leading?: ReactNode; children?: ReactNode }) =>
    createElement('div', null, createElement('header', null, leading, createElement('h1', null, title)), children),
}))
vi.mock('@/routes/manager/manager-avatar', () => ({
  ManagerAvatar: ({ avatar }: { avatar: number }) => createElement('span', { 'data-slot': 'avatar', 'data-avatar': avatar }),
}))
vi.mock('./phone-servers', () => ({ PhoneServerSwitcher: () => null }))
vi.mock('./workspace-brief-activity', () => ({ WorkspaceBriefActivity: () => null }))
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

import { PhoneHome } from './phone-home'
import { PhoneWorkspaces } from './phone-workspaces'

afterEach(cleanup)

const inRouter = (node: ReactNode) => render(createElement(MemoryRouter, null, node))

describe('manager avatars on the phone (item-bc3e83)', () => {
  it('starts every Workspaces row with that manager’s avatar', () => {
    const { container } = inRouter(createElement(PhoneWorkspaces))
    const rows = [...container.querySelectorAll('[data-slot="phone-workspace-row"]')]
    expect(rows.map((row) => row.firstElementChild?.getAttribute('data-avatar'))).toEqual(['3', '7'])
  })

  it('puts the manager’s avatar left of the title in the workspace top bar', () => {
    const workspace = { id: 'm1', name: 'Cezar Manager', avatar: 3 } as Parameters<typeof PhoneHome>[0]['workspace']
    const { container } = inRouter(createElement(PhoneHome, { workspace }))
    const header = container.querySelector('header')!
    expect(header.firstElementChild?.getAttribute('data-avatar')).toBe('3')
    expect(header.querySelector('h1')?.textContent).toBe('Cezar Manager')
  })
})
