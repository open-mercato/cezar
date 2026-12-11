import { QueryClient } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { goalQueryKeys } from '@/api/goals'
import { resetToasts } from '@/components/ui/toaster'

import { createChecklistItemActions, MARK_DONE_UNDO_MS, markedDoneNotice, type ChecklistItemActions } from './goal-checklist-item-actions'
import { GoalChecklistRemovalControl } from './goal-checklist-removal'
import type { WhatsLeftItem } from './goal-whats-left'

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  updateItem: vi.fn(),
  updateGoal: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('@/api/goals', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  sendGoalMessage: mocks.send,
  updateGoalChecklistItem: mocks.updateItem,
  updateGoal: mocks.updateGoal,
}))
vi.mock('@/components/ui/toaster', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: mocks.toast,
}))

const item = (over: Partial<WhatsLeftItem> = {}): WhatsLeftItem => ({ id: 'item-1', title: 'Write the release notes', done: false, mine: true, ...over })

function setup(goalChecklist: object = {}) {
  const client = new QueryClient()
  client.setQueryData(goalQueryKeys.detail('ws', 'g1'), { goal: { id: 'g1', checklist: goalChecklist } })
  client.setQueryData(goalQueryKeys.messages('ws', 'g1'), { messages: [], hasMore: false })
  const navigate = vi.fn()
  const actions = createChecklistItemActions({ client, managerId: 'ws', goalId: 'g1', paused: false, navigate })
  return { client, navigate, actions }
}

const lastToast = () => mocks.toast.mock.calls.at(-1) as [string, { action?: { onClick?: () => void }; onHold?: (held: boolean) => void }]

beforeEach(() => {
  mocks.send.mockImplementation(async (_m: string, _g: string, input: { text: string }) => ({ message: { id: 'msg-1', seq: 1, at: '2026-12-01T00:00:00.000Z', kind: 'user', text: input.text } }))
  mocks.updateItem.mockResolvedValue({})
  mocks.updateGoal.mockResolvedValue({})
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  vi.useRealTimers()
  resetToasts()
})

describe('createChecklistItemActions', () => {
  it('asks for status as a user message linked to the item and lands on it in the chat', async () => {
    const { client, navigate, actions } = setup()
    await actions.askStatus(item())
    expect(mocks.send).toHaveBeenCalledWith('ws', 'g1', {
      text: 'What’s the status of “Write the release notes”?',
      aboutItem: { id: 'item-1', title: 'Write the release notes' },
    })
    expect(client.getQueryData<{ messages: { id: string }[] }>(goalQueryKeys.messages('ws', 'g1'))!.messages.map((m) => m.id)).toEqual(['msg-1'])
    expect(navigate).toHaveBeenCalledWith('/ws/ws/goals/g1#message-msg-1')
  })

  it('ticks a stored item as the user’s, tells the manager only after the Undo window, never touching its task', async () => {
    vi.useFakeTimers()
    const { actions } = setup()
    await actions.markDone(item({ task: { projectId: 'shop', runId: 'r1' } }))
    expect(mocks.updateItem).toHaveBeenCalledExactlyOnceWith('ws', 'g1', 'item-1', { done: true, by: 'user' })
    expect(lastToast()[0]).toBe('Marked “Write the release notes” done')
    expect(mocks.send).not.toHaveBeenCalled()
    // Reading the toast holds the notice.
    lastToast()[1].onHold!(true)
    await vi.advanceTimersByTimeAsync(MARK_DONE_UNDO_MS * 2)
    expect(mocks.send).not.toHaveBeenCalled()
    lastToast()[1].onHold!(false)
    await vi.advanceTimersByTimeAsync(MARK_DONE_UNDO_MS)
    expect(mocks.send).toHaveBeenCalledExactlyOnceWith('ws', 'g1', {
      text: markedDoneNotice('Write the release notes'),
      aboutItem: { id: 'item-1', title: 'Write the release notes' },
    })
  })

  it('Undo reopens the item and sends no notice', async () => {
    vi.useFakeTimers()
    const { actions } = setup()
    await actions.markDone(item())
    lastToast()[1].action!.onClick!()
    await vi.advanceTimersByTimeAsync(MARK_DONE_UNDO_MS * 2)
    expect(mocks.updateItem).toHaveBeenLastCalledWith('ws', 'g1', 'item-1', { done: false })
    expect(mocks.send).not.toHaveBeenCalled()
  })

  it('ticks a derived row in the goal’s checklist and Undo restores the ticks it found', async () => {
    vi.useFakeTimers()
    const { actions } = setup({ ticked: { other: true }, gaps: [{ id: 'g', title: 'Gap' }] })
    await actions.markDone(item({ id: 'gap:g', mine: false, gap: true }))
    expect(mocks.updateGoal).toHaveBeenCalledWith('ws', 'g1', { checklist: { ticked: { other: true, 'gap:g': true }, gaps: [{ id: 'g', title: 'Gap' }] } })
    lastToast()[1].action!.onClick!()
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.updateGoal).toHaveBeenLastCalledWith('ws', 'g1', { checklist: { ticked: { other: true }, gaps: [{ id: 'g', title: 'Gap' }] } })
  })

  it('offers Reopen only for an item the user ticked', () => {
    const { actions } = setup({ ticked: { 'gap:g': true } })
    expect(actions.canReopen(item({ done: true, doneBy: 'user' }))).toBe(true)
    expect(actions.canReopen(item({ done: true, doneBy: 'landed' }))).toBe(false)
    expect(actions.canReopen(item({ id: 'gap:g', mine: false, done: true }))).toBe(true)
    expect(actions.canReopen(item({ id: 'pr:shop#1', mine: false, done: true }))).toBe(false)
  })
})

describe('the checklist row menu', () => {
  const fakeActions = (): ChecklistItemActions => ({
    askStatus: vi.fn(async () => {}),
    markDone: vi.fn(async () => {}),
    reopen: vi.fn(async () => {}),
    canReopen: vi.fn(() => true),
  })
  const open = (title: string) => fireEvent.keyDown(screen.getByRole('button', { name: `Actions for ${title}` }), { key: 'Enter' })

  it('lists Ask for status, Mark as done, then Remove in the danger color', () => {
    render(<GoalChecklistRemovalControl item={item()} onRequest={vi.fn()} actions={fakeActions()} />)
    open('Write the release notes')
    const items = screen.getAllByRole('menuitem')
    expect(items.map((entry) => entry.textContent)).toEqual(['Ask for status', 'Mark as done', 'Remove'])
    expect(items[2]!.getAttribute('data-variant')).toBe('destructive')
  })

  it('asks for status from the menu', () => {
    const actions = fakeActions()
    render(<GoalChecklistRemovalControl item={item()} onRequest={vi.fn()} actions={actions} />)
    open('Write the release notes')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Ask for status' }))
    expect(actions.askStatus).toHaveBeenCalledOnce()
  })

  it('confirms Mark as done once, inline in the menu', () => {
    const actions = fakeActions()
    render(<GoalChecklistRemovalControl item={item()} onRequest={vi.fn()} actions={actions} />)
    open('Write the release notes')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Mark as done' }))
    expect(actions.markDone).not.toHaveBeenCalled()
    const confirm = screen.getByRole('menuitem', { name: /Confirm: mark as done/ })
    expect(screen.queryByRole('alertdialog')).toBeNull()
    act(() => { fireEvent.click(confirm) })
    expect(actions.markDone).toHaveBeenCalledOnce()
    // Reopened later, the menu starts unarmed again.
    open('Write the release notes')
    expect(screen.getByRole('menuitem', { name: 'Mark as done' })).toBeTruthy()
  })

  it('offers Reopen, not Ask or Mark, on a Done row the user ticked', () => {
    render(<GoalChecklistRemovalControl item={item({ done: true, doneBy: 'user' })} onRequest={vi.fn()} actions={fakeActions()} />)
    open('Write the release notes')
    expect(screen.getAllByRole('menuitem').map((entry) => entry.textContent)).toEqual(['Reopen', 'Remove'])
  })

  it('keeps Remove’s confirm dialog', () => {
    render(<GoalChecklistRemovalControl item={item()} onRequest={vi.fn()} actions={fakeActions()} />)
    open('Write the release notes')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove' }))
    expect(screen.getByRole('alertdialog', { name: 'Remove this item?' })).toBeTruthy()
  })
})
