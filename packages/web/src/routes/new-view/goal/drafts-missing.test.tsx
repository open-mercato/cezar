import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/routes/manager/manager-reference', () => ({ ManagerReferenceText: ({ text }: { text: string }) => text }))

import { arrivedCard, draftingTask, DraftsMissing, draftsCandidates, draftsState, knownDrafts, knownDraftsCard, publishesBlind, RESEND_DRAFTS_REQUEST, safeQuestions } from './drafts-missing'

afterEach(cleanup)

/** The user's card (#2616): asked before previews existed. */
const card = {
  questions: [{
    header: '466 post',
    question: 'How should the re-review drafts from [[task:acme-sec/9e94fc3e-b5fe-44cc-9fcd-af8461fe3aad]] go on [[pr:acme-sec/466]]?',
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
    // Publishing words with no drafting task behind them: an ordinary decision, never blocked.
    expect(publishesBlind({ questions: [{ header: 'Plan', question: 'Approve the plan and submit the form?', options: [{ label: 'Approve' }, { label: 'Keep the draft' }] }] })).toBe(false)
    expect(publishesBlind({ about: [{ pr: 12 }], questions: [{ header: 'Merge', question: 'Approve the merge of PR 12?', options: [{ label: 'Approve' }, { label: 'Not yet' }] }] })).toBe(false)
    expect(publishesBlind({ about: [{ task: 'p/r1' }], questions: [{ header: 'Plan', question: 'Approve the plan this task proposed?', options: [{ label: 'Approve' }, { label: 'No' }] }] })).toBe(false)
    expect(publishesBlind({ about: [{ task: 'p/r1', ask: 'post' }, { pr: 466 }], questions: [{ header: 'POST', question: 'Post the review?', options: [{ label: 'Post' }, { label: 'Don’t' }] }] })).toBe(true)
    expect(draftingTask(card)).toEqual({ projectId: 'acme-sec', runId: '9e94fc3e-b5fe-44cc-9fcd-af8461fe3aad' })
    expect(draftingTask({ ...card, about: [{ task: 'p/r1' }] })).toEqual({ projectId: 'p', runId: 'r1' })
<<<<<<< HEAD
=======
    expect(draftingTask({ ...card, preview: { report: 'p/r2' } })).toEqual({ projectId: 'p', runId: 'r2' })
  })

  it('frames the fallback around the one PR the card is about, named once', () => {
    const [framed] = prFramedQuestions(safeQuestions(card.questions), { about: [{ pr: 466 }] }, 'acme-sec')
    expect(framed?.question).toBe('No review drafts are attached for [[pr:acme-sec/466]]. What should happen with its review?')
    // The answer reads back as `Header: pick`, so the header stays the card's own.
    expect(framed?.header).toBe(card.questions[0]!.header)
    // No project known: plain words, never a bare `#466`, which paints as an issue.
    expect(prFramedQuestions(safeQuestions(card.questions), { about: [{ pr: 466 }], questions: [] }, undefined)[0]?.question)
      .toBe('No review drafts are attached for pull request 466. What should happen with its review?')
    expect(framed?.options.map((option) => option.label)).toEqual(["Don't post"])
    expect(prFramedQuestions(card.questions, {}, 'acme-sec')).toEqual(card.questions)
    // Two safe questions: only the first carries the PR sentence, so no question repeats.
    const second = { header: 'Later', question: 'Remind me tomorrow?', options: [{ label: 'Not now' }] }
    const both = prFramedQuestions([...safeQuestions(card.questions), second], { about: [{ pr: 466 }] }, 'acme-sec')
    expect(new Set(both.map((question) => question.question)).size).toBe(2)
    expect(both[1]).toEqual(second)
>>>>>>> dec9949 (fix(managers): match a PR-only card's drafts by repository, and say when the lookup gave up (#3073))
  })

  it('keeps only the picks that publish nothing answerable', () => {
    expect(safeQuestions(card.questions)).toEqual([{ ...card.questions[0], options: [{ label: "Don't post", description: 'Keep the drafts.' }] }])
    expect(safeQuestions([{ header: 'P', question: 'Post?', options: [{ label: 'Post' }, { label: 'Approve' }] }])).toEqual([])
  })

  it('asks the task for one short turn that only re-asks with the preview', () => {
    expect(RESEND_DRAFTS_REQUEST).toMatch(/one job/)
    expect(RESEND_DRAFTS_REQUEST).toMatch(/Do not review again/)
    expect(RESEND_DRAFTS_REQUEST).toMatch(/"preview" object/)
  })
})

describe('where the drafts are, from persisted data', () => {
  const asked = '2026-12-03T10:00:00.000Z'
  const at = (iso: string) => Date.parse(iso)
  it('is idle until asked, and pending while the drafting task works', () => {
    expect(draftsState({ askedAt: undefined, run: { status: 'running' }, arrived: false, now: at(asked) })).toBe('idle')
    expect(draftsState({ askedAt: asked, run: { status: 'running' }, arrived: false, now: at(asked) + 600_000 })).toBe('pending')
    expect(draftsState({ askedAt: asked, run: { status: 'queued' }, arrived: false, now: at(asked) + 1_000 })).toBe('pending')
  })
  it('is still pending in the moment before a Continue flips the run', () => {
    expect(draftsState({ askedAt: asked, run: { status: 'done', lastActivityAt: '2026-12-03T09:00:00.000Z' }, arrived: false, now: at(asked) + 5_000 })).toBe('pending')
  })
  it('says so when the task stopped without the drafts, or nothing came back', () => {
    expect(draftsState({ askedAt: asked, run: { status: 'waiting', lastActivityAt: '2026-12-03T10:02:00.000Z' }, arrived: false, now: at(asked) + 120_000 })).toBe('ended')
    expect(draftsState({ askedAt: asked, run: { status: 'failed' }, arrived: false, now: at(asked) + 60_000 })).toBe('ended')
    expect(draftsState({ askedAt: asked, run: undefined, arrived: false, now: at(asked) + 16 * 60_000 })).toBe('stalled')
  })
  it('is arrived once the task re-asked with its preview, after the old card', () => {
    expect(draftsState({ askedAt: asked, run: { status: 'waiting' }, arrived: true, now: at(asked) })).toBe('arrived')
    const item = (over: object) => ({ key: 'r:p:r1:q2', source: { kind: 'task' as const, projectId: 'p', runId: 'r1', title: 'T', status: 'waiting' }, askedAt: '2026-12-03T10:05:00.000Z', questions: [], older: false, preview: { items: [{ body: 'x' }] }, ...over })
    const task = { projectId: 'p', runId: 'r1' }
    expect(arrivedCard([item({})], task, asked)?.key).toBe('r:p:r1:q2')
    expect(arrivedCard([item({ preview: undefined })], task, asked)).toBeUndefined()
    expect(arrivedCard([item({ askedAt: '2026-12-03T09:00:00.000Z' })], task, asked)).toBeUndefined()
    expect(arrivedCard([item({})], { projectId: 'p', runId: 'other' }, asked)).toBeUndefined()
  })
})

describe('the quiet drafts line', () => {
  const task = { projectId: 'p', runId: 'r1' }
  it('offers an explicit resend and then a pending line without a button', async () => {
    const onRequest = vi.fn(async () => undefined)
    const { rerender } = render(<DraftsMissing phase="idle" task={task} onRequest={onRequest} />)
    expect(screen.getByText('Drafts not attached.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Ask the task to resend' }))
    await waitFor(() => expect(onRequest).toHaveBeenCalled())
    rerender(<DraftsMissing phase="pending" task={task} onRequest={onRequest} />)
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByText(/updates here when they arrive/)).toBeTruthy()
  })
  it('says what is missing for the case: the task’s drafts, none at all, or a lookup that gave up', () => {
    const { rerender } = render(<DraftsMissing phase="idle" task={task} onRequest={() => undefined} />)
    expect(screen.getByText(/doesn’t carry .* drafts, so nothing can be posted yet/)).toBeTruthy()
    expect(screen.queryByText(/No review drafts exist/)).toBeNull()
    rerender(<DraftsMissing phase="idle" task={undefined} onRequest={() => undefined} />)
    expect(screen.getByText(/No review drafts exist for this card’s PR yet/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ask for a review' })).toBeTruthy()
    rerender(<DraftsMissing phase="idle" task={undefined} ambiguous onRequest={() => undefined} />)
    expect(screen.getByText(/can’t tell which review’s drafts this card means/)).toBeTruthy()
    expect(screen.queryByText(/No review drafts exist/)).toBeNull()
    expect(screen.getByRole('button', { name: 'Ask which review' })).toBeTruthy()
  })
  it('a failed request or an ended task says so, with the explicit resend action', () => {
    const { rerender } = render(<DraftsMissing phase="idle" task={task} error="session closed" onRequest={() => undefined} />)
    expect(screen.getByText(/Couldn’t ask .* session closed/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ask the task to resend' })).toBeTruthy()
    rerender(<DraftsMissing phase="ended" task={task} onRequest={() => undefined} />)
    expect(screen.getByText(/stopped without sending them/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Ask the task to resend' })).toBeTruthy()
  })
})

describe('knownDrafts', () => {
  const blindCard = { id: 'post-466', about: [{ task: 'p/r1' }, { pr: 466 }], questions: [{ header: '466 POST', question: 'Post them?', options: [{ label: 'Post' }, { label: "Don't post" }] }] }
  const preview = (summary: string) => ({ summary })

  it('finds the drafting task’s open drafts, preferring the matching card id', () => {
    const byTask = { questions: [], task: { projectId: 'p', runId: 'r1' }, preview: preview('by task'), open: true }
    const byId = { ...byTask, cardId: 'post-466', preview: preview('by id') }
    expect(knownDrafts(blindCard, [byTask])).toEqual(preview('by task'))
    expect(knownDrafts(blindCard, [byId, byTask])).toEqual(preview('by id'))
    expect(knownDrafts(blindCard, [{ ...byId, task: { projectId: 'other', runId: 'r1' } }, byTask])).toEqual(preview('by task'))
    expect(knownDrafts(blindCard, [{ ...byId, task: undefined }])).toBeUndefined()
  })

  it('never borrows drafts that only share the pull request, or from a closed or answered card', () => {
    // Another task's drafts on the same PR are not the ones the manager would post.
    expect(knownDrafts(blindCard, [{ questions: [], about: [{ pr: 466 }], preview: preview('by PR'), open: true }])).toBeUndefined()
    expect(knownDrafts(blindCard, [{ questions: [], task: { projectId: 'p', runId: 'r1' }, preview: preview('old'), open: false }])).toBeUndefined()
    expect(knownDrafts(blindCard, [{ questions: [], cardId: 'post-466', preview: preview('old') }])).toBeUndefined()
  })

  it('ignores cards without drafts or about other work', () => {
    expect(knownDrafts(blindCard, [{ questions: [], about: [{ pr: 466 }], open: true }])).toBeUndefined()
    expect(knownDrafts(blindCard, [{ questions: [], about: [{ pr: 7 }], task: { projectId: 'p', runId: 'r2' }, preview: preview('other'), open: true }])).toBeUndefined()
  })

  it('tags manager report and real task drafts without mixing their question keys', () => {
    const common = {
      questions: [], older: false, askedAt: '2026-12-03T10:01:00Z',
      preview: { kind: 'review' as const, report: 'p/r1', prUrl: 'https://github.com/fixture-owner/review-fixture/pull/466', reviewHeadSha: 'a'.repeat(40) },
    }
    const manager = { ...common, key: 'm:ws:donor', source: { kind: 'manager' as const, managerId: 'ws', name: 'Manager' } }
    const task = { ...common, key: 'r:p:r1:original', source: { kind: 'task' as const, projectId: 'p', runId: 'r1', title: 'Review', status: 'waiting' } }
    expect(knownDraftsCard(blindCard, draftsCandidates([manager], [], 'ws'))).toMatchObject({
      preview: common.preview, task: { projectId: 'p', runId: 'r1' }, source: { kind: 'manager', messageId: 'donor' },
    })
    expect(knownDraftsCard(blindCard, draftsCandidates([manager], [], 'other'))).toBeUndefined()
    expect(knownDraftsCard(blindCard, draftsCandidates([task], [], 'ws'))?.source).toEqual({ kind: 'task', card: task })
  })

  it('uses the exact linked task ask or its recorded successor before ranking drafts', () => {
    const linked = { ...blindCard, about: [{ task: 'p/r1', ask: 'linked-draft' }, { pr: 466 }] }
    const source = { kind: 'task' as const, projectId: 'p', runId: 'r1', title: 'Review', status: 'waiting' }
    const at = '2026-12-03T10:01:00Z'
    const original = {
      key: 'r:p:r1:original', source, askedAt: at, cardId: 'linked-draft', questions: [], older: false,
      preview: preview('Exact draft'),
    }
    const successor = {
      ...original, key: 'r:p:r1:successor', cardId: 'revised-draft',
      askedAt: '2026-12-03T10:02:00Z', preview: preview('Revised draft'),
    }
    const unrelated = {
      ...successor, key: 'r:p:r1:other', cardId: 'post-466',
      askedAt: '2026-12-03T10:03:00Z', preview: preview('Other draft from the same task'),
    }
    const workspace = {
      ...unrelated, key: 'm:ws:report', source: { kind: 'manager' as const, managerId: 'ws', name: 'Manager' },
      preview: { ...preview('Workspace report'), report: 'p/r1' },
    }
    expect(knownDraftsCard(linked, draftsCandidates([original, unrelated, workspace], [], 'ws'), at)?.source)
      .toEqual({ kind: 'task', card: original })
    const replaced = { ...original, closed: { reason: 'replaced' as const, at: successor.askedAt, replacedByRequestId: 'successor' } }
    expect(knownDraftsCard(linked, draftsCandidates([replaced, successor, unrelated, workspace], [], 'ws'), at)?.source)
      .toEqual({ kind: 'task', card: successor })
    expect(knownDraftsCard(linked, draftsCandidates([replaced, unrelated, workspace], [], 'ws'), at)).toBeUndefined()
  })

  it('reads the Questions list and the workspace chat, open cards only', () => {
    const chat = (id: string, extra: object = {}) => ({ id, seq: 1, at: 't', kind: 'assistant', turn: 'chat', streaming: false, commands: [], text: '', ...extra, ask: { id, questions: [], about: [{ task: 'p/r1' }], preview: preview(id) } })
    expect(knownDrafts(blindCard, draftsCandidates([], [chat('open') as never]))).toEqual(preview('open'))
    expect(knownDrafts(blindCard, draftsCandidates([], [chat('answered', { askAnswer: 'Post' }) as never]))).toBeUndefined()
    const item = (closed: boolean) => ({ key: 'k', questions: [], preview: preview(closed ? 'closed' : 'listed'), source: { kind: 'task', projectId: 'p', runId: 'r1', title: 't', status: 'waiting' }, ...(closed ? { closed: { reason: 'answered', at: 't' } } : {}) })
    expect(knownDrafts(blindCard, draftsCandidates([item(false) as never], []))).toEqual(preview('listed'))
    expect(knownDrafts(blindCard, draftsCandidates([item(true) as never], []))).toBeUndefined()
  })
})
