import { describe, expect, it } from 'vitest'

import { capitalized, itemKindShort, itemRef, itemTerms } from './forge-item'

const github = { kind: 'pr' as const, number: 7, url: 'https://github.com/acme/demo/pull/7' }
const gitlab = { kind: 'pr' as const, number: 28, url: 'https://gitlab.example.com/shop/widget/-/merge_requests/28' }

describe('forge-item', () => {
  it('falls back to the item URL when no project matches', () => {
    expect(itemTerms(github).name).toBe('GitHub')
    expect(itemTerms(gitlab).name).toBe('GitLab')
  })

  it('uses the resolved project forge before the URL path', () => {
    expect(itemTerms(gitlab, 'github').name).toBe('GitHub')
    expect(itemRef(github, 'gitlab')).toBe('!7')
    expect(itemKindShort(github, 'gitlab')).toBe('MR')
    expect(itemTerms(gitlab, null).name).toBe('GitHub')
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
