import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReviewPublishReceipt } from '@open-mercato/cezar-api-client'
import { afterEach, describe, expect, it, vi } from 'vitest'

const updateManagerReviewReceipt = vi.fn(async () => undefined)
vi.mock('@/api/managers', () => ({ updateManagerReviewReceipt: (...args: unknown[]) => updateManagerReviewReceipt(...(args as [])) }))
vi.mock('@/api/goals', () => ({ updateGoalReviewReceipt: vi.fn(async () => undefined) }))

import { ReviewPublishReceiptLine } from './review-publish-receipt'

afterEach(() => {
  cleanup()
  updateManagerReviewReceipt.mockClear()
})

const stale: ReviewPublishReceipt = {
  status: 'failed', action: 'comment', prNumber: 42, prUrl: 'https://github.com/fixture-owner/review-fixture/pull/42',
  commentCount: 2, attemptId: '4c51df71-3ec9-4bb3-8151-de693518763e', startedAt: '2026-12-03T10:00:00.000Z',
  headSha: 'a'.repeat(40), redoHeadSha: 'b'.repeat(40), headMoved: true, failure: 'refused', retryable: true,
  error: 'Synthetic error text.', staleComments: ['src/kept.ts:40', 'src/gone.ts:3'],
}

const renderLine = (props: Partial<Parameters<typeof ReviewPublishReceiptLine>[0]>) => render(
  <QueryClientProvider client={new QueryClient()}>
    <ReviewPublishReceiptLine id="card" managerId="manager" receipt={stale} {...props as object} />
  </QueryClientProvider>,
)

describe('a review whose selected comments went stale', () => {
  it('names the items, says the PR changed and offers the revise before Edit choices', () => {
    renderLine({ onEdit: () => undefined })
    expect(screen.getByText('Comments no longer match the pull request')).toBeTruthy()
    const detail = document.querySelector('[data-slot="review-stale-comments"]')!.textContent
    expect(detail).toContain('The pull request changed since this review.')
    expect(detail).toContain('src/kept.ts:40, src/gone.ts:3')
    expect(detail).toContain('Nothing was posted.')
    expect(screen.queryByText('Review publish failed')).toBeNull()
    expect(screen.queryByText('Re-review the new changes')).toBeNull()
    const buttons = screen.getAllByRole('button').map((button) => button.textContent)
    expect(buttons.indexOf('Revise comments for the new changes')).toBeLessThan(buttons.indexOf('Edit choices'))
  })

  it('revises through the receipt redo on a manager card', async () => {
    renderLine({})
    fireEvent.click(screen.getByText('Revise comments for the new changes'))
    await waitFor(() => expect(updateManagerReviewReceipt).toHaveBeenCalledWith(expect.anything(), 'manager', 'card', { operation: 'redo', attemptId: stale.attemptId }))
  })

  it('offers Revise without a recorded new head, and shows the working state while it runs (item-c419f8)', () => {
    const { unmount } = renderLine({ receipt: { ...stale, redoHeadSha: undefined } })
    expect(screen.getByText('Revise comments for the new changes')).toBeTruthy()
    unmount()
    renderLine({ receipt: { ...stale, revising: { task: 'fixture-project/review-run', since: stale.startedAt, headSha: 'b'.repeat(40) } } })
    expect(screen.getByText('Revising the comments for the new changes').className).toContain('shimmer')
    expect(screen.queryByText('Revise comments for the new changes')).toBeNull()
    expect(screen.queryByText('Edit choices')).toBeNull()
  })

  it('leaves stale comments to the card on a task receipt', () => {
    renderLine({ managerId: undefined, taskOperation: vi.fn(async () => undefined) })
    expect(screen.queryByText('Revise comments for the new changes')).toBeNull()
  })

  it('keeps the generic failure for other refusals', () => {
    renderLine({ receipt: { ...stale, staleComments: undefined, headMoved: undefined } })
    expect(screen.getByText('Review not posted')).toBeTruthy()
    expect(screen.getByText('Synthetic error text.')).toBeTruthy()
    expect(screen.queryByText('Revise comments for the new changes')).toBeNull()
  })
})

describe('a review the cockpit could not settle (item-99a08a)', () => {
  const unsure: ReviewPublishReceipt = {
    status: 'failed', action: 'comment', prNumber: 42, prUrl: 'https://github.com/fixture-owner/review-fixture/pull/42',
    commentCount: 1, attemptId: '0d2c6b1e-5f7a-4c3d-9e8b-1a2b3c4d5e6f', startedAt: '2026-12-03T10:00:00.000Z',
    headSha: 'a'.repeat(40), failure: 'ambiguous', retryable: false, error: 'Synthetic uncertain text.',
  }

  it('Check status shows it is checking, then what it found when nothing changed', async () => {
    let answer!: () => void
    updateManagerReviewReceipt.mockImplementationOnce(() => new Promise<undefined>((resolve) => { answer = () => resolve(undefined) }))
    renderLine({ receipt: unsure })
    expect(screen.getByText('Not sure the review was posted')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }))
    expect(screen.getByRole('button', { name: 'Checking GitHub…' })).toBeTruthy()
    answer()
    expect(await screen.findByText(/this review is not on the pull request yet/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Check status' })).toBeTruthy()
    expect(updateManagerReviewReceipt).toHaveBeenCalledWith(expect.anything(), 'manager', 'card', { operation: 'check', attemptId: unsure.attemptId })
  })

  it('a check that settled the card drops the note: the card shows what GitHub has', async () => {
    const view = renderLine({ receipt: unsure })
    fireEvent.click(screen.getByRole('button', { name: 'Check status' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Check status' })).toBeTruthy())
    view.rerender(
      <QueryClientProvider client={new QueryClient()}>
        <ReviewPublishReceiptLine id="card" managerId="manager" receipt={{ ...unsure, failure: 'transient', retryable: true, error: 'Nothing was posted.' }} />
      </QueryClientProvider>,
    )
    expect(screen.queryByText(/this review is not on the pull request yet/)).toBeNull()
    expect(screen.getByText('Review not posted')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Post again' }))
    await waitFor(() => expect(updateManagerReviewReceipt).toHaveBeenLastCalledWith(expect.anything(), 'manager', 'card', { operation: 'retry', attemptId: unsure.attemptId }))
  })

  it('a moved head says so and offers the re-review', () => {
    renderLine({ receipt: { ...unsure, failure: 'moved', retryable: true, redoHeadSha: 'b'.repeat(40) } })
    expect(screen.getByText('The pull request changed')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Re-review the new changes' })).toBeTruthy()
  })
})
