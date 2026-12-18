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

  it('hides a question while its dismissal can still be undone', () => {
    const asked = item('q', { attention: { key: 'q', kind: 'question', title: 'q', since: 's', counted: true, questionKey: 'm:w:1' } })
    expect(forYouQueue([asked], { acted: [], later: [] }, new Set(['m:w:1'])).items).toEqual([])
  })
})
