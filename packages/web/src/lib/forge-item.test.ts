import { describe, expect, it } from 'vitest'

import { capitalized, itemKindShort, itemRef, itemTerms } from './forge-item'

const github = { kind: 'pr' as const, number: 7, url: 'https://github.com/acme/demo/pull/7' }
const gitlab = { kind: 'pr' as const, number: 28, url: 'https://gitlab.example.com/shop/widget/-/merge_requests/28' }

describe('forge-item', () => {
  it('tells the host from the item URL', () => {
    expect(itemTerms(github).name).toBe('GitHub')
    expect(itemTerms(gitlab).name).toBe('GitLab')
  })

  it('writes a change as `#N` on GitHub and `!N` on GitLab; issues are `#N` on both', () => {
    expect(itemRef(github)).toBe('#7')
    expect(itemRef(gitlab)).toBe('!28')
    expect(itemRef({ kind: 'issue', number: 42, url: 'https://gitlab.example.com/shop/widget/-/issues/42' })).toBe('#42')
  })

  it('names the kind briefly', () => {
    expect(itemKindShort(github)).toBe('PR')
    expect(itemKindShort(gitlab)).toBe('MR')
    expect(itemKindShort({ ...gitlab, kind: 'issue' })).toBe('issue')
    expect(capitalized('merge requests')).toBe('Merge requests')
  })
})
