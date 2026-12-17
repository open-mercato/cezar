import { describe, expect, it } from 'vitest'
import type { AttentionItem, GoalChecklistUserItem, GoalSummary, ManagerSummary, RunIndexEntry } from '@open-mercato/cezar-api-client'

import { digestRows, forYouCount, forYouRows, handledRows, handledSummary, isDecideItem } from './for-you-model'

const at = (minute: number) => new Date(Date.UTC(2026, 11, 10, 10, minute)).toISOString()
const ws = (id: string, extra: Partial<ManagerSummary> = {}) => ({ id, name: id, projects: ['shop'], followedTasks: [], ...extra }) as unknown as ManagerSummary
const mine = (id: string, extra: Partial<GoalChecklistUserItem> = {}): GoalChecklistUserItem => ({ id, title: id, done: false, ...extra })
const goal = (id: string, items: GoalChecklistUserItem[] = [], extra: Partial<GoalSummary> = {}) =>
  ({ id, title: id, status: 'active', taskRefs: [], checklist: { mine: items }, attention: { unread: false, tasks: [], pullRequests: [], decisions: [] }, ...extra }) as unknown as GoalSummary
const card = (key: string, extra: Partial<AttentionItem> = {}): AttentionItem => ({ key, kind: 'question', title: key, since: at(1), counted: true, ...extra })
const run = (id: string, extra: Partial<RunIndexEntry> = {}) =>
  ({ projectId: 'shop', id, title: id, status: 'done', archived: false, workflow: 'quick-task', createdAt: at(0), lastActivityAt: at(0), ...extra }) as RunIndexEntry

const index = (goals: GoalSummary[], workspaces = [ws('delivery')]) => ({
  workspaces,
  goals: new Map([[workspaces[0]!.id, goals]]),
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

  it('drops a checklist row a question card already covers', () => {
    const item = mine('pick', { needsYou: true, fromMessageId: 'msg1' } as Partial<GoalChecklistUserItem>)
    const rows = forYouRows(index([goal('search', [item])]), { items: [card('m:delivery:msg1:search', { managerId: 'delivery', goalId: 'search', questionKey: 'm:delivery:msg1:search' })] })
    expect(rows.decide.map((row) => row.kind)).toEqual(['card'])
  })

  it('lets a routine goal’s rows speak for its parked review tasks (item-e188be)', () => {
    const pr = (number: number) => ({ kind: 'pr' as const, number, url: `https://github.com/acme/shop/pull/${number}` })
    const reviews = goal('reviews', [], { routineItems: [
      { id: 'routine:pr:posted', title: 'Review PR 1', state: 'done', task: { projectId: 'shop', runId: 'posted' }, subject: pr(1) },
      { id: 'routine:pr:failed', title: 'Posting your review of PR 2 failed: check it on GitHub, then retry or dismiss', state: 'failed', needsYou: true, task: { projectId: 'shop', runId: 'failed' }, subject: pr(2) },
      { id: 'routine:pr:asking', title: 'Post your review of PR 3', state: 'awaiting-you', decision: { kind: 'task-question', requestId: 'q3' }, task: { projectId: 'shop', runId: 'asking' }, subject: pr(3) },
    ] } as Partial<GoalSummary>)
    const parked = (runId: string) => card(`task:${runId}`, { projectId: 'shop', runId, kind: 'task', since: at(2) })
    const rows = forYouRows(index([reviews]), { items: [parked('posted'), parked('failed'), parked('asking')] })
    // The posted review asks nothing; the failed post shows as its own step; the live question keeps its card.
    expect(rows.decide.map((row) => row.kind === 'card' ? row.key : row.row.item.title)).toEqual([
      'Posting your review of PR 2 failed: check it on GitHub, then retry or dismiss',
      'task:asking',
    ])
  })
})

describe('Try it', () => {
  const tryIt = { target: '/ws/delivery', label: 'Open the workspace home', at: at(10) }

  it('lists an item ready to try until it has a verdict on the current tryIt', () => {
    const rows = (item: GoalChecklistUserItem, local = {}) => forYouRows(index([goal('home', [item])]), { items: [] }, new Set(), local).tryIt.map((row) => row.key)
    expect(rows(mine('redesign', { tryIt }))).toEqual(['delivery/home/redesign'])
    // An older verdict asks again; a verdict on this tryIt answers it.
    expect(rows(mine('redesign', { tryIt, tryVerdict: { verdict: 'not-yet', at: at(5) } }))).toHaveLength(1)
    expect(rows(mine('redesign', { tryIt, tryVerdict: { verdict: 'good', at: at(11) } }))).toEqual([])
    expect(rows(mine('redesign', { tryIt }), { 'delivery/home/redesign': { verdict: 'good', tryAt: tryIt.at } })).toEqual([])
    expect(rows(mine('redesign', { tryIt }), { 'delivery/home/redesign': { verdict: 'good', tryAt: at(1) } })).toHaveLength(1)
    // Done items and running rows never show.
    expect(rows(mine('redesign', { tryIt, done: true }))).toEqual([])
    expect(rows(mine('redesign'))).toEqual([])
  })

  it('never lists twice what a Decide card covers, and counts toward the badge', () => {
    const item = mine('checkout', { tryIt, fromMessageId: 'merge1' })
    const covered = forYouRows(index([goal('pay', [item])]), { items: [card('approval:delivery:merge1', { kind: 'approval', managerId: 'delivery', goalId: 'pay', actionId: 'merge1' })] })
    expect(covered.tryIt).toEqual([])
    expect(forYouCount(covered)).toBe(1)
    const open = forYouRows(index([goal('pay', [item])]), { items: [] })
    expect(open.tryIt).toHaveLength(1)
    expect(forYouCount(open)).toBe(1)
  })

  it('leaves out a done goal', () => {
    expect(forYouRows(index([goal('home', [mine('a', { tryIt })], { status: 'done' })]), { items: [] }).tryIt).toEqual([])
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
    const goals = [
      goal('notes', [mine('drafted', { done: true, doneAt: at(25) })]),
      goal('search', [], { status: 'done', doneAt: at(40) } as Partial<GoalSummary>),
    ]
    const rows = digestRows(index(goals), runs, at(10))
    expect(rows.map((row) => [row.kind, row.title])).toEqual([
      ['goal', 'Goal done: search'],
      ['merged', 'Merged #2336 · Cache facet counts'],
      ['done', 'drafted'],
      ['done', 'done'],
    ])
  })
})
