import { describe, expect, it } from 'vitest'

import { itemNextStep } from './goal-item-next-step'
import type { WhatsLeftItem } from './goal-whats-left'

const scope = { workspaceId: 'ws', goalId: 'reviews' }
const prUrl = 'https://github.com/example/sample/pull/42'
const task = { projectId: 'sample', runId: 'review-1' }
const routineItem = (routine: Partial<NonNullable<WhatsLeftItem['routine']>>, patch: Partial<WhatsLeftItem> = {}): WhatsLeftItem => ({
  id: 'routine:pr:1', title: 'Review PR 42', done: routine.state === 'done', task,
  routine: { id: 'routine:pr:1', title: 'Review PR 42', state: 'open', task, subject: { kind: 'pr', number: 42, url: prUrl }, ...routine },
  pr: { projectId: 'sample', number: 42, url: prUrl },
  ...patch,
})

describe('an expanded checklist item’s next step (item-57061c)', () => {
  it('says the review is posted and opens that review on the PR', () => {
    const review = `${prUrl}#pullrequestreview-7`
    expect(itemNextStep(routineItem({ state: 'done', resultUrl: review }), undefined, undefined, scope))
      .toEqual({ text: 'Review posted', action: { label: 'Open PR', href: review, external: true } })
  })

  it('says a review settled with Don’t post had nothing to post, or still needs a decision', () => {
    expect(itemNextStep(routineItem({ state: 'done', reviewNotPosted: 'nothing-to-post' }), undefined, undefined, scope))
      .toEqual({ text: 'Reviewed, nothing to post', action: { label: 'Open PR', href: prUrl, external: true } })
    expect(itemNextStep(routineItem({ state: 'open', reviewNotPosted: 'needs-decision' }), undefined, 'review-required', scope))
      .toEqual({ text: 'Not posted, still needs a decision', action: { label: 'Open PR', href: prUrl, external: true } })
    // A PR that merged since says so.
    expect(itemNextStep(routineItem({ state: 'done', reviewNotPosted: 'nothing-to-post', prOutcome: 'merged' }), undefined, undefined, scope).text).toBe('Merged')
  })

  it('points a waiting item at its decision', () => {
    const decisionHref = '/ws/ws/goals/reviews#decision-card'
    expect(itemNextStep(routineItem({ state: 'awaiting-you' }, { decisionHref }), undefined, undefined, scope))
      .toEqual({ text: 'Waiting on you', action: { label: 'Open decision', href: decisionHref } })
  })

  it('names who the PR waits on, and that it merged', () => {
    expect(itemNextStep(routineItem({ prOutcome: 'changes-requested' }), undefined, undefined, scope))
      .toEqual({ text: 'Waiting on the author', action: { label: 'Open PR', href: prUrl, external: true } })
    expect(itemNextStep(routineItem({ state: 'done', prOutcome: 'merged', resultUrl: prUrl }), undefined, undefined, scope).text).toBe('Merged')
  })

  it('opens the task while it works or failed', () => {
    expect(itemNextStep(routineItem({ state: 'working' }), undefined, undefined, scope))
      .toEqual({ text: 'Being worked on', action: { label: 'Open task', href: '/ws/ws/goals/reviews/tasks/sample/review-1' } })
    const merge: WhatsLeftItem = { id: 'pr:sample#9', title: 'Merge it', done: false, href: '/ws/ws/goals/reviews/tasks/sample/fix', linkedTaskState: 'failed' }
    expect(itemNextStep(merge, undefined, undefined, scope)).toEqual({
      text: 'Failed · open the task to retry or drop it', action: { label: 'Open task', href: '/ws/ws/goals/reviews/tasks/sample/fix' },
    })
  })
})
