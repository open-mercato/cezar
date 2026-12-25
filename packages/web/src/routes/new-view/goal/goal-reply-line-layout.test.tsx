import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'

import { GoalScopeContext } from './goal-panel'
import type { Decision } from './goal-reply'
import { GoalReplyLine } from './goal-reply-line'

afterEach(cleanup)

const review: Decision = {
  id: 'review-layout',
  seq: 1,
  at: '2026-12-03T08:00:00.000Z',
  kind: 'assistant',
  turn: 'chat',
  streaming: false,
  text: 'The review drafts are ready.',
  commands: [],
  ask: {
    questions: [{ header: 'Publish', question: 'Post the review?', options: [{ label: 'Yes' }, { label: 'No' }] }],
    preview: {
      kind: 'review',
      recommendation: { state: 'request-changes', reason: 'Two findings.' },
      items: [
        { id: 'first', file: 'a.ts', line: 12, body: 'First draft' },
        { id: 'last', file: 'z.ts', line: 42, body: 'Last draft' },
      ],
    },
  },
}

it('keeps the pager and review actions outside the scrolling drafts', () => {
  const next = vi.fn()
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <GoalReplyLine
          decision={review}
          position={1}
          total={2}
          tasks={[]}
          ownerId="layout-test"
          onDecide={vi.fn()}
          onAnswerSplit={vi.fn()}
          onAnswerAsk={vi.fn()}
          onSend={vi.fn()}
          onPrev={vi.fn()}
          onNext={next}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )

  const region = screen.getByRole('region', { name: 'Decision details' })
  expect(region.tabIndex).toBe(0)
  const details = within(region)
  expect(details.getByText('Last draft')).toBeTruthy()
  expect(details.getAllByRole('checkbox', { name: 'Post' })).toHaveLength(2)
  expect(details.getByRole('button', { name: 'Redo all drafts' })).toBeTruthy()
  const post = screen.getByRole('button', { name: /Request changes with/ })
  expect(region.contains(post)).toBe(false)
  expect(post.closest('[data-slot="goal-review-actions"]')).toBeTruthy()
  const toggle = () => details.getByRole('button', { name: /What gets posted/ })
  fireEvent.click(toggle())
  expect(details.queryByText('Last draft')).toBeNull()
  fireEvent.click(toggle())
  expect(details.getByText('Last draft')).toBeTruthy()

  const pager = screen.getByRole('button', { name: 'Next question' })
  expect(region.contains(pager)).toBe(false)
  fireEvent.click(pager)
  expect(next).toHaveBeenCalledOnce()
})

it('gives an open review a stable height and lets its drafts scroll independently', () => {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <GoalReplyLine decision={review} position={1} total={1} tasks={[]} ownerId="layout-test" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const card = document.querySelector('[data-slot="goal-reply"]') as HTMLElement
  expect(card.className).toContain('md:h-[min(38rem,72dvh)]')
  expect(card.className).toContain('min-h-0')
  expect(card.className).toContain('overflow-hidden')
  const region = screen.getByRole('region', { name: 'Decision details' })
  expect(region.className).toContain('overflow-y-auto')
  expect(region.className).toContain('min-h-0')
  fireEvent.click(screen.getByRole('button', { name: 'Fold the question' }))
  expect(card.className).not.toContain('md:h-[min(38rem,72dvh)]')
  fireEvent.click(screen.getByRole('button', { name: /^Show the question/ }))
  expect(card.className).toContain('md:h-[min(38rem,72dvh)]')
})

it('contains the publish card at phone width: wrap on the card, scroll only inside a hunk (item-bc2f94)', () => {
  const long = {
    ...review,
    ask: {
      ...review.ask!,
      preview: {
        ...review.ask!.preview,
        items: [{
          id: 'path',
          file: 'src/Core/Framework/Api/Controller/SalesChannelProxyController.php',
          line: 12,
          body: 'A finding with a very-long-unbroken-token-' + 'x'.repeat(80),
          hunk: '@@ -12,3 +12,4 @@\n context\n-old\n+new-very-long-unbroken-token-' + 'y'.repeat(80),
        }],
      },
    },
  }
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <GoalReplyLine decision={long} position={1} total={1} tasks={[]} ownerId="layout-test" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const card = document.querySelector('[data-slot="goal-reply"]') as HTMLElement
  expect(card.className).toMatch(/\bmin-w-0\b/)
  expect(card.className).toMatch(/\bw-full\b/)
  expect(card.className).toContain('max-md:max-w-[100vw]')
  const region = screen.getByRole('region', { name: 'Decision details' })
  expect(region.className).toContain('overflow-x-hidden')
  expect(region.className).toContain('wrap-anywhere')
  expect(region.className).toContain('ask-preview-hunk')
  const ask = document.querySelector('[data-slot="ask-card"]') as HTMLElement
  expect(ask.className).toContain('overflow-x-hidden')
  expect(ask.className).toContain('wrap-anywhere')
  expect(ask.className).toContain('min-w-0')
  const actions = document.querySelector('[data-slot="ask-publish-actions"]') as HTMLElement
  expect(actions.className).toContain('min-w-0')
  expect(actions.querySelector('[data-slot="ask-publish-buttons"]')?.className).toContain('flex-wrap')
  expect(screen.getByRole('button', { name: /Request changes with/ }).className).toContain('max-md:flex-1')
})

it('puts Skip in the publish action bar, never on a line of its own', () => {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <GoalReplyLine decision={review} position={1} total={2} tasks={[]} ownerId="layout-test" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSkipAsk={vi.fn()} onSend={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const secondary = document.querySelector('[data-slot="ask-publish-buttons"]') as HTMLElement
  expect(within(secondary).getByRole('button', { name: 'Skip' })).toBeTruthy()
  expect(within(secondary).getByRole('button', { name: 'Discard review (post nothing)' })).toBeTruthy()
  expect(screen.getAllByRole('button', { name: 'Skip' })).toHaveLength(1)
})

const threads = {
  available: true, prUrl: 'https://github.com/example/widgets/pull/42', headSha: 'a'.repeat(40),
  threads: [{
    id: 'thread-1', path: 'src/widgets/tokens.ts', line: 17, originalLine: 17, resolved: false, outdated: false, canResolve: true, moreReplies: false,
    comments: [{ author: 'sample-reviewer', body: 'Name the widget token.', fromPrAuthor: false }],
  }],
}
const withPreview = (preview: Partial<NonNullable<NonNullable<Extract<Decision, { kind: 'assistant' }>['ask']>['preview']>>) =>
  ({ ...review, ask: { ...review.ask!, preview: { ...review.ask!.preview!, ...preview } } }) as Decision

function renderReview(decision: Decision, props: Partial<ComponentProps<typeof GoalReplyLine>> = {}) {
  const client = createQueryClient()
  client.setQueryData(['review-threads', 'sample/widget-review', 'https://github.com/example/widgets/pull/42'], threads)
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalReplyLine decision={decision} position={1} total={2} tasks={[]} ownerId="layout-test" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} {...props} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

it('switches what the one post button posts with a single tap', () => {
  renderReview(review)
  const states = within(screen.getByRole('radiogroup'))
  expect(states.getAllByRole('radio').map((state) => state.textContent)).toEqual(['Comment', 'Approve', 'Request changes'])
  expect(states.getByRole('radio', { name: 'Request changes' }).getAttribute('aria-checked')).toBe('true')
  fireEvent.click(states.getByRole('radio', { name: 'Approve' }))
  expect(screen.getByRole('button', { name: /^Approve with/ }).textContent).toMatch(/^Approve/)
  expect(screen.queryByRole('button', { name: /^Request changes with/ })).toBeNull()
  expect(document.querySelectorAll('[data-slot="ask-post-selected"]')).toHaveLength(1)
})

it('opens and closes a comment’s code in place', async () => {
  const [first] = review.ask!.preview!.items!
  renderReview({ ...review, ask: { ...review.ask!, preview: { ...review.ask!.preview!, items: [{ ...first!, file: 'src/widgets/parser.ts', line: 12, hunk: '@@ -12,1 +12,1 @@\n-old widget\n+new widget' }] } } } as typeof review)
  expect(document.querySelector('[data-slot="ask-preview-hunk"]')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /See code/ }))
  await waitFor(() => expect(document.querySelector('[data-slot="ask-preview-hunk"]')?.textContent).toContain('new widget'))
  fireEvent.click(screen.getByRole('button', { name: /Hide code/ }))
  expect(document.querySelector('[data-slot="ask-preview-hunk"]')).toBeNull()
})

it('ticks and clears every draft with Select all', () => {
  renderReview(withPreview({ body: 'The widget summary.' }), { ownerId: 'select-all-test' })
  const all = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Select all' })
  const ticks = () => [screen.getByRole<HTMLInputElement>('checkbox', { name: 'Post review summary' }), ...screen.getAllByRole<HTMLInputElement>('checkbox', { name: 'Post' })].map((tick) => tick.checked)
  expect(all.checked).toBe(true)
  fireEvent.click(screen.getAllByRole('checkbox', { name: 'Post' })[0]!)
  expect(all.indeterminate).toBe(true)
  fireEvent.click(all)
  expect(ticks()).toEqual([true, true, true])
  expect(all.indeterminate).toBe(false)
  fireEvent.click(all)
  expect(ticks()).toEqual([false, false, false])
})

it('opens the earlier threads and counts the ones to resolve', () => {
  renderReview(withPreview({ report: 'sample/widget-review', prUrl: threads.prUrl }), { ownerId: 'earlier-threads-test' })
  const toggle = screen.getByRole('button', { name: /Earlier review threads \(1\)/ })
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('Name the widget token.')).toBeNull()
  fireEvent.click(toggle)
  expect(screen.getByText('Name the widget token.')).toBeTruthy()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Resolve after posting' }))
  expect(toggle.textContent).toContain('1 will be resolved')
  expect(document.querySelector('[data-slot="ask-post-selected"]')?.textContent).toContain('resolve 1 thread')
})

it.each([
  ['several questions', { ...review, ask: { ...review.ask!, questions: [...review.ask!.questions, { header: 'Colour', question: 'Which widget colour?', options: [{ label: 'Red' }, { label: 'Blue' }] }] } }],
  ['a recommendation without a state', withPreview({ kind: undefined, recommendation: { reason: 'Looks fine.' } })],
  ['only a summary', withPreview({ items: [], summary: 'Nothing to post.' })],
])('keeps Skip and Dismiss on a review card with %s', (_name, decision) => {
  const onSkipAsk = vi.fn()
  renderReview(decision as Decision, { onSkipAsk, dismissKey: 'fixture-question' })
  expect(screen.getByRole('button', { name: 'Dismiss question' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
  expect(onSkipAsk).toHaveBeenCalledOnce()
})

it('repeats the question only when the title is cut', () => {
  const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(66)
  const shown = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(44)
  const { unmount } = renderReview(review)
  expect(document.querySelector('[data-slot="ask-question"]')?.textContent).toBe('Post the review?')
  unmount()
  height.mockRestore()
  shown.mockRestore()
  renderReview(review)
  expect(document.querySelector('[data-slot="ask-question"]')).toBeNull()
})

it('keeps code, threads and links readable while posting', async () => {
  const decision = {
    ...withPreview({ report: 'sample/widget-review', prUrl: threads.prUrl, items: [{ id: 'first', file: 'a.ts', line: 12, body: 'First draft', hunk: '@@ -12,1 +12,1 @@\n-old widget\n+new widget' }] }),
    reviewPublishReceipt: { status: 'posting', action: 'comment', prNumber: 42, prUrl: threads.prUrl, commentCount: 1, attemptId: '2f6c8a4e-1b3d-4e5f-9a7b-0c1d2e3f4a5b', startedAt: review.at },
  } as Decision
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
          <GoalReplyLine decision={decision} position={1} total={1} tasks={[]} ownerId="layout-test" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} />
        </GoalScopeContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Post' }).disabled).toBe(true)
  const code = screen.getByRole<HTMLButtonElement>('button', { name: 'See code' })
  expect(code.closest('fieldset')).toBeNull()
  fireEvent.click(code)
  await waitFor(() => expect(document.querySelector('[data-slot="ask-preview-hunk"]')?.textContent).toContain('new widget'))
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }))
  expect(screen.getByRole('link', { name: 'PR diff' }).getAttribute('href')).toBe(`${threads.prUrl}/files`)
  expect(screen.getByRole('link', { name: 'Review report' })).toBeTruthy()
})

it('moves focus to the first draft from Review selections', () => {
  const at = (pull: number) => withPreview({ body: 'The widget summary.', prUrl: `https://github.com/example/widgets/pull/${pull}` })
  const props = { ownerId: 'review-selections-test' }
  const { unmount } = renderReview(at(42), props)
  fireEvent.click(screen.getAllByRole('checkbox', { name: 'Post' })[0]!)
  unmount()
  renderReview(at(43), props)
  fireEvent.click(screen.getByRole('button', { name: /What gets posted/ }))
  const review = screen.getByRole('button', { name: 'Review selections' })
  // jsdom has no layout, so the target size is pinned by its classes.
  expect(review.className).toContain('min-h-8')
  expect(review.className).toContain('max-md:min-h-11')
  fireEvent.click(review)
  expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: 'Post review summary' }))
})
