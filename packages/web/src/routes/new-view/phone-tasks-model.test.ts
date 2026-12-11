import { describe, expect, it } from 'vitest'
import type { GoalChecklistUserItem, GoalSummary, ManagerSummary, RunIndexEntry } from '@open-mercato/cezar-api-client'

import { goalOpenCount, goalTaskCounts, goalTodoPath, goalTodoRows, liveTaskNote, liveTasks, NEW_VIEW_PHONE_TASKS, phoneTasksTab } from './phone-tasks-model'

const ws = (id: string) => ({ id, name: id, projects: 'all', followedTasks: [] }) as unknown as ManagerSummary
const mine = (id: string, extra: Partial<GoalChecklistUserItem> = {}): GoalChecklistUserItem => ({ id, title: id, done: false, ...extra })
const goal = (id: string, items: GoalChecklistUserItem[], extra: Partial<GoalSummary> = {}) =>
  ({ id, title: id, status: 'active', taskRefs: [], checklist: { mine: items }, ...extra }) as unknown as GoalSummary
const run = (id: string, status: RunIndexEntry['status'], extra: Partial<RunIndexEntry> = {}): RunIndexEntry => ({
  projectId: 'p',
  id,
  title: id,
  status,
  archived: false,
  workflow: 'quick-task',
  createdAt: '2026-12-04T10:00:00.000Z',
  lastActivityAt: '2026-12-04T10:00:00.000Z',
  ...extra,
})

describe('liveTasks', () => {
  it('splits running from queued, newest running first, oldest queued first, archived out', () => {
    const { running, queued } = liveTasks([
      run('r-old', 'running', { lastActivityAt: '2026-12-04T09:00:00.000Z' }),
      run('r-new', 'running', { lastActivityAt: '2026-12-04T11:00:00.000Z' }),
      run('q-new', 'queued', { lastActivityAt: '2026-12-04T11:00:00.000Z' }),
      run('q-old', 'queued', { lastActivityAt: '2026-12-04T08:00:00.000Z' }),
      run('gone', 'running', { archived: true }),
      run('finished', 'done'),
    ], { workspaces: [], goals: new Map() })
    expect(running.map((row) => row.run.id)).toEqual(['r-new', 'r-old'])
    expect(queued.map((row) => row.run.id)).toEqual(['q-old', 'q-new'])
  })
})

describe('liveTaskNote', () => {
  const running = (extra: Partial<RunIndexEntry> = {}) => ({ run: run('r', 'running', extra), state: 'in_progress' as const })
  const queued = { run: run('q', 'queued'), state: 'queued' as const }

  it('names the step a running task is on, "Running checks" on a check step', () => {
    expect(liveTaskNote(running({ currentStep: { name: 'tests', kind: 'check', index: 2, total: 3 } }))).toBe('Running checks')
    expect(liveTaskNote(running({ currentStep: { name: 'review', kind: 'agent', index: 3, total: 3 } }))).toBe('Review')
    expect(liveTaskNote(running({ currentStep: { name: 'task', kind: 'agent', index: 1, total: 1 } }))).toBe('Working')
    expect(liveTaskNote(running({ activity: 'monitoring' }))).toBe('Watching checks')
    // An older server sends no step.
    expect(liveTaskNote(running())).toBe('Working')
  })

  it('counts the slots while every one is busy', () => {
    expect(liveTaskNote(queued, { busy: 4, total: 4 })).toBe('Waits for a free slot (4 of 4 busy)')
    expect(liveTaskNote(queued, { busy: 2, total: 4 })).toBe('Waits for a free slot')
    expect(liveTaskNote(queued)).toBe('Waits for a free slot')
  })
})

describe('goal Checklist', () => {
  const cezar = ws('cezar')
  const phones = goal('phones', [
    mine('a'),
    mine('b', { done: true, doneAt: '2026-12-03T10:00:00.000Z' }),
    mine('c', { done: true, doneAt: '2026-12-04T10:00:00.000Z' }),
    mine('d'),
  ], { taskRefs: [{ projectId: 'p', runId: 'r1' }, { projectId: 'p', runId: 'q1' }, { projectId: 'p', runId: 'f1' }] as GoalSummary['taskRefs'] })
  const index = { workspaces: [cezar], goals: new Map([['cezar', [phones]]]) }

  it('lists open items and done ones newest first', () => {
    const rows = goalTodoRows(cezar, phones)
    expect(rows.open.map((row) => row.item.title)).toEqual(['a', 'd'])
    expect(rows.done.map((row) => row.item.title)).toEqual(['c', 'b'])
    expect(goalOpenCount(cezar, phones)).toBe(2)
  })

  it('counts the goal’s tasks by running, queued and finished', () => {
    const runs = [run('r1', 'running'), run('q1', 'queued'), run('f1', 'done'), run('elsewhere', 'running')]
    expect(goalTaskCounts(runs, index, 'cezar', 'phones')).toEqual({ running: 1, queued: 1, finished: 1 })
  })

  it('makes the bar tab "Checklist N" inside a goal and "Tasks" with the running count outside', () => {
    const runs = [run('r1', 'running'), run('r2', 'running'), run('q1', 'queued')]
    expect(phoneTasksTab(index, runs, { workspaceId: 'cezar', goalId: 'phones' })).toEqual({ label: 'Checklist', count: 2, to: goalTodoPath('cezar', 'phones') })
    expect(phoneTasksTab(index, runs)).toEqual({ label: 'Tasks', count: 2, to: NEW_VIEW_PHONE_TASKS })
    // A goal that is gone falls back to Tasks rather than a dead Checklist.
    expect(phoneTasksTab(index, runs, { workspaceId: 'cezar', goalId: 'nope' }).label).toBe('Tasks')
    expect(goalTodoPath('cezar', 'phones')).toBe('/ws/cezar/goals/phones/todo')
  })
})
