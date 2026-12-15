import { describe, expect, it } from 'vitest'

import { referencePieces } from './reference-text'

const runs = [
  { projectId: 'shop', prNumber: 57, prUrl: 'https://github.com/acme/shop/pull/57' },
  { projectId: 'api', prNumber: 212 },
  { projectId: 'shop', prNumber: 212 },
  { projectId: 'elsewhere', prNumber: 9 },
]

describe('referencePieces', () => {
  it('turns a PR a workspace task opened into a reference, keeping the word', () => {
    expect(referencePieces('Draft is up for review in PR 57.', ['shop', 'api'], runs)).toEqual([
      { kind: 'text', text: 'Draft is up for review in PR ' },
      { kind: 'PR', number: 57, projectId: 'shop', url: 'https://github.com/acme/shop/pull/57' },
      { kind: 'text', text: '.' },
    ])
    expect(referencePieces('#57 is green', ['shop', 'api'], runs)[0]).toMatchObject({ kind: 'PR', number: 57 })
  })

  it('leaves a number it cannot pin to one project as words', () => {
    // Two projects opened a #212; #9 is another workspace's; "review of 90" names nothing.
    for (const text of ['PR #212 is ready', 'PR 9 merged', 'The review of 90 failed: a task.', 'Ship 3.4 by 12 December']) {
      expect(referencePieces(text, ['shop', 'api'], runs)).toEqual([{ kind: 'text', text }])
    }
  })

  it('in a one-project workspace, a number said to be a PR or issue is that project’s', () => {
    expect(referencePieces('see issue #12', ['shop'], [])).toEqual([{ kind: 'text', text: 'see issue ' }, { kind: 'Issue', number: 12, projectId: 'shop' }])
    // A bare "#12" says neither: it stays words rather than guessing.
    expect(referencePieces('see #12', ['shop'], [])).toEqual([{ kind: 'text', text: 'see #12' }])
  })
})
