import { describe, expect, it } from 'vitest'
import type { AttentionItem, GoalSummary, GoalTaskEntry, ManagerSummary, RunIndexEntry } from '@open-mercato/cezar-api-client'

import { digestRows, forYouCount, forYouRows, handledRows, handledSummary, isDecideItem, tryHref } from './for-you-model'

const at = (minute: number) => new Date(Date.UTC(2026, 11, 10, 10, minute)).toISOString()
const ws = (id: string, extra: Partial<ManagerSummary> = {}) => ({ id, name: id, projects: ['shop'], followedTasks: [], ...extra }) as unknown as ManagerSummary
const goal = (id: string, extra: Partial<GoalSummary> = {}) =>
  ({ id, title: id, status: 'active', taskRefs: [], attention: { unread: false, tasks: [], pullRequests: [], decisions: [] }, ...extra }) as unknown as GoalSummary
/** A synthetic goal task on its own branch, settled in review without a PR unless told otherwise. */
const task = (runId: string, extra: Partial<GoalTaskEntry> = {}): GoalTaskEntry => ({
  projectId: 'shop', runId, linkedAt: at(0), title: `Branch ${runId}`, status: 'running', taskState: 'in_progress', workflow: 'quick-task',
  branch: `cez/${runId}`, hasBranchChanges: true, lastActivityAt: at(2), createdAt: at(0), ...extra,
})
const card = (key: string, extra: Partial<AttentionItem> = {}): AttentionItem => ({ key, kind: 'question', title: key, since: at(1), counted: true, ...extra })
const run = (id: string, extra: Partial<RunIndexEntry> = {}) =>
  ({ projectId: 'shop', id, title: id, status: 'done', archived: false, workflow: 'quick-task', createdAt: at(0), lastActivityAt: at(0), ...extra }) as RunIndexEntry

const index = (goals: GoalSummary[], tasks: Record<string, GoalTaskEntry[]> = {}, workspaces = [ws('delivery')]) => ({
  workspaces,
  goals: new Map([[workspaces[0]!.id, goals]]),
  checklistTasks: new Map([[workspaces[0]!.id, tasks]]),
})

describe('Decide', () => {
  it('holds only what the user can answer: no news, no settled rows, a failure only when the manager says so', () => {
    expect(isDecideItem(card('q'))).toBe(true)
    expect(isDecideItem(card('m', { kind: 'message' }))).toBe(false)
    expect(isDecideItem(card('s', { settled: { why: 'pr-merged', detail: 'PR #2 merged' } }))).toBe(false)
    expect(isDecideItem(card('f', { kind: 'failed' }))).toBe(false)
    expect(isDecideItem(card('r', { kind: 'failed', failureCall: { call: 'retrying', at: at(2) } }))).toBe(false)
    expect(isDecideItem(card('e', { kind: 'failed', failureCall: { call: 'needs-you', why: 'The CI image is gone.', at: at(2) } }))).toBe(true)
  })

  it('gives every open ask its own row, oldest first, never folded under another', () => {
    const attention = { items: [
      card('later', { managerId: 'delivery', goalId: 'search', since: at(5) }),
      card('first', { managerId: 'delivery', goalId: 'search', since: at(1) }),
      card('chat', { managerId: 'delivery', since: at(3) }),
    ] }
    const rows = forYouRows(index([goal('search')]), attention)
    expect(rows.decide.map((row) => [row.key, row.more])).toEqual([['first', 0], ['chat', 0], ['later', 0]])
    expect(forYouCount(rows)).toBe(3)
  })

  it('shows three asks per goal and puts the rest behind the third row', () => {
    const attention = { items: [1, 2, 3, 4, 5].map((n) => card(`q${n}`, { managerId: 'delivery', goalId: 'search', since: at(n) })) }
    const rows = forYouRows(index([goal('search')]), attention)
    expect(rows.decide.map((row) => [row.key, row.more])).toEqual([['q1', 0], ['q2', 0], ['q3', 2]])
    // The badge equals the rows shown.
    expect(forYouCount(rows)).toBe(3)
  })

  it('lists the goal branches that need the user, from branchNeed or a task waiting on them', () => {
    const tasks = { search: [
      task('working'),
      task('no-pr', { status: 'review', taskState: 'done' }),
      task('failing', { status: 'review', taskState: 'done', prNumber: 7, prStatus: 'checks-failing' }),
      task('asks', { status: 'review', taskState: 'waiting_on_you', prNumber: 8, prStatus: 'open' }),
      task('merged', { status: 'done', taskState: 'done', prNumber: 9, prStatus: 'merged' }),
    ] }
    const rows = forYouRows(index([goal('search')], tasks), { items: [] }).decide
    expect(rows.map((row) => (row.kind === 'branch' ? [row.task.runId, row.need] : row.key)).sort()).toEqual([
      ['asks', 'waiting'], ['failing', 'fix-checks'], ['no-pr', 'create-pr'],
    ])
    // A done goal asks nothing.
    expect(forYouRows(index([goal('search', { status: 'done' })], tasks), { items: [] }).decide).toEqual([])
  })

  it('drops a branch row a card on the same task already covers', () => {
    const tasks = { search: [task('asks', { status: 'review', taskState: 'waiting_on_you' })] }
    const rows = forYouRows(index([goal('search')], tasks), { items: [card('task:asks', { kind: 'task', projectId: 'shop', runId: 'asks' })] })
    expect(rows.decide.map((row) => row.kind)).toEqual(['card'])
  })

  it('keeps a routine task’s card unless every goal row of it is settled (item-e188be)', () => {
    const pr = (number: number) => ({ kind: 'pr' as const, number, url: `https://github.com/acme/shop/pull/${number}` })
    const reviews = goal('reviews', { routineItems: [
      { id: 'routine:pr:posted', title: 'Review PR 1', state: 'done', task: { projectId: 'shop', runId: 'posted' }, subject: pr(1) },
      { id: 'routine:pr:failed', title: 'Posting your review of PR 2 failed', state: 'failed', needsYou: true, task: { projectId: 'shop', runId: 'failed' }, subject: pr(2) },
      { id: 'routine:pr:asking', title: 'Post your review of PR 3', state: 'awaiting-you', decision: { kind: 'task-question', requestId: 'q3' }, task: { projectId: 'shop', runId: 'asking' }, subject: pr(3) },
    ] } as Partial<GoalSummary>)
    const parked = (runId: string) => card(`task:${runId}`, { projectId: 'shop', runId, kind: 'task', since: at(2) })
    const rows = forYouRows(index([reviews]), { items: [parked('posted'), parked('failed'), parked('asking')] })
    expect(rows.decide.map((row) => row.key)).toEqual(['task:failed', 'task:asking'])
  })
})

describe('Try it', () => {
  const tryIt = { target: 'preview', label: 'Open the preview', at: at(10) }
  const ready = (extra: Partial<GoalTaskEntry> = {}) => task('redesign', { status: 'review', taskState: 'done', tryIt, ...extra })

  it('lists a goal task ready to try until it has a verdict on the current tryIt', () => {
    const rows = (entry: GoalTaskEntry, local = {}) => forYouRows(index([goal('home')], { home: [entry] }), { items: [] }, new Set(), local).tryIt.map((row) => row.key)
    expect(rows(ready())).toEqual(['delivery/home/shop/redesign'])
    // An older verdict asks again; a verdict on this tryIt answers it.
    expect(rows(ready({ tryVerdict: { verdict: 'not-yet', at: at(5) } }))).toHaveLength(1)
    expect(rows(ready({ tryVerdict: { verdict: 'good', at: at(11) } }))).toEqual([])
    expect(rows(ready(), { 'delivery/home/shop/redesign': { verdict: 'good', tryAt: tryIt.at } })).toEqual([])
    expect(rows(ready(), { 'delivery/home/shop/redesign': { verdict: 'good', tryAt: at(1) } })).toHaveLength(1)
    // Archived tasks and tasks with nothing to try never show.
    expect(rows(ready({ archived: true }))).toEqual([])
    expect(rows(task('redesign'))).toEqual([])
  })

  it('is the one ask for its branch: no Create PR row beside it, none under a card on the task, and it counts toward the badge', () => {
    const open = forYouRows(index([goal('pay')], { pay: [ready()] }), { items: [] })
    expect(open.tryIt).toHaveLength(1)
    expect(open.decide).toEqual([])
    expect(forYouCount(open)).toBe(1)
    const covered = forYouRows(index([goal('pay')], { pay: [ready()] }), { items: [card('task:redesign', { kind: 'task', projectId: 'shop', runId: 'redesign' })] })
    expect(covered.tryIt).toEqual([])
    expect(forYouCount(covered)).toBe(1)    // Answered, it never turns into a Create PR ask: the manager carries the branch on.
    const answered = forYouRows(index([goal('pay')], { pay: [ready({ tryVerdict: { verdict: 'good', at: at(11) } })] }), { items: [] })
    expect(forYouCount(answered)).toBe(0)
  })

  it('leaves out a done goal', () => {
    expect(forYouRows(index([goal('home', { status: 'done' })], { home: [ready()] }), { items: [] }).tryIt).toEqual([])
  })

  it('opens the branch on its Preview tab, or an http(s) target in a new tab', () => {
    const [row] = forYouRows(index([goal('home')], { home: [ready()] }), { items: [] }).tryIt
    expect(tryHref(row!)).toEqual({ external: false, to: '/ws/delivery/goals/home/tasks/shop/redesign/preview' })
    expect(tryHref({ ...row!, tryIt: { ...tryIt, target: '/ws/delivery/chat' } })).toEqual({ external: false, to: '/ws/delivery/goals/home/tasks/shop/redesign/preview' })
    expect(tryHref({ ...row!, tryIt: { ...tryIt, target: 'https://staging.example.test/checkout' } })).toEqual({ external: true, to: 'https://staging.example.test/checkout' })
  })
})

describe('handled without you', () => {
  it('counts failures the manager handles and work still running, never an escalated failure', () => {
    const attention = { items: [
      card('retry', { kind: 'failed', projectId: 'shop', runId: 'beta', failureCall: { call: 'retrying', at: at(2) } }),
      card('plain', { kind: 'failed', projectId: 'shop', runId: 'lint' }),
      card('escalated', { kind: 'failed', projectId: 'shop', runId: 'cart', failureCall: { call: 'needs-you', at: at(2) } }),
    ] }
    const runs = [run('a', { status: 'running', taskState: 'in_progress' }), run('b', { status: 'queued', taskState: 'queued' }), run('c')]
    const rows = handledRows(index([]), attention, runs)
    expect(rows.map((row) => row.key)).toEqual(['retry', 'plain', 'shop/a', 'shop/b'])
    expect(rows[0]!.href).toBe('/w/tasks/shop/beta')
    expect(handledSummary(rows)).toBe('one failure the manager is retrying · one failure the manager is looking into · two tasks running or queued')
  })
})

describe('Since you looked', () => {
  it('lists what finished or merged after the mark, newest first, inside a workspace', () => {
    const runs = [
      run('merged', { prEnded: { number: 2336, state: 'merged', at: at(30) }, title: 'Cache facet counts' }),
      run('done', { finishedAt: at(20), taskState: 'done' }),
      run('old', { finishedAt: at(1), taskState: 'done' }),
      run('elsewhere', { projectId: 'other', finishedAt: at(25), taskState: 'done' }),
    ]
    const goals = [goal('notes'), goal('search', { status: 'done', doneAt: at(40) } as Partial<GoalSummary>)]
    const rows = digestRows(index(goals), runs, at(10))
    expect(rows.map((row) => [row.kind, row.title])).toEqual([
      ['goal', 'Goal done: search'],
      ['merged', 'Merged #2336 · Cache facet counts'],
      ['done', 'done'],
    ])
  })
})
