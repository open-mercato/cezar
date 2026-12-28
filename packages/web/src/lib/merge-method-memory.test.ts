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

  it('falls back to the repository default when allowed, else the first allowed method', () => {
    expect(preselectMergeMethod({ proposed: undefined, remembered: 'squash', allowed: ['rebase', 'merge'], defaultMethod: 'merge' })).toBe('merge')
    expect(preselectMergeMethod({ proposed: undefined, remembered: 'squash', allowed: ['rebase', 'merge'], defaultMethod: 'squash' })).toBe('rebase')
    expect(preselectMergeMethod({ proposed: undefined, remembered: 'squash', allowed: ['rebase', 'merge'], defaultMethod: null })).toBe('rebase')
  })

  it('leaves the card empty when nothing was ever picked', () => {
    expect(preselectMergeMethod({ proposed: undefined, remembered: undefined, allowed: ['merge'] })).toBeUndefined()
  })
})
