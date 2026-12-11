import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { goalQueryKeys } from '@/api/goals'
import { managerKeys } from '@/api/managers'
import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import { ManagerChatRoute, forgetChatPlaces } from '@/routes/manager/manager-chat'
import { assistantMessage, managerFixture, userMessage } from '@/routes/manager/manager-fixtures'
import { GoalPage } from '@/routes/new-view/goal/goal-page'
import { WorkspaceChat } from '@/routes/new-view/workspace-chat'
import type { GoalSummary } from '@open-mercato/cezar-api-client'

import { ChatMessageBody } from './chat-message-body'
import { ChatOriginContext } from './chat-reference-scope'
import { TodoBacklinksContext, todoBacklinkHref, todoBacklinkIndex } from './chat-todo-backlinks'

const at = '2026-10-31T09:18:00.000Z'
const workspace = managerFixture({ id: 'delivery', connectedProjectIds: ['alpha'] })
type Mine = NonNullable<NonNullable<GoalSummary['checklist']>['mine']>[number]
const item = (id: string, title: string, over: Partial<Mine> = {}): Mine => ({ id, title, done: false, ...over })
const goalWith = (id: string, mine: Mine[]): GoalSummary => ({
  id, managerId: workspace.id, title: `Goal ${id}`, kind: 'once', status: 'active',
  taskRefs: [], routineRefs: [], createdAt: at, updatedAt: at,
  taskCount: 0, activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0,
  effectiveMergeProposals: 'card', checklist: { mine },
})

afterEach(() => {
  cleanup()
  forgetChatPlaces()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('todoBacklinkIndex', () => {
  it('links a message sent from an item’s menu to that item, with its live status', () => {
    const goal = { ...goalWith('checkout', [item('a', 'Titles overlap', { done: true, doneBy: 'user' })]) }
    goal.checklist = { ...goal.checklist, ticked: { 'gap:g1': true } }
    const index = todoBacklinkIndex('delivery', [goal], { goalId: 'checkout', messages: [
      { id: 'm1', kind: 'user', aboutItem: { id: 'a', title: 'Old title' } },
      { id: 'm2', kind: 'user', aboutItem: { id: 'gap:g1', title: 'Write the doc' } },
      { id: 'm3', kind: 'user', aboutItem: { id: 'gap:g2', title: 'Still open' } },
      { id: 'm4', kind: 'assistant', aboutItem: { id: 'a', title: 'Titles overlap' } },
      { id: 'm5', kind: 'user' },
    ] })
    expect([...index.keys()]).toEqual(['m1', 'm2', 'm3'])
    expect(index.get('m1')).toEqual([{ workspaceId: 'delivery', goalId: 'checkout', itemId: 'a', title: 'Titles overlap', status: 'done', about: true }])
    expect(index.get('m2')![0]).toMatchObject({ itemId: 'gap:g1', title: 'Write the doc', status: 'done' })
    expect(index.get('m3')![0]).toMatchObject({ itemId: 'gap:g2', status: 'open' })
  })

  it('maps each raising message to its items with their live status, across goals', () => {
    const index = todoBacklinkIndex('delivery', [
      goalWith('checkout', [
        item('a', 'Titles overlap', { fromMessageId: 'm1' }),
        item('b', 'Toast hides the button', { fromMessageId: 'm1', done: true, doneBy: 'user' }),
        item('c', 'No source', {}),
      ]),
      goalWith('billing', [item('d', 'Invoice rounding', { fromMessageId: 'm2', done: true, doneBy: 'landed' })]),
    ])
    expect([...index.keys()]).toEqual(['m1', 'm2'])
    expect(index.get('m1')!.map(({ itemId, status }) => [itemId, status])).toEqual([['a', 'open'], ['b', 'done']])
    expect(index.get('m2')).toEqual([{ workspaceId: 'delivery', goalId: 'billing', itemId: 'd', title: 'Invoice rounding', status: 'landed' }])
  })

  it('links open items to the checklist and finished ones to the Done list', () => {
    const link = { workspaceId: 'delivery', goalId: 'checkout', itemId: 'item 1', title: 'x' }
    expect(todoBacklinkHref({ ...link, status: 'open' })).toBe('/ws/delivery/goals/checkout?item=item%201')
    expect(todoBacklinkHref({ ...link, status: 'landed' })).toBe('/ws/delivery/goals/checkout?checklist=done&item=item%201')
  })
})

describe('ChatMessageBody checklist chips', () => {
  const body = (goals: GoalSummary[], messageId = 'm1') => (
    <MemoryRouter>
      <TodoBacklinksContext.Provider value={todoBacklinkIndex('delivery', goals)}>
        <ChatMessageBody text="The titles overlap and the toast hides it" user messageId={messageId} />
      </TodoBacklinksContext.Provider>
    </MemoryRouter>
  )
  const chips = () => [...document.querySelectorAll('[data-slot="chat-todo-backlink"]')].map((chip) => ({
    text: chip.textContent, status: chip.getAttribute('data-status'), href: chip.getAttribute('href'),
  }))

  it('shows one chip per raised item and follows add, rename, tick and remove', () => {
    const view = render(body([goalWith('checkout', [item('a', 'Titles overlap', { fromMessageId: 'm1' })])]))
    expect(chips()).toEqual([{ text: '→ Checklist:Titles overlap', status: 'open', href: '/ws/delivery/goals/checkout?item=a' }])

    view.rerender(body([goalWith('checkout', [
      item('a', 'Checklist row titles overlap', { fromMessageId: 'm1', done: true, doneBy: 'landed' }),
      item('b', 'Toast hides the button', { fromMessageId: 'm1' }),
    ])]))
    expect(chips()).toEqual([
      { text: '→ Checklist:Checklist row titles overlap', status: 'landed', href: '/ws/delivery/goals/checkout?checklist=done&item=a' },
      { text: '→ Checklist:Toast hides the button', status: 'open', href: '/ws/delivery/goals/checkout?item=b' },
    ])
    expect(document.querySelector('[data-slot="chat-todo-backlink"]')!.getAttribute('aria-label')).toBe('Checklist: Checklist row titles overlap (Done, work landed)')

    view.rerender(body([goalWith('checkout', [item('b', 'Toast hides the button', { fromMessageId: 'm1' })])]))
    expect(chips().map((chip) => chip.text)).toEqual(['→ Checklist:Toast hides the button'])
    view.rerender(body([goalWith('checkout', [])]))
    expect(document.querySelector('[data-slot="chat-todo-backlinks"]')).toBeNull()
  })

  it('collapses three or more items behind +N, which expands them', () => {
    render(body([goalWith('checkout', ['a', 'b', 'c'].map((id) => item(id, `Item ${id}`, { fromMessageId: 'm1' })))]))
    expect(chips().map((chip) => chip.text)).toEqual(['→ Checklist:Item a'])
    const more = document.querySelector('[data-slot="chat-todo-backlinks-more"]')!
    expect(more.textContent).toBe('+2')
    fireEvent.click(more)
    expect(chips().map((chip) => chip.text)).toEqual(['→ Checklist:Item a', '→ Checklist:Item b', '→ Checklist:Item c'])
    expect(document.querySelector('[data-slot="chat-todo-backlinks-more"]')).toBeNull()
  })

  it('draws nothing for another message, an assistant reply or a message without an id', () => {
    const goals = [goalWith('checkout', [item('a', 'Titles overlap', { fromMessageId: 'm1' })])]
    render(body(goals, 'm9'))
    render(
      <MemoryRouter>
        <ChatOriginContext.Provider value={{ id: 'delivery', name: 'Delivery' }}>
          <TodoBacklinksContext.Provider value={todoBacklinkIndex('delivery', goals)}>
            <ChatMessageBody text="Reply" messageId="m1" />
            <ChatMessageBody text="No id" user />
          </TodoBacklinksContext.Provider>
        </ChatOriginContext.Provider>
      </MemoryRouter>,
    )
    expect(document.querySelector('[data-slot="chat-todo-backlink"]')).toBeNull()
  })
})

describe('Checklist chips on the goal, workspace and manager chats', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const data = input.includes('/ref-status') ? { available: true, prs: {}, issues: {}, recheckAfterMs: null } : {}
      return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } })
    }))
  })

  function surface(path: string, route: string, page: ReactElement, goal: GoalSummary) {
    const messages = [userMessage(1, 'The checklist titles overlap'), assistantMessage(2, { text: 'Added it.' })]
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    client.setQueryData(queryKeys.health, { capabilities: { managers: true }, defaultRunner: 'claude', bootProject: 'alpha', checks: [] })
    client.setQueryData(workspaceQueryKeys.projects, { projects: [], bootProject: 'alpha', projectsDir: '' })
    client.setQueryData(workspaceQueryKeys.runsIndex, { runs: [] })
    client.setQueryData(managerKeys.list, { managers: [workspace] })
    client.setQueryData(managerKeys.messages(workspace.id), { pages: [{ messages, hasMore: false }], pageParams: [undefined] })
    client.setQueryData(goalQueryKeys.messages(workspace.id, goal.id), { messages, hasMore: false })
    client.setQueryData(goalQueryKeys.detail(workspace.id, goal.id), { goal, tasks: [] })
    client.setQueryData(goalQueryKeys.list(workspace.id), { goals: [goal] })
    const view = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <Routes><Route path={route} element={page} /></Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    return { ...view, client }
  }

  it('shows the chip under the raising user message on every chat, and follows the goal live', async () => {
    const goal = goalWith('checkout', [item('a', 'Checklist row titles overlap', { fromMessageId: 'm1' })])
    const pages = [
      surface('/ws/delivery/goals/checkout', '/ws/:workspaceId/goals/:goalId', <GoalPage manager={workspace} goalId={goal.id} back={{ to: '/ws/delivery', label: 'Delivery' }} />, goal),
      surface('/ws/delivery/chat', '/ws/:workspaceId/chat', <WorkspaceChat workspace={workspace} />, goal),
      surface('/manager/delivery', '/manager/:id', <ManagerChatRoute />, goal),
    ]
    for (const { container } of pages) {
      await waitFor(() => expect(container.querySelector('[data-message-id="m1"] [data-slot="chat-todo-backlink"]')?.textContent).toBe('→ Checklist:Checklist row titles overlap'))
      expect(container.querySelector('[data-message-id="m2"] [data-slot="chat-todo-backlink"]')).toBeNull()
    }
    const ticked = goalWith('checkout', [item('a', 'Checklist row titles overlap', { fromMessageId: 'm1', done: true, doneBy: 'user' })])
    act(() => {
      pages[0]!.client.setQueryData(goalQueryKeys.detail(workspace.id, goal.id), { goal: ticked, tasks: [] })
      pages[1]!.client.setQueryData(goalQueryKeys.list(workspace.id), { goals: [ticked] })
    })
    for (const { container } of pages.slice(0, 2)) {
      await waitFor(() => expect(container.querySelector('[data-slot="chat-todo-backlink"]')?.getAttribute('data-status')).toBe('done'))
    }
  }, 15_000)
})
