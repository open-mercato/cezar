import { describe, expect, it } from 'vitest'
import type { GithubPrMergeState } from '@open-mercato/cezar-api-client'

import { checkCounts, mergeLabel, mergeNeighbour, primaryOf, queueGroupOf, reviewWords, statusRows, verdictOf, waitingReason, type MergeCardMessage, type StackEntry } from './merge-card-model'

const message = (patch: Partial<MergeCardMessage> = {}) => ({
  id: 'a1', seq: 1, at: '2026-12-04T08:00:00.000Z', kind: 'action', status: 'pending',
  action: { type: 'merge-pr', projectId: 'p', number: 42, title: 'Synthetic change', method: 'squash' },
  ...patch,
}) as MergeCardMessage
const check = (state: 'passing' | 'failing' | 'pending') => ({ name: `c-${state}`, state, required: true })
const live = (patch: Partial<GithubPrMergeState> = {}) => ({
  state: 'open', mergeable: 'mergeable', baseRef: 'main', headSha: 'a'.repeat(40), isDraft: false,
  reviewDecision: 'approved', checks: [check('passing')], methods: ['squash'], defaultMethod: 'squash', ...patch,
}) as unknown as GithubPrMergeState
const primary = (patch: Parameters<typeof primaryOf>[0] extends infer T ? Partial<T> : never = {}) =>
  primaryOf({ message: message(), phase: 'normal', live: live(), method: 'squash', deciding: false, ...patch })

describe('reviewWords', () => {
  const reviewer = (login: string, state: 'approved' | 'changes-requested' | 'commented' | 'waiting') => ({ login, state })
  const LONG = 'gadget-room-night-shift-reviewer'
  it.each([
    ['no reviewers', []],
    ['ola-k approved', [reviewer('ola-k', 'approved')]],
    ['ola-k asks for changes', [reviewer('ola-k', 'changes-requested')]],
    ['waiting for widget-team', [reviewer('widget-team', 'waiting'), reviewer('ola-k', 'commented')]],
    ['waiting for 2 reviews', [reviewer('widget-team', 'waiting'), reviewer('ola-k', 'waiting')]],
    ['ola-k commented', [reviewer('ola-k', 'commented')]],
    ['2 approved', [reviewer('ola-k', 'approved'), reviewer('sam-w', 'approved')]],
    ['1 of 2 approved', [reviewer('widget-team', 'waiting'), reviewer('sam-w', 'approved')]],
    ['1 asks for changes', [reviewer('sam-w', 'changes-requested'), reviewer('ola-k', 'approved')]],
    ['2 ask for changes', [reviewer('sam-w', 'changes-requested'), reviewer('ola-k', 'changes-requested')]],
    // A long nickname would hide the verdict on the card's one line.
    ['1 approved', [reviewer(LONG, 'approved')]],
    ['waiting for 1 review', [reviewer(LONG, 'waiting')]],
  ])('says %s', (words, reviewers) => { expect(reviewWords(reviewers)).toBe(words) })
})

describe('merge card model', () => {
  it('counts checks and tolerates a state with none', () => {
    expect(checkCounts([check('passing'), check('failing'), check('pending'), check('pending')])).toEqual({ passing: 1, failing: 1, pending: 2, total: 4 })
    expect(checkCounts(undefined)).toEqual({ passing: 0, failing: 0, pending: 0, total: 0 })
  })

  it('names the picked method on the button', () => {
    expect(mergeLabel('squash').label).toBe('Squash and merge')
    expect(mergeLabel('rebase').label).toBe('Rebase and merge')
    expect(mergeLabel('merge').label).toBe('Merge')
    expect(mergeLabel(undefined).label).toBe('Merge')
  })

  it('keeps the primary in one slot, and says what it does', () => {
    expect(primary()).toMatchObject({ kind: 'merge', label: 'Squash and merge' })
    expect(primary({ live: live({ checks: [check('pending')] }) })).toMatchObject({ kind: 'merge-now', label: 'Squash now' })
    expect(primary({ live: live({ reviewDecision: 'review-required' }) })).toMatchObject({ kind: 'merge-now' })
    expect(primary({ live: live({ checks: [check('failing')] }) })).toMatchObject({ kind: 'merge-anyway', label: 'Squash anyway' })
    expect(primary({ live: live({ isDraft: true }) })).toMatchObject({ kind: 'github' })
    expect(primary({ phase: 'conflict' })).toMatchObject({ kind: 'resolve', label: 'Resolve conflicts', tone: 'conflict' })
    expect(primary({ phase: 'failed' })).toMatchObject({ kind: 'retry-resolve', label: 'Try again' })
    expect(primary({ phase: 'fork' })).toMatchObject({ kind: 'github' })
    expect(primary({ phase: 'resolving' })).toMatchObject({ kind: 'busy', label: 'Resolving…', methodable: true })
    expect(primary({ phase: 'resolved-auto' })).toMatchObject({ kind: 'cancel-auto' })
    expect(primary({ deciding: true })).toMatchObject({ kind: 'busy', label: 'Merging…' })
    expect(primary({ message: message({ mergeError: { reason: 'r', at: 'x' } }) })).toMatchObject({ kind: 'merge', label: 'Retry merge' })
    expect(primary({ message: message({ status: 'done' }) })).toMatchObject({ kind: 'result', label: 'Merged' })
    expect(primary({ message: message({ status: 'done', mergeOutcome: 'queued' }) })).toMatchObject({ kind: 'result', label: 'In the merge queue' })
  })

  it('reads four rows, with colour only on a problem', () => {
    const rows = statusRows({ live: live({ checks: [check('pending'), check('passing')], reviewDecision: 'review-required' }), phase: 'normal', head: { moved: true, newCommits: 2 }, pinned: true })
    expect(rows.map((row) => [row.key, row.value, row.tone])).toEqual([
      ['checks', '1 running', 'pending'],
      ['review', 'Required', 'pending'],
      ['base', 'Merges cleanly', 'success'],
      ['since', '2 new commits', 'conflict'],
    ])
    expect(rows[2]!.label).toBe('Base · main')
    expect(statusRows({ live: undefined, phase: 'normal', head: undefined, pinned: false }).map((row) => row.value)).toEqual(['Checking…', 'Checking…', 'Checking…', 'Latest at merge'])
    // The chip already cleared a stale "conflicting": no conflict on the row before the re-read.
    expect(statusRows({ live: live({ mergeable: 'conflicting' }), phase: 'normal', head: undefined, pinned: false })[2]!.value).toBe('Checking…')
  })

  it('says the verdict in the pill', () => {
    expect(verdictOf({ message: message(), phase: 'normal', live: live(), chip: undefined }).label).toBe('Ready to merge')
    expect(verdictOf({ message: message(), phase: 'normal', live: live({ checks: [check('failing'), check('failing')] }), chip: undefined }).label).toBe('2 checks failing')
    expect(verdictOf({ message: message(), phase: 'normal', live: undefined, chip: 'checks-pending' }).label).toBe('CI running')
    expect(verdictOf({ message: message({ mergeError: { reason: 'Blocked: conflicts', at: 'x' } }), phase: 'normal', live: live(), chip: undefined }).label).toBe('Blocked: conflicts')
    expect(verdictOf({ message: message({ status: 'done' }), phase: 'normal', live: undefined, chip: undefined }).label).toBe('Merged')
  })

  it('says why merging now is early', () => {
    expect(waitingReason(live({ checks: [check('pending'), check('pending')], reviewDecision: 'review-required' }))).toBe('2 checks still running · a review is still required')
    expect(waitingReason(live())).toBeUndefined()
  })

  it('files a queued PR under Ready, Needs you or Waiting', () => {
    expect(queueGroupOf('ready', false)).toBe('ready')
    expect(queueGroupOf('ready', true)).toBe('needs-you')
    expect(queueGroupOf('checks-failing', false)).toBe('needs-you')
    expect(queueGroupOf('checks-pending', false)).toBe('waiting')
  })

  it('never calls a check with no result passed', () => {
    const unknown = { name: 'c-unknown', state: 'unknown', required: true }
    const [checks] = statusRows({ live: live({ checks: [check('passing'), unknown] as never }), phase: 'normal', head: undefined, pinned: false })
    expect([checks!.value, checks!.tone]).toEqual(['1 of 2 passed', 'neutral'])
  })

  it('says Draft on the last row, unless new commits need it', () => {
    const last = (head?: { moved: true; newCommits: number }) => statusRows({ live: live({ isDraft: true }), phase: 'normal', head, pinned: true })[3]!
    expect([last().label, last().value]).toEqual(['Pull request', 'Draft'])
    expect(last({ moved: true, newCommits: 1 }).value).toBe('1 new commit')
  })

  it('holds back Ready to merge for new commits and an unsettled merge state', () => {
    const pill = (patch: Partial<Parameters<typeof verdictOf>[0]>) => verdictOf({ message: message(), phase: 'normal', live: live(), chip: undefined, ...patch }).label
    expect(pill({ head: { moved: true, newCommits: 3 } })).toBe('3 new commits')
    expect(pill({ head: { moved: false } })).toBe('Ready to merge')
    expect(pill({ live: live({ mergeable: 'unknown' }) })).toBe('Checking…')
  })

  it('reads the PR chip until the merge state lands, so an early click still asks', () => {
    expect(primary({ live: undefined, chip: 'checks-pending' })).toMatchObject({ kind: 'merge-now' })
    expect(primary({ live: undefined, chip: 'checks-failing' })).toMatchObject({ kind: 'merge-anyway' })
    expect(primary({ live: undefined, chip: 'draft' })).toMatchObject({ kind: 'github' })
    expect(primary({ chip: 'checks-pending' })).toMatchObject({ kind: 'merge' })
    expect(primary({ live: live({ reviewDecision: 'changes-requested' }) })).toMatchObject({ kind: 'merge-anyway' })
  })

  it('picks only the immediate merge neighbour and wraps at the ends', () => {
    const stack: StackEntry[] = [
      { id: 'm1', kind: 'merge', projectId: 'p', number: 10, headSha: 'a'.repeat(40) },
      { id: 'r1', kind: 'review', label: 'Review #11', number: 11, status: 'Needs your answer' },
      { id: 'm2', kind: 'merge', projectId: 'p', number: 12 },
    ]
    expect(mergeNeighbour(stack, 'm1', 1)).toBeUndefined()
    expect(mergeNeighbour(stack, 'm1', -1)?.id).toBe('m2')
    expect(mergeNeighbour(stack, 'r1', 1)?.id).toBe('m2')
    expect(mergeNeighbour(stack, 'm2', 1)?.id).toBe('m1')
    expect(mergeNeighbour([stack[0]!], 'm1', 1)).toBeUndefined()
    expect(mergeNeighbour(stack, 'missing', 1)).toBeUndefined()
  })
})
