import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ continueRun: vi.fn(async () => undefined) }))
vi.mock('../pr-task-reuse', () => ({ continueExistingPrRun: api.continueRun }))
vi.mock('@/components/ui/toaster', () => ({ toast: vi.fn() }))

import { DraftsMissing, draftingTask, publishesBlind, SHOW_DRAFTS_REQUEST } from './drafts-missing'

afterEach(cleanup)

/** The user's card (#2616): asked before previews existed. */
const card = {
  questions: [{
    header: '466 post',
    question: 'How should the re-review drafts from [[task:swagplatformsecurity/9e94fc3e-b5fe-44cc-9fcd-af8461fe3aad]] go on [[pr:swagplatformsecurity/466]]?',
    options: [
      { label: 'Comment only, inline (recommended)', description: 'Post the drafts word for word, each on its diff line, no body text, review state Comment.' },
      { label: 'Approve with inline comments', description: 'Same inline drafts, but the review state is Approve.' },
      { label: "Don't post", description: 'Keep the drafts.' },
    ],
  }],
}

describe('a publishing card without its drafts', () => {
  it('is recognized, and its drafting task is the one in the question', () => {
    expect(publishesBlind(card)).toBe(true)
    expect(publishesBlind({ ...card, preview: { items: [{ body: 'x' }] } })).toBe(false)
    expect(publishesBlind({ questions: [{ header: 'Scope', question: 'Which scope?', options: [{ label: 'A' }, { label: 'B' }] }] })).toBe(false)
    expect(draftingTask(card)).toEqual({ projectId: 'swagplatformsecurity', runId: '9e94fc3e-b5fe-44cc-9fcd-af8461fe3aad' })
    expect(draftingTask({ ...card, about: [{ task: 'p/r1' }] })).toEqual({ projectId: 'p', runId: 'r1' })
  })

  it('says it cannot be answered blindly, and Show drafts asks the task for the preview', async () => {
    const onAskManager = vi.fn(async () => undefined)
    render(<DraftsMissing ask={card} onAskManager={onAskManager} />)
    expect(screen.getByText('Drafts not attached.')).toBeTruthy()
    expect(screen.getByText(/can’t be answered blindly/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Show drafts' }))
    await waitFor(() => expect(api.continueRun).toHaveBeenCalledWith('swagplatformsecurity', '9e94fc3e-b5fe-44cc-9fcd-af8461fe3aad', SHOW_DRAFTS_REQUEST))
    expect(onAskManager).not.toHaveBeenCalled()
    expect(await screen.findByRole('button', { name: 'Asked' })).toBeTruthy()
  })

  it('without a task to ask, asks the manager to fetch them', async () => {
    const onAskManager = vi.fn(async () => undefined)
    render(<DraftsMissing ask={{ questions: [{ header: 'Post', question: 'Post the review?', options: [{ label: 'Post' }] }] }} onAskManager={onAskManager} />)
    fireEvent.click(screen.getByRole('button', { name: 'Show drafts' }))
    await waitFor(() => expect(onAskManager).toHaveBeenCalledWith(expect.stringContaining('"preview" object')))
  })
})
