import type { AttentionItem, GoalSummary, GoalTaskEntry, QuestionItem } from '@open-mercato/cezar-api-client'
import { describe, expect, it } from 'vitest'

import { needYouLabel } from './goal-branch-needs'
import { phoneGoals, phoneQuestions } from './phone-questions'

const at = '2026-12-03T11:00:00Z'
/** A synthetic settled branch, no PR yet. */
const task = (runId: string, patch: Partial<GoalTaskEntry> = {}): GoalTaskEntry => ({
  projectId: 'p', runId, linkedAt: at, title: `Branch ${runId}`, status: 'review', taskState: 'done', workflow: 'quick-task',
  branch: `cez/${runId}`, hasBranchChanges: true, lastActivityAt: at, createdAt: at, ...patch,
})
const workspace = { id: 'm', followedTasks: [] }
const goal = (id: string, patch: Partial<GoalSummary> = {}): GoalSummary => ({
  id, managerId: workspace.id, title: id, kind: 'once', status: 'active', createdAt: at, updatedAt: at,
  taskCount: 0, activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0,
  effectiveMergeProposals: 'card', taskRefs: [], routineRefs: [], ...patch,
})
const question = (id: string): QuestionItem => ({
  key: `m:m:${id}`, source: { kind: 'manager', managerId: 'm', name: 'Paper Studio' }, askedAt: at, older: false,
  questions: [{ header: 'Finish', question: 'Which finish?', options: [{ label: 'Matte' }, { label: 'Gloss' }] }],
})
const ambient = (kind: AttentionItem['kind']): AttentionItem => ({ key: kind, kind, since: at, title: kind, counted: true, managerId: 'm' })

describe('phone Questions', () => {
  it('includes exact goal questions, workspace decisions and real approvals, without ambient waits', () => {
    const approval = { ...ambient('approval'), key: 'approval:m:action', actionId: 'action', since: '2026-12-03T11:01:00Z' }
    const finish = goal('paper', { attention: { unread: false, tasks: [], pullRequests: [], decisions: [],
      openCards: { questions: 1, approvals: 0, messageIds: ['finish'] } } })
    const background = [ambient('task'), ambient('review'), ambient('failed'), ambient('message')]
    expect(phoneQuestions(workspace, [finish], background, [])).toEqual([])
    expect(phoneQuestions(workspace, [finish], [...background, approval], [question('finish'), question('scope')]).map((card) => card.href))
      .toEqual(['/ws/m/goals/paper#decision-finish', '/ws/m/chat#decision-scope', '/ws/m/chat#decision-action'])
  })

  it('folds a live relay into its goal card and preserves the exact task request when there is no relay', () => {
    const linkedGoal = goal('paper', { attention: { unread: false, tasks: [{ projectId: 'p', runId: 'r' }], pullRequests: [], decisions: [],
      openCards: { questions: 1, approvals: 0, messageIds: ['relay'] } } })
    const relay = question('relay')
    const task: QuestionItem = { ...relay, key: 'r:p:r:request', source: { kind: 'task', projectId: 'p', runId: 'r', title: 'Paper', status: 'waiting' } }
    expect(phoneQuestions(workspace, [linkedGoal], [], [{ ...task, linked: { key: relay.key, source: relay.source } }]))
      .toEqual([{ id: task.key, goalId: 'paper', href: '/ws/m/goals/paper#decision-relay' }])
    expect(phoneQuestions(workspace, [linkedGoal], [], [task])[0]?.href)
      .toBe('/ws/m/goals/paper/tasks/p/r#ask-request')
  })

  it('opens a goal-keyed card in its own goal even before the goal summary projects it, once (item-cfec0d)', () => {
    const footerGoal = goal('print-run', { attention: { unread: false, tasks: [], pullRequests: [], decisions: [],
      openCards: { questions: 1, approvals: 0, messageIds: ['footer'] } } })
    const footer: QuestionItem = { ...question('footer'), key: 'm:m:footer:print-run', goalId: 'print-run', goalTitle: 'Print run' }
    const rollout: QuestionItem = { ...question('rollout'), key: 'm:m:rollout:paper', goalId: 'paper' }
    expect(phoneQuestions(workspace, [footerGoal, goal('paper')], [], [footer, rollout]))
      .toEqual([
        { id: footer.key, goalId: 'print-run', href: '/ws/m/goals/print-run#decision-footer' },
        { id: rollout.key, goalId: 'paper', href: '/ws/m/goals/paper#decision-rollout' },
      ])
    // Without an inbox read the attention row and the goal projection name one card, not two.
    const row: AttentionItem = { ...ambient('question'), key: `question:${footer.key}`, questionKey: footer.key, goalId: 'print-run' }
    expect(phoneQuestions(workspace, [footerGoal], [row], undefined).map((card) => card.id)).toEqual([footer.key])
  })

  it('rejects settled cards, closed task relays and questions outside the workspace', () => {
    const settled = { ...ambient('question'), questionKey: 'm:m:settled', settled: { why: 'overtaken' as const, detail: 'Replaced' } }
    const closedRelay: QuestionItem = { ...question('relay'), about: [{ task: 'p/r', ask: 'request' }] }
    const other = { ...question('other'), key: 'm:other:other' }
    expect(phoneQuestions(workspace, [], [settled], [question('settled'), closedRelay, other])).toEqual([])
  })

  it('keeps quiet but open questions and excludes dismissed cards from exact fallback targets', () => {
    const quiet = { ...ambient('question'), questionKey: 'm:m:quiet', settled: { why: 'quiet' as const, detail: 'Older question' } }
    const approval = { ...ambient('approval'), key: 'approval:m:action', actionId: 'action' }
    const dismissed = new Set([approval.key])
    const hrefs = (open?: QuestionItem[]) => phoneQuestions(workspace, [], [quiet, approval], open, [], dismissed).map((card) => card.href)
    expect(hrefs([{ ...question('quiet'), older: true }])).toEqual(['/ws/m/chat#decision-quiet'])
    expect(hrefs()).toEqual(['/ws/m/chat#decision-quiet'])
  })
})

describe('phone home goals', () => {
  it('puts questions first, then sorts by activity, including older work that remains open', () => {
    const current = [goal('recent'), goal('open-work', { updatedAt: '2025-01-01' }),
      goal('question', { updatedAt: '2025-01-01' }), goal('old', { updatedAt: '2025-01-01' }), goal('done', { status: 'done' })]
    const tasks = { 'open-work': [task('r1', { taskState: 'waiting_on_you' })] }
    expect(phoneGoals(current, [{ id: 'ask', href: '/x', goalId: 'question' }], Date.parse(at), false, tasks).map(({ goal }) => goal.id))
      .toEqual(['question', 'recent', 'open-work'])
    expect(phoneGoals(current, [], Date.parse(at), true).map(({ goal }) => goal.id)).toContain('old')
  })
})

describe('"N need you"', () => {
  const needYou = (tasks: GoalTaskEntry[]) => phoneGoals([goal('g')], [], Date.parse(at), true, { g: tasks })[0]!.needYou

  it('counts the branches whose next step is the user\'s', () => {
    expect(needYou([
      task('waiting', { taskState: 'waiting_on_you' }),
      task('failing', { prNumber: 4, prStatus: 'checks-failing' }),
      task('no-pr'),
      task('working', { status: 'running', taskState: 'in_progress' }),
      task('merged', { prNumber: 5, prStatus: 'merged' }),
    ])).toBe(3)
    expect(needYouLabel(3)).toBe('3 need you')
    expect(needYouLabel(1)).toBe('1 needs you')
  })

  it('says nothing when no branch needs the user, or a branch is known empty', () => {
    expect(needYou([task('working', { status: 'running', taskState: 'in_progress' }), task('empty', { hasBranchChanges: false })])).toBe(0)
    expect(needYouLabel(0)).toBeUndefined()
  })
})
