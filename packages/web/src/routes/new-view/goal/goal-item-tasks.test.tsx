import { cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it } from 'vitest'

import type { GoalTask } from './goal-data'
import { GoalItemTasks, itemTasks } from './goal-item-tasks'
import type { WhatsLeftItem } from './goal-whats-left'

afterEach(cleanup)

const task = (runId: string, over: Partial<GoalTask> = {}): GoalTask => ({
  projectId: 'acme',
  runId,
  linkedAt: '2026-11-01T00:00:00.000Z',
  title: `Task ${runId}`,
  status: 'running',
  taskState: 'in_progress',
  workflow: 'quick-task',
  lastActivityAt: '2026-11-10T10:00:00.000Z',
  createdAt: '2026-11-01T10:00:00.000Z',
  ...over,
})

const child = (runId: string, over: Partial<GoalTask> = {}) => {
  const { linkedAt: _linkedAt, ...rest } = task(runId, { title: `Child ${runId}`, ...over })
  return rest
}

const item = (over: Partial<WhatsLeftItem> = {}): WhatsLeftItem => ({ id: 'i1', title: 'Fix the widget', done: false, mine: true, ...over })
const scope = { workspaceId: 'ws', goalId: 'g1' }

function renderRow(props: Parameters<typeof GoalItemTasks>[0]) {
  render(
    <MemoryRouter>
      <GoalItemTasks {...props} />
    </MemoryRouter>,
  )
  return document.querySelector('[data-slot="goal-item-tasks"]')
}
const chipTitles = () => [...document.querySelectorAll('[data-slot="goal-item-task"]')].map((el) => el.textContent)

describe('itemTasks', () => {
  it('lists the linked task first, then the tasks it dispatched, once each', () => {
    const lead = task('lead')
    const known = task('k1', { title: 'Known child', viaItem: true })
    const linked = item({
      task: { projectId: 'acme', runId: 'lead' },
      work: { state: 'working', children: [child('k1'), child('k2', { taskState: 'queued', status: 'queued' })] },
    })
    const out = itemTasks(linked, [known, task('other'), lead])
    expect(out.map((t) => t.runId)).toEqual(['lead', 'k1', 'k2'])
    // A child the goal already lists is that entry; one it does not is built from the item's work.
    expect(out[1]).toBe(known)
    expect(out[2]).toMatchObject({ title: 'Child k2', taskState: 'queued', linkedAt: '2026-11-01T10:00:00.000Z' })
  })

  it('finds a PR row, a task row and a worker the list does not carry yet', () => {
    const tasks = [task('a', { prNumber: 7 }), task('b', { prNumber: 7 }), task('c', { prNumber: 8 })]
    expect(itemTasks(item({ id: 'pr:acme#7', mine: false }), tasks).map((t) => t.runId)).toEqual(['a', 'b'])
    expect(itemTasks(item({ id: 'task:acme/c', mine: false }), tasks).map((t) => t.runId)).toEqual(['c'])
    const worker = { projectId: 'acme', runId: 'new', title: 'Brand new', taskState: 'queued' as const }
    expect(itemTasks(item({ task: { projectId: 'acme', runId: 'new' }, work: { state: 'queued', worker } }), [])).toMatchObject([{ runId: 'new', title: 'Brand new' }])
    expect(itemTasks(item(), tasks)).toEqual([])
  })
})

describe('GoalItemTasks', () => {
  it('shows each task as a chip with its state dot, opening it in the goal', () => {
    renderRow({ item: item({ task: { projectId: 'acme', runId: 'lead' } }), tasks: [task('lead', { title: 'Widget lead', taskState: 'waiting_on_you' })], scope })
    const chip = document.querySelector('[data-slot="goal-item-task"]')!
    expect(chip.textContent).toBe('Widget lead')
    expect(chip.getAttribute('href')).toMatch(/\/goals\/g1\/tasks\/acme\/lead$/)
    expect(chip.getAttribute('aria-label')).toBe('Widget lead · Waiting on you')
    expect(chip.querySelector('[data-slot="task-state-dot"]')!.getAttribute('data-task-state')).toBe('waiting_on_you')
    expect(document.querySelector('[data-slot="goal-item-no-task"]')).toBeNull()
  })

  it('shows two chips, then "+n" that expands in place', () => {
    const linked = item({ task: { projectId: 'acme', runId: 'lead' }, work: { state: 'working', children: [child('c1'), child('c2'), child('c3')] } })
    renderRow({ item: linked, tasks: [task('lead')], scope })
    expect(chipTitles()).toEqual(['Task lead', 'Child c1'])
    const more = document.querySelector('[data-slot="goal-item-tasks-more"]')!
    expect(more.textContent).toBe('+2')
    fireEvent.click(more)
    expect(chipTitles()).toEqual(['Task lead', 'Child c1', 'Child c2', 'Child c3'])
    expect(document.querySelector('[data-slot="goal-item-tasks-more"]')).toBeNull()
    // In place: no popover or dialog opened.
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  })

  it('says "No task yet" when nothing works on the item, and keeps "Raised in the chat"', () => {
    const row = renderRow({ item: item({ fromMessageId: 'msg 1' }), tasks: [task('unrelated')], scope })!
    expect(row.querySelector('[data-slot="goal-item-no-task"]')!.textContent).toBe('No task yet')
    const raised = row.querySelector('[data-slot="whats-left-item-message"]')!
    expect(raised.textContent).toBe('Raised in the chat')
    expect(raised.getAttribute('href')).toMatch(/\/goals\/g1#message-msg%201$/)
  })

  it('still shows a done item’s tasks, dimmed', () => {
    const row = renderRow({ item: item({ done: true, task: { projectId: 'acme', runId: 'lead' } }), tasks: [task('lead', { taskState: 'done', status: 'done' })], scope, dimmed: true })!
    expect(chipTitles()).toEqual(['Task lead'])
    expect(row.getAttribute('data-dimmed')).toBe('true')
    expect(row.className).toContain('opacity-60')
  })

  it('leaves a gap item to its own "Start task" instead of "No task yet"', () => {
    expect(renderRow({ item: item({ id: 'gap:g', gap: true, mine: false }), tasks: [], scope })).toBeNull()
  })
})
