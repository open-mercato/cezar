import type { GithubReviewCommentsData } from '@open-mercato/cezar-api-client'
import { describe, expect, it } from 'vitest'

import { reviewCommentsBelong, taskReviewPr } from './task-review-pr'

const answer = (headRef?: string): GithubReviewCommentsData => ({
  available: true,
  comments: [],
  recheckAfterMs: null,
  ...(headRef ? { headRef } : {}),
})

describe('taskReviewPr', () => {
  it('trusts the PR the task opened, whatever its head', () => {
    const pr = taskReviewPr({ pullRequestUrl: 'https://github.com/o/r/pull/12', markerRefs: { pr: 9 }, branch: 'cez/a' })
    expect(pr).toEqual({ number: 12 })
    expect(reviewCommentsBelong(pr, answer('elsewhere'))).toBe(true)
  })

  it('takes a declared PR only when its head is the task branch', () => {
    const pr = taskReviewPr({ markerRefs: { pr: 9 }, branch: 'cez/a' })
    expect(pr).toEqual({ number: 9, requireHead: 'cez/a' })
    expect(reviewCommentsBelong(pr, answer('cez/a'))).toBe(true)
  })

  it('rejects a reviewed PR: declared with CEZ:PR, but its head is someone else\'s branch', () => {
    const pr = taskReviewPr({ markerRefs: { pr: 2486 }, branch: 'cez/review1' })
    expect(reviewCommentsBelong(pr, answer('feature/github-comments'))).toBe(false)
    // Unknown head (GraphQL failed, gh missing): not shown rather than guessed.
    expect(reviewCommentsBelong(pr, answer())).toBe(false)
  })

  it('is undefined without a PR, without a branch to check a declared one, or for a URL with no number', () => {
    expect(taskReviewPr({})).toBeUndefined()
    expect(taskReviewPr({ markerRefs: { pr: 9 } })).toBeUndefined()
    expect(taskReviewPr({ pullRequestUrl: 'https://forge.example/merge-requests/new' })).toBeUndefined()
  })
})
