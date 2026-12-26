import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi, beforeAll } from 'vitest'
import type { ForYouHistoryEntry, ForYouHistoryResponse } from '@open-mercato/cezar-api-client'

const state = vi.hoisted(() => ({
  entries: [] as ForYouHistoryEntry[],
  filters: [] as unknown[],
  phone: true,
  reopen: vi.fn(async () => ({})),
  keep: vi.fn(async () => ({})),
  toast: vi.fn(),
}))

vi.mock('@/api/for-you', () => ({
  useForYouHistory: (filters: unknown) => {
    state.filters.push(filters)
    const page: ForYouHistoryResponse = {
      entries: state.entries,
      changeableCount: state.entries.filter((entry) => entry.change.changeable).length,
      goals: [{ workspaceId: 'w1', goalId: 'g1', title: 'Welcome email series' }, { workspaceId: 'w1', goalId: 'g2', title: 'Invoice CSV export' }],
    }
    return { data: { pages: [page] }, isPending: false, isError: false, hasNextPage: false, isFetchingNextPage: false, fetchNextPage: vi.fn(), refetch: vi.fn() }
  },
  reopenForYouAction: state.reopen,
  keepForYouAction: state.keep,
}))
vi.mock('./for-you', () => ({ useForYou: () => ({ count: 2, data: { workspaces: [{ id: 'w1', name: 'Juno' }] } }) }))
vi.mock('@/components/ui/toaster', () => ({ toast: state.toast }))
vi.mock('./new-view-shell', () => ({
  NewViewPage: ({ title, children }: { title: string; children: ReactNode }) => <main><h1>{title}</h1>{children}</main>,
  useNewViewPhone: () => state.phone,
}))

import { ForYouHistoryPage } from './for-you-history-page'

const today = new Date()
const at = (hours: number, minutes: number, daysAgo = 0) => {
  const date = new Date(today)
  date.setDate(today.getDate() - daysAgo)
  date.setHours(hours, minutes, 0, 0)
  return date.toISOString()
}
const place = { workspace: { id: 'w1', name: 'Juno' } }
const answer: ForYouHistoryEntry = {
  id: 'act_answer', at: at(11, 5), itemKey: 'question:q', kind: 'ask', title: 'When should the first welcome email go out?', ...place,
  goal: { id: 'g1', title: 'Welcome email series' }, source: { messageId: 'm-q' },
  decision: { question: 'When should the first welcome email go out?', options: ['After 1 hour', 'After 1 day'], text: 'After 3 hours, never at night.' },
  outcomes: [], change: { changeable: true, why: 'Until Juno reads it', next: 'reopen' },
}
const review: ForYouHistoryEntry = {
  id: 'act_review', at: at(10, 18), itemKey: 'question:p', kind: 'publish', title: 'Review on #87', ...place, goal: { id: 'g2', title: 'Invoice CSV export' },
  decision: { review: {
    state: 'request-changes', body: 'Two things before merging.',
    posted: [{ id: 'c1', file: 'src/export.ts', line: 12, body: 'Stream the rows instead.' }], skipped: [{ id: 'c2', body: 'Nit: rename the helper.' }],
  } },
  outcomes: [{ type: 'message', ref: 'm-r', label: 'Pushed the fixes.', at: at(10, 40) }],
  change: { changeable: false, why: 'Posted on GitHub', next: 'follow-up' },
}
const tryIt: ForYouHistoryEntry = {
  id: 'act_try', at: at(16, 2, 1), itemKey: 'try:w1/g2/p1/r1', kind: 'try', title: 'CSV export on a 10,000-row month', ...place, goal: { id: 'g2', title: 'Invoice CSV export' },
  task: { projectId: 'p1', runId: 'r1' }, decision: { verdict: 'good' }, reopened: true,
  outcomes: [], change: { changeable: true, why: 'Back in For you', next: 'keep' },
}

const Landed = () => { const location = useLocation(); return <p data-testid="landed">{location.pathname}{location.hash}</p> }
const BrowserBack = () => { const navigate = useNavigate(); return <button type="button" data-testid="browser-back" onClick={() => navigate(-1)} /> }
function view(url = '/w/for-you/history', before: string[] = []) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[...before, url]} initialIndex={before.length}>
        <BrowserBack />
        <Routes><Route path="/w/for-you/history" element={<ForYouHistoryPage />} /><Route path="*" element={<Landed />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  state.entries = [answer, review, tryIt]
  state.filters = []
  state.phone = true
  state.reopen.mockClear()
  state.keep.mockClear()
  state.toast.mockClear()
})
afterEach(cleanup)

describe('ForYouHistoryPage', () => {
  it('groups decisions by day with the verb, the goal, the latest outcome and whether it can change', () => {
    view()
    const sections = screen.getAllByRole('region')
    expect(sections.map((section) => section.getAttribute('aria-label')?.split(' · ')[0])).toEqual(['Today', 'Yesterday'])
    const rows = within(sections[0]!).getAllByRole('button')
    expect(rows[0]?.textContent).toContain('Answered in your own words')
    expect(rows[0]?.textContent).toContain('Changeable · Until Juno reads it')
    expect(rows[1]?.textContent).toContain('Posted a review · Request changes')
    expect(rows[1]?.textContent).toContain('→ Juno replied: “Pushed the fixes.”')
    expect(within(sections[1]!).getByRole('button')?.textContent).toContain('Back in For you')
  })

  it('shows an answered question alone, its details behind a closed toggle', () => {
    state.entries = [{ ...answer, decision: { ...answer.decision, question: 'When should the\nfirst email go out?\n---\nThe sample list has ten readers.' } }]
    view('/w/for-you/history#act_answer')
    expect(document.querySelector('[data-slot="for-you-receipt-answer"] > p')?.textContent).toBe('When should the first email go out?')
    const details = document.querySelector<HTMLDetailsElement>('[data-slot="for-you-receipt-answer"] [data-slot="ask-details"]')!
    expect(details.open).toBe(false)
    expect(details.querySelector('p')?.textContent).toBe('The sample list has ten readers.')
  })

  it('opens a receipt with the exact review: state, body, posted and unticked comments, and the honest next step', () => {
    view()
    fireEvent.click(screen.getAllByRole('button', { name: /Posted a review/ })[0]!)
    const receipt = document.querySelector<HTMLElement>('[data-slot="for-you-receipt"]')
    expect(receipt).not.toBeNull()
    const scope = within(receipt!)
    expect(scope.getByText('Request changes')).toBeTruthy()
    expect(scope.getByText('Two things before merging.')).toBeTruthy()
    expect(scope.getByText('Posted inline (1)')).toBeTruthy()
    expect(scope.getByText('Stream the rows instead.')).toBeTruthy()
    expect(scope.getByText('You unticked (1), not posted')).toBeTruthy()
    expect(scope.getByText('src/export.ts:12')).toBeTruthy()
    expect(scope.getByRole('link', { name: 'Follow up in the chat' })).toBeTruthy()
    expect(scope.queryByRole('button', { name: /Reopen|Change answer/ })).toBeNull()
  })

  it('on a phone, Back after closing a receipt leaves the page instead of reopening it (#2924 review)', async () => {
    view('/w/for-you/history', ['/w/for-you'])
    const receipt = () => document.querySelector('[data-slot="for-you-receipt"]')
    fireEvent.click(screen.getAllByRole('button', { name: /Posted a review/ })[0]!)
    expect(receipt()).not.toBeNull()
    fireEvent.keyDown(receipt()!, { key: 'Escape' })
    await vi.waitFor(() => expect(receipt()).toBeNull())
    fireEvent.click(screen.getByTestId('browser-back'))
    await vi.waitFor(() => expect(screen.getByTestId('landed').textContent).toBe('/w/for-you'))
  })

  it('on a phone, closing a receipt opened from a link replaces it, so Back never reopens it', async () => {
    view('/w/for-you/history#act_answer', ['/w/for-you'])
    const receipt = () => document.querySelector('[data-slot="for-you-receipt"]')
    expect(receipt()).not.toBeNull()
    fireEvent.keyDown(receipt()!, { key: 'Escape' })
    await vi.waitFor(() => expect(receipt()).toBeNull())
    fireEvent.click(screen.getByTestId('browser-back'))
    await vi.waitFor(() => expect(screen.getByTestId('landed').textContent).toBe('/w/for-you'))
  })

  it('shows the chosen answer and reopens a changeable one', async () => {
    view('/w/for-you/history#act_answer')
    const receipt = within(document.querySelector('[data-slot="for-you-receipt"]') as HTMLElement)
    expect(receipt.getByText('Your own words, instead of the options:')).toBeTruthy()
    expect(receipt.getByText('After 3 hours, never at night.')).toBeTruthy()
    expect(receipt.getByRole('link', { name: 'Open in the Welcome email series chat ›' }).getAttribute('href')).toBe('/ws/w1/goals/g1#message-m-q')
    fireEvent.click(receipt.getByRole('button', { name: 'Change answer' }))
    await vi.waitFor(() => expect(state.reopen).toHaveBeenCalledWith('act_answer'))
  })

  it('sends a reopened decision back to its workspace\'s For you: the receipt link and the toast', async () => {
    view('/w/for-you/history#act_try')
    const receipt = within(document.querySelector('[data-slot="for-you-receipt"]') as HTMLElement)
    expect(receipt.getByRole('link', { name: 'Open in For you' }).getAttribute('href')).toBe('/w/for-you?workspace=w1')
    cleanup()
    view('/w/for-you/history#act_answer')
    fireEvent.click(within(document.querySelector('[data-slot="for-you-receipt"]') as HTMLElement).getByRole('button', { name: 'Change answer' }))
    await vi.waitFor(() => expect(state.toast).toHaveBeenCalledWith('Back in For you.', { action: { label: 'Open', href: '/w/for-you?workspace=w1' } }))
  })

  it('opened from a workspace, shows only its entries and returns to it', () => {
    view('/w/for-you/history?workspace=w1')
    expect(state.filters.at(-1)).toEqual({ workspace: 'w1', changeable: false })
    expect(document.querySelector('[data-slot="for-you-history-back"]')?.getAttribute('href')).toBe('/w/for-you?workspace=w1')
    fireEvent.click(screen.getByRole('button', { name: 'Juno, show every workspace' }))
    expect(state.filters.at(-1)).toEqual({ changeable: false })
    expect(document.querySelector('[data-slot="for-you-history-back"]')?.getAttribute('href')).toBe('/w/for-you')
  })

  it('keeps a reopened decision', async () => {
    view('/w/for-you/history#act_try')
    fireEvent.click(within(document.querySelector('[data-slot="for-you-receipt"]') as HTMLElement).getByRole('button', { name: 'Keep what I decided' }))
    await vi.waitFor(() => expect(state.keep).toHaveBeenCalledWith('act_try'))
  })

  // The filters are the repo's Select: open the trigger, click the option. jsdom has no scrollIntoView.
  beforeAll(() => { Element.prototype.scrollIntoView = () => {} })
  const pick = (name: string, option: string) => {
    fireEvent.click(screen.getByRole('combobox', { name }))
    fireEvent.click(screen.getByRole('option', { name: option }))
  }

  it('filters by Still changeable and goal on the server, and by kind on the page', () => {
    view()
    fireEvent.click(screen.getByRole('button', { name: 'Still changeable · 2' }))
    expect(state.filters.at(-1)).toEqual({ changeable: true })
    pick('Goal', 'Invoice CSV export')
    expect(state.filters.at(-1)).toEqual({ goal: 'w1~g2', changeable: true })
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
    pick('Kind', 'Reviews')
    expect(screen.getAllByRole('button', { name: /Posted a review|Answered|Tried it/ }).map((row) => row.textContent)).toEqual([expect.stringContaining('Posted a review')])
    pick('Kind', 'Restarts')
    expect(screen.getByText('Nothing matches')).toBeTruthy()
  })

  it('says what will show up when nothing has been decided yet', () => {
    state.entries = []
    view()
    expect(screen.getByText('Nothing here yet')).toBeTruthy()
    fireEvent.click(screen.getByRole('link', { name: 'Back to For you' }))
    expect(screen.getByTestId('landed')?.textContent).toContain('/w/for-you')
  })

  it('closes Details when another answer is picked', () => {
    state.phone = false
    const asked = (id: string, question: string): ForYouHistoryEntry => ({ ...answer, id, decision: { ...answer.decision, question } })
    state.entries = [asked('act_colour', 'Which widget colour?\n---\nBlue matches the sample page.'), asked('act_size', 'Which widget size?\n---\nSmall fits the sample page.')]
    view()
    const details = () => document.querySelector<HTMLDetailsElement>('[data-slot="ask-details"]')!
    fireEvent.keyDown(window, { key: 'j' })
    expect(details().textContent).toContain('Blue matches')
    details().open = true
    fireEvent.keyDown(window, { key: 'j' })
    expect(details().textContent).toContain('Small fits')
    expect(details().open).toBe(false)
  })

  it('shows the receipt beside the list on desktop', () => {
    state.phone = false
    view()
    expect(document.querySelector('[data-slot="for-you-receipt-panel"]')?.textContent).toContain('Pick a decision to see its receipt.')
    fireEvent.keyDown(window, { key: 'j' })
    expect(document.querySelector('[data-slot="for-you-receipt-panel"]')?.textContent).toContain('When should the first welcome email go out?')
  })
})
