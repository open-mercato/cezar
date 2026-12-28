import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'

import type { Decision } from './goal-reply'
import { GoalReplyLine } from './goal-reply-line'
import { useQuestionCursor } from './question-nav'

beforeEach(() => vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {}))))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const split = (id: string, title: string, at: string) => ({
  id,
  seq: 1,
  at,
  kind: 'action',
  action: { type: 'split', title, runId: `run-${id}`, goalId: 'g1' },
  status: 'pending',
}) as unknown as Decision

const STACK = [split('d1', 'Widget docs', '2026-12-01T10:00:00Z'), split('d2', 'Acme banner', '2026-12-01T10:01:00Z'), split('d3', 'Cart icon', '2026-12-01T10:02:00Z')]

/** The goal page's wiring in miniature: the cursor picks the question, an answer drops it. */
function Stack({ initial = STACK }: { initial?: Decision[] }) {
  const [items, setItems] = useState(initial)
  const cursor = useQuestionCursor(items, 'g1')
  const current = cursor.current
  if (!current) return <p>No questions</p>
  return (
    <GoalReplyLine
      key={current.id}
      decision={current}
      position={cursor.index + 1}
      total={items.length}
      tasks={[]}
      ownerId="ws"
      onDecide={vi.fn()}
      onAnswerSplit={(id) => { setItems((list) => list.filter((item) => item.id !== id)); return Promise.resolve() }}
      onAnswerAsk={vi.fn()}
      onSend={vi.fn(() => Promise.resolve())}
      onPrev={cursor.prev}
      onNext={cursor.next}
    />
  )
}

const mount = (initial?: Decision[]) => render(
  <QueryClientProvider client={createQueryClient()}>
    <MemoryRouter><Stack {...(initial ? { initial } : {})} /></MemoryRouter>
  </QueryClientProvider>,
)
const label = () => document.querySelector('[data-slot="goal-reply-label"]')?.textContent
const question = () => document.querySelector('[data-slot="goal-reply"] p.text-base')?.textContent

describe('question-nav: moving between open questions', () => {
  it('question-nav-prev-next: ‹ › move through the stack and wrap at both ends', () => {
    mount()
    expect(label()).toBe('Belongs elsewhere? · 1 of 3')
    expect(question()).toContain('Widget docs')
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    expect(label()).toBe('Belongs elsewhere? · 2 of 3')
    expect(question()).toContain('Acme banner')
    fireEvent.click(screen.getByRole('button', { name: 'Previous question' }))
    fireEvent.click(screen.getByRole('button', { name: 'Previous question' }))
    expect(label()).toBe('Belongs elsewhere? · 3 of 3')
    expect(question()).toContain('Cart icon')
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    expect(label()).toBe('Belongs elsewhere? · 1 of 3')
  })

  it('question-nav-single: one question shows no arrows', () => {
    mount([STACK[0]!])
    expect(label()).toBe('Belongs elsewhere?')
    expect(screen.queryByRole('button', { name: 'Next question' })).toBeNull()
  })

  it('question-nav-keyboard: ←/→ move from inside or outside an empty reply', () => {
    mount()
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(label()).toBe('Belongs elsewhere? · 2 of 3')
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(label()).toBe('Belongs elsewhere? · 1 of 3')
    const reply = () => screen.getByRole('textbox', { name: /^Answer:/ })
    fireEvent.keyDown(reply(), { key: 'ArrowRight' })
    expect(label()).toBe('Belongs elsewhere? · 2 of 3')
    fireEvent.keyDown(reply(), { key: 'ArrowLeft' })
    expect(label()).toBe('Belongs elsewhere? · 1 of 3')
    const box = reply()
    fireEvent.change(box, { target: { value: 'keep it' } })
    fireEvent.keyDown(box, { key: 'ArrowRight' })
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(label()).toBe('Belongs elsewhere? · 1 of 3')
    fireEvent.change(box, { target: { value: '' } })
    fireEvent.keyDown(document.body, { key: 'ArrowRight', metaKey: true })
    expect(label()).toBe('Belongs elsewhere? · 1 of 3')
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(label()).toBe('Belongs elsewhere? · 2 of 3')
  })

  it('question-nav-keyboard: an empty review composer pages and a draft protects the current card', () => {
    const review = (id: string, pr: number): Decision => ({
      id, seq: pr, kind: 'assistant', at: '2026-12-01T10:00:00Z', turn: 'chat', streaming: false, text: '', commands: [],
      ask: {
        questions: [{ header: 'Publish', question: `Post review of #${pr}?`, options: [{ label: 'Post selected' }] }],
        preview: { kind: 'review', body: 'Synthetic summary.', prUrl: `https://github.com/example/widgets/pull/${pr}` },
      },
    })
    mount([review('review-a', 41), review('review-b', 42)])
    const active = () => document.querySelector<HTMLElement>('[data-slot="goal-reply"]')?.dataset.decision
    const reply = () => screen.getByRole('textbox', { name: /^Answer:/ })
    fireEvent.keyDown(reply(), { key: 'ArrowRight' })
    expect(active()).toBe('review-b')
    fireEvent.keyDown(reply(), { key: 'ArrowLeft' })
    expect(active()).toBe('review-a')
    fireEvent.change(reply(), { target: { value: 'Adjust the examples' } })
    fireEvent.keyDown(reply(), { key: 'ArrowRight' })
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(active()).toBe('review-a')
  })

  it('question-nav-swipe: a horizontal swipe moves, a vertical one does not', () => {
    mount()
    // Each question is its own line (keyed): find the one on screen for every swipe.
    const line = () => document.querySelector('[data-slot="goal-reply"]')!
    fireEvent.touchStart(line(), { touches: [{ clientX: 300, clientY: 100 }] })
    fireEvent.touchEnd(line(), { changedTouches: [{ clientX: 120, clientY: 110 }] })
    expect(label()).toBe('Belongs elsewhere? · 2 of 3')
    fireEvent.touchStart(line(), { touches: [{ clientX: 100, clientY: 100 }] })
    fireEvent.touchEnd(line(), { changedTouches: [{ clientX: 280, clientY: 100 }] })
    expect(label()).toBe('Belongs elsewhere? · 1 of 3')
    fireEvent.touchStart(line(), { touches: [{ clientX: 100, clientY: 100 }] })
    fireEvent.touchEnd(line(), { changedTouches: [{ clientX: 180, clientY: 300 }] })
    expect(label()).toBe('Belongs elsewhere? · 1 of 3')
  })

  it('question-nav-skip-keeps: moving on keeps a question; answering removes it and the next takes its place', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    expect(question()).toContain('Acme banner')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Keep it here' })) })
    await waitFor(() => expect(label()).toBe('Belongs elsewhere? · 2 of 2'))
    expect(question()).toContain('Cart icon')
    // The skipped first question is still there.
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    expect(question()).toContain('Widget docs')
    expect(label()).toBe('Belongs elsewhere? · 1 of 2')
  })

  it('question-nav-answer-last: answering the last one goes back to the first still open', async () => {
    mount()
    fireEvent.click(screen.getByRole('button', { name: 'Previous question' }))
    expect(question()).toContain('Cart icon')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Keep it here' })) })
    await waitFor(() => expect(label()).toBe('Belongs elsewhere? · 1 of 2'))
    expect(question()).toContain('Widget docs')
  })
})

describe('useQuestionCursor links (#2616 item-de2229)', () => {
  it('question-nav-open-decision: a new navigation to a card selects it, even after paging away from it', () => {
    const { result, rerender } = renderHook(({ link }: { link?: { id: string; key: string } }) => useQuestionCursor(STACK, 'goal', link), {
      initialProps: {} as { link?: { id: string; key: string } },
    })
    expect(result.current.current?.id).toBe('d1')
    rerender({ link: { id: 'd3', key: 'k1' } })
    expect([result.current.current?.id, result.current.index]).toEqual(['d3', 2])
    act(() => result.current.next())
    rerender({ link: { id: 'd3', key: 'k1' } })
    expect(result.current.current?.id).toBe('d1') // the pager owns the cursor until another navigation
    rerender({ link: { id: 'd3', key: 'k2' } })
    expect([result.current.current?.id, result.current.index]).toEqual(['d3', 2])
    rerender({ link: { id: 'gone', key: 'k3' } })
    expect(result.current.current?.id).toBe('d3') // a card no longer in the stack leaves the selection alone
  })
})

describe('the pager stays on a revised card (item-cefad9)', () => {
  const revised = split('d1v2', 'Widget docs, revised', '2026-12-01T10:05:00Z')
  const follow = (id: string) => (id === 'd1' ? 'd1v2' : undefined)

  it('question-nav-revised-stays: a revision landing keeps the same card, mount and scroll; only the user moves on', () => {
    let replace: (() => void) | undefined
    function Revising() {
      const [items, setItems] = useState(STACK)
      replace = () => setItems((list) => [...list.filter((item) => item.id !== 'd1'), revised])
      const cursor = useQuestionCursor(items, 'g1', undefined, follow)
      const current = cursor.current!
      return (
        <GoalReplyLine key={cursor.key} decision={current} position={cursor.index + 1} total={items.length} tasks={[]} ownerId="ws"
          onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn(() => Promise.resolve())} onPrev={cursor.prev} onNext={cursor.next} />
      )
    }
    render(<QueryClientProvider client={createQueryClient()}><MemoryRouter><Revising /></MemoryRouter></QueryClientProvider>)
    const scroller = document.querySelector<HTMLElement>('[data-slot="goal-reply-content"]')!
    scroller.scrollTop = 140
    act(() => replace!())
    expect(question()).toContain('Widget docs, revised')
    const after = document.querySelector<HTMLElement>('[data-slot="goal-reply-content"]')!
    expect(after).toBe(scroller)
    expect(after.scrollTop).toBe(140)
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    expect(question()).toContain('Acme banner') // the user's Next: wraps from the end to the first
  })

  it('question-nav-pinned: a question sorted in ahead, or a refetch that drops the card for a moment, never moves the pager', () => {
    const early = split('d0', 'Early bird', '2026-12-01T09:00:00Z')
    const { result, rerender } = renderHook(({ items }: { items: readonly Decision[] }) => useQuestionCursor(items, 'goal', undefined, follow), {
      initialProps: { items: STACK as readonly Decision[] },
    })
    expect(result.current.current?.id).toBe('d1')
    rerender({ items: [early, ...STACK] })
    expect(result.current.current?.id).toBe('d1')
    act(() => result.current.next())
    expect(result.current.current?.id).toBe('d2')
    rerender({ items: [early, STACK[0]!, STACK[2]!] })
    rerender({ items: [early, ...STACK] })
    expect(result.current.current?.id).toBe('d2')
    rerender({ items: [early, STACK[1]!, STACK[2]!, revised] })
    expect(result.current.current?.id).toBe('d2')
  })

  it('question-nav-revised-key: the revised copy keeps the first card\'s key; a move by the user takes a new one', () => {
    const { result, rerender } = renderHook(({ items }: { items: readonly Decision[] }) => useQuestionCursor(items, 'goal', undefined, follow), {
      initialProps: { items: STACK as readonly Decision[] },
    })
    rerender({ items: [STACK[1]!, STACK[2]!, revised] })
    expect([result.current.current?.id, result.current.key]).toEqual(['d1v2', 'd1'])
    act(() => result.current.next())
    expect([result.current.current?.id, result.current.key]).toEqual(['d2', 'd2'])
  })
})
