import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'

vi.mock('@/components/ui/toaster', () => ({ toast: vi.fn() }))

import { NewViewPhoneProvider } from '../new-view-shell'
import type { Decision } from './goal-reply'
import { GoalScopeContext } from './goal-panel'
import { GoalReplyLine } from './goal-reply-line'
import { unfoldQuestion } from './question-fold'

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
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderLine(decision: Decision, phone = true) {
  const client = createQueryClient()
  const element = (next: Decision) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NewViewPhoneProvider value={phone}>
          <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
            <GoalReplyLine key={next.id} decision={next} position={1} total={1} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn(() => Promise.resolve())} onSend={vi.fn(() => Promise.resolve())} />
          </GoalScopeContext.Provider>
        </NewViewPhoneProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const view = render(element(decision))
  return { view, rerender: (next: Decision) => view.rerender(element(next)), unmount: () => view.unmount(), remount: () => render(element(decision)) }
}

const card = () => document.querySelector<HTMLElement>('[data-slot="goal-reply"]')!
const content = () => document.querySelector<HTMLElement>('[data-slot="goal-reply-content"]')!
const swipe = (target: Element, dy: number) => {
  fireEvent.touchStart(target, { touches: [{ clientX: 100, clientY: 300 }] })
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

  it('desktop has no fold', () => {
    renderLine(ask('q1'), false)
    expect(screen.queryByRole('button', { name: 'Fold the question' })).toBeNull()
    swipe(card(), 120)
    expect(card().hasAttribute('data-folded')).toBe(false)
  })
})
