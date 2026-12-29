import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'

import { GoalHandoffs, HandedFromLine, handoffWorking } from './goal-handoff'
import type { GoalSummary } from './goal-data'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const goal = {
  id: 'login', managerId: 'triage', title: 'Fix the login email bug', kind: 'once', status: 'active', taskRefs: [], routineRefs: [], createdAt: 't', updatedAt: 't',
  taskCount: 0, activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0, effectiveMergeProposals: 'card',
} as GoalSummary
const handoff = { workspaceId: 'delivery', workspaceName: 'Delivery', goalId: 'retry-451', goalTitle: 'Retry 451 answers', projectId: 'storefront', runId: 'r9', at: 't' }

/** The handed-off goal's detail, its one task in `taskState`. */
function stubDetail(taskState: string) {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    goal: { ...goal, id: 'retry-451', managerId: 'delivery' },
    tasks: [{ projectId: 'storefront', runId: 'r9', title: 'Retry', linkedAt: 't', status: 'running', taskState, workflow: 'quick-task', lastActivityAt: 't', createdAt: 't' }],
    routines: [],
  })))
}

const renderIn = (node: React.ReactNode) =>
  render(<QueryClientProvider client={createQueryClient()}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>)

describe('a goal’s handoffs (#uc=handoff)', () => {
  it('counts as handed off until its task settles', () => {
    expect(handoffWorking(undefined)).toBe(true)
    expect(handoffWorking('in_progress')).toBe(true)
    expect(handoffWorking('waiting_on_you')).toBe(true)
    for (const state of ['done', 'failed', 'cancelled', 'closed_after_inactivity'] as const) expect(handoffWorking(state)).toBe(false)
  })

  it('shows the handoff, linked to the goal it started, while its task works', async () => {
    stubDetail('in_progress')
    renderIn(<GoalHandoffs goal={{ ...goal, handoffs: [handoff] }} />)
    expect(screen.getByText('Delivery')).toBeTruthy()
    expect(screen.getByRole('link', { name: '“Retry 451 answers”' }).getAttribute('href')).toContain('/goals/retry-451')
    expect(await screen.findByText('in progress')).toBeTruthy()
  })

  it('drops the line once the task finishes', async () => {
    stubDetail('done')
    const { container } = renderIn(<GoalHandoffs goal={{ ...goal, handoffs: [handoff] }} />)
    await vi.waitFor(() => expect(container.querySelector('[data-slot="goal-handoff"]')).toBeNull())
  })

  it('a handed-over goal says where it came from, linked back', () => {
    renderIn(<HandedFromLine goal={{ ...goal, handedFrom: { workspaceId: 'triage', workspaceName: 'Triage', goalId: 'login', goalTitle: 'Fix the login email bug' } }} />)
    expect(screen.getByRole('link', { name: '“Fix the login email bug”' }).getAttribute('href')).toContain('/goals/login')
  })
})
