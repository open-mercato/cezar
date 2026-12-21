import type { AttentionItem } from '@open-mercato/cezar-api-client'
import { describe, expect, it } from 'vitest'

import { itemHref } from '@/routes/now/now-attention-model'
import { newViewHref, nowDecisionFocusKey, nowItemHref } from './now-decision-target'

const item = (fields: Partial<AttentionItem>): AttentionItem => ({
  key: 'question:m:delivery:msg-28',
  kind: 'question',
  title: 'What should ship?',
  since: '2026-12-03T12:00:00Z',
  counted: true,
  managerId: 'delivery',
  questionKey: 'm:delivery:msg-28',
  ...fields,
})

describe('newViewHref (the new view’s Now rows)', () => {
  it('opens tasks as new-view tasks, with their sub-page and hash', () => {
    expect(newViewHref('/p/api/tasks/r1/changes')).toBe('/w/tasks/api/r1/changes')
    expect(newViewHref('/p/api/tasks/r1#reply')).toBe('/w/tasks/api/r1#reply')
  })
  it('answers the workspace chat’s items on Now for that workspace', () => {
    expect(newViewHref('/manager/delivery')).toBe('/w/now?ws=delivery')
    expect(newViewHref('/manager/delivery#decision-m1')).toBe('/w/now?ws=delivery')
    expect(newViewHref('/manager/approvals')).toBe('/w/now')
  })
})

describe('Now decision destinations', () => {
  it('uses the goal and exact message id for a goal-linked manager question', () => {
    const goalQuestion = item({ goalId: 'ship-checkout', questionKey: 'm:delivery:message / 28' })
    expect(nowItemHref(goalQuestion)).toBe('/ws/delivery/goals/ship-checkout#decision-message%20%2F%2028')
    expect(nowItemHref(goalQuestion, true)).toBe('/ws/delivery/goals/ship-checkout#decision-message%20%2F%2028')
    expect(itemHref(goalQuestion)).toBe('/manager/delivery#decision-message%20%2F%2028')
  })

  it('opens a goal-chat question at its exact card, keyed with its goal (item-cfec0d)', () => {
    const keyed = item({ key: 'question:m:delivery:msg-31:ship-checkout', questionKey: 'm:delivery:msg-31:ship-checkout', goalId: 'ship-checkout', goalTitle: 'Ship checkout' })
    expect(nowItemHref(keyed)).toBe('/ws/delivery/goals/ship-checkout#decision-msg-31')
    expect(nowItemHref(keyed, true)).toBe('/ws/delivery/goals/ship-checkout#decision-msg-31')
  })

  it('opens a workspace message in its goal, else the workspace', () => {
    const message = item({ kind: 'message', key: 'message:delivery:m9', questionKey: undefined })
    expect(nowItemHref(message)).toBe('/ws/delivery/chat')
    expect(nowItemHref({ ...message, goalId: 'ship-checkout' }, true)).toBe('/ws/delivery/goals/ship-checkout')
  })

  it('opens a workspace decision directly in phone chat', () => {
    expect(nowItemHref(item({}), true)).toBe('/ws/delivery/chat#decision-msg-28')
    expect(nowItemHref(item({ kind: 'approval', actionId: 'action' }), true)).toBe('/ws/delivery/chat#decision-action')
  })

  it.each(['merge-proposal', 'move-proposal'])('uses the approval message id for %s', (actionId) => {
    const approval = item({ kind: 'approval', goalId: 'ship-checkout', actionId })
    expect(nowItemHref(approval)).toBe(`/ws/delivery/goals/ship-checkout#decision-${actionId}`)
    expect(itemHref(approval)).toBe('/manager/approvals')
  })

  it('scopes Now and round-trips the exact workspace question key', () => {
    const question = item({ managerId: 'docs & design', key: 'question:m:docs & design:reply%2Fnew' })
    const url = new URL(nowItemHref(question), 'http://localhost')
    expect(url.pathname).toBe('/w/now')
    expect(url.searchParams.get('ws')).toBe('docs & design')
    expect(nowDecisionFocusKey(url.hash)).toBe(question.key)
    expect(nowDecisionFocusKey('#decision-msg-28')).toBeNull()
    expect(nowDecisionFocusKey('#now-decision-')).toBeNull()
  })

  it('falls back to the exact workspace row when the goal message cannot be identified safely', () => {
    expect(nowItemHref(item({ goalId: 'ship-checkout', questionKey: 'm:another-manager:msg-28' })))
      .toBe('/w/now?ws=delivery#now-decision-question%3Am%3Adelivery%3Amsg-28')
  })

  it('focuses a workspace approval without changing its Classic destination', () => {
    const approval = item({ kind: 'approval', key: 'approval:delivery:job', actionId: 'job' })
    expect(nowItemHref(approval)).toBe('/w/now?ws=delivery#now-decision-approval%3Adelivery%3Ajob')
    expect(itemHref(approval)).toBe('/manager/approvals')
  })

  it('preserves task questions, replies and review changes', () => {
    const task = { managerId: undefined, projectId: 'storefront', runId: 'run 1' }
    expect(nowItemHref(item(task))).toBe('/w/tasks/storefront/run%201#ask')
    expect(nowItemHref(item({ ...task, kind: 'task' }))).toBe('/w/tasks/storefront/run%201#reply')
    expect(nowItemHref(item({ ...task, kind: 'review' }))).toBe('/w/tasks/storefront/run%201/changes')
  })
})
