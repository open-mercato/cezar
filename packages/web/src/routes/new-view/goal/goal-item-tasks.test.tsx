import { cleanup, render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ApiError } from '@/api/client'

import type { GoalTask } from './goal-data'
import { ItemRaisedInChat, itemTasks } from './goal-item-tasks'
import type { WhatsLeftItem } from './goal-whats-left'

const located = vi.hoisted(() => ({
  current: { isPending: false, isError: false, isSuccess: false, data: undefined as undefined | { thread: { kind: 'goal'; goalId: string } | { kind: 'workspace' }; message: { id: string } }, error: null as Error | null },
}))

vi.mock('@/api/goals', () => ({
  useChatMessageLocation: () => located.current,
}))

afterEach(() => {
  located.current = { isPending: false, isError: false, isSuccess: false, data: undefined, error: null }
  cleanup()
})

const task = (runId: string, over: Partial<GoalTask> = {}): GoalTask => ({
  projectId: 'acme',
  runId,
  linkedAt: '2026-11-01T00:00:00.000Z',
  title: `Task ${runId}`,
  status: 'running',
  taskState: 'in_progress',
  workflow: 'quick-task',
  lastActivityAt: '2026-11-10T10:00:00.000Z',
  createdAt: '2026-11-01T10:00:00.000Z',
  ...over,
})

const child = (runId: string, over: Partial<GoalTask> = {}) => {
  const { linkedAt: _linkedAt, ...rest } = task(runId, { title: `Child ${runId}`, ...over })
  return rest
}

const item = (over: Partial<WhatsLeftItem> = {}): WhatsLeftItem => ({ id: 'i1', title: 'Fix the widget', done: false, mine: true, ...over })
const scope = { workspaceId: 'ws', goalId: 'g1' }

describe('itemTasks', () => {
  it('lists the linked task first, then the tasks it dispatched, once each', () => {
    const lead = task('lead')
    const known = task('k1', { title: 'Known child', viaItem: true })
    const linked = item({
      task: { projectId: 'acme', runId: 'lead' },
      work: { state: 'working', children: [child('k1'), child('k2', { taskState: 'queued', status: 'queued' })] },
    })
    const out = itemTasks(linked, [known, task('other'), lead])
    expect(out.map((t) => t.runId)).toEqual(['lead', 'k1', 'k2'])
    // A child the goal already lists is that entry; one it does not is built from the item's work.
    expect(out[1]).toBe(known)
    expect(out[2]).toMatchObject({ title: 'Child k2', taskState: 'queued', linkedAt: '2026-11-01T10:00:00.000Z' })
  })

  it('finds a PR row, a task row and a worker the list does not carry yet', () => {
    const tasks = [task('a', { prNumber: 7 }), task('b', { prNumber: 7 }), task('c', { prNumber: 8 })]
    expect(itemTasks(item({ id: 'pr:acme#7', mine: false }), tasks).map((t) => t.runId)).toEqual(['a', 'b'])
    expect(itemTasks(item({ id: 'task:acme/c', mine: false }), tasks).map((t) => t.runId)).toEqual(['c'])
    const worker = { projectId: 'acme', runId: 'new', title: 'Brand new', taskState: 'queued' as const }
    expect(itemTasks(item({ task: { projectId: 'acme', runId: 'new' }, work: { state: 'queued', worker } }), [])).toMatchObject([{ runId: 'new', title: 'Brand new' }])
    expect(itemTasks(item(), tasks)).toEqual([])
  })
})

describe('ItemRaisedInChat', () => {
  const renderLink = (props: Parameters<typeof ItemRaisedInChat>[0]) => {
    render(<MemoryRouter><ItemRaisedInChat {...props} /></MemoryRouter>)
    return document.querySelector('[data-slot="whats-left-item-message"]')
  }

  it('links the chat message that raised the item, and nothing else', () => {
    const raised = renderLink({ item: item({ fromMessageId: 'msg 1' }), scope })!
    expect(raised.textContent).toBe('Raised in the chat')
    expect(raised.getAttribute('href')).toMatch(/\/goals\/g1#message-msg%201$/)
  })

  it('renders nothing without a message or a goal scope', () => {
    expect(renderLink({ item: item(), scope })).toBeNull()
    expect(renderLink({ item: item({ fromMessageId: 'm' }), scope: null })).toBeNull()
  })

  it('says when the message is gone, instead of linking nowhere', () => {
    located.current = { isPending: false, isError: true, isSuccess: false, data: undefined, error: new ApiError(404, 'message not found') }
    render(<MemoryRouter><ItemRaisedInChat item={item({ fromMessageId: 'gone' })} scope={scope} /></MemoryRouter>)
    expect(document.querySelector('[data-slot="whats-left-item-message"]')).toBeNull()
    expect(document.querySelector('[data-slot="whats-left-item-message-missing"]')!.textContent).toBe('That message is no longer in the chat.')
  })

  it('opens the workspace chat or another goal when the message lives there', async () => {
    located.current = { isPending: false, isError: false, isSuccess: true, data: { thread: { kind: 'workspace' }, message: { id: 'm1' } }, error: null }
    const view = render(<MemoryRouter><ItemRaisedInChat item={item({ fromMessageId: 'm1' })} scope={scope} /></MemoryRouter>)
    await waitFor(() => expect(document.querySelector('[data-slot="whats-left-item-message"]')!.getAttribute('href')).toBe('/ws/ws/chat#message-m1'))
    located.current = { isPending: false, isError: false, isSuccess: true, data: { thread: { kind: 'goal', goalId: 'other' }, message: { id: 'm1' } }, error: null }
    view.rerender(<MemoryRouter><ItemRaisedInChat item={item({ fromMessageId: 'm1' })} scope={scope} /></MemoryRouter>)
    await waitFor(() => expect(document.querySelector('[data-slot="whats-left-item-message"]')!.getAttribute('href')).toBe('/ws/ws/goals/other#message-m1'))
  })
})
