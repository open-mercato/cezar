import { afterEach, describe, expect, it } from 'vitest'

import {
  isRereviewingAskId,
  resetPublishRevise,
  rereviewRequest,
  staleReviewHeadLine,
  writeRereviewMark,
} from './publish-revise'

afterEach(() => resetPublishRevise())

describe('rereviewRequest', () => {
  it('asks for a new preview on the same card id and no --fresh', () => {
    const text = rereviewRequest({ askId: 'review-12' })
    expect(text).toContain('Re-review this PR at the current head.')
    expect(text).toContain('SAME card id "review-12"')
    expect(text).toContain('Do not post')
    expect(text).toContain('no --fresh')
  })
})

describe('staleReviewHeadLine', () => {
  it('names both SHAs only when they differ', () => {
    expect(staleReviewHeadLine('a'.repeat(40), 'a'.repeat(40))).toBeUndefined()
    expect(staleReviewHeadLine('a'.repeat(40), 'b'.repeat(40))).toBe('reviewed at aaaaaaa, PR is now at bbbbbbb')
    expect(staleReviewHeadLine(undefined, 'b'.repeat(40))).toBeUndefined()
  })
})

describe('rereview stack mark', () => {
  it('omits the card id as soon as continue is accepted', () => {
    writeRereviewMark('review-12', {
      at: new Date().toISOString(),
      from: 'v1',
      askId: 'review-12',
      state: 'inflight',
      keys: ['r:alpha:r1:ask_1'],
    })
    expect(isRereviewingAskId('review-12')).toBe(true)
    expect(isRereviewingAskId('other')).toBe(false)
  })
})
