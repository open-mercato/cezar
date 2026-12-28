import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { questionKeys } from '@/api/questions'
import { workspaceQueryKeys } from '@/api/queries'

import type { GoalAction } from '../goal-attention'
import { GoalAttentionBar } from './goal-attention-bar'
import { useQuestionFold } from './question-fold'
import { renderHook } from '@testing-library/react'

const actions: GoalAction[] = []
vi.mock('@/api/goals', async (load) => ({ ...(await load<object>()), useGoals: () => ({ data: { goals: [] } }) }))
vi.mock('../goal-attention', () => ({ useWorkspaceGoalActions: () => new Map([['g1', actions]]) }))

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  actions.length = 0
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function mount(openingId?: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: 'alpha', name: 'Alpha', repoUrl: 'https://github.com/o/alpha' }], bootProject: null, projectsDir: '' })
  client.setQueryData(questionKeys.all, { open: [], closed: [], counts: { live: 0, older: 0 }, olderAfterDays: 0 })
  const view = render(<QueryClientProvider client={client}><MemoryRouter><GoalAttentionBar workspaceId="ws" goalId="g1" openingId={openingId} /></MemoryRouter></QueryClientProvider>)
  return { ...view, client }
}

describe('GoalAttentionBar', () => {
  it('paints a [[pr:…]] marker in the title as a PR chip, never as raw text', () => {
    actions.push(
      { kind: 'question', title: 'How should the drafts go on [[pr:alpha/466]]?', href: '/q/1' },
      { kind: 'approval', title: 'Merge [[pr:alpha/467]] now?', href: '/q/2' },
    )
    const { container } = mount()
    const title = container.querySelector('[data-slot="goal-attention"] p')!
    expect(title.className).toContain('truncate')
    expect(title.querySelector('[data-slot="pr-chip"]')?.getAttribute('href')).toBe('https://github.com/o/alpha/pull/466')
    expect(container.textContent).not.toMatch(/\[\[pr:/)
    expect(screen.getByRole('link', { name: 'Open question How should the drafts go on #466?' })).toBeTruthy()
  })

  it('Open question unfolds a folded phone card (item-f45f3b)', () => {
    actions.push({ kind: 'question', title: 'Which variant?', href: '/q/1', decisionId: 'q1' })
    const fold = renderHook(() => useQuestionFold('q1', true))
    fold.result.current[1](true)
    fold.rerender()
    expect(fold.result.current[0]).toBe(true)
    mount()
    fireEvent.click(screen.getByRole('link', { name: 'Open question Which variant?' }))
    fold.rerender()
    expect(fold.result.current[0]).toBe(false)
    expect(localStorage.getItem('cez-goal-question-folded:q1')).toBeNull()
  })

  it('turns Open question into a disabled "Opening…" while its card loads (item-845533)', () => {
    actions.push({ kind: 'question', title: 'Post the review?', href: '/q/1', decisionId: 'q1' })
    mount('q1')
    const busy = screen.getByRole('button', { name: /Opening…/ })
    expect(busy.hasAttribute('disabled')).toBe(true)
    expect(busy.getAttribute('aria-busy')).toBe('true')
    expect(screen.queryByRole('link', { name: /Open question/ })).toBeNull()
  })

  it('dismisses a pinned review through Questions and removes it while the goal summary is stale', async () => {
    const key = 'm:ws:proof:g1'
    actions.push({ kind: 'question', title: 'Post the review?', href: '/q/1', decisionId: 'proof', questionKey: key })
    const { client } = mount()
    const item = {
      key, goalId: 'g1', askedAt: new Date().toISOString(), older: false,
      source: { kind: 'manager', managerId: 'ws', name: 'Paper Studio' },
      questions: [{ header: 'Review', question: 'Post the review?', options: [{ label: 'Post' }, { label: 'Keep drafts' }] }],
    }
    const writes: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') return new Promise<never>(() => {})
      writes.push(decodeURIComponent(String(input)))
      return Response.json({ ok: true, item: { ...item, closed: { reason: 'dismissed', at: item.askedAt } } })
    }))
    client.setQueryData(questionKeys.all, { open: [{ ...item, preview: { kind: 'review', body: 'The print proof looks good.' } }], closed: [], counts: { live: 1, older: 0 }, olderAfterDays: 0 })
    const banner = screen.getByRole('region', { name: 'Goal attention' })
    fireEvent.click(within(banner).getByRole('button', { name: 'Dismiss question' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Goal attention' })).toBeNull())
    expect(writes).toEqual([expect.stringContaining(`/api/v1/workspace/questions/${key}/dismiss`)])
  })

  it('dismisses the selected question from the additional actions menu', async () => {
    const key = 'm:ws:proof:g1'
    actions.push(
      { kind: 'question', title: 'Which stock?', href: '/q/1' },
      { kind: 'question', title: 'Post the review?', href: '/q/2', questionKey: key },
    )
    mount()
    const writes: string[] = []
    const at = new Date().toISOString()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') return new Promise<never>(() => {})
      writes.push(decodeURIComponent(String(input)))
      return Response.json({ ok: true, item: {
        key, goalId: 'g1', askedAt: at, older: false, closed: { reason: 'dismissed', at },
        source: { kind: 'manager', managerId: 'ws', name: 'Paper Studio' },
        questions: [{ header: 'Review', question: 'Post the review?', options: [{ label: 'Post' }, { label: 'Keep drafts' }] }],
      } })
    }))
    fireEvent.keyDown(screen.getByRole('button', { name: '1 more action' }), { key: 'Enter' })
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Dismiss question Post the review?' }))
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(screen.getByRole('link', { name: 'Open question Which stock?' })).toBeTruthy()
    expect(writes).toEqual([expect.stringContaining(`/api/v1/workspace/questions/${key}/dismiss`)])
  })

  it('keeps the link for another card', () => {
    actions.push({ kind: 'question', title: 'Post the review?', href: '/q/1', decisionId: 'q1' })
    mount('q2')
    expect(screen.getByRole('link', { name: 'Open question Post the review?' })).toBeTruthy()
  })
})
