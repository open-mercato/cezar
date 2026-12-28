import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'

import { MERGE_PROPOSALS_OFF_RESULT, type ManagerMessage } from '@open-mercato/cezar-api-client'

import { MergeLine, selectGoalMerges, type Decision } from './goal-reply'
import { AskedLine, GoalReplyLine } from './goal-reply-line'
import { GoalScopeContext } from './goal-panel'
import { skippedRows } from './skipped-cards'
import { chatNavItems } from '../chat-nav-items'

beforeEach(() => vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {}))))
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const merge = {
  id: 'a1',
  seq: 1,
  at: '2026-12-01T10:00:00.000Z',
  kind: 'action',
  action: { type: 'merge-pr', projectId: 'storefront', number: 212, title: 'Checkout v2 summary step', method: 'squash' },
  reason: 'CI is green and the review comments are resolved.',
  status: 'pending',
} as unknown as Extract<Decision, { kind: 'action' }> & { action: { type: 'merge-pr' } }

const task = { projectId: 'storefront', runId: 'r1', prNumber: 212, prUrl: 'https://github.com/o/r/pull/212', title: 'Checkout', linkedAt: 't', status: 'done', taskState: 'done', workflow: 'quick-task', lastActivityAt: 't', createdAt: 't' } as const

function renderLine(decision: Decision, opts: { withTask?: boolean; position?: number; total?: number } = {}) {
  const onDecide = vi.fn(() => Promise.resolve())
  const onAnswerSplit = vi.fn(() => Promise.resolve())
  const onAnswerAsk = vi.fn(() => Promise.resolve())
  const onSend = vi.fn(() => Promise.resolve())
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <GoalReplyLine decision={decision} position={opts.position ?? 1} total={opts.total ?? 1} tasks={opts.withTask ? [task] : []} ownerId="ws" onDecide={onDecide} onAnswerSplit={onAnswerSplit} onAnswerAsk={onAnswerAsk} onSend={onSend} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onDecide, onAnswerSplit, onAnswerAsk, onSend }
}
const renderCard = (withTask = false) => renderLine(merge, { withTask })

const openMore = () => fireEvent.pointerDown(screen.getByRole('button', { name: 'More for this merge' }), { button: 0, ctrlKey: false })

describe('the Propose merge question in the reply line', () => {
  it('shows the merge card with its title and the manager’s reason on one line', () => {
    renderCard()
    expect(document.querySelector('[data-slot="goal-reply-question"]')?.textContent).toBe('Checkout v2 summary step')
    expect(document.querySelector('[data-slot="merge-card-sub"]')?.textContent).toBe('CI is green and the review comments are resolved.')
    expect(screen.getByPlaceholderText('Reply about #212: what should change first…')).toBeTruthy()
  })

  it('merges on the first press with the selected method and keeps rejection', async () => {
    const { onDecide } = renderCard()
    fireEvent.click(screen.getByRole('button', { name: 'Squash and merge' }))
    expect(onDecide).toHaveBeenCalledWith('a1', 'approve', { mergeMethod: 'squash' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect((screen.getByRole('button', { name: 'Don’t merge' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Don’t merge' }))
    expect(onDecide).toHaveBeenLastCalledWith('a1', 'reject', undefined)
  })

  it('links quietly to the Propose merges switch from the ⋯ menu, without turning it off', async () => {
    const onDecide = vi.fn(() => Promise.resolve())
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <GoalScopeContext.Provider value={{ workspaceId: 'delivery', goalId: 'g1' }}>
            <GoalReplyLine decision={merge} position={1} total={1} tasks={[]} ownerId="delivery" onDecide={onDecide} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} />
          </GoalScopeContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    openMore()
    const link = await screen.findByRole('menuitem', { name: 'Stop proposing merges…' })
    expect(link.getAttribute('href')).toBe('/ws/delivery/settings#merges')
    expect(onDecide).not.toHaveBeenCalled()
  })

  it('offers Open on GitHub when the pull request is known', async () => {
    renderCard(true)
    openMore()
    expect((await screen.findByRole('menuitem', { name: 'Open on GitHub' })).getAttribute('href')).toBe(task.prUrl)
  })
})

describe('a merge as one line', () => {
  const line = (status: typeof merge.status, mergeOutcome?: typeof merge.mergeOutcome) => {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <MergeLine decision={{ ...merge, status, mergeOutcome }} task={task} settingsHref="/settings#merges" />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  it('says Ready to merge, with no question, when merge proposals are off (merge-off)', () => {
    line('pending')
    expect(screen.getByText('Ready to merge')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Merge/ })).toBeNull()
  })
  it('says what became of a settled one', () => {
    line('rejected')
    expect(screen.getByText('You chose not to merge')).toBeTruthy()
  })
  it.each([
    ['done', 'queued', 'Queued to merge'],
    ['dismissed', 'already-merged', 'Already merged'],
  ] as const)('shows the %s approval’s %s forge outcome', (status, outcome, label) => {
    line(status, outcome)
    expect(screen.getByText(label)).toBeTruthy()
    expect(screen.queryByText('Merged')).toBeNull()
  })
})

describe('a merge line’s outcome wording (#2763)', () => {
  const show = (decision: Partial<typeof merge>) => render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter>
        <MergeLine decision={{ ...merge, ...decision }} task={task} settingsHref="/settings#merges" />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  it.each([
    ['Merged #212 automatically', 'Merged automatically'],
    ['Merged #212 (bypassed branch rules: review required, merge commit abc1234)', 'Merged (bypassed branch rules: review required, merge commit abc1234)'],
  ])('reads %j as %j beside the PR chip', (result, text) => {
    show({ status: 'done', result })
    expect(screen.getByText(text)).toBeTruthy()
  })
  it('shows a stored refusal on a pending line', () => {
    show({ status: 'pending', mergeError: { reason: 'Merge conflict: resolve the conflicts before merging.', at: '2026-12-04T08:01:00.000Z' } } as never)
    expect(document.querySelector('[data-slot="goal-merge-error-line"]')?.textContent).toBe('· Merge conflict: resolve the conflicts before merging.')
  })
})

describe('selectGoalMerges', () => {
  it('keeps the goal’s pull requests’ merge cards once, the later read winning', () => {
    const other = { ...merge, id: 'a2', action: { ...merge.action, number: 999 } }
    const settled = { ...merge, status: 'done' }
    const got = selectGoalMerges([task], [merge, other, settled] as unknown as ManagerMessage[])
    expect(got.map((m) => [m.id, m.status])).toEqual([['a1', 'done']])
  })

  it('drops a card withdrawn by switching merge proposals off, even after an earlier pending read', () => {
    const withdrawn = { ...merge, status: 'dismissed', result: MERGE_PROPOSALS_OFF_RESULT }
    expect(selectGoalMerges([task], [merge, withdrawn] as unknown as ManagerMessage[])).toEqual([])
  })
})

describe('the reply line for the rest', () => {
  it('counts its place among several open ones', () => {
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <GoalReplyLine decision={merge} position={2} total={3} tasks={[]} ownerId="ws" onDecide={vi.fn()} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSend={vi.fn()} onPrev={vi.fn()} onNext={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(document.querySelector('[data-slot="merge-card-stepper"]')?.textContent).toContain('2 of 3')
  })

  it('approves an enable on the second press, rejects or dismisses it', async () => {
    const enable = { ...merge, id: 'e1', action: { type: 'enable-automation', projectId: 'storefront', automationId: 'au1', name: 'Nightly triage' } } as unknown as Decision
    const { onDecide } = renderLine(enable)
    expect(screen.getByText('Needs your approval')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }))
    expect(onDecide).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Press again to approve' }))
    expect(onDecide).toHaveBeenCalledWith('e1', 'approve')
    await waitFor(() => expect((screen.getByRole('button', { name: 'Dismiss' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDecide).toHaveBeenLastCalledWith('e1', 'dismiss')
  })

  it('answers a question in your own words, where it was asked', async () => {
    const ask = { id: 'q1', seq: 3, at: 't', kind: 'assistant', text: 'One thing first.', ask: { questions: [{ header: 'Scope', question: 'Ship the summary step alone?', multiSelect: false, options: [{ label: 'Yes' }, { label: 'No' }] }] } } as unknown as Decision
    const { onAnswerAsk } = renderLine(ask)
    expect(screen.getByText('Needs your answer')).toBeTruthy()
    expect(screen.getByText('Ship the summary step alone?')).toBeTruthy()
    fireEvent.change(screen.getByPlaceholderText('Or answer in your own words…'), { target: { value: 'Yes, alone' } })
    fireEvent.keyDown(screen.getByPlaceholderText('Or answer in your own words…'), { key: 'Enter' })
    await waitFor(() => expect(onAnswerAsk).toHaveBeenCalledWith(ask, 'Yes, alone', []))
  })

  it('shows only the question, on one line, in the stream, the message steps and the skipped list', () => {
    const asked = {
      id: 'q-details', seq: 1, at: '2026-12-01T10:00:00.000Z', kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [],
      ask: { questions: [{ header: 'Colour', question: 'Which widget\ncolour?\n---\nBlue matches the sample page.', options: [{ label: 'Red' }, { label: 'Blue' }] }] },
    } as unknown as Decision
    render(<AskedLine decision={asked} />)
    expect(screen.getByText(/Asked you:/).textContent).toBe('Asked you: Which widget colour? · in the reply box')
    expect(chatNavItems([asked]).map((item) => item.text)).toEqual(['Asked you: Which widget colour?'])
    expect(skippedRows('ws', [asked]).map((row) => row.title)).toEqual(['Which widget colour?'])
  })

  it('leaves a quiet marker in the stream', () => {
    render(<AskedLine decision={merge} />)
    const asked = screen.getByText(/Asked you:/)
    expect(asked.textContent).toContain('Merge “Checkout v2 summary step”? · in the reply box')
    expect(asked.className).toContain('wrap-anywhere')
    expect(asked.className).toContain('min-w-0')
    expect(asked.className).toContain('max-md:text-left')
  })
})

describe('the split suggestion in the reply line (split-inline, split-task)', () => {
  const split = {
    id: 's1', seq: 2, at: '2026-12-01T10:01:00.000Z', kind: 'action', status: 'pending',
    reason: 'It reads like “Make search faster”.',
    action: { type: 'split', goalId: 'reviews', title: 'Speed up the search filters', targetGoalId: 'search', targetTitle: 'Make search faster', projectId: 'storefront', runId: 'r9' },
  } as unknown as Decision & { kind: 'action' }

  it('asks about the task, and answers own goal, move or keep', async () => {
    const { onAnswerSplit: onAnswer } = renderLine(split)
    expect(screen.getByText('Belongs elsewhere?')).toBeTruthy()
    expect(screen.getByText('Move “Speed up the search filters” out of this goal?')).toBeTruthy()
    const idle = () => waitFor(() => expect((screen.getByRole('button', { name: 'Keep it here' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Move to “Make search faster”' }))
    expect(onAnswer).toHaveBeenLastCalledWith('s1', 'move')
    await idle()
    fireEvent.click(screen.getByRole('button', { name: 'Make it its own goal' }))
    expect(onAnswer).toHaveBeenLastCalledWith('s1', 'own-goal')
    await idle()
    fireEvent.click(screen.getByRole('button', { name: 'Keep it here' }))
    expect(onAnswer).toHaveBeenLastCalledWith('s1', 'keep')
  })

  it('about a message with no target goal: where should it go, no Move', () => {
    const { runId: _r, projectId: _p, targetGoalId: _t, targetTitle: _tt, ...action } = split.action as Record<string, unknown>
    renderLine({ ...split, action: { ...action, text: 'Also fix ranking' } } as typeof split)
    expect(screen.getByText('Where should this go?')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Move to/ })).toBeNull()
  })
})

describe('the handoff card in the reply line (#uc=handoff)', () => {
  const handoff = {
    id: 'h1',
    seq: 2,
    at: '2026-12-01T10:00:00.000Z',
    kind: 'action',
    action: { type: 'handoff', goalId: 'login', projectId: 'storefront', workspaceId: 'delivery', workspaceName: 'Delivery', title: 'Retry 451 answers in the mailer', text: 'A 451 drops the reset email.', evidence: { projectId: 'storefront', runId: 'repro' } },
    reason: 'The fix is a retry in storefront’s mailer. Triage can only read storefront; Delivery can write there.',
    status: 'pending',
  } as unknown as Extract<Decision, { kind: 'action' }>

  it('asks who fixes it, with the reason and what was found', () => {
    renderLine(handoff)
    expect(screen.getByText('Needs your call')).toBeTruthy()
    expect(screen.getByText('Hand the fix to Delivery?')).toBeTruthy()
    expect(screen.getByText(/Delivery can write there/)).toBeTruthy()
    expect(screen.getByRole('link', { name: 'See what I found' }).getAttribute('href')).toContain('/repro')
    expect(screen.getByPlaceholderText('Or say what to do instead…')).toBeTruthy()
  })

  it('Hand it over approves, Not now rejects: the card only proposes', async () => {
    const { onDecide } = renderLine(handoff)
    expect(onDecide).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Hand it over' }))
    expect(onDecide).toHaveBeenCalledWith('h1', 'approve')
    await waitFor(() => expect((screen.getByRole('button', { name: 'Not now' }) as HTMLButtonElement).disabled).toBe(false))
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }))
    expect(onDecide).toHaveBeenLastCalledWith('h1', 'reject')
  })

  it('leaves an “Asked you” marker where it was asked', () => {
    render(<AskedLine decision={handoff} />)
    expect(screen.getByText('Hand the fix to Delivery?')).toBeTruthy()
  })
})
