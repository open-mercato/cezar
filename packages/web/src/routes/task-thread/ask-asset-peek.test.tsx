import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { MediaWidthContext } from '@/lib/use-media-query'

import { AskForm } from './ask-card'
import { resetAskSelections } from './ask-selections'

// Design question-card-asset-link, Variant A: the asset row, View and the side pane.

const layoutAsk = {
  id: 'layout-card',
  assets: [{ file: 'layouts.html', label: 'Design page' }],
  questions: [
    {
      header: 'Layout',
      question: 'Which layout should the settings page use?',
      options: [
        { label: 'A: Two columns', description: 'Sections left, form right.', view: 'variant-a' },
        { label: 'B: One column', description: 'Everything stacked.', view: 'variant-b' },
      ],
    },
    {
      header: 'Accent',
      question: 'Which accent should it use?',
      asset: 1,
      options: [{ label: 'Warm' }, { label: 'Cool' }],
    },
  ],
}

let queryClient: QueryClient
const wrap = (node: ReactNode, path = '/') => (
  <QueryClientProvider client={queryClient}>
    <MemoryRouter initialEntries={[path]}>{node}</MemoryRouter>
  </QueryClientProvider>
)
/** A card in the new view, the only place an unnamed asset is guessed. */
const wrapNew = (node: ReactNode) => wrap(node, '/w/now')

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    if (String(input).includes('/runs/run-1/artifacts')) {
      return new Response(JSON.stringify({
        artifacts: [
          { name: 'old.html', kind: 'html', size: 1, updatedAt: '2026-01-01T00:00:00.000Z' },
          { name: 'flows.html', kind: 'html', size: 1, updatedAt: '2026-01-02T00:00:00.000Z' },
          { name: 'later.html', kind: 'html', size: 1, updatedAt: '2026-01-05T00:00:00.000Z' },
        ],
        truncated: false,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }
    return new Response(JSON.stringify({ error: 'not found' }), { status: 404, headers: { 'content-type': 'application/json' } })
  }))
})

afterEach(() => {
  cleanup()
  resetAskSelections()
  vi.unstubAllGlobals()
})

const delivery = () => ({ mode: 'live' as const, isPending: false, send: vi.fn(async () => undefined) })

describe('question card asset row and pane', () => {
  it('shows the named asset, opens it at an option and keeps picks made in the pane', () => {
    render(wrap(<AskForm ask={layoutAsk} askingTask="proj-a/run-1" ownerId="o1" delivery={delivery()} asker="The agent is asking" oneAtATime />))
    const row = document.querySelector('[data-slot="ask-asset-row"]')!
    expect(row.textContent).toContain('layouts.html')
    expect(row.textContent).toContain('Look')

    fireEvent.click(screen.getByRole('button', { name: 'View B: One column' }))
    const frame = document.querySelector<HTMLIFrameElement>('[data-slot="ask-asset-frame"]')!
    expect(frame.getAttribute('src')).toContain('/api/v1/p/proj-a/runs/run-1/artifacts/layouts.html?focus=variant-b#theme=')
    expect(document.querySelector('[data-slot="ask-asset-open"]')?.getAttribute('href')).toBe('/p/proj-a/tasks/run-1/assets/layouts.html')

    // A pick in the pane is the card's pick: the stepped card moves on, the pane follows it.
    fireEvent.click(screen.getAllByRole('button', { name: 'A: Two columns' }).find((button) => button.dataset.slot === 'ask-asset-pick')!)
    expect(screen.getByText('Question 2 of 2')).toBeTruthy()
    expect(document.querySelector('[data-slot="ask-asset-dock"]')?.textContent).toContain('Accent')

    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(document.querySelector('[data-slot="ask-asset-pane"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(screen.getByRole('button', { name: /A: Two columns/, pressed: true })).toBeTruthy()
  })

  it('on desktop the card’s scroller makes room for the pane, never the body or the shell', () => {
    render(wrap(<main data-slot="main"><AskForm ask={layoutAsk} askingTask="proj-a/run-1" ownerId="o6" delivery={delivery()} asker="The agent is asking" /></main>))
    const main = document.querySelector<HTMLElement>('main[data-slot="main"]')!
    fireEvent.click(document.querySelector('[data-slot="ask-asset-row"]')!)
    expect(document.querySelector('[data-slot="ask-asset-pane"]')).toBeTruthy()
    expect(main.hasAttribute('data-ask-pane-open')).toBe(true)
    expect(document.body.style.paddingRight).toBe('')
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(main.hasAttribute('data-ask-pane-open')).toBe(false)
  })

  it('Esc closes only the pane, once, and never while typing (#2924 review)', () => {
    const outer = vi.fn((event: KeyboardEvent) => { if (event.key === 'Escape' && !event.defaultPrevented) event.preventDefault() })
    window.addEventListener('keydown', outer)
    try {
      render(wrap(<main data-slot="main"><textarea aria-label="Reply" /><AskForm ask={layoutAsk} askingTask="proj-a/run-1" ownerId="o7" delivery={delivery()} asker="The agent is asking" /></main>))
      fireEvent.click(document.querySelector('[data-slot="ask-asset-row"]')!)
      fireEvent.keyDown(screen.getByLabelText('Reply'), { key: 'Escape' })
      expect(document.querySelector('[data-slot="ask-asset-pane"]')).toBeTruthy()
      const already = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      already.preventDefault()
      document.body.dispatchEvent(already)
      expect(document.querySelector('[data-slot="ask-asset-pane"]')).toBeTruthy()
      outer.mockClear()
      fireEvent.keyDown(document.body, { key: 'Escape' })
      expect(document.querySelector('[data-slot="ask-asset-pane"]')).toBeNull()
      // The branch's own Esc never sees the one that closed the pane.
      expect(outer).not.toHaveBeenCalled()
    } finally {
      window.removeEventListener('keydown', outer)
    }
  })

  it('a menu or dialog opened over the pane gets Esc first; the pane closes on the next (#2924 re-review)', () => {
    render(wrap(<main data-slot="main"><AskForm ask={layoutAsk} askingTask="proj-a/run-1" ownerId="o8" delivery={delivery()} asker="The agent is asking" /></main>))
    fireEvent.click(document.querySelector('[data-slot="ask-asset-row"]')!)
    const pane = () => document.querySelector('[data-slot="ask-asset-pane"]')
    for (const role of ['menu', 'alertdialog']) {
      // What Radix does: the layer is portaled after the pane, takes focus, and listens on document.
      const layer = Object.assign(document.createElement('div'), { tabIndex: -1 })
      layer.setAttribute('role', role)
      document.body.append(layer)
      const layerEsc = vi.fn()
      document.addEventListener('keydown', layerEsc)
      fireEvent.keyDown(layer, { key: 'Escape' })
      expect(layerEsc).toHaveBeenCalledTimes(1)
      expect(pane()).toBeTruthy()
      document.removeEventListener('keydown', layerEsc)
      layer.remove()
    }
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(pane()).toBeNull()
  })

  it('keeps the card column where it was: only the pane\'s room narrows it, nothing slides under the bare footer', () => {
    render(wrap(<main data-slot="main"><AskForm ask={layoutAsk} askingTask="proj-a/run-1" ownerId="o6" delivery={delivery()} asker="The agent is asking" /></main>))
    const main = document.querySelector<HTMLElement>('main[data-slot="main"]')!
    // A centred column: room on the right drags it from x=314 to x=26 unless the left edge is held.
    let base = 314
    const left = () => main.hasAttribute('data-ask-pane-open') ? 26 + (Number.parseFloat(main.style.getPropertyValue('--ask-pane-hold')) || 0) : base
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ left: left(), right: 0, top: 0, bottom: 0, width: 0, height: 0, x: left(), y: 0, toJSON: () => ({}) }) as DOMRect)
    try {
      fireEvent.click(document.querySelector('[data-slot="ask-asset-row"]')!)
      expect(main.hasAttribute('data-ask-pane-open')).toBe(true)
      expect(main.style.getPropertyValue('--ask-pane-hold')).toBe('288px')
      expect(left()).toBe(314)
      fireEvent.click(screen.getByRole('button', { name: 'Close' }))
      expect(main.style.getPropertyValue('--ask-pane-hold')).toBe('')
      // A narrow window, where the bare footer (to x=260 here) reaches under the column: the pane keeps it clear.
      base = 202
      const foot = document.createElement('div')
      foot.setAttribute('data-slot', 'new-view-bare-foot')
      document.body.append(foot)
      rect.mockImplementation(function (this: HTMLElement) {
        const x = this === foot ? 0 : left()
        return { left: x, right: this === foot ? 260 : 0, top: 0, bottom: 0, width: 0, height: 0, x, y: 0, toJSON: () => ({}) } as DOMRect
      })
      fireEvent.click(document.querySelector('[data-slot="ask-asset-row"]')!)
      expect(left()).toBe(268)
      foot.remove()
    } finally {
      rect.mockRestore()
    }
  })

  it('a card that names nothing guesses the newest page written before it asked', async () => {
    const ask = { id: 'flow-card', askedAt: '2026-01-03T00:00:00.000Z', questions: [{ header: 'Flow', question: 'Which flow should stay?', options: [{ label: 'One page' }, { label: 'Steps' }] }] }
    render(wrapNew(<AskForm ask={ask} askingTask="proj-a/run-1" ownerId="o2" delivery={delivery()} asker="The agent is asking" />))
    await waitFor(() => expect(document.querySelector('[data-slot="ask-asset-row"]')?.textContent).toContain('flows.html'))
    expect(document.querySelector('[data-slot="ask-asset-guessed"]')).toBeTruthy()
    // Only a named asset gives an option its View.
    expect(screen.queryByRole('button', { name: /^View / })).toBeNull()
  })

  it('a question with asset 0 shows no asset at all, not even a guessed one (#2924 re-review)', async () => {
    const ask = { id: 'merged-card', askedAt: '2026-01-03T00:00:00.000Z', about: [{ pr: 12 }], questions: [{ header: 'Flow', question: 'Which flow should stay?', asset: 0, options: [{ label: 'One page' }, { label: 'Steps' }] }] }
    render(wrap(<AskForm ask={ask} askingTask="proj-a/run-1" ownerId="o9" delivery={delivery()} asker="The agent is asking" />))
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(document.querySelector('[data-slot="ask-asset-row"]')).toBeNull()
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/artifacts'))).toBe(false)
  })

  it('a file the question names wins over the newest page', async () => {
    const ask = { id: 'named-card', questions: [{ header: 'Flow', question: 'In old.html, which flow should stay?', options: [{ label: 'One' }, { label: 'Two' }] }] }
    render(wrapNew(<AskForm ask={ask} askingTask="proj-a/run-1" ownerId="o3" delivery={delivery()} asker="The agent is asking" />))
    await waitFor(() => expect(document.querySelector('[data-slot="ask-asset-row"]')?.textContent).toContain('old.html'))
    expect(document.querySelector('[data-slot="ask-asset-guessed"]')).toBeNull()
  })

  it('a Classic card that names nothing lists no assets and guesses no row (#2924 review)', async () => {
    const ask = { id: 'classic-card', askedAt: '2026-01-03T00:00:00.000Z', questions: [{ header: 'Flow', question: 'In old.html, which flow should stay?', options: [{ label: 'One page' }, { label: 'Steps' }] }] }
    render(wrap(<AskForm ask={ask} askingTask="proj-a/run-1" ownerId="o8" delivery={delivery()} asker="The agent is asking" />))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/artifacts'))).toBe(false)
    expect(document.querySelector('[data-slot="ask-asset-row"]')).toBeNull()
  })

  it('the phone sheet takes focus on Back and hands it back to View on close (#2924 review)', () => {
    render(wrap(<MediaWidthContext.Provider value={375}><AskForm ask={layoutAsk} askingTask="proj-a/run-1" ownerId="o9" delivery={delivery()} asker="The agent is asking" /></MediaWidthContext.Provider>))
    const view = screen.getByRole('button', { name: 'View B: One column' })
    view.focus()
    fireEvent.click(view)
    const back = document.querySelector<HTMLButtonElement>('[data-slot="ask-asset-back"]')!
    expect(document.activeElement).toBe(back)
    fireEvent.click(back)
    expect(document.querySelector('[data-slot="ask-asset-pane"]')).toBeNull()
    expect(document.activeElement).toBe(view)
  })

  it('the desktop pane hands focus back to Look on close', () => {
    render(wrap(<AskForm ask={layoutAsk} askingTask="proj-a/run-1" ownerId="o10" delivery={delivery()} asker="The agent is asking" />))
    const look = document.querySelector<HTMLButtonElement>('[data-slot="ask-asset-row"]')!
    look.focus()
    fireEvent.click(look)
    screen.getByRole('button', { name: 'Close' }).focus()
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(document.activeElement).toBe(look)
  })

  it('leaves focus where the user moved it when the pane closes', () => {
    render(wrap(<><AskForm ask={layoutAsk} askingTask="proj-a/run-1" ownerId="o11" delivery={delivery()} asker="The agent is asking" /><button type="button">Elsewhere</button></>))
    const look = document.querySelector<HTMLButtonElement>('[data-slot="ask-asset-row"]')!
    look.focus()
    fireEvent.click(look)
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' })
    elsewhere.focus()
    fireEvent.keyDown(elsewhere, { key: 'Escape' })
    expect(document.querySelector('[data-slot="ask-asset-pane"]')).toBeNull()
    expect(document.activeElement).toBe(elsewhere)
  })

  it('a card about a pull request links its changes; a card about nothing has no row', async () => {
    const pr = { id: 'pr-card', about: [{ pr: 41 }, { task: 'proj-b/run-9' }], questions: [{ header: 'Merge', question: 'Merge it?', options: [{ label: 'Yes' }, { label: 'No' }] }] }
    render(wrap(<AskForm ask={pr} ownerId="o4" delivery={delivery()} asker="Your decision" />))
    await waitFor(() => expect(document.querySelector('[data-slot="ask-asset-row"]')?.getAttribute('href')).toBe('/p/proj-b/tasks/run-9/changes'))
    cleanup()
    const plain = { id: 'plain-card', questions: [{ header: 'Name', question: 'Which name?', options: [{ label: 'import' }, { label: 'load' }] }] }
    render(wrap(<AskForm ask={plain} ownerId="o5" delivery={delivery()} asker="Your decision" />))
    expect(document.querySelector('[data-slot="ask-asset-row"]')).toBeNull()
  })
})
