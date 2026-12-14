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
    expect(screen.queryByText('Redo review on the new head')).toBeNull()
    const buttons = screen.getAllByRole('button').map((button) => button.textContent)
    expect(buttons.indexOf('Revise comments for the new changes')).toBeLessThan(buttons.indexOf('Edit choices'))
  })

  it('revises through the receipt redo on a manager card', async () => {
    renderLine({})
    fireEvent.click(screen.getByText('Revise comments for the new changes'))
    await waitFor(() => expect(updateManagerReviewReceipt).toHaveBeenCalledWith(expect.anything(), 'manager', 'card', { operation: 'redo', attemptId: stale.attemptId }))
  })

  it('revises through the task’s own continue on a task card', async () => {
    const onRevise = vi.fn(async () => undefined)
    renderLine({ managerId: undefined, taskOperation: vi.fn(async () => undefined), onRevise })
    fireEvent.click(screen.getByText('Revise comments for the new changes'))
    await waitFor(() => expect(onRevise).toHaveBeenCalledWith(['src/kept.ts:40', 'src/gone.ts:3']))
    expect(await screen.findByText(/Revision requested/)).toBeTruthy()
  })

  it('keeps the generic failure for other refusals', () => {
    renderLine({ receipt: { ...stale, staleComments: undefined, headMoved: undefined } })
    expect(screen.getByText('Review publish failed')).toBeTruthy()
    expect(screen.getByText('Synthetic error text.')).toBeTruthy()
    expect(screen.queryByText('Revise comments for the new changes')).toBeNull()
  })
})
