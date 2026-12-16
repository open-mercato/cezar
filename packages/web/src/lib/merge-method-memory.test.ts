import { describe, expect, it } from 'vitest'

import { preselectMergeMethod } from './merge-method-memory'

describe('preselectMergeMethod', () => {
  it('lets the proposal’s own method win over the remembered one', () => {
    expect(preselectMergeMethod({ proposed: 'merge', remembered: 'squash', allowed: ['merge', 'squash'] })).toBe('merge')
  })

  it('uses the remembered method when allowed, or while the allowed ones are unknown', () => {
    expect(preselectMergeMethod({ proposed: undefined, remembered: 'rebase', allowed: ['squash', 'rebase'] })).toBe('rebase')
    expect(preselectMergeMethod({ proposed: undefined, remembered: 'rebase', allowed: undefined })).toBe('rebase')
    expect(preselectMergeMethod({ proposed: undefined, remembered: 'rebase', allowed: [] })).toBe('rebase')
  })

  it('falls back to the first allowed method when the repository disallows the remembered one', () => {
    expect(preselectMergeMethod({ proposed: undefined, remembered: 'squash', allowed: ['rebase', 'merge'] })).toBe('rebase')
  })

  it('leaves the card empty when nothing was ever picked', () => {
    expect(preselectMergeMethod({ proposed: undefined, remembered: undefined, allowed: ['merge'] })).toBeUndefined()
  })
})
