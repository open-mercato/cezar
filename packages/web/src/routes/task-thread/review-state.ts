import type { QuestionReviewState } from '@open-mercato/cezar-api-client'

export const REVIEW_STATES: ReadonlyArray<{ value: QuestionReviewState; label: string }> = [
  { value: 'comment', label: 'Comment' },
  { value: 'approve', label: 'Approve' },
  { value: 'request-changes', label: 'Request changes' },
]

export const reviewStateLabel = (state: QuestionReviewState) => REVIEW_STATES.find((entry) => entry.value === state)!.label

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? '' : 's'}`

/** Exactly what a review's post button sends, in one sentence. */
export function reviewPostLabel(state: QuestionReviewState, keptCount: number, body: boolean, threadCount: number): string {
  const included = [body ? 'summary' : '', keptCount > 0 ? count(keptCount, 'comment') : ''].filter(Boolean).join(' and ')
  const label = included ? `${reviewStateLabel(state)} with ${included}` : state === 'approve' ? 'Approve, no comments' : reviewStateLabel(state)
  return `${label}${threadCount ? ` · resolve ${count(threadCount, 'thread')}` : ''}`
}

/** The same content as the second line of the review box's post button. */
export function reviewPostContent(keptCount: number, body: boolean, threadCount: number): string {
  const included = [body ? 'summary' : '', keptCount > 0 ? count(keptCount, 'comment') : ''].filter(Boolean).join(' + ')
  return `${included || 'no comments'}${threadCount ? ` · resolve ${count(threadCount, 'thread')}` : ''}`
}
