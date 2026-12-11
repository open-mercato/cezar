import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import type { GoalRoutineItem, GoalSummary } from '@open-mercato/cezar-api-client'

import { todoNeedsYou } from '../todos-model'
import { caughtUpLine, GoalNeedsYouLine, needsYouEntries, needsYouLabel, needsYouSentence } from './goal-needs-you'
import { deriveWhatsLeftItems } from './goal-whats-left'

const prUrl = (number: number) => `https://github.com/acme/shop/pull/${number}`
const row = (id: string, title: string, state: GoalRoutineItem['state'], extra: Partial<GoalRoutineItem> = {}): GoalRoutineItem =>
  ({ id, title, state, ...extra })
// A routine goal shaped like the reported one: approved, closed, answered, skipped and truly pending rows (item-226b11).
const goal = {
  id: 'g', title: 'Review PRs', status: 'active', routineCount: 1, taskRefs: [],
  attention: { unread: false, tasks: [], pullRequests: [], decisions: [], openCards: { questions: 0, approvals: 0, messageIds: [] } },
  routineItems: [
    row('approved', 'Review PR 23579', 'done', { prOutcome: 'approved', task: { projectId: 'p', runId: 'a' }, subject: { kind: 'pr', number: 23579, url: prUrl(23579) } }),
    row('closed', 'Post the approval on 22948', 'done', { evidence: 'closed', resultUrl: prUrl(22948) }),
    row('answered', 'Post this review on PR #23632?', 'done', { task: { projectId: 'p', runId: 'b' } }),
    row('pending-card', 'Post your review of PR 23713', 'awaiting-you', {
      task: { projectId: 'p', runId: 'c' }, subject: { kind: 'pr', number: 23713, url: prUrl(23713) }, decision: { kind: 'goal-message', messageId: 'card-1' },
    }),
    row('pending-post', 'Post the approval with the coverage comment on 22426', 'open', { evidence: 'still requested', resultUrl: prUrl(22426), messageId: 'job-1' }),
    row('working', 'Review PR 23800', 'working', { task: { projectId: 'p', runId: 'd' }, subject: { kind: 'pr', number: 23800 } }),
  ],
} as unknown as GoalSummary
const scope = { workspaceId: 'w', goalId: 'g' }

describe('what needs you on a routine goal', () => {
  const open = deriveWhatsLeftItems(goal, [], undefined, scope).filter((item) => !item.done)

  it('names only the truly pending rows, each opening its card', () => {
    expect(needsYouEntries(open, goal, scope)).toEqual([
      { id: 'pending-card', label: 'post #23713', href: '/ws/w/goals/g#decision-card-1' },
      { id: 'pending-post', label: 'post #22426', href: '/ws/w/goals/g#message-job-1' },
    ])
    expect(needsYouSentence(needsYouEntries(open, goal, scope))).toBe('2 things need you: post #23713, post #22426')
  })

  it('agrees with the bold rows and stays within the header’s “N left”', () => {
    const bold = open.filter((item) => todoNeedsYou(item, goal))
    expect(needsYouEntries(open, goal).map((entry) => entry.id)).toEqual(bold.map((item) => item.id))
    expect(open).toHaveLength(3)
  })

  it('says “All caught up” when every pending row is settled', () => {
    const settled = { ...goal, routineItems: goal.routineItems!.map((item) => ({ ...item, state: 'done' as const })) }
    render(<MemoryRouter><GoalNeedsYouLine items={deriveWhatsLeftItems(settled, [], undefined, scope).filter((item) => !item.done)} goal={settled} /></MemoryRouter>)
    expect(screen.getByText('All caught up')).toBeTruthy()
  })

  it('links each label to its card', () => {
    render(<MemoryRouter><GoalNeedsYouLine items={open} goal={goal} /></MemoryRouter>)
    expect(screen.getByRole('link', { name: 'post #23713' }).getAttribute('href')).toBe('/ws/w/goals/g#decision-card-1')
  })

  it('shortens a row to a verb and its PR, else its title', () => {
    expect(needsYouLabel({ id: 'a', title: 'Reply to the task on PR 23331', done: false, routine: row('a', 'x', 'awaiting-you', { subject: { kind: 'pr', number: 23331 } }) })).toBe('reply on #23331')
    expect(needsYouLabel({ id: 'b', title: 'Which reviews should start?', done: false })).toBe('which reviews should start?')
    expect(needsYouLabel({ id: 'c', title: 'Reply to the task on PR 105', done: false })).toBe('reply on #105')
  })

  it('counts a failed review post as a step the user checks (item-e188be)', () => {
    const failed = row('failed-post', 'Posting your review of PR 17000 failed: check it on GitHub, then retry or dismiss', 'failed', {
      task: { projectId: 'p', runId: 'e' }, subject: { kind: 'pr', number: 17000, url: prUrl(17000) }, needsYou: true,
    })
    const withFailed = { ...goal, routineItems: [failed] } as GoalSummary
    const items = deriveWhatsLeftItems(withFailed, [], undefined, scope).filter((item) => !item.done)
    expect(needsYouEntries(items, withFailed).map((entry) => entry.label)).toEqual(['check the failed post on #17000'])
  })

  it('says “All caught up · next run …” in plain words when nothing is left (item-e188be)', () => {
    const now = new Date(2026, 11, 10, 15, 0)
    expect(caughtUpLine(undefined, now)).toBe('All caught up')
    const time = (at: Date) => at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    const tonight = new Date(2026, 11, 10, 18, 30)
    expect(caughtUpLine(tonight.toISOString(), now)).toBe(`All caught up · next run at ${time(tonight)}`)
    const tomorrow = new Date(2026, 11, 11, 9, 0)
    expect(caughtUpLine(tomorrow.toISOString(), now)).toBe(`All caught up · next run tomorrow at ${time(tomorrow)}`)
  })
})
