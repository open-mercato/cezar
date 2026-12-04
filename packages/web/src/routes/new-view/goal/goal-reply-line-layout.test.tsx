import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'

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

it('keeps the pager outside the keyboard scroll region and the review controls inside it', () => {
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
  expect(details.getByRole('button', { name: 'Redo drafts' })).toBeTruthy()
  expect(details.getByRole('button', { name: /Request changes with/ })).toBeTruthy()
  const toggle = () => details.getByRole('button', { name: /What would be posted/ })
  fireEvent.click(toggle())
  expect(details.queryByText('Last draft')).toBeNull()
  fireEvent.click(toggle())
  expect(details.getByText('Last draft')).toBeTruthy()

  const pager = screen.getByRole('button', { name: 'Next question' })
  expect(region.contains(pager)).toBe(false)
  fireEvent.click(pager)
  expect(next).toHaveBeenCalledOnce()
})

it('has one scroll owner: an uncapped card that scrolls only inside its details (item-937413)', () => {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <GoalReplyLine decision={review} position={1} total={1} tasks={[]} ownerId="layout-test" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const card = document.querySelector('[data-slot="goal-reply"]') as HTMLElement
  // A viewport cap clipped the card at 60% of a tall window and nested a second scrollbar in it.
  expect(card.className).not.toMatch(/max-h-/)
  expect(card.className).toContain('min-h-0')
  expect(card.className).toContain('overflow-hidden')
  const region = screen.getByRole('region', { name: 'Decision details' })
  expect(region.className).toContain('overflow-y-auto')
  expect(region.className).toContain('min-h-0')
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
  expect(actions.querySelector('[data-slot="ask-publish-buttons"]')?.className).toContain('max-md:flex-col')
})
