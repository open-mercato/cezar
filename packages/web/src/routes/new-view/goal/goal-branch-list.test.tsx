import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import type { GoalTask } from './goal-data'
import { GoalBranchList } from './goal-branch-list'

const at = (minute: number) => `2026-12-04T09:${String(minute).padStart(2, '0')}:00.000Z`
const task = (runId: string, extra: Partial<GoalTask>): GoalTask => ({
  projectId: 'alpha', runId, linkedAt: at(0), title: `Task ${runId}`, status: 'running', taskState: 'in_progress', workflow: 'quick-task', lastActivityAt: at(0), createdAt: at(0), ...extra,
}) as GoalTask

afterEach(cleanup)

describe('GoalBranchList (item-879fef)', () => {
  const renderList = (tasks: GoalTask[], open?: string) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <MemoryRouter>
        <GoalBranchList tasks={tasks} workspaceId="ws" goalId="g1" prStatuses={new Map()} open={open} />
      </MemoryRouter>
    </QueryClientProvider>,
  )

  it('lists one row per task branch, newest first, and leaves branchless tasks out', () => {
    renderList([
      task('old', { branch: 'cez/old', lastActivityAt: at(1) }),
      task('review', {}),
      task('untitled', { branch: 'cez/untitled', title: '', lastActivityAt: at(3) }),
      task('new', { branch: 'cez/new', lastActivityAt: at(5), prNumber: 12, prUrl: 'https://github.com/o/r/pull/12' }),
    ], 'alpha/new')
    const rows = [...document.querySelectorAll<HTMLElement>('[data-slot="goal-branch-row"]')]
    // One name per branch: the task's title, the git branch only when there is no title; no dot, no icon.
    expect(rows.map((row) => row.querySelector('[data-slot="goal-branch-name"]')!.textContent)).toEqual(['Task new', 'cez/untitled', 'Task old'])
    expect(rows.map((row) => row.textContent)).not.toContainEqual(expect.stringContaining('cez/new'))
    expect(document.querySelector('[data-slot="goal-branches"] [data-slot="task-state-dot"], [data-slot="goal-branches"] svg.lucide-git-branch')).toBeNull()
    expect(rows[0]!.querySelector('a')!.getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/alpha/new/changes')
    expect(rows[0]!.hasAttribute('data-selected')).toBe(true)
    expect(rows[2]!.hasAttribute('data-selected')).toBe(false)
    // A PR chip sits over the row's corner: the link leaves it room.
    expect(rows[0]!.querySelector('a')!.className).toContain('pr-20')
    expect(rows[0]!.textContent).toContain('#12')
  })

  it('says so when the goal has no branch yet', () => {
    renderList([task('review', {})])
    expect(document.querySelector('[data-slot="goal-branches-empty"]')).toBeTruthy()
    expect(document.querySelector('[data-slot="goal-branch-row"]')).toBeNull()
  })
})
