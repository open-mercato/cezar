import { describe, expect, it } from 'vitest'

import { atQuery, pickerGroups, sayLine, stripAtQuery, targetHref } from './phone-say-target'

const docs = { workspaceId: 'docs', workspaceName: 'Docs', paused: false }
const shop = { workspaceId: 'shop', workspaceName: 'Storefront', paused: false }

describe('phone say target', () => {
  it('pins an override and offers an alternative only while guessing', () => {
    expect(sayLine({ target: docs, sure: true, alternative: shop }, null)).toMatchObject({ target: docs, guess: false, alternative: null })
    expect(sayLine({ target: docs, sure: false, alternative: shop }, null)).toMatchObject({ guess: true, alternative: shop })
    expect(sayLine({ target: docs, sure: false, alternative: docs }, null)?.alternative).toBeNull()
    expect(sayLine({ target: docs, sure: false, alternative: shop }, shop)).toMatchObject({ target: shop, pinned: true, alternative: null })
    expect(sayLine(undefined, null)).toBeNull()
  })

  it('reads and strips a trailing @name', () => {
    expect(atQuery('fix it @sto')).toBe('sto')
    expect(atQuery('@')).toBe('')
    expect(atQuery('mail a@b.c please')).toBeNull()
    expect(stripAtQuery('fix it @sto')).toBe('fix it ')
  })

  it('links a goal or the workspace chat', () => {
    expect(targetHref({ ...shop, goalId: 'g1' })).toBe('/ws/shop/goals/g1')
    expect(targetHref(docs)).toBe('/ws/docs/chat')
  })

  it('filters by workspace or goal name and leaves done goals out', () => {
    const rows = [
      { id: 'docs', name: 'Docs', paused: false, closed: false, goals: [{ id: 'g0', title: 'Old', status: 'done' }] },
      { id: 'shop', name: 'Storefront', paused: true, closed: false, goals: [{ id: 'g1', title: 'Checkout flow', status: 'active' }] },
    ]
    expect(pickerGroups(rows, '').map((group) => group.entries.length)).toEqual([1, 2])
    const hit = pickerGroups(rows, 'check')
    expect(hit).toHaveLength(1)
    expect(hit[0]!.entries).toEqual([{ workspaceId: 'shop', workspaceName: 'Storefront', paused: true, goalId: 'g1', goalTitle: 'Checkout flow' }])
  })
})
