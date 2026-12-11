import { cleanup, render, screen } from '@testing-library/react'
import { createElement, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

const now = new Date().toISOString()
const goal = (id: string, title: string, status = 'active') => ({ id, title, status, kind: 'one-off', updatedAt: now, activeTaskCount: 0, waitingTaskCount: 0 })

vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, back, children }: { title: ReactNode; back?: { to: string }; children?: ReactNode }) =>
    createElement('div', { 'data-back': back?.to }, createElement('h1', null, title), children),
}))
vi.mock('./phone-questions', async (load) => ({
  ...(await load<typeof import('./phone-questions')>()),
  usePhoneQuestions: () => ({ goals: [goal('g1', 'Ship login'), goal('g2', 'Old one', 'done')], cards: [], loading: false }),
}))
vi.mock('@/routes/manager/manager-avatar', () => ({ ManagerAvatar: () => null }))

import { PhoneWorkspaceGoals } from './phone-workspace-goals'

afterEach(cleanup)

describe('PhoneWorkspaceGoals', () => {
  it('lists the open goals, with the chat, done goals and routines one tap away', () => {
    const workspace = { id: 'ws-1', name: 'Sample Workspace', avatar: 1 } as Parameters<typeof PhoneWorkspaceGoals>[0]['workspace']
    const { container } = render(createElement(MemoryRouter, null, createElement(PhoneWorkspaceGoals, { workspace })))
    expect(container.firstElementChild?.getAttribute('data-back')).toBe('/w/workspaces')
    const goals = [...container.querySelectorAll('[data-slot="phone-workspace-goal"]')]
    expect(goals.map((row) => row.getAttribute('href'))).toEqual(['/ws/ws-1/goals/g1'])
    expect(screen.getByRole('link', { name: /Workspace chat/ }).getAttribute('href')).toBe('/ws/ws-1/chat')
    expect(screen.getByRole('link', { name: /Done goals/ }).getAttribute('href')).toBe('/ws/ws-1/done')
    expect(screen.getByRole('link', { name: /Routines/ }).getAttribute('href')).toBe('/ws/ws-1/routines')
  })
})
