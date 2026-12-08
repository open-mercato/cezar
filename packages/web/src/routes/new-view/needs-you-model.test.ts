import { describe, expect, it } from 'vitest'
import type { AttentionItem, GoalChecklistUserItem, GoalSummary, ManagerSummary } from '@open-mercato/cezar-api-client'

import { needsYouRows } from './needs-you-model'

const ws = (id: string) => ({ id, name: id, projects: 'all', followedTasks: [] }) as unknown as ManagerSummary
const mine = (id: string, extra: Partial<GoalChecklistUserItem> = {}): GoalChecklistUserItem => ({ id, title: id, done: false, ...extra })
const goal = (id: string, items: GoalChecklistUserItem[], decisions: string[] = []) =>
  ({
    id, title: id, status: 'active', taskRefs: [], checklist: { mine: items },
    attention: { unread: false, tasks: [], pullRequests: [], decisions: decisions.map((messageId) => ({ messageId, kind: 'question', title: 'q' })) },
  }) as unknown as GoalSummary
const card = (key: string, extra: Partial<AttentionItem> = {}): AttentionItem =>
  ({ key, kind: 'approval', title: key, since: new Date().toISOString(), counted: true, ...extra })

const index = (goals: GoalSummary[]) => ({ workspaces: [ws('cezar')], goals: new Map([['cezar', goals]]), checklistTasks: new Map() })

describe('needsYouRows', () => {
  it('is empty when nothing waits on the user', () => {
    expect(needsYouRows(index([goal('Phones', [mine('Fix paging')])]), { items: [] })).toEqual([])
    expect(needsYouRows(index([]), undefined)).toEqual([])
  })

  it('lists live cards and bold checklist items no card covers', () => {
    const rows = needsYouRows(
      index([goal('Phones', [mine('Answer: keep More?', { fromMessageId: 'm1' }), mine('Pick a name', { fromMessageId: 'm2' }), mine('Fix paging')], ['m1', 'm2'])]),
      { items: [card('merge', { managerId: 'cezar', goalId: 'Phones', actionId: 'm1' })] },
    )
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ kind: 'item', row: { item: { title: 'Pick a name' } } })
    expect(rows[1]).toMatchObject({ kind: 'card', key: 'merge', place: { workspace: { id: 'cezar' }, goal: { id: 'Phones' } } })
  })

  it('orders every row newest last', () => {
    const rows = needsYouRows(
      index([goal('Phones', [mine('Pick a name', { fromMessageId: 'm2', addedAt: '2026-12-02T00:00:00Z' })], ['m2'])]),
      { items: [card('new', { since: '2026-12-03T00:00:00Z' }), card('old', { since: '2026-12-01T00:00:00Z' })] },
    )
    expect(rows.map((row) => (row.kind === 'card' ? row.key : row.row.item.title))).toEqual(['old', 'Pick a name', 'new'])
  })

  it('drops a checklist item whose task already has a card', () => {
    const rows = needsYouRows(
      index([goal('Phones', [mine('Answer', { fromMessageId: 'm1', task: { projectId: 'p', runId: 'r1' } })], ['m1'])]),
      { items: [card('failed', { kind: 'failed', projectId: 'p', runId: 'r1' })] },
    )
    expect(rows.map((row) => row.kind)).toEqual(['card'])
  })

  it('leaves out settled, dismissed and pending-answer cards', () => {
    const rows = needsYouRows(index([]), {
      items: [
        card('settled', { settled: { why: 'pr-merged', detail: 'PR merged' } as AttentionItem['settled'] }),
        card('dismissed'),
        card('answered', { kind: 'question', questionKey: 'q1' }),
        card('live'),
      ],
      overrides: [{ key: 'dismissed', mode: 'dismiss', at: new Date().toISOString() }],
    }, new Set(['q1']))
    expect(rows.map((row) => row.key)).toEqual(['live'])
  })
})
