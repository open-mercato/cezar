import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProjectsResponse, ReferenceStatus } from '@open-mercato/cezar-api-client'

import { workspaceQueryKeys } from '@/api/queries'

import { ChecklistQuickChips } from './goal-checklist-quick-chips'
import type { GoalTask } from './goal-data'
import { GoalPrStatusesContext } from './goal-tasks'
import { deriveWhatsLeftItems, type WhatsLeftItem } from './goal-whats-left'

afterEach(cleanup)

const scope = { workspaceId: 'ws', goalId: 'g1' }
const task: GoalTask = {
  projectId: 'acme', runId: 'lead', title: 'Update the widget', status: 'running', taskState: 'in_progress',
  workflow: 'quick-task', linkedAt: '', createdAt: '', lastActivityAt: '',
}
const item: WhatsLeftItem = {
  id: 'todo-1', title: 'Fix the widget', done: false, task: { projectId: task.projectId, runId: task.runId },
}
const prUrl = 'https://github.com/acme/widget/pull/42'

function CurrentPath() {
  return <output aria-label="Current path">{useLocation().pathname}</output>
}

function quickChips(
  props: Partial<Parameters<typeof ChecklistQuickChips>[0]> = {},
  statuses: ReadonlyMap<string, ReferenceStatus> = new Map(),
) {
  return (
    <MemoryRouter>
      <GoalPrStatusesContext.Provider value={statuses}>
        <ChecklistQuickChips item={item} tasks={[task]} scope={scope} {...props} />
      </GoalPrStatusesContext.Provider>
      <CurrentPath />
    </MemoryRouter>
  )
}

describe('ChecklistQuickChips', () => {
  it('links the direct task inside its goal, the PR in a new tab, and the project task list', () => {
    const onNavigate = vi.fn()
    const lead = { ...task, prNumber: 42, prUrl }
    const dispatched = { ...task, runId: 'child', title: 'Dispatched task', leadRunId: 'lead' }
    render(quickChips({ tasks: [dispatched, lead], onNavigate }, new Map([['acme#42', 'checks-pending']])))

    const taskLink = screen.getByRole('link', { name: 'Update the widget · In progress' })
    const prLink = screen.getByRole('link', { name: 'Pull request #42 · Open' })
    const projectLink = screen.getByRole('link', { name: 'Tasks in acme' })
    expect(screen.getAllByRole('link')).toEqual([taskLink, prLink, projectLink])
    expect(taskLink.textContent).toBe('In progress')
    expect(prLink.textContent).toBe('#42 · Open')
    expect(taskLink.getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/acme/lead')
    expect(prLink.getAttribute('href')).toBe(prUrl)
    expect(prLink.getAttribute('target')).toBe('_blank')
    expect(prLink.getAttribute('rel')).toBe('noopener noreferrer')
    expect(projectLink.getAttribute('href')).toBe('/p/acme/tasks')

    for (const link of [taskLink, prLink, projectLink]) {
      link.focus()
      expect(document.activeElement).toBe(link)
    }
    fireEvent.click(taskLink)
    expect(screen.getByLabelText('Current path').textContent).toBe('/ws/ws/goals/g1/tasks/acme/lead')
    fireEvent.click(projectLink)
    expect(screen.getByLabelText('Current path').textContent).toBe('/p/acme/tasks')
    expect(onNavigate).toHaveBeenCalledTimes(2)
  })

  it('uses the live task state even when the checklist item is ticked', () => {
    const doneItem = { ...item, done: true }
    const { rerender } = render(quickChips({ item: doneItem }))

    for (const [taskState, label] of [
      ['queued', 'Queued'],
      ['waiting_on_you', 'Waiting on you'],
      ['done', 'Done'],
      ['failed', 'Failed'],
      ['cancelled', 'Cancelled'],
      ['closed_after_inactivity', 'Closed after inactivity'],
    ] as const) {
      rerender(quickChips({ item: doneItem, tasks: [{ ...task, taskState }] }))
      const link = screen.getByRole('link', { name: new RegExp(`Update the widget · ${label}`) })
      expect(link.textContent).toBe(label)
      expect(link.querySelector('[data-slot="task-state-dot"]')?.getAttribute('data-task-state')).toBe(taskState)
    }
  })

  it('uses the registered project name and repo for a number-only PR and shows the shared merged status', () => {
    const client = new QueryClient()
    client.setQueryData<ProjectsResponse>(workspaceQueryKeys.projects, {
      bootProject: 'acme', projectsDir: '/workspace', projects: [{
        id: 'acme', name: 'Widget project', root: '/workspace/widget', addedAt: '', lastOpenedAt: '',
        source: 'local', status: 'ok', repoUrl: 'https://github.com/acme/widget/',
      }],
    })
    const lead = { ...task, prNumber: 42 }
    const derived = deriveWhatsLeftItems({}, [lead])[0]!
    render(
      <QueryClientProvider client={client}>
        {quickChips({ item: derived, tasks: [lead] }, new Map([['other#42', 'ready'], ['acme#42', 'merged']]))}
      </QueryClientProvider>,
    )
    expect(screen.getByRole('link', { name: 'Pull request #42 · Merged' }).getAttribute('href')).toBe(prUrl)
    expect(screen.getByRole('link', { name: 'Tasks in Widget project' }).textContent).toBe('Widget project')
    expect(screen.getByRole('link', { name: 'Update the widget · In progress' })).toBeTruthy()
    expect(client.isFetching()).toBe(0)
  })

  it('uses the matching worker and a supplied PR when the direct task has not arrived', () => {
    const worker = { ...item.task!, title: 'Starting the widget', taskState: 'queued' as const }
    render(quickChips({
      item: { ...item, work: { state: 'queued', worker } },
      tasks: [], pr: { projectId: 'acme', number: 42, url: prUrl },
    }))
    expect(screen.getByRole('link', { name: 'Starting the widget · Queued' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Pull request #42' }).textContent).toBe('#42')
  })

  it('does not use a task that only names the item or a worker with a different ref', () => {
    const other = { ...task, runId: 'other', items: [{ id: item.id, title: item.title }] }
    render(quickChips({
      item: { ...item, work: { state: 'working', worker: other } },
      tasks: [other],
    }))
    expect(screen.queryAllByRole('link')).toHaveLength(0)
  })

  it('omits a PR with no usable destination', () => {
    const { rerender } = render(quickChips({ tasks: [{ ...task, prNumber: 42 }] }))
    expect(screen.queryByRole('link', { name: /Pull request/ })).toBeNull()
    rerender(quickChips({ tasks: [{ ...task, prNumber: 42, prUrl: 'file:///local' }] }))
    expect(screen.queryByRole('link', { name: /Pull request/ })).toBeNull()
    expect(screen.getAllByRole('link')).toHaveLength(2)
  })
})
