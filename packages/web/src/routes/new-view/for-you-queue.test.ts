import type { ForYouItem } from '@open-mercato/cezar-api-client'
import { describe, expect, it } from 'vitest'

import { forYouQueue } from './for-you-queue'

const item = (key: string, extra: Partial<ForYouItem> = {}): ForYouItem => ({ key, kind: 'ask', title: key, since: 's', ...extra })

describe('forYouQueue', () => {
  it('keeps the server order, sends Later to the end and puts the picked card first', () => {
    const items = [item('a'), item('b'), item('c'), item('d')]
    expect(forYouQueue(items, { acted: [], later: ['b', 'a'] }).items.map((entry) => entry.key)).toEqual(['c', 'd', 'b', 'a'])
    expect(forYouQueue(items, { acted: [], later: [], focus: 'c' }).items.map((entry) => entry.key)).toEqual(['c', 'a', 'b', 'd'])
  })

  it('hides what the user just acted on, but a re-raised ask with a new since comes back', () => {
    const acted = [{ key: 'a', since: 's', kind: 'ask' as const, title: 'a', what: 'Answered', at: 'x' }]
    expect(forYouQueue([item('a'), item('b')], { acted, later: [] }).items.map((entry) => entry.key)).toEqual(['b'])
    expect(forYouQueue([item('a', { since: 'later' })], { acted, later: [] }).items.map((entry) => entry.key)).toEqual(['a'])
  })

  it('shows a card reopened from the history until the user acts on it again', () => {
    const acted = [{ key: 'try:x', since: 's', kind: 'try' as const, title: 'x', what: 'Not yet', at: '2026-01-01T10:00:00.000Z' }]
    const reopened = item('try:x', { kind: 'try', reopenedFrom: { actionId: 'act_1', at: '2026-01-01T10:00:01.000Z', what: 'Tried it · Not yet', reopenedAt: '2026-01-01T10:05:00.000Z' } })
    expect(forYouQueue([reopened], { acted, later: [] }).items).toHaveLength(1)
    const again = [...acted, { ...acted[0]!, what: 'Kept', at: '2026-01-01T10:06:00.000Z' }]
    expect(forYouQueue([reopened], { acted: again.slice(1), later: [] }).items).toEqual([])
  })

  it('hides a question while its dismissal can still be undone', () => {
    const asked = item('q', { attention: { key: 'q', kind: 'question', title: 'q', since: 's', counted: true, questionKey: 'm:w:1' } })
    expect(forYouQueue([asked], { acted: [], later: [] }, new Set(['m:w:1'])).items).toEqual([])
  })
})
