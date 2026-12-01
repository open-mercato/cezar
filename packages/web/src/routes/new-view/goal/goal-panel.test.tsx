import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TASK_STATE_META, type GoalTask } from './goal-data'
import { AllTasksView, GoalPanel, taskHref } from './goal-panel'

afterEach(cleanup)

let seq = 0
const task = (overrides: Partial<GoalTask> = {}): GoalTask => {
  seq++
  return {
    projectId: 'alpha', runId: `run${seq}`, linkedAt: 't', title: `Task ${seq}`, status: 'done', taskState: 'done', workflow: 'quick-task',
    lastActivityAt: `2026-11-${String(10 + seq).padStart(2, '0')}T10:00:00.000Z`, createdAt: '2026-11-01T10:00:00.000Z', ...overrides,
  }
}

function renderPanel(tasks: GoalTask[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalPanel tasks={tasks} allOpen={false} onToggleAll={vi.fn()} onHide={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const titles = (slot: string) => [...document.querySelectorAll(`[data-slot="${slot}"] [data-slot="goal-panel-task"] a`)].map((a) => a.textContent)

describe('GoalPanel', () => {
  it('pins code changes first, live ones before finished ones', () => {
    const tasks = [task({ title: 'Old PR', prNumber: 3 }), task({ title: 'Live PR', prNumber: 4, taskState: 'in_progress' }), task({ title: 'Chore' })]
    renderPanel(tasks)
    expect(titles('goal-panel-code')).toEqual(['Live PR', 'Old PR'])
    expect(titles('goal-panel-other')).toEqual(['Chore'])
    expect(screen.getByText('Other tasks')).toBeTruthy()
  })

  it('with many other tasks keeps the live ones and the last three finished', () => {
    const finished = Array.from({ length: 8 }, (_, i) => task({ title: `Done ${i}` }))
    const live = task({ title: 'Running', taskState: 'waiting_on_you', lastActivityAt: '2026-01-01T00:00:00.000Z' })
    renderPanel([...finished, live])
    expect(titles('goal-panel-other')).toEqual(['Running', 'Done 7', 'Done 6', 'Done 5'])
    // The section still counts every task, and search reaches the hidden ones.
    expect(within(document.querySelector('[data-slot="goal-panel-other"]')!).getByText('9')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Find a task or pull request'), { target: { value: 'done 0' } })
    expect(titles('goal-panel-other')).toEqual(['Done 0'])
  })

  it('shows search only past three tasks, and says when nothing matches', () => {
    renderPanel([task(), task()])
    expect(screen.queryByLabelText('Find a task or pull request')).toBeNull()
    cleanup()
    renderPanel([task(), task(), task(), task({ title: 'Ship', prNumber: 9 })])
    fireEvent.change(screen.getByLabelText('Find a task or pull request'), { target: { value: 'nothing like it' } })
    expect(screen.getByText('No task matches.')).toBeTruthy()
  })

  it('names each task dot and keeps it above the row link, so hovering it shows the state', () => {
    renderPanel([task({ taskState: 'failed' })])
    const dot = screen.getByRole('img', { name: TASK_STATE_META.failed.label })
    expect(dot.closest('.z-10')).toBeTruthy()
  })

  it('opens a task with changes on its Changes tab', () => {
    expect(taskHref(task({ projectId: 'a b', runId: 'r1', prNumber: 1 }))).toBe('/p/a%20b/tasks/r1/changes')
    expect(taskHref(task({ projectId: 'alpha', runId: 'r2' }))).toBe('/p/alpha/tasks/r2')
  })

  it('opens a task inside its goal page when the panel knows its goal', () => {
    const scope = { workspaceId: 'ws', goalId: 'g1' }
    expect(taskHref(task({ projectId: 'alpha', runId: 'r1', prNumber: 1 }), scope)).toBe('/ws/ws/goals/g1/tasks/alpha/r1/changes')
    expect(taskHref(task({ projectId: 'alpha', runId: 'r2' }), scope)).toBe('/ws/ws/goals/g1/tasks/alpha/r2')
  })
})

describe('AllTasksView', () => {
  const renderAll = (tasks: GoalTask[]) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <MemoryRouter><AllTasksView tasks={tasks} onClose={vi.fn()} /></MemoryRouter>
    </QueryClientProvider>,
  )

  it('filters by state and pages in forties', () => {
    const tasks = [...Array.from({ length: 45 }, () => task()), task({ title: 'Broke', taskState: 'failed' })]
    renderAll(tasks)
    expect(screen.queryByRole('button', { name: /Running/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Failed/ }))
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['Broke'])
    fireEvent.click(screen.getByRole('button', { name: /^All/ }))
    expect(screen.getAllByRole('link')).toHaveLength(40)
    fireEvent.click(screen.getByRole('button', { name: 'Show 6 more of 6' }))
    expect(screen.getAllByRole('link')).toHaveLength(46)
  })

  it('dates the record from the earliest-created task, not the least recently active one', () => {
    renderAll([
      task({ createdAt: '2026-11-05T10:00:00.000Z', lastActivityAt: '2026-11-06T10:00:00.000Z' }),
      task({ createdAt: '2026-11-02T10:00:00.000Z', lastActivityAt: '2026-11-20T10:00:00.000Z' }),
    ])
    const since = new Date('2026-11-02T10:00:00.000Z').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
    expect(screen.getByText(`Since ${since}`)).toBeTruthy()
  })
})
