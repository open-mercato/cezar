import { describe, expect, it } from 'vitest'
import type { RunIndexEntry } from '@open-mercato/cezar-api-client'

import { agentLine, buildTaskNodes, codeChangeOf, dayLabel, groupByDay, liveTaskNote, mergeStatuses, prStateOf, treeNeedsYou } from './all-tasks-model'

/** A sign-in park: the wait that still needs the user (a turn-end park is off, `isOffPark`). */
const SIGN_IN = { kind: 'auth' as const, provider: 'claude' as const, profileId: 'main', at: '2026-07-14T05:00:00.000Z' }


const run = (id: string, extra: Partial<RunIndexEntry> = {}): RunIndexEntry => ({
  projectId: 'shop', id, title: `Synthetic ${id}`, status: 'done', taskState: 'done', archived: false, workflow: 'quick-task',
  createdAt: '2026-12-11T09:00:00.000Z', lastActivityAt: '2026-12-11T09:00:00.000Z', ...extra,
})
const names = new Map<string, string>()

describe('buildTaskNodes', () => {
  const page = [
    run('lead', { lastActivityAt: '2026-12-11T09:00:00.000Z' }),
    run('kid-a', { lastActivityAt: '2026-12-11T09:03:00.000Z', dispatch: { rootRunId: 'lead', parentRunId: 'lead' } }),
    run('kid-b', { status: 'failed', taskState: 'failed', title: 'Fix flaky coupon test', lastActivityAt: '2026-12-11T09:06:00.000Z', dispatch: { rootRunId: 'lead', parentRunId: 'kid-a' } }),
    run('solo', { lastActivityAt: '2026-12-11T08:00:00.000Z' }),
  ]

  it('folds children under their top-level ancestor and orders by the tree\'s newest activity', () => {
    const nodes = buildTaskNodes(page, { tab: 'all', q: '', projectNames: names })
    expect(nodes.map((node) => node.run.id)).toEqual(['lead', 'solo'])
    expect(nodes[0]!.children.map((child) => [child.run.id, child.depth])).toEqual([['kid-a', 1], ['kid-b', 2]])
    expect(nodes[0]!.lastAt).toBe('2026-12-11T09:06:00.000Z')
    expect(nodes[0]!.forcedOpen).toBe(false)
  })

  it('opens a tree on its own when a narrowing tab or a search matches a child', () => {
    const failed = buildTaskNodes(page, { tab: 'failed', q: '', projectNames: names })
    expect(failed[0]!.forcedOpen).toBe(true)
    expect(failed[0]!.childHits.map((child) => child.run.id)).toEqual(['kid-b'])
    const searched = buildTaskNodes(page, { tab: 'all', q: 'coupon', projectNames: names })
    expect(searched[0]!.forcedOpen).toBe(true)
  })
})

describe('code changes', () => {
  it('maps forge statuses to the five PR states and reads CI from the index', () => {
    expect(prStateOf('review-required')).toBe('review')
    expect(prStateOf('changes-requested')).toBe('changes')
    expect(prStateOf('checks-failing')).toBe('open')
    expect(prStateOf('merged')).toBe('merged')
    const statuses = mergeStatuses([
      { referenceStatuses: { shop: { prs: { 12: 'checks-pending' }, issues: {} } } },
      { referenceStatuses: { shop: { prs: { 13: 'merged' }, issues: {}, prChecks: { 12: 'failing' } } } },
    ])
    expect(codeChangeOf(run('a', { prNumber: 12 }), statuses)).toMatchObject({ number: 12, pr: 'open', ci: 'failing' })
    expect(codeChangeOf(run('b', { prNumber: 13 }), statuses)).toMatchObject({ number: 13, pr: 'merged' })
    expect(codeChangeOf(run('b', { prNumber: 13 }), statuses).ci).toBeUndefined()
    expect(codeChangeOf(run('c', { branch: 'cez/abc' }), statuses).number).toBeUndefined()
  })
})

describe('labels', () => {
  it('groups by day with Today and Yesterday', () => {
    const now = new Date('2026-12-11T15:00:00')
    expect(dayLabel('2026-12-11T09:00:00', now)).toBe('Today')
    expect(dayLabel('2026-12-10T09:00:00', now)).toBe('Yesterday')
    expect(groupByDay(['2026-12-11T09:00:00', '2026-12-11T08:00:00', '2026-12-10T08:00:00'], (at) => at, now).map((group) => [group.day, group.items.length])).toEqual([['Today', 2], ['Yesterday', 1]])
  })

  it('names the agent account and model, falling back to the runner', () => {
    expect(agentLine({ agentProfileName: 'Work', runner: 'claude', model: 'opus' })).toBe('Work · opus')
    expect(agentLine({ runner: 'codex', actualModel: 'gpt-x' })).toBe('Codex · gpt-x')
    expect(agentLine({})).toBeUndefined()
  })
})

describe('review fixes', () => {
  it('orders by instant, not by ISO text (offsets and precision)', () => {
    const nodes = buildTaskNodes([
      // 10:30 at +02:00 is 08:30Z: older than 09:00Z, though its text sorts higher.
      run('offset', { lastActivityAt: '2026-12-11T10:30:00+02:00' }),
      run('zulu', { lastActivityAt: '2026-12-11T09:00:00Z' }),
    ], { tab: 'all', q: '', projectNames: names })
    expect(nodes.map((node) => node.run.id)).toEqual(['zulu', 'offset'])
  })

  it('lifts a tree whose child waits on the user', () => {
    const [node] = buildTaskNodes([
      run('lead', { status: 'running', taskState: 'in_progress' }),
      run('kid', { status: 'waiting', parked: SIGN_IN, taskState: 'waiting_on_you', dispatch: { rootRunId: 'lead', parentRunId: 'lead' } }),
    ], { tab: 'needs', q: '', projectNames: names })
    expect(treeNeedsYou(node!)).toBe(true)
    expect(node!.childHits.map((child) => child.run.id)).toEqual(['kid'])
  })

  it('keeps a PR on another repository away from this project\'s status', () => {
    const statuses = { shop: { prs: { 9: 'merged' as const }, issues: {} } }
    const own = codeChangeOf(run('own', { prNumber: 9 }), statuses, 'https://github.com/acme/shop')
    expect(own).toMatchObject({ number: 9, pr: 'merged', url: 'https://github.com/acme/shop/pull/9' })
    const other = codeChangeOf(run('other', { prRefs: [{ number: 9, url: 'https://github.com/other/lib/pull/9', origin: 'created', at: '2026-12-11T09:00:00Z' }] }), statuses, 'https://github.com/acme/shop')
    expect(other.number).toBe(9)
    expect(other.pr).toBe('open')
  })

  it('compares repositories case-insensitively, as the server does', () => {
    const statuses = { shop: { prs: { 9: 'merged' as const }, issues: {} } }
    const row = codeChangeOf(run('mixed', { prRefs: [{ number: 9, url: 'https://github.com/Acme/Shop/pull/9', origin: 'created', at: '2026-12-11T09:00:00Z' }] }), statuses, 'https://github.com/acme/shop')
    expect(row.pr).toBe('merged')
  })

  it('lets the first, freshest page win when pages disagree about a status', () => {
    const merged = mergeStatuses([
      { referenceStatuses: { shop: { prs: { 9: 'merged' }, issues: {}, prChecks: { 9: 'passing' } } } },
      { referenceStatuses: { shop: { prs: { 9: 'ready', 10: 'draft' }, issues: {}, prChecks: { 9: 'pending' } } } },
    ])
    expect(merged.shop!.prs).toEqual({ 9: 'merged', 10: 'draft' })
    expect(merged.shop!.prChecks).toEqual({ 9: 'passing' })
  })

  it('names a legacy claude-cli runner Claude', () => {
    expect(agentLine({ runner: 'claude-cli' as never, model: 'opus' })).toBe('Claude · opus')
  })
})

describe('liveTaskNote', () => {
  const running = (extra: Partial<RunIndexEntry> = {}) => ({ run: run('r', { status: 'running', taskState: 'in_progress', ...extra }), state: 'in_progress' as const })
  const queued = { run: run('q', { status: 'queued', taskState: 'queued' }), state: 'queued' as const }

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
