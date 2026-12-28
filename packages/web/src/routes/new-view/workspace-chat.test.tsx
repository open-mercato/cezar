import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'
import type { ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'

const api = vi.hoisted(() => ({
  messages: [] as unknown[],
  decide: vi.fn(() => Promise.resolve({ ok: true })),
  send: vi.fn((): Promise<unknown> => Promise.resolve({ ok: true, attachments: 0 })),
}))

vi.mock('@/api/managers', () => ({
  managerKeys: { approvals: (id: string) => ['approvals', id], messages: (id: string) => ['messages', id] },
  useManagerChat: () => ({ messages: api.messages, isLoading: false }),
  decideManagerAction: api.decide,
  sendManagerMessage: api.send,
  refreshManagerChat: () => Promise.resolve(),
  useManagers: () => ({ data: { managers: [] } }),
  useWorkingResync: () => {},
}))

const scroll = vi.hoisted(() => ({ within: vi.fn() }))
vi.mock('@/lib/scroll-within', () => ({ scrollWithin: scroll.within }))

import { chatDraftKey, readChatDraft } from '@/lib/chat-drafts'
import { NewViewPhoneProvider } from './new-view-shell'
import { outcomeOf, outcomesOf, WORKSPACE_CHAT_HINT, WorkspaceChat } from './workspace-chat'

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  api.decide.mockClear()
  api.send.mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

const at = '2026-12-02T10:00:00.000Z'
const user = (id: string, seq: number, text: string, extra: object = {}) => ({ id, seq, at, kind: 'user', text, ...extra }) as Extract<ManagerMessage, { kind: 'user' }>
const reply = (seq: number, text: string) => ({ id: `a${seq}`, seq, at, kind: 'assistant', text, turn: 'chat', streaming: false, commands: [] }) as ManagerMessage
const proposal = (seq: number, sourceMessageId: string, extra: object = {}) => ({
  id: `p${seq}`,
  seq,
  at,
  kind: 'action',
  status: 'pending',
  reason: 'It’s about what “Ship the checkout redesign” works on.',
  action: { type: 'goal-proposal', proposalKind: 'add-to-goal', sourceMessageId, goalId: 'checkout', goalTitle: 'Ship the checkout redesign', title: 'The coupon field rejects lowercase codes', text: 'The coupon field rejects lowercase codes.' },
  ...extra,
}) as ManagerMessage

const workspace = { id: 'delivery', name: 'Delivery', connectedProjectIds: [] } as unknown as ManagerSummary

function renderChat(messages: ManagerMessage[], initial: ManagerSummary = workspace, phoneLink?: string, entry?: string) {
  api.messages = messages
  let shown = initial
  const client = createQueryClient()
  const tree = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={entry ? [entry] : phoneLink ? [phoneLink] : undefined}>
        <NewViewPhoneProvider value={Boolean(phoneLink)}>
          <WorkspaceChat workspace={shown} />
        </NewViewPhoneProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const view = render(tree())
  return {
    ...view,
    rerenderWith: (next: ManagerMessage[]) => { api.messages = next; view.rerender(tree()) },
    switchTo: (next: ManagerSummary) => { shown = next; view.rerender(tree()) },
  }
}

describe('outcomeOf', () => {
  it('says where a manager turn filed the message, linked, instead of Answered (item-a7bf0f)', () => {
    const landed = (kind: 'new-goal' | 'goal' | 'quick-task', task?: object) => user('u1', 1, 'Make search faster', { landed: { kind, goalId: 'search', goalTitle: 'Make search faster', ...(task ? { task } : {}) } })
    const task = { projectId: 'p', runId: 'r1' }
    expect(outcomeOf(landed('new-goal', task), [landed('new-goal', task), reply(2, 'Started it.')])).toEqual({ state: 'done', text: 'New goal “Make search faster”, tracking it', goalId: 'search', task })
    expect(outcomeOf(landed('goal', task), [landed('goal', task)])).toEqual({ state: 'done', text: 'Added to “Make search faster”, a task started', goalId: 'search', task })
    expect(outcomeOf(landed('goal'), [landed('goal')])).toMatchObject({ text: 'Added to “Make search faster”' })
    // An older record's landing, from before Quick tasks was removed, still reads.
    expect(outcomeOf(landed('quick-task', task), [landed('quick-task', task)])).toMatchObject({ text: 'Started as a quick task', goalId: 'search' })
  })

  const said = user('u1', 1, 'The coupon field rejects lowercase codes.')

  it('waits on an open proposal, then says what the pick did, linked to its goal', () => {
    expect(outcomeOf(said, [said, proposal(2, 'u1')])).toEqual({ state: 'ask' })
    expect(outcomeOf(said, [said, proposal(2, 'u1', { status: 'done', result: 'Added to “Ship the checkout redesign”, a task started', action: { type: 'goal-proposal', proposalKind: 'add-to-goal', sourceMessageId: 'u1', title: 't', resultGoalId: 'checkout' } })]))
      .toEqual({ state: 'done', text: 'Added to “Ship the checkout redesign”, a task started', goalId: 'checkout' })
    expect(outcomeOf(said, [said, proposal(2, 'u1', { status: 'rejected', result: 'Left it' })])).toEqual({ state: 'done', text: 'Left it', goalId: 'checkout' })
    expect(outcomeOf(said, [said, proposal(2, 'u1', { status: 'failed', result: 'No project' })])).toMatchObject({ state: 'failed', text: 'No project' })
  })

  it('two requests show an outcome each, in the order they were said (#uc=wcj-multi)', () => {
    const second = proposal(3, 'u1', { action: { type: 'goal-proposal', proposalKind: 'new-goal', sourceMessageId: 'u1', title: 'Bump vite', segment: 0 }, status: 'done', result: 'New goal “Bump vite”, tracking it' })
    expect(outcomesOf(said, [said, proposal(2, 'u1', { action: { type: 'goal-proposal', proposalKind: 'add-to-goal', sourceMessageId: 'u1', title: 't', goalId: 'checkout', segment: 1 } }), second]))
      .toEqual([{ state: 'done', text: 'New goal “Bump vite”, tracking it' }, { state: 'ask' }])
  })

  it('a question is Answered once the manager replied, linked to the goal it was about (#uc=wcj-status)', () => {
    const asked = user('u2', 1, "What's going on with checkout?", { aboutGoalId: 'checkout' })
    expect(outcomeOf(asked, [asked])).toBeUndefined()
    expect(outcomeOf(asked, [asked, reply(2, 'Checkout: two tasks left.')])).toEqual({ state: 'done', text: 'Answered', goalId: 'checkout' })
    expect(outcomeOf(asked, [asked, user('u3', 2, 'and?'), reply(3, 'x')])).toBeUndefined()
  })

  it('does not mark a workspace message answered by a usage-limit interruption', () => {
    const waiting = { ...reply(2, ''), resumeAt: '2026-12-02T11:00:00.000Z' } as ManagerMessage
    const pastLimit = { ...reply(2, ''), usageLimit: { accounts: [] } } as ManagerMessage
    expect(outcomeOf(said, [said, waiting])).toBeUndefined()
    expect(outcomeOf(said, [said, pastLimit])).toBeUndefined()
    expect(outcomeOf(said, [said, pastLimit, reply(3, 'The coupon field now accepts lowercase codes.')])).toMatchObject({ text: 'Answered' })
    const later = user('u2', 3, 'Check uppercase too.')
    const replay = { ...reply(4, 'Both checks pass.'), replyTo: [said.id, later.id] } as ManagerMessage
    expect(outcomeOf(said, [said, pastLimit, later, replay])).toMatchObject({ text: 'Answered' })
  })
})

describe('the workspace chat page', () => {
  it('scrolls a message link onto that row and highlights it, on a wide layout too', () => {
    vi.stubGlobal('CSS', { escape: (value: string) => value })
    renderChat([user('m1', 1, 'The totals drift on retry')], workspace, undefined, '/ws/delivery/chat#message-m1')
    const row = document.querySelector('[data-message-id="m1"]')!
    expect(row.textContent).toContain('The totals drift on retry')
    expect(row.className).toContain('ring-2')
  })

  it('lands on a linked message once, then a new message does not pull the reader back to it', () => {
    vi.stubGlobal('CSS', { escape: (value: string) => value })
    scroll.within.mockClear()
    const chat = renderChat([user('m1', 1, 'The totals drift on retry')], workspace, undefined, '/ws/delivery/chat#message-m1')
    expect(scroll.within).toHaveBeenCalledTimes(1)
    chat.rerenderWith([user('m1', 1, 'The totals drift on retry'), user('m2', 2, 'A follow-up question')])
    expect(scroll.within).toHaveBeenCalledTimes(1)
  })

  it('opens the exact linked phone proposal when it arrives after the other questions', () => {
    const first = proposal(2, 'u1')
    const second = proposal(4, 'u3', { action: { ...('action' in first ? first.action : {}), goalTitle: 'Improve paper samples' } })
    const view = renderChat([first], workspace, '/ws/delivery/chat#decision-p4')
    expect(screen.getByText('Add this to “Ship the checkout redesign”?')).toBeTruthy()
    view.rerenderWith([first, second])
    expect(screen.getByText('Add this to “Improve paper samples”?')).toBeTruthy()
    expect(screen.getByText('Where this goes · 2 of 2')).toBeTruthy()
  })

  it('asks the proposal in the reply line and acts only on a pick (#uc=wcj-bug)', async () => {
    renderChat([user('u1', 1, 'The coupon field rejects lowercase codes.'), proposal(2, 'u1')])
    expect(screen.getByText('Where this goes')).toBeTruthy()
    expect(screen.getByText('Add this to “Ship the checkout redesign”?')).toBeTruthy()
    expect(screen.getByText('Waiting for your answer below')).toBeTruthy()
    expect(api.decide).not.toHaveBeenCalled()
    const picks = screen.getAllByRole('button').filter((button) => button.dataset.slot === 'wc-proposal-pick').map((button) => button.textContent)
    expect(picks).toEqual(['Add to “Ship the checkout redesign”', 'Start a new goal'])
    fireEvent.click(screen.getByRole('button', { name: 'Start a new goal' }))
    await waitFor(() => expect(api.decide).toHaveBeenCalledWith('delivery', 'p2', 'approve', { proposalChoice: 'new-goal' }))
  })

  it('question-nav-workspace: ‹ › and ←/→ move through open proposals; an answered one leaves the stack', () => {
    const second = proposal(3, 'u1', { action: { type: 'goal-proposal', proposalKind: 'add-to-goal', sourceMessageId: 'u1', goalId: 'deps', goalTitle: 'Keep dependencies current', title: 'Bump the widget lib' } })
    const chat = renderChat([user('u1', 1, 'Two things.'), proposal(2, 'u1'), second])
    const label = () => document.querySelector('[data-slot="wc-proposal-label"]')?.textContent
    expect(label()).toBe('Where this goes · 1 of 2')
    fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
    expect(label()).toBe('Where this goes · 2 of 2')
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(label()).toBe('Where this goes · 1 of 2')
    fireEvent.click(screen.getByRole('button', { name: 'Previous question' }))
    chat.rerenderWith([user('u1', 1, 'Two things.'), proposal(2, 'u1'), { ...second, status: 'done', result: 'Added to “Keep dependencies current”, a task started' } as ManagerMessage])
    expect(label()).toBe('Where this goes')
    expect(screen.queryByRole('button', { name: 'Next question' })).toBeNull()
  })

  it('“Keep it open” rejects a done proposal (#uc=wcj-shipped)', async () => {
    renderChat([user('u1', 1, 'Checkout shipped.'), proposal(2, 'u1', { action: { type: 'goal-proposal', proposalKind: 'complete-goal', sourceMessageId: 'u1', goalId: 'checkout', goalTitle: 'Ship the checkout redesign', title: 'Ship the checkout redesign' } })])
    expect(screen.getByText('Mark “Ship the checkout redesign” as done?')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Keep it open' }))
    await waitFor(() => expect(api.decide).toHaveBeenCalledWith('delivery', 'p2', 'reject', undefined))
  })

  it('a follow-up offers to pass it on, a separate task or a new goal (#uc=wcj-follow)', async () => {
    renderChat([user('u1', 1, 'For search, try caching the facet counts too.'), proposal(2, 'u1', { reason: 'It’s a note for work that goal is already doing; its manager picks it up in its chat.', action: { type: 'goal-proposal', proposalKind: 'pass-to-goal', sourceMessageId: 'u1', goalId: 'search', goalTitle: 'Make search faster', title: 'For search, try caching the facet counts too' } })])
    expect(screen.getByText('Pass this to “Make search faster”?')).toBeTruthy()
    const picks = screen.getAllByRole('button').filter((button) => button.dataset.slot === 'wc-proposal-pick').map((button) => button.textContent)
    expect(picks).toEqual(['Pass it on', 'Make it a separate task', 'Start a new goal'])
    fireEvent.click(screen.getByRole('button', { name: 'Pass it on' }))
    await waitFor(() => expect(api.decide).toHaveBeenCalledWith('delivery', 'p2', 'approve', { proposalChoice: 'pass-to-goal' }))
  })

  it('a pasted failure offers its goal, a new goal or Ignore it (#uc=wcj-log)', async () => {
    const log = 'FAIL tests/cart.spec.ts › cart badge shows 0 after reload\n  Expected: 1\n  Received: 0'
    renderChat([user('u1', 1, log), proposal(2, 'u1', { reason: '“cart badge shows 0 after reload” failed, and that goal works on it.', action: { type: 'goal-proposal', proposalKind: 'add-to-goal', sourceMessageId: 'u1', goalId: 'green', goalTitle: 'Keep main green', title: 'Investigate: cart badge shows 0 after reload', failure: 'cart badge shows 0 after reload' } })])
    expect(screen.getByText('A failure')).toBeTruthy()
    expect(screen.getByText('Add this failure to “Keep main green”?')).toBeTruthy()
    const picks = screen.getAllByRole('button').filter((button) => button.dataset.slot === 'wc-proposal-pick').map((button) => button.textContent)
    expect(picks).toEqual(['Add it to “Keep main green”', 'Investigate it in a new goal', 'Ignore it'])
    fireEvent.click(screen.getByRole('button', { name: 'Ignore it' }))
    await waitFor(() => expect(api.decide).toHaveBeenCalledWith('delivery', 'p2', 'reject', undefined))
  })

  it('a pasted failure no goal covers offers a new goal or Ignore it (#uc=wcj-log)', async () => {
    const log = 'FAIL tests/cart.spec.ts › cart badge shows 0 after reload\n  Expected: 1\n  Received: 0'
    renderChat([user('u1', 1, log), proposal(2, 'u1', { reason: 'No goal here covers it yet.', action: { type: 'goal-proposal', proposalKind: 'new-goal', sourceMessageId: 'u1', title: 'Investigate: cart badge shows 0 after reload', failure: 'cart badge shows 0 after reload' } })])
    expect(screen.getByText('Investigate this failure in a new goal?')).toBeTruthy()
    const picks = screen.getAllByRole('button').filter((button) => button.dataset.slot === 'wc-proposal-pick').map((button) => button.textContent)
    expect(picks).toEqual(['Investigate it in a new goal', 'Ignore it'])
    fireEvent.click(screen.getByRole('button', { name: 'Investigate it in a new goal' }))
    await waitFor(() => expect(api.decide).toHaveBeenCalledWith('delivery', 'p2', 'approve', { proposalChoice: 'new-goal' }))
  })

  it('a move names the tasks and asks Move them or Not now (#uc=wcj-move)', async () => {
    renderChat([user('u1', 1, 'Move the cart tasks to the checkout goal.'), proposal(2, 'u1', { reason: 'Fix the cart drawer spacing (from UI polish)', action: { type: 'goal-proposal', proposalKind: 'move-tasks', sourceMessageId: 'u1', goalId: 'checkout', goalTitle: 'Ship the checkout redesign', title: 'Move one task to “Ship the checkout redesign”', tasks: [{ projectId: 'p', runId: 'r1', title: 'Fix the cart drawer spacing', fromGoalId: 'polish', fromGoalTitle: 'UI polish' }] } })])
    expect(screen.getByText('Move work')).toBeTruthy()
    expect(screen.getByText('Move one task to “Ship the checkout redesign”?')).toBeTruthy()
    const picks = screen.getAllByRole('button').filter((button) => button.dataset.slot === 'wc-proposal-pick').map((button) => button.textContent)
    expect(picks).toEqual(['Move them', 'Not now'])
    fireEvent.click(screen.getByRole('button', { name: 'Move them' }))
    await waitFor(() => expect(api.decide).toHaveBeenCalledWith('delivery', 'p2', 'approve', { proposalChoice: 'move-tasks' }))
  })

  it('work another workspace tracks is offered there, and its outcome links into that workspace (#uc=route, handoff)', async () => {
    const action = { type: 'goal-proposal', proposalKind: 'pass-to-workspace', sourceMessageId: 'u1', goalId: 'notes', goalTitle: 'Release notes for 2.15', workspaceId: 'docs', workspaceName: 'Docs', title: 'The release notes need the SDK' }
    renderChat([user('u1', 1, 'The release notes for 2.15 need the new payment SDK.'), proposal(2, 'u1', { reason: 'Docs already tracks that work.', action })])
    expect(screen.getByText('Pass this to “Release notes for 2.15” in Docs?')).toBeTruthy()
    const picks = screen.getAllByRole('button').filter((button) => button.dataset.slot === 'wc-proposal-pick').map((button) => button.textContent)
    expect(picks).toEqual(['Pass it to Docs', 'Start a goal here', 'Not now'])
    fireEvent.click(screen.getByRole('button', { name: 'Pass it to Docs' }))
    await waitFor(() => expect(api.decide).toHaveBeenCalledWith('delivery', 'p2', 'approve', { proposalChoice: 'pass-to-workspace' }))
    const said = user('u1', 1, 'x')
    expect(outcomeOf(said, [said, proposal(2, 'u1', { status: 'done', result: 'Passed', action: { ...action, resultGoalId: 'notes', resultWorkspaceId: 'docs' } })])).toEqual({ state: 'done', text: 'Passed', goalId: 'notes', workspaceId: 'docs' })
    expect(outcomeOf(said, [said, proposal(2, 'u1', { status: 'rejected', result: 'Left it', action })])).toEqual({ state: 'done', text: 'Left it' })
  })

  it('“where is…” shows the goals and tasks it found, each linked (#uc=palette)', () => {
    const found = { goals: [{ id: 'offline', title: 'Design offline mode', done: false }], tasks: [{ projectId: 'p', runId: 'r1', title: 'Rename CartBadge', goalId: 'cart', goalTitle: 'Cart cleanup' }] }
    renderChat([user('u1', 1, 'Where is the offline work?'), { ...reply(2, 'These **match**:\n- Design offline mode\n[[task:p/r1]]'), found } as ManagerMessage])
    expect(screen.getByText('match').getAttribute('data-streamdown')).toBe('strong')
    expect(screen.getAllByText('Design offline mode')).toHaveLength(1)
    expect(document.querySelector('[data-slot="session-card"]')).toBeNull()
    expect(screen.getByRole('link', { name: /Design offline mode/ }).getAttribute('href')).toBe('/ws/delivery/goals/offline')
    expect(screen.getByRole('link', { name: /Rename CartBadge/ }).getAttribute('href')).toContain('/r1')
    expect(screen.getByText('Answered')).toBeTruthy()
  })

  it('with nothing open, the composer carries the hint and sends with propose', async () => {
    renderChat([user('u1', 1, 'Status?'), reply(2, 'All fine.')])
    expect(screen.getByText(WORKSPACE_CHAT_HINT)).toBeTruthy()
    expect(screen.queryByText('Where this goes')).toBeNull()
    expect(screen.getByText('Answered')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Tell the workspace what you need'), { target: { value: 'Add offline mode' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(api.send).toHaveBeenCalledWith('delivery', 'Add offline mode', [], undefined, { idempotencyKey: expect.any(String) }))
  })

  it('a settled proposal leaves only its outcome line, linked to the goal', () => {
    renderChat([user('u1', 1, 'The coupon field rejects lowercase codes.'), proposal(2, 'u1', { status: 'done', result: 'New goal “Coupons”, tracking it', action: { type: 'goal-proposal', proposalKind: 'new-goal', sourceMessageId: 'u1', title: 'Coupons', resultGoalId: 'coupons' } })])
    expect(screen.queryByText('New goal')).toBeNull()
    expect(screen.getByRole('link', { name: 'New goal “Coupons”, tracking it' }).getAttribute('href')).toBe('/ws/delivery/goals/coupons')
  })
})

describe('a typed message holds an incoming proposal (user, 3 Dec)', () => {
  const box = () => screen.queryByLabelText<HTMLTextAreaElement>('Tell the workspace what you need')
  const said = [user('u1', 1, 'Status?'), reply(2, 'All fine.')]

  it('keeps the words with a hint; the proposal shows once the message is sent', async () => {
    const chat = renderChat(said)
    fireEvent.change(box()!, { target: { value: 'Also the login page' } })
    chat.rerenderWith([...said, user('u3', 3, 'The coupon field rejects lowercase codes.'), proposal(4, 'u3')])
    expect(box()?.value).toBe('Also the login page')
    expect(document.querySelector('[data-slot="wc-proposal"]')).toBeNull()
    expect(screen.getByRole('button', { name: '1 question waiting' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(document.querySelector('[data-slot="wc-proposal"]')).toBeTruthy())
    expect(api.send).toHaveBeenCalledWith('delivery', 'Also the login page', [], undefined, { idempotencyKey: expect.any(String) })
  })

  it('opens the proposal early from the hint and comes back to the draft', () => {
    const chat = renderChat(said)
    fireEvent.change(box()!, { target: { value: 'Also the login page' } })
    chat.rerenderWith([...said, user('u3', 3, 'x'), proposal(4, 'u3')])
    fireEvent.click(screen.getByRole('button', { name: '1 question waiting' }))
    expect(document.querySelector('[data-slot="wc-proposal"]')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Back to your draft' }))
    expect(box()?.value).toBe('Also the login page')
  })

  it('keeps holding while the message is on its way; a failure brings the words back, still holding', async () => {
    let fail: (error: Error) => void = () => {}
    api.send.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    const chat = renderChat(said)
    fireEvent.change(box()!, { target: { value: 'Also the login page' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
    chat.rerenderWith([...said, user('u3', 3, 'x'), proposal(4, 'u3')])
    expect(box()).toBeTruthy()
    expect(document.querySelector('[data-slot="wc-proposal"]')).toBeNull()
    await act(async () => fail(new Error('offline')))
    expect(box()?.value).toBe('Also the login page')
    expect(document.querySelector('[data-slot="wc-proposal"]')).toBeNull()
  })

  it('a send that fails after a workspace switch restores into the chat it came from', async () => {
    let fail: (error: Error) => void = () => {}
    api.send.mockImplementationOnce(() => new Promise((_, reject) => { fail = reject }))
    const chat = renderChat(said)
    fireEvent.change(box()!, { target: { value: 'For delivery' } })
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(api.send).toHaveBeenCalledTimes(1))
    chat.switchTo({ id: 'ops', name: 'Ops' } as ManagerSummary)
    await act(async () => fail(new Error('offline')))
    expect(box()?.value).toBe('')
    expect(readChatDraft(chatDraftKey.workspace('ops'))).toBe('')
    expect(readChatDraft(chatDraftKey.workspace('delivery'))).toBe('For delivery')
  })

  it('restores the draft after a remount', () => {
    const chat = renderChat(said)
    fireEvent.change(box()!, { target: { value: 'Unsent' } })
    chat.unmount()
    renderChat(said)
    expect(box()?.value).toBe('Unsent')
  })

  it('contains long rows: no page-wide overflow, the proposal card included (item-bc2f94)', () => {
    renderChat([user('u1', 1, 'The coupon field rejects lowercase codes.'), proposal(2, 'u1')])
    const transcript = document.querySelector('[data-slot="workspace-chat"]')!
    expect(transcript.querySelector('section')?.className).toContain('overflow-x-hidden')
    expect(transcript.querySelector('section')?.className).toContain('min-w-0')
    expect(transcript.querySelector('section > div')?.className).toContain('max-md:max-w-[100vw]')
    expect(document.querySelector('[data-slot="wc-proposal"]')?.className).toContain('overflow-x-hidden')
    expect(document.querySelector('[data-slot="wc-reply"]')?.className).toContain('overflow-x-hidden')
  })
})

describe('a merge card whose PR ended elsewhere (#2616 walk)', () => {
  it('asks once whether it is stale, so a merged PR never keeps offering Merge', async () => {
    const merge = { id: 'm1', seq: 2, at, kind: 'action', status: 'pending', action: { type: 'merge-pr', projectId: 'web', number: 41, title: 'Fix', headSha: 'a'.repeat(40) } } as ManagerMessage
    renderChat([user('u1', 1, 'Status?'), merge])
    await waitFor(() => expect(api.decide).toHaveBeenCalledWith('delivery', 'm1', 'dismiss', { onlyIfStale: true }))
  })
})

describe('the workspace chat your-messages navigator (item-131d7d)', () => {
  afterEach(() => vi.restoreAllMocks())

  it('shows off the bottom, steps to your message, and Latest scrolls down', async () => {
    renderChat([user('u1', 1, 'First ask'), reply(2, 'On it.'), user('u3', 3, 'Second ask'), reply(4, 'Done.')])
    const box = screen.getByRole('region', { name: 'Conversation with Delivery' })
    const top: Record<string, number> = { u1: 100, a2: 400, u3: 1200, a4: 1600 }
    Object.defineProperty(box, 'scrollHeight', { value: 3000, configurable: true })
    Object.defineProperty(box, 'clientHeight', { value: 500, configurable: true })
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const id = this.dataset.messageId
      const y = this === box ? 0 : id !== undefined && id in top ? top[id]! - box.scrollTop : 0
      return { top: y, bottom: y + (this === box ? 500 : 100), left: 0, right: 800, width: 800, height: 100, x: 0, y, toJSON: () => ({}) } as DOMRect
    })
    expect(document.querySelector('[data-slot="my-messages"]')).toBeNull()
    box.scrollTop = 1500
    fireEvent.scroll(box)
    await waitFor(() => expect(document.querySelector('[data-slot="my-messages"]')).toBeTruthy())
    fireEvent.click(screen.getByRole('button', { name: 'Previous message of yours' }))
    await waitFor(() => expect(box.scrollTop).toBe(1176))
    fireEvent.click(document.querySelector<HTMLElement>('[data-slot="wc-scroll-bottom"]')!)
    expect(box.scrollTop).toBe(3000)
    await waitFor(() => expect(document.querySelector('[data-slot="my-messages"]')).toBeNull())
  })
})

describe('the workspace chat follows its tail only from the tail', () => {
  const said = [user('u1', 1, 'First ask'), reply(2, 'On it.')]
  const tall = (box: HTMLElement, height: number) => Object.defineProperty(box, 'scrollHeight', { value: height, configurable: true })

  it('stays put when a message arrives while scrolled up; Latest says it and goes there', async () => {
    const chat = renderChat(said)
    const box = screen.getByRole('region', { name: 'Conversation with Delivery' })
    Object.defineProperty(box, 'clientHeight', { value: 500, configurable: true })
    tall(box, 3000)
    box.scrollTop = 1200
    fireEvent.scroll(box)
    tall(box, 3400)
    chat.rerenderWith([...said, reply(3, 'Something new.')])
    expect(box.scrollTop).toBe(1200)
    const latest = await waitFor(() => document.querySelector<HTMLElement>('[data-slot="wc-scroll-bottom"]')!)
    expect(latest.dataset.fresh).toBe('1')
    expect(latest.getAttribute('aria-label')).toBe('Scroll to bottom, New message')
    expect(latest.textContent).toContain('New message')
    chat.rerenderWith([...said, reply(3, 'Something new.'), reply(4, 'And more.')])
    expect(box.scrollTop).toBe(1200)
    await waitFor(() => expect(document.querySelector('[data-slot="wc-scroll-bottom"]')!.textContent).toContain('2 new messages'))
    fireEvent.click(document.querySelector<HTMLElement>('[data-slot="wc-scroll-bottom"]')!)
    expect(box.scrollTop).toBe(3400)
    await waitFor(() => expect(document.querySelector('[data-slot="wc-scroll-bottom"]')).toBeNull())
  })

  it('follows a message that arrives at the bottom', () => {
    const chat = renderChat(said)
    const box = screen.getByRole('region', { name: 'Conversation with Delivery' })
    Object.defineProperty(box, 'clientHeight', { value: 500, configurable: true })
    tall(box, 3000)
    box.scrollTop = 2500
    fireEvent.scroll(box)
    tall(box, 3400)
    chat.rerenderWith([...said, reply(3, 'Something new.')])
    expect(box.scrollTop).toBe(3400)
    expect(document.querySelector('[data-slot="wc-scroll-bottom"]')).toBeNull()
  })

  it('your own message brings you down even when scrolled up', () => {
    const chat = renderChat(said)
    const box = screen.getByRole('region', { name: 'Conversation with Delivery' })
    Object.defineProperty(box, 'clientHeight', { value: 500, configurable: true })
    tall(box, 3000)
    box.scrollTop = 1200
    fireEvent.scroll(box)
    tall(box, 3400)
    chat.rerenderWith([...said, user('u3', 3, 'One more thing.')])
    expect(box.scrollTop).toBe(3400)
  })
})
