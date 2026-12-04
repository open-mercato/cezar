import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { workspaceQueryKeys } from '@/api/queries'

import type { GoalAction } from '../goal-attention'
import { GoalAttentionBar } from './goal-attention-bar'

const actions: GoalAction[] = []
vi.mock('@/api/goals', () => ({ useGoals: () => ({ data: { goals: [] } }) }))
vi.mock('../goal-attention', () => ({ useWorkspaceGoalActions: () => new Map([['g1', actions]]) }))

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  actions.length = 0
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: 'alpha', name: 'Alpha', repoUrl: 'https://github.com/o/alpha' }], bootProject: null, projectsDir: '' })
  return render(<QueryClientProvider client={client}><MemoryRouter><GoalAttentionBar workspaceId="ws" goalId="g1" /></MemoryRouter></QueryClientProvider>)
}

describe('GoalAttentionBar', () => {
  it('paints a [[pr:…]] marker in the title as a PR chip, never as raw text', () => {
    actions.push(
      { kind: 'question', title: 'How should the drafts go on [[pr:alpha/466]]?', href: '/q/1' },
      { kind: 'approval', title: 'Merge [[pr:alpha/467]] now?', href: '/q/2' },
    )
    const { container } = mount()
    const title = container.querySelector('[data-slot="goal-attention"] p')!
    expect(title.className).toContain('truncate')
    expect(title.querySelector('[data-slot="pr-chip"]')?.getAttribute('href')).toBe('https://github.com/o/alpha/pull/466')
    expect(container.textContent).not.toMatch(/\[\[pr:/)
    expect(screen.getByRole('link', { name: 'Open question How should the drafts go on #466?' })).toBeTruthy()
  })
})
