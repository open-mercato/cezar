import { describe, expect, it } from 'vitest'

import type { QuestionPreviewItem } from '@open-mercato/cezar-api-client'
import { matchReviewDrafts, reviewDiffFiles } from './review-draft-anchors'

const files = reviewDiffFiles([
  { path: 'src/new.ts', previousPath: 'src/old.ts', status: 'renamed', additions: 2, deletions: 1, patch: '@@ -10,3 +20,4 @@\n before\n-remove\n+replace\n+insert\n after' },
  { path: 'src/deleted.ts', status: 'removed', additions: 0, deletions: 2, patch: '@@ -1,2 +0,0 @@\n-old first\n-old second' },
  { path: 'src/moved.ts', status: 'modified', additions: 1, deletions: 1, patch: '@@ -7 +7 @@\n-old\n+updated' },
  { path: 'src/limited.ts', status: 'modified', additions: 10, deletions: 0, patchUnavailableReason: 'too-large' },
])

const match = (items: QuestionPreviewItem[]) => matchReviewDrafts({ kind: 'review', items }, files)

describe('review drafts on PR diff rows', () => {
  it('resolves both names and sides of a rename, old context and a deleted file', () => {
    const { comments } = match([
      { id: 'legacy-old', file: 'src/old.ts', line: 11, body: 'Old path.' },
      { id: 'left', file: 'src/new.ts', side: 'LEFT', line: 11, body: 'Old line at the forge path.' },
      { id: 'right', file: 'src/new.ts', side: 'RIGHT', line: 21, body: 'New line.' },
      { id: 'context', file: 'src/old.ts', side: 'LEFT', line: 12, body: 'Old context at a new line number.' },
      { id: 'deleted', file: 'src/deleted.ts', line: 2, body: 'Deleted line.' },
    ])
    expect(comments.map(({ id, path, side, line }) => [id, path, side, line])).toEqual([
      ['legacy-old', 'src/new.ts', 'old', 11], ['left', 'src/new.ts', 'old', 11], ['right', 'src/new.ts', 'new', 21],
      ['context', 'src/new.ts', 'new', 23], ['deleted', 'src/deleted.ts', 'old', 2],
    ])
  })

  it('uses a stored hunk to disambiguate side and leaves absent or stale locations for individual review', () => {
    const { comments, matched } = match([
      { id: 'hunk-left', file: 'src/moved.ts', line: 7, hunk: '@@ -7 +7,0 @@\n-old', body: 'Was removed.' },
      { id: 'stale', file: 'src/moved.ts', side: 'RIGHT', line: 7, hunk: '@@ -7 +7 @@\n-old\n+different', body: 'Old head.' },
      { id: 'wrong-side', file: 'src/deleted.ts', side: 'RIGHT', line: 1, body: 'No right side.' },
      { id: 'old-path-right', file: 'src/old.ts', side: 'RIGHT', line: 21, body: 'No right side at this path.' },
      { id: 'limited', file: 'src/limited.ts', line: 7, body: 'No patch.' },
      { id: 'gap', file: 'src/new.ts', line: 9, body: 'Outside the patch.' },
    ])
    expect([...matched]).toEqual(['hunk-left'])
    expect(comments[0]).toMatchObject({ side: 'old', line: 7 })
  })
})
