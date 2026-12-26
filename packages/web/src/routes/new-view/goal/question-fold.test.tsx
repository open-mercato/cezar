import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import { DESIGN_PROJECT, seedReferenceStatuses } from '@/components/reference-chip.scenarios'
import { resetAskSelections } from '@/routes/task-thread/ask-selections'

vi.mock('@/components/ui/toaster', () => ({ toast: vi.fn() }))
const goalReceipt = vi.hoisted(() => vi.fn())
vi.mock('@/api/goals', async (load) => ({ ...await load<typeof import('@/api/goals')>(), updateGoalReviewReceipt: goalReceipt }))

import { NewViewPhoneProvider } from '../new-view-shell'
import { stackEntries } from './goal-page'
import type { Decision } from './goal-reply'
import { GoalScopeContext } from './goal-panel'
import { GoalReplyLine } from './goal-reply-line'
import { __resetQuestionMoveForTests, inheritedFold, saveInheritedFold, unfoldQuestion } from './question-fold'
import { useQuestionCursor } from './question-nav'
import { reviewPeopleFixture } from './review-people.fixture'

const ask = (id: string) => ({
  id,
  seq: 1,
  at: '2026-12-04T08:00:00.000Z',
  kind: 'assistant',
  text: 'Two calls to make.',
  turn: 'chat',
  streaming: false,
  commands: [],
  ask: {
    questions: [
      { header: 'Variant', question: 'Which desktop Say something variant should be built?', options: [{ label: 'Centered modal' }, { label: 'Command palette' }] },
      { header: 'Shortcut', question: 'Should N open the composer?', options: [{ label: 'Yes, N' }, { label: 'No shortcut' }] },
    ],
  },
}) as unknown as Decision

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  localStorage.clear()
  resetAskSelections()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderLine(decision: Decision, phone = true, onAnswerAsk = vi.fn((_question: unknown, _text: string) => Promise.resolve()),
  actions?: Partial<Pick<ComponentProps<typeof GoalReplyLine>, 'dismissKey' | 'onSkipAsk' | 'onChat' | 'onPrev' | 'onNext' | 'onJump' | 'position' | 'total' | 'stack'>>) {
  const client = createQueryClient()
  seedReferenceStatuses(client, DESIGN_PROJECT, [20101])
  const element = (next: Decision) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NewViewPhoneProvider value={phone}>
          <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
            <GoalReplyLine key={next.id} decision={next} position={1} total={1} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={onAnswerAsk} onSend={vi.fn(() => Promise.resolve())} {...actions} />
          </GoalScopeContext.Provider>
        </NewViewPhoneProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const view = render(element(decision))
  return { client, view, rerender: (next: Decision) => view.rerender(element(next)), unmount: () => view.unmount(), remount: () => render(element(decision)) }
}

const card = () => document.querySelector<HTMLElement>('[data-slot="goal-reply"]')!
const content = () => document.querySelector<HTMLElement>('[data-slot="goal-reply-content"]')!
const swipe = (target: Element, dy: number) => {
  fireEvent.touchStart(target, { touches: [{ clientX: 100, clientY: 300 }] })
  fireEvent.touchMove(target, { touches: [{ clientX: 100, clientY: 300 + dy }] })
  fireEvent.touchEnd(target, { changedTouches: [{ clientX: 100, clientY: 300 + dy }] })
}
const fold = () => fireEvent.click(screen.getByRole('button', { name: 'Fold the question' }))
const unfoldBar = () => screen.getByRole('button', { name: /^Show the question: / })

describe('folding the phone question card (item-f45f3b)', () => {
  it('the grab handle folds it to a bar: chip, first question, how many', () => {
    renderLine(ask('q1'))
    expect(card().hasAttribute('data-folded')).toBe(false)
    fold()
    expect(card().getAttribute('data-folded')).toBe('true')
    expect(content().hidden).toBe(true)
    expect(document.querySelector('[data-slot="goal-reply-folded-chip"]')?.textContent).toBe('Variant')
    expect(document.querySelector('[data-slot="goal-reply-folded-question"]')?.textContent).toBe('Which desktop Say something variant should be built?')
    expect(document.querySelector('[data-slot="goal-reply-folded-count"]')?.textContent).toBe('2 questions')
    fireEvent.click(unfoldBar())
    expect(card().hasAttribute('data-folded')).toBe(false)
    expect(content().hidden).toBe(false)
  })

  it('the folded bar shows the question alone, never the details under it', () => {
    const card = ask('q1')
    if (card.kind !== 'assistant' || !card.ask) throw new Error('Expected a question')
    renderLine({ ...card, ask: { ...card.ask, questions: [{ ...card.ask.questions[0]!, question: 'Which widget\ncolour?\n---\nBlue matches the sample page.' }] } })
    fold()
    expect(document.querySelector('[data-slot="goal-reply-folded-question"]')?.textContent).toBe('Which widget colour?')
    expect(unfoldBar().getAttribute('aria-label')).toBe('Show the question: Which widget colour?')
  })

  it('a swipe down folds and a swipe up unfolds; a swipe down inside a scrolled card scrolls instead', () => {
    renderLine(ask('q1'))
    content().scrollTop = 40
    swipe(content(), 120)
    expect(card().hasAttribute('data-folded')).toBe(false)
    content().scrollTop = 0
    swipe(content(), 120)
    expect(card().getAttribute('data-folded')).toBe('true')
    swipe(unfoldBar(), -120)
    expect(card().hasAttribute('data-folded')).toBe(false)
  })

  it('keeps the options already picked across a fold', () => {
    renderLine(ask('q1'))
    const pick = () => screen.getByRole('button', { name: /Command palette/ })
    fireEvent.click(pick())
    // One question at a time: the pick moved on to the next one.
    expect(screen.getByText('Should N open the composer?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(pick().getAttribute('aria-pressed')).toBe('true')
    fold()
    fireEvent.click(unfoldBar())
    expect(pick().getAttribute('aria-pressed')).toBe('true')
  })

  it('stays folded across a remount (a reload), per card', () => {
    const first = renderLine(ask('q1'))
    fold()
    first.unmount()
    renderLine(ask('q1'))
    expect(card().getAttribute('data-folded')).toBe('true')
  })

  it('a new card arrives unfolded', () => {
    const view = renderLine(ask('q1'))
    fold()
    view.rerender(ask('q2'))
    expect(card().getAttribute('data-decision')).toBe('q2')
    expect(card().hasAttribute('data-folded')).toBe(false)
  })

  it('the top bar’s Open question unfolds it', () => {
    renderLine(ask('q1'))
    fold()
    act(() => unfoldQuestion('q2'))
    expect(card().getAttribute('data-folded')).toBe('true')
    act(() => unfoldQuestion('q1'))
    expect(card().hasAttribute('data-folded')).toBe(false)
  })

  it('desktop folds by its handle too, never by a swipe', () => {
    renderLine(ask('q1'), false)
    swipe(card(), 120)
    expect(card().hasAttribute('data-folded')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Fold the question' }))
    expect(card().getAttribute('data-folded')).toBe('true')
    fireEvent.click(unfoldBar())
    expect(card().hasAttribute('data-folded')).toBe(false)
  })
})

describe('the fold animates (item-f1ed48)', () => {
  afterEach(() => {
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate
    delete (HTMLElement.prototype as Partial<HTMLElement>).getAnimations
    vi.restoreAllMocks()
  })

  it('eases the card from the height on screen to the new one, and skips it for reduced motion', () => {
    const animate = vi.fn(() => ({ cancel: vi.fn() }) as unknown as Animation)
    Object.assign(HTMLElement.prototype, { animate, getAnimations: () => [] })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ height: 400 } as DOMRect))
    renderLine(ask('q1'), false)
    expect(animate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Fold the question' }))
    expect(animate).not.toHaveBeenCalled() // same height on both sides: nothing to ease
    fireEvent.click(unfoldBar())
    animate.mockClear()
    const measured = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
    measured.mockImplementationOnce(() => ({ height: 400 } as DOMRect)).mockImplementation(() => ({ height: 72 } as DOMRect))
    fireEvent.click(screen.getByRole('button', { name: 'Fold the question' }))
    expect(animate).toHaveBeenCalledWith(expect.objectContaining({ height: ['400px', '72px'] }), expect.objectContaining({ duration: 220 }))
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener: () => {}, removeEventListener: () => {} }))
    animate.mockClear()
    measured.mockImplementationOnce(() => ({ height: 72 } as DOMRect)).mockImplementation(() => ({ height: 400 } as DOMRect))
    fireEvent.click(unfoldBar())
    expect(animate).not.toHaveBeenCalled()
  })
})

describe('switching questions slides the next card in (item-f1ed48)', () => {
  let animate: ReturnType<typeof vi.fn>
  beforeEach(() => {
    animate = vi.fn(() => ({ cancel: vi.fn() }) as unknown as Animation)
    Object.assign(HTMLElement.prototype, { animate })
  })
  afterEach(() => {
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate
  })

  /** Two cards; `step` is what the pager's › does (swap or not). */
  function renderStack(step: (show: (next: Decision) => void) => void) {
    const client = createQueryClient()
    let shown = ask('q1')
    const show = (next: Decision) => { shown = next }
    const element = () => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <NewViewPhoneProvider value={false}>
            <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
              <GoalReplyLine key={shown.id} decision={shown} position={1} total={2} movable onPrev={() => undefined} onNext={() => step(show)} tasks={[]} ownerId="ws"
                onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn(() => Promise.resolve())} onSend={vi.fn(() => Promise.resolve())} />
            </GoalScopeContext.Provider>
          </NewViewPhoneProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )
    const view = render(element())
    return { show, rerender: () => view.rerender(element()) }
  }

  it('a pager step slides the card it brings from that side; a plain mount does not', () => {
    const stack = renderStack((show) => show(ask('q2')))
    expect(animate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    stack.rerender()
    expect(animate).toHaveBeenCalledWith({ opacity: [0, 1], transform: ['translateX(24px)', 'none'] }, expect.objectContaining({ duration: 200 }))
  })

  it('reduced motion swaps the card without the slide', () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('reduced-motion'), addEventListener: () => {}, removeEventListener: () => {} }))
    const stack = renderStack((show) => show(ask('q2')))
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    stack.rerender()
    expect(screen.getByRole('button', { name: 'Next question' })).not.toBeNull()
    expect(animate).not.toHaveBeenCalled()
  })

  it('a step that brought nothing never slides a card arriving later', async () => {
    const stack = renderStack(() => undefined)
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)) })
    stack.show(ask('q3'))
    stack.rerender()
    expect(animate).not.toHaveBeenCalled()
  })
})

/** A review card that posted, with no other review waiting. */
const posted = (id: string) => ({
  ...ask(id),
  askAnswer: 'Post selected\nPost items: none · state: approve · body: skip',
  ask: {
    questions: [{ header: 'Review', question: 'Post the review of PR 7?', options: [{ label: 'Post selected' }, { label: "Don't post" }] }],
    preview: { kind: 'review', body: 'Synthetic summary.', prUrl: 'https://github.com/fixture-owner/review-fixture/pull/7', items: [] },
  },
  reviewPublishReceipt: {
    status: 'posted', action: 'approve', prNumber: 7, prUrl: 'https://github.com/fixture-owner/review-fixture/pull/7', commentCount: 0,
    attemptId: '2f6c8a4e-1b3d-4e5f-9a7b-0c1d2e3f4a5b', startedAt: '2026-12-04T08:00:00.000Z',
    reviewUrl: 'https://github.com/fixture-owner/review-fixture/pull/7#pullrequestreview-1',
  },
}) as unknown as Decision

const pendingReview = (id: string) => ({
  ...posted(id), askAnswer: undefined, reviewPublishReceipt: undefined,
  ask: {
    questions: [{ header: 'Publish', question: 'Approve the widget guide?', options: [{ label: 'Post selected' }] }],
    preview: { kind: 'review', prUrl: 'https://github.com/example/widgets/pull/42', recommendation: { state: 'approve', reason: 'Examples are clear.' }, items: [] },
  },
}) as unknown as Decision

describe('the review dock from the goal queue', () => {
  it('reserves the review people row while the merge-state read is pending', () => {
    const review = pendingReview('review-people-loading')
    if (review.kind !== 'assistant' || !review.ask?.preview) throw new Error('Expected review drafts')
    const { client } = renderLine({
      ...review,
      ask: { ...review.ask, preview: { ...review.ask.preview, report: `${DESIGN_PROJECT}/review-guide` } },
    })

    expect(client.getQueryState(['merge-card-state', DESIGN_PROJECT, 42])).toMatchObject({ status: 'pending', fetchStatus: 'fetching' })
    expect(card().querySelector('[data-slot="goal-review-people"]')).not.toBeNull()
    expect(screen.queryByRole('button', { name: /People and labels/ })).toBeNull()
  })

  it.each([
    { repo: 'another/widgets', same: false },
    { repo: 'Example/Widgets', same: true },
  ])('only shows people from the review PR when the lookup returns $repo', ({ repo, same }) => {
    const review = pendingReview('review-people')
    if (review.kind !== 'assistant' || !review.ask?.preview) throw new Error('Expected review drafts')
    const reply = renderLine({
      ...review,
      ask: { ...review.ask, preview: { ...review.ask.preview, report: `${DESIGN_PROJECT}/review-guide` } },
    })
    reply.unmount()
    reply.client.setQueryData(['merge-card-state', DESIGN_PROJECT, 42], reviewPeopleFixture(42, `https://github.com/${repo}/pull/42/`))
    reply.remount()
    expect(Boolean(screen.queryByRole('button', { name: /People and labels/ }))).toBe(same)
    expect(Boolean(card().querySelector('[data-slot="goal-review-people"]'))).toBe(same)
  })

  it('shows the review header’s PR status from the drafting task’s project', () => {
    const review = pendingReview('review-chip-status')
    if (review.kind !== 'assistant' || !review.ask?.preview) throw new Error('Expected review drafts')
    renderLine({
      ...review,
      ask: {
        ...review.ask,
        preview: { ...review.ask.preview, prUrl: 'https://github.com/acme/widget/pull/20101', report: `${DESIGN_PROJECT}/review-guide` },
      },
    })
    const chip = card().querySelector('[data-slot="goal-reply-head"] [data-slot="pr-chip"]')
    expect(chip?.getAttribute('data-status')).toBe('ready')
  })

  it('shows a folded review by its question alone, never the details under it', () => {
    const pending = pendingReview('review-fold-details')
    if (pending.kind !== 'assistant' || !pending.ask) throw new Error('Expected a review question')
    renderLine({ ...pending, ask: { ...pending.ask, questions: [{ ...pending.ask.questions[0]!, question: 'Approve the\nwidget guide?\n---\nPosts to the sample pull request.' }] } }, false)
    fireEvent.keyDown(document.body, { key: 'f' })
    expect(document.querySelector('[data-slot="goal-reply-label"]')?.textContent).toBe('Approve the widget guide?')
    expect(screen.getByRole('button', { name: 'Show the question: Approve the widget guide?' })).toBeTruthy()
    expect(document.querySelector('[data-slot="pr-chip"]')?.getAttribute('aria-label')).toContain('for Approve the widget guide?')
    expect(card().textContent).not.toContain('---')
  })

  it('folds a review with F and leaves the composer alone when typing f', () => {
    renderLine(pendingReview('review-fold-key'), false)
    fireEvent.keyDown(document.body, { key: 'f' })
    expect(card().dataset.folded).toBe('true')
    fireEvent.keyDown(document.body, { key: 'F' })
    expect(card().dataset.folded).toBeUndefined()
    const composer = screen.getByRole('textbox', { name: /^Answer:/ })
    fireEvent.keyDown(composer, { key: 'f' })
    fireEvent.change(composer, { target: { value: 'f' } })
    expect((composer as HTMLTextAreaElement).value).toBe('f')
    expect(card().dataset.folded).toBeUndefined()
  })

  it('shows clickable review queue dots for a short stack', () => {
    const onJump = vi.fn()
    renderLine(pendingReview('review-dots'), false, undefined, {
      total: 2, onPrev: vi.fn(), onNext: vi.fn(), onJump,
      stack: [{ id: 'review-dots', kind: 'other', label: 'Widget guide' }, { id: 'review-next', kind: 'other', label: 'Timer tests' }],
    })
    const dots = card().querySelector('[data-slot="merge-card-dots"]') as HTMLElement
    fireEvent.click(within(dots).getByRole('button', { name: /Timer tests/ }))
    expect(onJump).toHaveBeenCalledWith('review-next')
  })

  it.each([false, true])('opens the short review queue from its counter (phone: %s)', (phone) => {
    const onJump = vi.fn()
    renderLine(pendingReview('review-current'), phone, undefined, {
      position: 2, total: 5, onPrev: vi.fn(), onNext: vi.fn(), onJump,
      stack: Array.from({ length: 5 }, (_, index) => ({
        id: index === 1 ? 'review-current' : `review-${index}`,
        kind: 'review', label: `Widget review ${index + 1}`, number: 41 + index, status: 'Needs your answer',
      })),
    })
    const count = screen.getByRole('button', { name: 'All 5 waiting cards' })
    expect(count.textContent).toBe('2 of 5')
    fireEvent.click(count)
    let queue = screen.getByRole('group', { name: 'Reviews' })
    expect(within(queue).getAllByRole('button')).toHaveLength(5)
    const current = within(queue).getByRole('button', { name: /Widget review 2/ })
    expect(current.getAttribute('aria-current')).toBe('true')
    fireEvent.click(current)
    expect(onJump).not.toHaveBeenCalled()
    fireEvent.click(count)
    queue = screen.getByRole('group', { name: 'Reviews' })
    fireEvent.click(within(queue).getByRole('button', { name: /#45\s*Widget review 5\s*Needs your answer/ }))
    expect(onJump).toHaveBeenCalledWith('review-4')
    expect(screen.queryByRole('group', { name: 'Reviews' })).toBeNull()
  })

  it('lists pending and failed reviews with their PR and status', () => {
    const failed = posted('review-failed')
    if (failed.kind !== 'assistant' || failed.reviewPublishReceipt?.status !== 'posted') throw new Error('Expected a posted review receipt')
    expect(stackEntries([
      pendingReview('review-pending'),
      { ...failed, reviewPublishReceipt: { ...failed.reviewPublishReceipt, status: 'failed', error: 'Synthetic refusal.', retryable: true } },
    ])).toEqual([
      { id: 'review-pending', kind: 'review', label: 'Approve the widget guide?', number: 42, status: 'Needs your answer' },
      { id: 'review-failed', kind: 'review', label: 'Post the review of PR 7?', number: 7, status: 'Needs a check' },
    ])
  })

  it('labels a review with its question, never the details under it', () => {
    const pending = pendingReview('review-details')
    if (pending.kind !== 'assistant' || !pending.ask) throw new Error('Expected a review question')
    const [question] = pending.ask.questions
    expect(stackEntries([{
      ...pending, ask: { ...pending.ask, questions: [{ ...question!, question: 'Approve the\nwidget guide?\n---\nPosts to the sample pull request.' }] },
    }])[0]).toMatchObject({ kind: 'review', label: 'Approve the widget guide?' })
  })

  it('uses the full review queue count and loads statuses for merge proposals without a task', () => {
    const onJump = vi.fn()
    renderLine(pendingReview('review-list'), false, undefined, {
      position: 9, total: 13, onPrev: vi.fn(), onNext: vi.fn(), onJump,
      stack: [
        { id: 'merge-only', kind: 'merge', projectId: DESIGN_PROJECT, number: 20101, title: 'Queue widget exports' },
        { id: 'review-list', kind: 'other', label: 'Widget guide' },
        ...Array.from({ length: 6 }, (_, index) => ({ id: `review-${index}`, kind: 'other' as const, label: `Widget review ${index}` })),
      ],
    })
    const count = screen.getByRole('button', { name: 'All 8 waiting cards' })
    expect(count.textContent).toBe('9 of 13')
    fireEvent.click(count)
    const ready = screen.getByRole('group', { name: 'Ready to merge' })
    fireEvent.click(within(ready).getByRole('button', { name: /Queue widget exports/ }))
    expect(onJump).toHaveBeenCalledWith('merge-only')
  })

  it('sends from the Message the goal composer after a review receipt', async () => {
    const onChat = vi.fn(async () => {})
    renderLine(posted('review-chat'), false, undefined, { onChat })
    const composer = screen.getByRole('textbox', { name: 'Message the goal' })
    fireEvent.change(composer, { target: { value: 'Review complete' } })
    await act(async () => { fireEvent.keyDown(composer, { key: 'Enter' }) })
    expect(onChat).toHaveBeenCalledWith('Review complete', [])
  })
})

it('adds no empty action row to a failed review card without Skip or Dismiss', () => {
  const failed = posted('review-extras')
  if (failed.kind !== 'assistant' || failed.reviewPublishReceipt?.status !== 'posted') throw new Error('Expected a posted review receipt')
  // Two questions: the review box holds this card but does not draw it.
  renderLine({
    ...failed, ask: (ask('review-extras') as typeof failed).ask,
    reviewPublishReceipt: { ...failed.reviewPublishReceipt, status: 'failed', error: 'Synthetic refusal.', failure: 'transient', retryable: true },
  } as Decision, false)
  fireEvent.click(screen.getByRole('button', { name: 'Edit choices' }))
  expect(screen.getByRole('button', { name: /Command palette/ })).toBeTruthy()
  expect(document.querySelector('[data-slot="ask-extra-actions"]')).toBeNull()
})

describe('phone review and merge drags', () => {
  it('lets scrolled review drafts handle the whole swipe, then folds from the top', () => {
    const review = posted('review-drag')
    renderLine({ ...review, reviewPublishReceipt: undefined, askAnswer: undefined } as Decision)
    const drafts = content()
    Object.defineProperty(card(), 'offsetHeight', { value: 420 })
    drafts.scrollTop = 90
    fireEvent.touchStart(drafts, { touches: [{ clientX: 100, clientY: 300 }] })
    expect(fireEvent.touchMove(drafts, { touches: [{ clientX: 100, clientY: 345 }] })).toBe(true)
    drafts.scrollTop = 0
    fireEvent.touchEnd(drafts, { changedTouches: [{ clientX: 100, clientY: 420 }] })
    expect(card().dataset.folded).toBeUndefined()

    fireEvent.touchStart(drafts, { touches: [{ clientX: 100, clientY: 300 }] })
    expect(fireEvent.touchMove(drafts, { touches: [{ clientX: 100, clientY: 370 }] })).toBe(false)
    expect(card().style.translate).toBe('0 70px')
    expect(card().dataset.folded).toBeUndefined()
    fireEvent.touchEnd(drafts, { changedTouches: [{ clientX: 100, clientY: 370 }] })
    expect(card().dataset.folded).toBe('true')
    swipe(unfoldBar(), -120)
    expect(card().dataset.folded).toBeUndefined()
  })

  it('uses the same drag on the shared merge card and keeps the button available', () => {
    renderLine({
      id: 'merge-drag', kind: 'action', seq: 1, at: '2026-12-04T08:00:00.000Z', status: 'pending', reason: 'Reviews approved.',
      action: { type: 'merge-pr', number: 7, projectId: 'fixture', title: 'Cache widget previews', headSha: 'a'.repeat(40) },
    } as Decision)
    const section = card().querySelector<HTMLElement>('[data-slot="merge-card"]')!
    swipe(section, 120)
    expect(section.dataset.folded).toBe('true')
    swipe(section, -120)
    expect(section.dataset.folded).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: 'Hide the merge card' }))
    expect(section.dataset.folded).toBe('true')
  })
})

it('keeps the post button alone on a phone and moves the other review actions into More actions', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 767px)', addEventListener() {}, removeEventListener() {} }))
  const review = posted('phone-actions')
  const skip = vi.fn()
  renderLine({ ...review, reviewPublishReceipt: undefined, askAnswer: undefined } as Decision, true, undefined, { dismissKey: 'fixture-question', onSkipAsk: skip })
  expect(screen.queryByRole('button', { name: 'Discard review (post nothing)' })).toBeNull()
  expect(screen.queryByRole('button', { name: /^Skip$/ })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Dismiss question' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
  expect(screen.getByRole('button', { name: 'Re-review at the current PR head' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Discard review (post nothing)' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Dismiss question' })).toBeTruthy()
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: /^Skip$/ })) })
  expect(skip).toHaveBeenCalledOnce()
  expect(screen.queryByRole('button', { name: /^Skip$/ })).toBeNull()
})

describe('Next on a posted review slides only the card it brings (item-f1ed48)', () => {
  let animate: ReturnType<typeof vi.fn>
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    animate = vi.fn(() => ({ cancel: vi.fn() }) as unknown as Animation)
    Object.assign(HTMLElement.prototype, { animate })
  })
  afterEach(() => {
    vi.useRealTimers()
    delete (HTMLElement.prototype as Partial<HTMLElement>).animate
    goalReceipt.mockReset()
    // The 500 ms drop timer dies with the fake timers; the step it would drop must not leak.
    __resetQuestionMoveForTests()
  })

  /** The goal's reply line; `byCursor` keys it the way the page keys a stack cursor, so a revision stays in place. */
  function renderReply(first: Decision, byCursor = false, queued = false, phone = false) {
    const client = createQueryClient()
    const onDecide = vi.fn(async () => {})
    const onAnswerSplit = vi.fn(async () => {})
    let shown = first
    const element = () => (
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <NewViewPhoneProvider value={phone}>
            <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
              <GoalReplyLine key={byCursor ? 'cursor' : shown.id} decision={shown} position={1} total={queued ? 2 : 1} tasks={[]} ownerId="ws"
                {...(queued ? { onPrev: vi.fn(), onNext: vi.fn() } : {})}
                onDecide={onDecide} onAnswerSplit={onAnswerSplit} onAnswerAsk={vi.fn(() => Promise.resolve())} onSend={vi.fn(() => Promise.resolve())} />
            </GoalScopeContext.Provider>
          </NewViewPhoneProvider>
        </MemoryRouter>
      </QueryClientProvider>
    )
    const view = render(element())
    return { client, onDecide, onAnswerSplit, arrive: (next: Decision) => { shown = next; view.rerender(element()) } }
  }
  const next = async () => {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Back to chat' })) })
  }
  const slid = () => animate.mock.calls.some(([frames]) => JSON.stringify(frames).includes('translateX'))

  it('a refused Next never slides the card that arrives next', async () => {
    goalReceipt.mockRejectedValue(new Error('Synthetic refusal.'))
    const reply = renderReply(posted('r1'))
    await next()
    reply.arrive(ask('q2'))
    expect(slid()).toBe(false)
  })

  it('a Next that went through slides the card its refetch brings within 500 ms', async () => {
    goalReceipt.mockResolvedValue({ message: {} })
    const reply = renderReply(posted('r1'))
    await next()
    await act(async () => { vi.advanceTimersByTime(300) })
    reply.arrive(ask('q2'))
    expect(slid()).toBe(true)
  })

  it('ignores a second tap on Post or Discard when the next review arrives', async () => {
    goalReceipt.mockResolvedValue({ message: {} })
    const reply = renderReply(posted('r1'), false, true)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next →' })) })
    reply.arrive(pendingReview('r2'))
    const post = screen.getByRole<HTMLButtonElement>('button', { name: 'Approve, no comments' })
    const discard = screen.getByRole<HTMLButtonElement>('button', { name: 'Discard review (post nothing)' })
    expect(post.disabled).toBe(true)
    expect(discard.disabled).toBe(true)
    fireEvent.click(post)
    fireEvent.click(discard)
    expect(goalReceipt).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(post.disabled).toBe(false)
    expect(discard.disabled).toBe(false)
    await act(async () => { fireEvent.click(post) })
    expect(goalReceipt).toHaveBeenLastCalledWith(expect.anything(), 'ws', 'g1', 'r2', expect.objectContaining({ operation: 'submit' }))
  })

  it.each([
    ['Post again', 'retry', { failure: 'transient' }],
    ['Post anyway as a comment', 'post-comment', { failure: 'closed', canPostComment: true }],
    ['Re-review the new changes', 'redo', { failure: 'moved', redoHeadSha: 'b'.repeat(40) }],
  ])('ignores a second tap on %s when the next card is a failed review', async (name, kind, failure) => {
    goalReceipt.mockResolvedValue({ message: {} })
    const reply = renderReply(posted('r1'), false, true)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next →' })) })
    const arriving = posted('r2')
    if (arriving.kind !== 'assistant') throw new Error('Expected a review')
    reply.arrive({ ...arriving, reviewPublishReceipt: { ...arriving.reviewPublishReceipt!, status: 'failed', retryable: true, error: 'Synthetic failure.', ...failure } } as Decision)
    const again = screen.getByRole<HTMLButtonElement>('button', { name })
    expect(again.disabled).toBe(true)
    fireEvent.click(again)
    expect(goalReceipt).toHaveBeenCalledTimes(1)
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(again.disabled).toBe(false)
    await act(async () => { fireEvent.click(again) })
    expect(goalReceipt).toHaveBeenLastCalledWith(expect.anything(), 'ws', 'g1', 'r2', expect.objectContaining({ operation: kind }))
  })

  function renderPickerQueue(items: Decision[]) {
    const stack = stackEntries(items)
    const onDecide = vi.fn(async () => {})
    function Queue() {
      const cursor = useQuestionCursor(items)
      const current = cursor.current!
      return <GoalReplyLine key={current.kind === 'action' ? 'merge-queue' : cursor.key} decision={current}
        position={cursor.index + 1} total={items.length} stack={stack} tasks={[]} ownerId="ws"
        onJump={cursor.goTo} onPrev={cursor.prev} onNext={cursor.next} onDecide={onDecide}
        onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn(async () => {})} />
    }
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <NewViewPhoneProvider value={true}>
            <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
              <Queue />
            </GoalScopeContext.Provider>
          </NewViewPhoneProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const counter = () => screen.getByRole('button', { name: `All ${items.length} waiting cards` })
    const jump = async (label: RegExp) => {
      fireEvent.click(counter())
      const row = within(screen.getByRole('dialog', { name: 'Waiting cards' })).getByRole('button', { name: label })
      row.focus()
      fireEvent.click(row)
      await act(async () => { vi.advanceTimersByTime(0) })
    }
    return { counter, jump, onDecide }
  }

  it('picker jumps focus the new counter and pause actions on review and merge cards', async () => {
    const review = pendingReview('review-drafts')
    if (review.kind !== 'assistant' || !review.ask?.preview) throw new Error('Expected review drafts')
    const { counter, jump, onDecide } = renderPickerQueue([
      review,
      {
        ...review, id: 'review-with-comment', ask: {
          ...review.ask, questions: [{ header: 'Publish', question: 'Approve the widget examples?', options: [{ label: 'Post selected' }] }],
          preview: { ...review.ask.preview, items: [{ id: 'example', body: 'Add a sample widget.' }] },
        },
      },
      {
        id: 'merge-guide', kind: 'action', seq: 3, at: '2026-12-04T08:03:00Z', status: 'pending', reason: 'Checks passed.',
        action: { type: 'merge-pr', number: 43, projectId: 'fixture', title: 'Update the widget guide', method: 'squash' },
      },
    ])
    const first = counter()
    await jump(/Approve the widget guide/)
    expect(counter()).toBe(first)
    expect(document.activeElement).toBe(first)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Approve, no comments' }).disabled).toBe(false)

    await jump(/Approve the widget examples/)
    const second = counter()
    expect(second).not.toBe(first)
    expect(second.textContent).toBe('2 of 3')
    const post = screen.getByRole<HTMLButtonElement>('button', { name: 'Approve with 1 comment' })
    const draft = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Post' })
    expect(post.disabled).toBe(true)
    expect(document.activeElement).toBe(second)
    fireEvent.click(draft)
    fireEvent.click(post)
    expect(draft.checked).toBe(true)
    expect(goalReceipt).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(post.disabled).toBe(false)
    fireEvent.click(draft)
    expect(draft.checked).toBe(false)

    await jump(/Update the widget guide/)
    const third = counter()
    expect(third.textContent).toBe('3 of 3')
    expect(document.activeElement).toBe(third)
    const merge = screen.getByRole<HTMLButtonElement>('button', { name: 'Squash and merge' })
    expect(merge.disabled).toBe(true)
    fireEvent.click(merge)
    expect(onDecide).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(merge.disabled).toBe(false)

    await jump(/Approve the widget guide/)
    expect(counter().textContent).toBe('1 of 3')
    expect(document.activeElement).toBe(counter())
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Approve, no comments' }).disabled).toBe(true)
  })

  it('opens the picker as a bottom sheet on a phone, on the current card, and focuses the picked card’s counter', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 767px)', addEventListener() {}, removeEventListener() {} }))
    const { counter, jump } = renderPickerQueue([posted('review-posted'), pendingReview('review-pending')])
    fireEvent.click(counter())
    const sheet = screen.getByRole('dialog', { name: 'Waiting cards' })
    // The sheet is a modal dialog, the desktop popover is not.
    expect(document.querySelector('[data-slot="dialog-overlay"]')).not.toBeNull()
    expect(document.activeElement).toBe(within(sheet).getByRole('button', { name: /Post the review of PR 7/ }))
    fireEvent.keyDown(sheet, { key: 'Escape' })
    await jump(/Approve the widget guide/)
    expect(screen.queryByRole('dialog', { name: 'Waiting cards' })).toBeNull()
    expect(counter().textContent).toBe('2 of 2')
    expect(document.activeElement).toBe(counter())
  })

  it('picker jumps pause the review state buttons for 500 ms', async () => {
    const { jump } = renderPickerQueue([posted('review-posted'), pendingReview('review-pending')])
    await jump(/Approve the widget guide/)
    const group = screen.getByRole('radiogroup', { name: 'Review state' })
    const approve = within(group).getByRole('radio', { name: 'Approve' })
    const comment = within(group).getByRole('radio', { name: 'Comment' })
    const requestChanges = within(group).getByRole('radio', { name: 'Request changes' })
    for (const button of within(group).getAllByRole<HTMLButtonElement>('radio')) expect(button.disabled).toBe(true)
    fireEvent.click(comment)
    fireEvent.click(requestChanges)
    fireEvent.keyDown(group, { key: 'ArrowRight' })
    expect(approve.getAttribute('aria-checked')).toBe('true')

    await act(async () => { vi.advanceTimersByTime(500) })
    for (const button of within(group).getAllByRole<HTMLButtonElement>('radio')) expect(button.disabled).toBe(false)
    fireEvent.click(comment)
    expect(comment.getAttribute('aria-checked')).toBe('true')
    fireEvent.keyDown(group, { key: 'ArrowRight' })
    expect(approve.getAttribute('aria-checked')).toBe('true')
  })

  it('ignores a second tap on Post for 500 ms after Edit choices', async () => {
    goalReceipt.mockResolvedValue({ message: {} })
    const pending = pendingReview('review-edit')
    const failed = posted('review-edit')
    if (failed.kind !== 'assistant' || failed.reviewPublishReceipt?.status !== 'posted') throw new Error('Expected a posted review receipt')
    renderReply({
      ...pending,
      reviewPublishReceipt: { ...failed.reviewPublishReceipt, status: 'failed', error: 'Synthetic refusal.', failure: 'transient', retryable: true },
    } as Decision)
    fireEvent.click(screen.getByRole('button', { name: 'Edit choices' }))
    const post = document.querySelector<HTMLButtonElement>('[data-slot="ask-post-selected"]')!
    expect(post.closest('[data-slot="goal-review-actions"]')).toBeTruthy()
    fireEvent.click(post)
    await act(async () => { vi.advanceTimersByTime(499) })
    expect(post.disabled).toBe(true)
    fireEvent.click(post)
    expect(goalReceipt).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(1) })
    expect(post.disabled).toBe(false)
    await act(async () => { fireEvent.click(post) })
    expect(goalReceipt).toHaveBeenCalledOnce()
    expect(JSON.stringify(goalReceipt.mock.calls[0])).toContain('"operation":"submit"')
  })

  it('ignores a second tap on Merge or Don’t merge when the next card is a merge proposal', async () => {
    goalReceipt.mockResolvedValue({ message: {} })
    const reply = renderReply(posted('r1'), false, true)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next →' })) })
    reply.arrive({
      id: 'merge-r2', kind: 'action', seq: 2, at: '2026-12-04T08:01:00Z', status: 'pending', reason: 'Checks passed.',
      action: { type: 'merge-pr', number: 42, projectId: 'fixture', title: 'Update the widget guide', method: 'squash' },
    })
    const merge = screen.getByRole<HTMLButtonElement>('button', { name: 'Squash and merge' })
    const reject = screen.getByRole<HTMLButtonElement>('button', { name: 'Don’t merge' })
    expect(merge.disabled).toBe(true)
    expect(reject.disabled).toBe(true)
    fireEvent.click(merge)
    fireEvent.click(reject)
    expect(reply.onDecide).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(merge.disabled).toBe(false)
    expect(reject.disabled).toBe(false)
    await act(async () => { fireEvent.click(merge) })
    expect(reply.onDecide).toHaveBeenCalledWith('merge-r2', 'approve', expect.anything())
  })

  it.each([
    { layout: 'desktop', phone: false, kind: 'merge' },
    { layout: 'phone', phone: true, kind: 'merge' },
    { layout: 'desktop', phone: false, kind: 'review' },
    { layout: 'phone', phone: true, kind: 'review' },
  ])('ignores a second tap on the people line of the next $kind on $layout', async ({ phone, kind }) => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: phone && query === '(max-width: 767px)', addEventListener() {}, removeEventListener() {} }))
    goalReceipt.mockResolvedValue({ message: {} })
    const reply = renderReply(posted('r1'), false, true, phone)
    reply.client.setQueryData(['merge-card-state', DESIGN_PROJECT, 42], {
      available: true,
      mergeState: { state: 'open', mergeable: 'mergeable', methods: ['squash'], defaultMethod: 'squash', checks: [], baseRef: 'main', url: 'https://github.com/example/widgets/pull/42' },
      people: {
        author: { login: 'the-widget-workshop-contributor' },
        reviewers: Array.from({ length: 7 }, (_, index) => ({ login: `widget-reviewer-${index}`, state: 'approved' })),
        labels: Array.from({ length: 16 }, (_, index) => ({ name: `widget-label-${index}` })),
      },
    })
    const review = pendingReview('r2')
    if (review.kind !== 'assistant' || !review.ask?.preview) throw new Error('Expected review drafts')
    const incoming: Decision = kind === 'merge' ? {
      id: 'merge-r2', kind: 'action', seq: 2, at: '2026-12-04T08:01:00Z', status: 'pending', reason: 'Checks passed.',
      action: { type: 'merge-pr', number: 42, projectId: DESIGN_PROJECT, title: 'Update the widget guide', method: 'squash' },
    } : {
      ...review,
      ask: { ...review.ask, preview: { ...review.ask.preview, report: `${DESIGN_PROJECT}/review-guide` } },
    }
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next →' })) })
    reply.arrive(incoming)
    const line = screen.getByRole<HTMLButtonElement>('button', { name: /People and labels: by the-widget-workshop-contributor, 7 approved, 16 labels/ })
    expect(line.disabled).toBe(true)
    fireEvent.click(line)
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(line.disabled).toBe(false)
    fireEvent.click(line)
    const list = screen.getByRole('dialog', { name: phone ? 'People and labels' : 'People and labels of #42' })
    expect(list.querySelectorAll('[data-slot="merge-card-reviewer"]')).toHaveLength(7)
    expect(list.querySelectorAll('[data-slot="merge-card-label"]')).toHaveLength(16)
    fireEvent.keyDown(list, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: kind === 'merge' ? 'Hide the merge card' : 'Fold the question' }))
    expect(screen.queryByRole('button', { name: /People and labels/ })).toBeNull()
  })

  it.each([
    {
      button: 'Hand it over',
      action: { type: 'handoff', goalId: 'g1', projectId: 'fixture', workspaceName: 'Widgets', title: 'Update widget labels', text: 'Clarify the widget labels.' },
      callback: 'onDecide',
      answer: 'approve',
    },
    {
      button: 'Make it its own goal',
      action: { type: 'split', goalId: 'g1', title: 'Update widget labels', text: 'Clarify the widget labels.' },
      callback: 'onAnswerSplit',
      answer: 'own-goal',
    },
  ] as const)('ignores a second tap on $button when the next card arrives', async ({ button, action, callback, answer }) => {
    goalReceipt.mockResolvedValue({ message: {} })
    const reply = renderReply(posted('r1'), false, true)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Next →' })) })
    reply.arrive({
      id: 'action-r2', kind: 'action', seq: 2, at: '2026-12-04T08:01:00Z', status: 'pending', reason: 'Follow-up work.', action,
    })
    const primary = screen.getByRole<HTMLButtonElement>('button', { name: button })
    expect(primary.disabled).toBe(true)
    fireEvent.click(primary)
    expect(reply[callback]).not.toHaveBeenCalled()
    await act(async () => { vi.advanceTimersByTime(500) })
    expect(primary.disabled).toBe(false)
    await act(async () => { fireEvent.click(primary) })
    expect(reply[callback]).toHaveBeenCalledExactlyOnceWith('action-r2', answer)
  })

  it('a card arriving after 500 ms does not slide', async () => {
    goalReceipt.mockResolvedValue({ message: {} })
    const reply = renderReply(posted('r1'))
    await next()
    await act(async () => { vi.advanceTimersByTime(600) })
    reply.arrive(ask('q2'))
    expect(slid()).toBe(false)
  })

  it('a revision landing in the same box does not slide it in place', async () => {
    goalReceipt.mockResolvedValue({ message: {} })
    const reply = renderReply(posted('r1'), true)
    await next()
    reply.arrive(posted('r1-v2'))
    expect(slid()).toBe(false)
  })
})

const single = (id: string) => ({
  ...ask(id),
  ask: { questions: [{ header: 'Variant', question: 'Which variant?', options: [{ label: 'Centered modal' }, { label: 'Command palette' }] }] },
}) as unknown as Decision
const foldedBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Answer: Needs your answer' })
const reload = (view: { unmount: () => void }) => {
  view.unmount()
  resetAskSelections({ reload: true })
}

describe('the folded card keeps its reply line (item-42de31)', () => {
  it('offers the free-text box under the bar; one question answers as its Other… would', async () => {
    const answer = vi.fn((_question: unknown, _text: string) => Promise.resolve())
    renderLine(single('q1'), true, answer)
    fold()
    expect(document.querySelector('[data-slot="goal-reply-folded-input"]')).not.toBeNull()
    expect(screen.getAllByRole('textbox', { name: 'Answer: Needs your answer' })).toHaveLength(1)
    fireEvent.change(foldedBox(), { target: { value: 'Neither,\n a sheet' } })
    await act(async () => fireEvent.keyDown(foldedBox(), { key: 'Enter' }))
    expect(answer).toHaveBeenCalledWith(expect.objectContaining({ id: 'q1' }), 'Variant: Neither, a sheet', [])
    expect(foldedBox().value).toBe('')
  })

  it('an image pasted into the answer goes with it to the question (#2924 review)', async () => {
    // No staging server here: the image goes inline, as it does when an upload cannot start.
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new Error('offline'))))
    const answer = vi.fn((_question: unknown, _text: string, _attachments?: unknown[]) => Promise.resolve())
    renderLine(single('q1'), true, answer)
    fold()
    const file = new File([new Uint8Array([1, 2, 3])], 'mockup.png', { type: 'image/png' })
    fireEvent.paste(foldedBox(), { clipboardData: { items: [{ kind: 'file', type: file.type, getAsFile: () => file }] } })
    await vi.waitFor(() => expect(document.querySelector('[data-slot="goal-reply-folded-input"] img')).not.toBeNull())
    fireEvent.change(foldedBox(), { target: { value: 'Like this' } })
    await act(async () => fireEvent.keyDown(foldedBox(), { key: 'Enter' }))
    await vi.waitFor(() => expect(answer).toHaveBeenCalledTimes(1))
    expect(answer.mock.calls[0]![1]).toBe('Variant: Like this')
    expect(answer.mock.calls[0]![2]).toEqual([expect.objectContaining({ mediaType: 'image/png' })])
  })

  it('a card of several questions takes the words as they are', async () => {
    const answer = vi.fn((_question: unknown, _text: string) => Promise.resolve())
    renderLine(ask('q1'), true, answer)
    fold()
    fireEvent.change(foldedBox(), { target: { value: 'Build both, no shortcut' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send' })))
    expect(answer).toHaveBeenCalledWith(expect.objectContaining({ id: 'q1' }), 'Build both, no shortcut', [])
  })

  it('half-typed words move with the box between the bar and the open card', () => {
    renderLine(ask('q1'))
    fold()
    fireEvent.change(foldedBox(), { target: { value: 'half a thought' } })
    fireEvent.click(unfoldBar())
    expect(document.querySelector('[data-slot="goal-reply-folded-input"]')).toBeNull()
    expect(foldedBox().value).toBe('half a thought')
    fold()
    expect(foldedBox().value).toBe('half a thought')
  })
})

describe('picks survive a reload (item-42de31)', () => {
  const pick = () => screen.getByRole('button', { name: /Command palette/ })

  it.each([['phone', true], ['desktop', false]] as const)('%s: picked options come back after a reload', (_name, phone) => {
    const first = renderLine(ask('q1'), phone)
    fireEvent.click(pick())
    reload(first.view)
    renderLine(ask('q1'), phone)
    // It reopens on the first unanswered question.
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(pick().getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: /Centered modal/ }).getAttribute('aria-pressed')).toBe('false')
  })

  it('a folded card brings them back on unfold after a reload', () => {
    const first = renderLine(ask('q1'))
    fireEvent.click(pick())
    fold()
    reload(first.view)
    renderLine(ask('q1'))
    fireEvent.click(unfoldBar())
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(pick().getAttribute('aria-pressed')).toBe('true')
  })

  it('answered in words, the picks are spent', async () => {
    const first = renderLine(ask('q1'))
    fireEvent.click(pick())
    fold()
    fireEvent.change(foldedBox(), { target: { value: 'Never mind' } })
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send' })))
    reload(first.view)
    renderLine(ask('q1'))
    fireEvent.click(unfoldBar())
    expect(pick().getAttribute('aria-pressed')).toBe('false')
  })

  it('answered by its Send answer, the picks are spent', async () => {
    const first = renderLine(ask('q1'), false)
    fireEvent.click(pick())
    fireEvent.click(screen.getByRole('button', { name: /Yes, N/ }))
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Send answer' })))
    reload(first.view)
    renderLine(ask('q1'), false)
    expect(pick().getAttribute('aria-pressed')).toBe('false')
  })
})

describe('one question at a time (new view)', () => {
  it('shows one question, moves on with each pick, and sends once all are answered', () => {
    renderLine(ask('q1'), false)
    expect(screen.getByText('Question 1 of 2')).toBeTruthy()
    expect(screen.queryByText('Should N open the composer?')).toBeNull()
    expect(screen.queryByRole('button', { name: /Send answer/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Command palette/ }))
    expect(screen.getByText('Question 2 of 2')).toBeTruthy()
    expect(screen.queryByText('Which desktop Say something variant should be built?')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /No shortcut/ }))
    expect((screen.getByRole('button', { name: /Send answer/ }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('a merge card takes over the fold of the one it replaces', () => {
  const stored = (id: string) => localStorage.getItem(`cez-goal-question-folded:${id}`)
  beforeEach(() => localStorage.clear())

  it('reads the fold without storing it, so rendering has no side effect', () => {
    localStorage.setItem('cez-goal-question-folded:a', '1')
    expect(inheritedFold('a', 'b')).toBe(true)
    expect(stored('b')).toBeNull()
    saveInheritedFold('b', true)
    expect(stored('b')).toBe('1')
  })

  it('never folds the card Open question just unfolded, however often it renders', () => {
    localStorage.setItem('cez-goal-question-folded:a', '1')
    unfoldQuestion('b')
    expect([inheritedFold('a', 'b'), inheritedFold('a', 'b')]).toEqual([false, false])
    saveInheritedFold('b', false)
    // Only that once: the next step inherits again.
    expect(inheritedFold('a', 'b')).toBe(true)
  })
})
