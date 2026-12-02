import { describe, expect, it } from 'vitest'

import { newViewHref } from './now-page'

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
