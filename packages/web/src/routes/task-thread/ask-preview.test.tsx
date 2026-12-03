import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { QuestionPreview } from '@open-mercato/cezar-api-client'

import { AskForm } from './ask-card'
import { resetAskSelections } from './ask-selections'
import { reduceThread } from './thread-state'

const PREVIEW: QuestionPreview = {
  kind: 'review',
  summary: 'Two real bugs and a nit in the checkout step.',
  recommendation: { state: 'comment', reason: 'The bugs need fixes, but nothing merged is at risk.' },
  items: [
    { file: 'src/checkout.ts', line: 42, body: 'Off by one: the last item is dropped.', hunk: '@@ -40,3 +40,3 @@\n-for (i < n - 1)\n+for (i < n)', severity: 'important' },
    { file: 'src/cart.ts', line: 7, body: 'Rename `x` to `count`.', severity: 'nit' },
    { file: 'src/api.ts', line: 90, body: 'Missing await on save().' },
  ],
  prUrl: 'https://github.com/o/r/pull/466',
  report: 'alpha/run1',
}
const QUESTIONS = [{ header: '466 POST', question: 'How should the re-review drafts go on the PR?', options: [{ label: 'Comment only, inline (recommended)' }, { label: 'Approve with inline comments' }, { label: 'Don’t post' }] }]

let send: ReturnType<typeof vi.fn<(text: string) => Promise<string | undefined>>>
beforeEach(() => {
  send = vi.fn(async () => undefined)
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
})
afterEach(() => {
  cleanup()
  resetAskSelections()
  vi.unstubAllGlobals()
})

function mount(preview: QuestionPreview | undefined) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <AskForm ask={{ id: 'a1', questions: QUESTIONS, ...(preview ? { preview } : {}) }} ownerId="run1" delivery={{ mode: 'live', isPending: false, send }} asker="The agent is asking" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const section = () => document.querySelector('[data-slot="ask-preview"]') as HTMLElement

describe('a publishing question shows what it would post', () => {
  it('shows the count, summary, recommendation and its reason, and links to the PR diff and the report', () => {
    mount(PREVIEW)
    expect(within(section()).getByText('3 comments')).toBeTruthy()
    expect(section().querySelector('[data-slot="ask-preview-summary"]')?.textContent).toBe(PREVIEW.summary)
    expect(section().querySelector('[data-slot="ask-preview-recommendation"]')?.textContent).toBe('Recommended: Comment — The bugs need fixes, but nothing merged is at risk.')
    expect(within(section()).getByRole('link', { name: /PR diff/ }).getAttribute('href')).toBe('https://github.com/o/r/pull/466/files')
    expect(within(section()).getByRole('link', { name: 'Review report' }).getAttribute('href')).toBe('/p/alpha/tasks/run1/chat')
  })

  it('lists each item with file:line, its exact text, its severity, and the hunk collapsed', () => {
    mount(PREVIEW)
    const items = [...section().querySelectorAll('[data-slot="ask-preview-item"]')] as HTMLElement[]
    expect(items).toHaveLength(3)
    expect(items.map((item) => item.querySelector('[data-slot="ask-preview-where"]')?.textContent)).toEqual(['src/checkout.ts:42', 'src/cart.ts:7', 'src/api.ts:90'])
    expect(items[0]!.querySelector('[data-slot="ask-preview-text"]')?.textContent).toBe('Off by one: the last item is dropped.')
    expect(items.map((item) => item.querySelector('[data-slot="ask-preview-severity"]')?.textContent ?? null)).toEqual(['important', 'nit', null])
    const hunk = items[0]!.querySelector('details[data-slot="ask-preview-hunk"]') as HTMLDetailsElement
    expect(hunk.open).toBe(false)
    expect(hunk.textContent).toContain('+for (i < n)')
    expect(items[1]!.querySelector('[data-slot="ask-preview-hunk"]')).toBeNull()
  })

  it('a skipped item leaves the answer: the chosen option acts on the kept subset', () => {
    mount(PREVIEW)
    const boxes = [...section().querySelectorAll('[data-slot="ask-preview-keep"]')] as HTMLInputElement[]
    fireEvent.click(boxes[1]!)
    expect(boxes[1]!.checked).toBe(false)
    expect(within(section()).getByText('2 of 3 comments kept')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Comment only, inline (recommended)' }))
    expect(send).toHaveBeenCalledWith('466 POST: Comment only, inline (recommended)\nPost items: 1, 3 · skip: 2')
  })

  it('a skip survives the row unmounting (a virtualized thread, #1247)', () => {
    mount(PREVIEW)
    fireEvent.click(section().querySelectorAll('[data-slot="ask-preview-keep"]')[1]!)
    cleanup()
    mount(PREVIEW)
    expect((section().querySelectorAll('[data-slot="ask-preview-keep"]')[1] as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Comment only, inline (recommended)' }))
    expect(send).toHaveBeenLastCalledWith('466 POST: Comment only, inline (recommended)\nPost items: 1, 3 · skip: 2')
  })

  it('keeps every item by default, and asking for more info decides nothing', () => {
    mount(PREVIEW)
    fireEvent.click(screen.getByRole('button', { name: 'Need more info' }))
    expect(send).toHaveBeenLastCalledWith(expect.not.stringContaining('Post items:'))
    cleanup()
    mount(PREVIEW)
    fireEvent.click(screen.getByRole('button', { name: 'Approve with inline comments' }))
    expect(send).toHaveBeenLastCalledWith('466 POST: Approve with inline comments\nPost items: 1, 2, 3')
  })

  it('an old card without a preview renders and answers as before', () => {
    mount(undefined)
    expect(section()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Don’t post' }))
    expect(send).toHaveBeenCalledWith('466 POST: Don’t post')
  })

  it('a body-only preview (a PR body, a release note) shows the exact text', () => {
    mount({ kind: 'pr-body', body: '## Summary\nFixes the cart.' })
    expect(section().querySelector('[data-slot="ask-preview-body"]')?.textContent).toBe('## Summary\nFixes the cart.')
    fireEvent.click(screen.getByRole('button', { name: 'Comment only, inline (recommended)' }))
    expect(send).toHaveBeenCalledWith('466 POST: Comment only, inline (recommended)')
  })
})

describe('the task thread keeps the ask.requested preview', () => {
  it('reduces it onto the card', () => {
    const thread = reduceThread([
      { seq: 1, ts: '2026-12-01T10:00:00.000Z', type: 'ask.requested', requestId: 'q1', questions: QUESTIONS, preview: PREVIEW },
    ] as never)
    const ask = thread.turns.flatMap((turn) => turn.items).find((entry) => entry.kind === 'ask')
    expect(ask).toMatchObject({ kind: 'ask', id: 'q1', preview: PREVIEW })
  })
})

describe('on a phone the question comes first and the drafts fold under it', () => {
  beforeEach(() => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(max-width: 767px)', media: query, addEventListener: () => {}, removeEventListener: () => {} }))
  })

  it('places the options before a collapsed "Show 3 drafts" with the kept count in sight', () => {
    mount(PREVIEW)
    const card = document.querySelector('[data-slot="ask-card"]') as HTMLElement
    const option = within(card).getByRole('button', { name: /Comment only, inline/ })
    expect(option.compareDocumentPosition(section()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(section().dataset.collapsed).toBe('true')
    const toggle = within(section()).getByRole('button', { name: /Show 3 drafts/ })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(section().querySelector('[data-slot="ask-preview-kept"]')?.textContent).toBe('3 of 3 kept')
    expect(section().querySelector('[data-slot="ask-preview-items"]')).toBeNull()
  })

  it('expands to tickable items, and a tick survives folding and unfolding', () => {
    mount(PREVIEW)
    fireEvent.click(within(section()).getByRole('button', { name: /Show 3 drafts/ }))
    expect(section().dataset.collapsed).toBe('false')
    fireEvent.click(section().querySelectorAll('[data-slot="ask-preview-keep"]')[1]!)
    fireEvent.click(within(section()).getByRole('button', { name: /Hide drafts/ }))
    expect(section().querySelector('[data-slot="ask-preview-kept"]')?.textContent).toBe('2 of 3 kept')
    fireEvent.click(within(section()).getByRole('button', { name: /Show 3 drafts/ }))
    expect((section().querySelectorAll('[data-slot="ask-preview-keep"]')[1] as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: /Comment only, inline/ }))
    expect(send).toHaveBeenCalledWith(expect.stringContaining('Post items: 1, 3 · skip: 2'))
  })
})
