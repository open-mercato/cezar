import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { resetDismissals } from '@/api/questions'
import { AskCard } from './ask-card'
import { resetAskSelections } from './ask-selections'
import { resetPublishRevise } from './publish-revise'
import type { ThreadAsk } from './thread-state'
import { parsePreviewKept, type ApiRun } from '@open-mercato/cezar-api-client'

const continueExisting = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
const receipts = vi.hoisted(() => vi.fn())
vi.mock('@/api/queries', () => ({
  useSendMessage: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useContinueRun: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useProviderStatus: () => ({ data: { providers: [{ provider: 'claude', status: 'connected', enabled: true }] }, isSuccess: true }),
  useGithubPrMergeState: () => ({ data: undefined }),
}))
vi.mock('@/routes/new-view/pr-task-reuse', () => ({
  continueExistingPrRun: continueExisting,
  continueFromReviewReport: vi.fn(),
}))
vi.mock('@/api/client', async (load) => ({ ...await load<typeof import('@/api/client')>(), updateTaskReviewReceipt: receipts }))

afterEach(() => {
  cleanup()
  resetAskSelections()
  resetDismissals()
  resetPublishRevise()
  continueExisting.mockClear()
  receipts.mockReset()
})

const ATTEMPT = '6f1c2b8e-4d0a-4c55-9a3e-2b7d1e0f9a11'
const preview = {
  kind: 'review' as const, body: 'Synthetic summary.', prUrl: 'https://github.com/fixture-owner/review-fixture/pull/7', reviewHeadSha: 'a'.repeat(40),
  items: [
    { id: 'c1', file: 'src/kept.ts', line: 12, body: 'Synthetic kept comment.' },
    { id: 'c2', file: 'src/gone.ts', line: 4, body: 'Synthetic gone comment.' },
  ],
}
const questions = [{ header: 'Review', question: 'Post the review of PR 7?', options: [{ label: 'Post selected' }, { label: "Don't post" }] }]
const answer = 'Review: Post selected\nPost items: c1, c2 · state: comment · body: keep'
const receipt = {
  status: 'failed', action: 'comment', prNumber: 7, prUrl: preview.prUrl, commentCount: 2, attemptId: ATTEMPT,
  startedAt: '2026-12-03T10:00:00.000Z', headSha: 'a'.repeat(40), redoHeadSha: 'b'.repeat(40), headMoved: true,
  failure: 'refused', retryable: true, error: 'Synthetic error text.', staleComments: ['src/gone.ts:4'],
}
const ask: ThreadAsk = { kind: 'ask', id: 'ask_r', resolved: false, questions, preview }
const run = {
  id: 'r1', title: 'Review PR 7', workflow: 'quick-task', task: 'Review PR 7', status: 'waiting', createdAt: '2026-12-03T00:00:00.000Z',
  tokensUsed: 0, archived: false, runner: 'claude', steps: [],
  asks: [{ requestId: 'ask_r', askedAt: '2026-12-03T09:00:00.000Z', cardId: 'review-7', questions, preview, reviewPublication: { answer, preview, receipt } }],
} as unknown as ApiRun

const renderStale = () => render(
  <QueryClientProvider client={new QueryClient()}>
    <MemoryRouter initialEntries={['/p/alpha/tasks/r1/chat']}><AskCard ask={ask} run={run} /></MemoryRouter>
  </QueryClientProvider>,
)
const checked = (id: string) => document.querySelector<HTMLInputElement>(`[data-item="${id}"] input[type="checkbox"]`)?.checked

describe('a task card whose publish found stale comments (#2818)', () => {
  it('shows the card with the warning instead of the receipt line, the stale comment unticked', () => {
    renderStale()
    expect(document.querySelector('[data-slot="goal-review-receipt"]')).toBeNull()
    expect(document.querySelector('[data-slot="ask-preview-stale"]')?.textContent).toContain('1 selected comment no longer matches')
    expect(document.querySelector('[data-item="c2"]')?.getAttribute('data-obsolete')).toBe('stale')
    expect(checked('c2')).toBe(false)
    expect(checked('c1')).toBe(true)
  })

  it('Revise continues the same task with the stale list and posts nothing', async () => {
    renderStale()
    fireEvent.click(screen.getByRole('button', { name: 'Revise comments for the new changes' }))
    await waitFor(() => expect(continueExisting).toHaveBeenCalledTimes(1))
    const [projectId, runId, text] = continueExisting.mock.calls[0]!
    expect([projectId, runId]).toEqual(['alpha', 'r1'])
    expect(text).toContain('src/gone.ts:4')
    expect(text).toContain('SAME card id "review-7"')
    expect(receipts).not.toHaveBeenCalled()
  })

  it('a repost replaces the stale attempt and leaves the stale comment out', async () => {
    receipts.mockResolvedValue({ publication: { answer, preview, receipt: { ...receipt, status: 'posting', staleComments: undefined } } })
    renderStale()
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-slot="ask-post-selected"]')!)
    await waitFor(() => expect(receipts).toHaveBeenCalledTimes(1))
    const [runId, requestId, input] = receipts.mock.calls[0]!
    expect([runId, requestId]).toEqual(['r1', 'ask_r'])
    expect(input).toMatchObject({ operation: 'submit', replaceAttemptId: ATTEMPT })
    // The answer line names skipped items too, so check what it keeps, not its text.
    expect(parsePreviewKept(input.answer)?.kept).toEqual(['c1'])
  })
})
