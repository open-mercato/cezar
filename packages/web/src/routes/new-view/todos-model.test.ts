import { describe, expect, it } from 'vitest'
import type { GoalChecklistUserItem, GoalRoutineItem, GoalSummary, GoalTaskEntry, ManagerSummary } from '@open-mercato/cezar-api-client'

import { doneTodoDays, openTodoCount, openTodoGroups, todoHref, todoNeedsYou } from './todos-model'
import type { WhatsLeftItem } from './goal/goal-whats-left'

const ws = (id: string) => ({ id, name: id, projects: 'all', followedTasks: [] }) as unknown as ManagerSummary
const mine = (id: string, extra: Partial<GoalChecklistUserItem> = {}): GoalChecklistUserItem => ({ id, title: id, done: false, ...extra })
const goal = (id: string, items: GoalChecklistUserItem[], extra: Partial<GoalSummary> = {}) =>
  ({ id, title: id, status: 'active', taskRefs: [], checklist: { mine: items }, ...extra }) as unknown as GoalSummary

const NOW = new Date(2026, 11, 4, 15, 0)
const daysAgo = (days: number, hour = 10) => new Date(2026, 11, 4 - days, hour).toISOString()

describe('openTodoGroups', () => {
  const cezar = ws('cezar')
  const mercato = ws('mercato')
  const notes = ws('notes')
  const empty = ws('empty')
  const index = {
    workspaces: [cezar, mercato, notes, empty],
    goals: new Map([
      ['cezar', [
        goal('phones', [mine('a'), mine('b', { done: true, doneAt: daysAgo(0) }), mine('c')]),
        goal('release', [mine('r1')]),
        goal('telemetry', [mine('e1', { done: true, doneAt: daysAgo(1) })]),
      ]],
      ['mercato', [goal('shipped', [mine('left')], { status: 'done' }), goal('checkout', [mine('c1')])]],
      ['notes', [goal('weekly', [mine('w1', { done: true, doneAt: daysAgo(0) })])]],
      ['empty', [goal('nothing', [])]],
    ]),
  }

  it('groups open items by workspace then goal, leaving goals with nothing open out', () => {
    const groups = openTodoGroups(index)
    expect(groups.map((group) => group.workspace.id)).toEqual(['cezar', 'mercato', 'notes'])
    const [first] = groups
    expect(first!.goals.map((entry) => entry.goal.id)).toEqual(['phones', 'release'])
    expect(first!.goals[0]!.rows.map((row) => row.item.id)).toEqual(['a', 'c'])
    expect(first).toMatchObject({ open: 3, done: 2 })
    expect(first!.goals[0]).toMatchObject({ open: 2, done: 1 })
  })

  it('keeps a done goal\'s leftovers out and an all-done workspace as a header only', () => {
    const groups = openTodoGroups(index)
    expect(groups[1]!.goals.map((entry) => entry.goal.id)).toEqual(['checkout'])
    expect(groups[2]).toMatchObject({ open: 0, done: 1, goals: [] })
    expect(openTodoCount(groups)).toBe(4)
  })

  it('follows the goal\'s saved checklist order', () => {
    const ordered = { workspaces: [cezar], goals: new Map([['cezar', [goal('g', [mine('x'), mine('y'), mine('z')], { checklistOrder: ['z', 'x', 'y'] })]]]) }
    expect(openTodoGroups(ordered)[0]!.goals[0]!.rows.map((row) => row.item.id)).toEqual(['z', 'x', 'y'])
  })
})

describe('PR and live-task rows (the goal page’s own derivation)', () => {
  const cezar = ws('cezar')
  const task = (runId: string, extra: Partial<GoalTaskEntry> = {}): GoalTaskEntry => ({
    projectId: 'p', runId, linkedAt: daysAgo(1), title: runId, status: 'running', taskState: 'in_progress', workflow: 'quick-task',
    lastActivityAt: daysAgo(0), createdAt: daysAgo(1), ...extra,
  })
  const phones = goal('phones', [mine('a')])

  it('lists a goal’s open PR and running task from the goal list’s checklist tasks', () => {
    const index = {
      workspaces: [cezar],
      goals: new Map([['cezar', [phones]]]),
      checklistTasks: new Map([['cezar', { phones: [
        task('pr', { status: 'done', taskState: 'done', prNumber: 21, prStatus: 'ready', prTitle: 'Tab bar' }),
        task('live'),
        task('merged', { status: 'done', taskState: 'done', prNumber: 20, prStatus: 'merged', prEndedAt: daysAgo(0, 9) }),
      ] }]]),
    }
    const rows = openTodoGroups(index)[0]!.goals[0]!.rows
    expect(rows.map((row) => row.item.id).sort()).toEqual(['a', 'pr:p#21', 'task:p/live'])
    expect(rows.find((row) => row.item.id === 'task:p/live')?.href).toBe('/ws/cezar/goals/phones/tasks/p/live')
    expect(openTodoCount(openTodoGroups(index))).toBe(3)
    // The merged PR reads done that day, as on the goal page.
    expect(doneTodoDays(index, NOW)[0]!.rows.map((row) => row.item.id)).toEqual(['pr:p#20'])
  })

  it('stays the summary-only list on an older server without checklist tasks', () => {
    expect(openTodoGroups({ workspaces: [cezar], goals: new Map([['cezar', [phones]]]) })[0]!.goals[0]!.rows.map((row) => row.item.id)).toEqual(['a'])
  })
})

describe('doneTodoDays', () => {
  const cezar = ws('cezar')
  const items = [
    mine('today', { done: true, doneAt: daysAgo(0, 9) }),
    mine('today-later', { done: true, doneAt: daysAgo(0, 14) }),
    mine('yesterday', { done: true, doneAt: daysAgo(1) }),
    mine('six-days', { done: true, doneAt: daysAgo(6, 0) }),
    mine('seven-days', { done: true, doneAt: daysAgo(7, 23) }),
    mine('undated', { done: true }),
    mine('open'),
  ]
  const index = { workspaces: [cezar], goals: new Map([['cezar', [goal('g', items, { status: 'done' })]]]) }

  it('lists the last 7 days, today first and newest first within a day', () => {
    const days = doneTodoDays(index, NOW)
    expect(days.map((day) => day.rows.map((row) => row.item.id))).toEqual([['today-later', 'today'], ['yesterday'], ['six-days']])
    expect(days[0]!.at).toEqual(new Date(2026, 11, 4))
  })

  it('leaves out items done before the window, without a date, or still open', () => {
    const ids = doneTodoDays(index, NOW).flatMap((day) => day.rows.map((row) => row.item.id))
    expect(ids).not.toContain('seven-days')
    expect(ids).not.toContain('undated')
    expect(ids).not.toContain('open')
  })
})

describe('todoNeedsYou (bold rule)', () => {
  const item = (extra: Partial<WhatsLeftItem>): WhatsLeftItem => ({ id: 'i', title: 'i', done: false, ...extra })
  const plain = goal('g', [])
  const routine = (state: GoalRoutineItem['state'], extra: Partial<GoalRoutineItem> = {}) => ({ id: 'r', title: 'r', state, ...extra }) as GoalRoutineItem

  it('is bold when its task waits on the user', () => {
    expect(todoNeedsYou(item({ work: { state: 'waiting' } }), plain)).toBe(true)
    expect(todoNeedsYou(item({ linkedTaskState: 'waiting_on_you' }), plain)).toBe(true)
    expect(todoNeedsYou(item({ work: { state: 'working' } }), plain)).toBe(false)
  })

  it('is bold for a routine row awaiting the user or carrying a decision', () => {
    expect(todoNeedsYou(item({ routine: routine('awaiting-you') }), plain)).toBe(true)
    expect(todoNeedsYou(item({ routine: routine('open', { decision: { kind: 'task-reply' } }) }), plain)).toBe(true)
    expect(todoNeedsYou(item({ routine: routine('working') }), plain)).toBe(false)
  })

  it('is bold while the goal-chat card that raised it is still open', () => {
    const asking = goal('g', [], { attention: { unread: false, tasks: [], pullRequests: [], decisions: [{ messageId: 'm1', kind: 'question', title: 'q' }] } })
    expect(todoNeedsYou(item({ fromMessageId: 'm1' }), asking)).toBe(true)
    expect(todoNeedsYou(item({ fromMessageId: 'm2' }), asking)).toBe(false)
    const answered = goal('g', [], { attention: { unread: false, tasks: [], pullRequests: [], decisions: [{ messageId: 'm1', kind: 'question', title: 'q' }], openCards: { questions: 0, approvals: 0, messageIds: [] } } })
    expect(todoNeedsYou(item({ fromMessageId: 'm1' }), answered)).toBe(false)
  })

  it('is bold for a routine’s declared action that names no other owner (item-226b11)', () => {
    expect(todoNeedsYou(item({ routine: routine('open', { evidence: 'still open' }) }), plain)).toBe(true)
    expect(todoNeedsYou(item({ routine: routine('open', { evidence: 'x', owner: 'Ana' }) }), plain)).toBe(false)
    expect(todoNeedsYou(item({ routine: routine('done', { evidence: 'x' }) }), plain)).toBe(false)
  })

  it('is never bold once done', () => {
    expect(todoNeedsYou(item({ done: true, work: { state: 'waiting' } }), plain)).toBe(false)
  })
})

describe('todoHref', () => {
  it('opens the goal with the item selected, in Done for a done item', () => {
    expect(todoHref('w', 'g', { id: 'a b', title: 'a', done: false, mine: true })).toBe('/ws/w/goals/g?item=a%20b')
    expect(todoHref('w', 'g', { id: 'a', title: 'a', done: true, mine: true })).toBe('/ws/w/goals/g?checklist=done&item=a')
  })

  it('opens a derived row\'s decision or link, else the goal', () => {
    expect(todoHref('w', 'g', { id: 'r', title: 'r', done: false, decisionHref: '/d', href: '/h' })).toBe('/d')
    expect(todoHref('w', 'g', { id: 'gap:x', title: 'x', done: false, gap: true })).toBe('/ws/w/goals/g')
  })
})
