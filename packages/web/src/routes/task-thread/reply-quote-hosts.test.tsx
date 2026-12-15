import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { goalQueryKeys } from '@/api/goals'
import { managerKeys } from '@/api/managers'
import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import { insertMarkdownQuote } from '@/components/composer/composer-text'
import { forgetWorkspaceDrafts } from '@/lib/chat-drafts'
import { isApplePlatform } from '@/lib/keybindings'
import { ManagerChatRoute, forgetChatPlaces } from '@/routes/manager/manager-chat'
import { assistantMessage, managerFixture, userMessage } from '@/routes/manager/manager-fixtures'
import { GoalPage } from '@/routes/new-view/goal/goal-page'
import { WorkspaceChat } from '@/routes/new-view/workspace-chat'
import type { ApiRun, GoalSummary, ManagerMessage, RunEvent } from '@open-mercato/cezar-api-client'

import { SETTLE_MS } from './reply-selection'
import { reduceThread } from './thread-state'
import { ThreadView } from './task-thread'

const at = '2026-10-31T09:18:00.000Z'
const workspace = managerFixture({ id: 'delivery', connectedProjectIds: ['alpha'] })
const goal: GoalSummary = {
  id: 'checkout', managerId: workspace.id, title: 'Checkout', kind: 'once', status: 'active',
  taskRefs: [], routineRefs: [], createdAt: at, updatedAt: at,
  taskCount: 0, activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0,
  effectiveMergeProposals: 'card',
}
const run: ApiRun = {
  id: 'task-run', title: 'Check the build', workflow: 'quick-task', task: '', status: 'running',
  createdAt: at, steps: [], tokensUsed: 0, archived: false,
}
const back = { to: '/ws/delivery', label: 'Delivery' }
const passage = 'The build is ready.'
const messages = [userMessage(1, 'Is it ready?'), assistantMessage(2, { text: passage })]
const events = [
  { seq: 1, ts: at, type: 'turn.started', turnId: 't' },
  { seq: 2, ts: at, type: 'item.completed', item: { kind: 'message', id: 'm', role: 'assistant', text: passage } },
] as RunEvent[]

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
const json = (body: object, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function deferMessage() {
  const normal = fetchMock.getMockImplementation()!
  let resolve!: (response: Response) => void
  const pending = new Promise<Response>((done) => { resolve = done })
  fetchMock.mockImplementation((input, init) =>
    String(input).includes('/messages') && init?.method === 'POST' ? pending : normal(input, init))
  return resolve
}

function mount(path: string, route: string, ui: ReactElement, entries: ManagerMessage[] = messages) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.health, { capabilities: { managers: true }, defaultRunner: 'claude', bootProject: 'alpha', checks: [] })
  client.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: 'alpha', name: 'Alpha' }], bootProject: 'alpha', projectsDir: '' })
  client.setQueryData(workspaceQueryKeys.runsIndex, { runs: [] })
  client.setQueryData(managerKeys.list, { managers: [workspace] })
  client.setQueryData(managerKeys.messages(workspace.id), { pages: [{ messages: entries, hasMore: false }], pageParams: [undefined] })
  client.setQueryData(goalQueryKeys.messages(workspace.id, goal.id), { messages: entries, hasMore: false })
  client.setQueryData(goalQueryKeys.detail(workspace.id, goal.id), { goal, tasks: [] })
  client.setQueryData(goalQueryKeys.list(workspace.id), { goals: [goal] })
  client.setQueryData(queryKeys.runs.drafts(run.id), { surfaces: {} })
  const page = (content: ReactElement) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path={route} element={content} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const view = render(page(ui))
  return { client, ...view, show: (content: ReactElement = ui) => view.rerender(page(content)) }
}

const classic = () => mount('/manager/delivery', '/manager/:id', <ManagerChatRoute />)
const workspacePage = (entries?: ManagerMessage[]) => mount('/ws/delivery/chat', '/ws/:workspaceId/chat', <WorkspaceChat workspace={workspace} />, entries)
const goalPage = (entries?: ManagerMessage[]) => mount('/ws/delivery/goals/checkout', '/ws/:workspaceId/goals/:goalId', <GoalPage manager={workspace} goalId={goal.id} back={back} />, entries)
const task = () => mount('/p/alpha/tasks/task-run', '/p/:projectId/tasks/:id', <ThreadView run={run} thread={reduceThread(events)} embedded />)

function select(element: Element) {
  const range = document.createRange()
  range.selectNodeContents(element)
  const selection = window.getSelection()!
  selection.removeAllRanges()
  selection.addRange(range)
}

function selectReply() {
  const paragraph = screen.getByText(passage)
  expect(paragraph.closest('[data-slot="chat-message-content"]')).toBeTruthy()
  select(paragraph)
  fireEvent.keyUp(paragraph, { key: 'Shift' })
  return paragraph
}

const textarea = () => screen.getByRole<HTMLTextAreaElement>('textbox')
const quote = () => screen.getByRole('button', { name: 'Reply with quote' })
const posted = () => fetchMock.mock.calls.filter(([url, init]) => String(url).includes('/messages') && init?.method === 'POST')

beforeEach(() => {
  Range.prototype.getBoundingClientRect = () => new DOMRect(100, 300, 180, 20)
  fetchMock.mockReset().mockImplementation(async (input, init) => {
    const path = String(input)
    if (path.includes('/messages') && init?.method === 'POST') return json({ error: 'Synthetic rejection' }, 500)
    if (path.includes('/drafts/') && init?.method === 'PUT') return json({ text: JSON.parse(String(init.body)).text, images: [] })
    if (path.includes('/drafts/') && init?.method === 'POST') return json({ id: 'attachment-id' })
    if (path.includes('/ref-status')) return json({ available: true, prs: {}, issues: {}, recheckAfterMs: null })
    return json({})
  })
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  cleanup()
  forgetChatPlaces()
  forgetWorkspaceDrafts(workspace.id)
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it.each([['Classic manager', classic], ['workspace', workspacePage], ['goal', goalPage], ['task', task]] as const)(
  'adds a Markdown quotation to the existing draft in %s chat', async (_name, open) => {
    const page = open()
    const box = textarea()
    fireEvent.change(box, { target: { value: 'Before  after' } })
    act(() => {
      box.focus()
      box.setSelectionRange(6, 6)
      box.blur()
    })
    const file = new File(['context'], 'context.txt', { type: 'text/plain' })
    fireEvent.change(page.container.querySelector('input[type="file"]')!, { target: { files: [file] } })
    await screen.findByText('context.txt')
    selectReply()
    expect(window.getSelection()?.toString()).toBe(passage)
    expect(quote()).toBeTruthy()
    fireEvent.keyDown(document, { key: 'L', ctrlKey: !isApplePlatform(), metaKey: isApplePlatform(), shiftKey: true })
    expect(box.value).toBe(`Before\n\n> ${passage}\n\n  after`)
    expect(box.selectionStart).toBe(box.value.indexOf('  after'))
    expect(document.activeElement).toBe(box)
    expect(screen.getByText('context.txt')).toBeTruthy()
    expect(posted()).toHaveLength(0)
  },
)

it('quotes a goal reply selected from the blank space after its timestamp into that goal’s composer', () => {
  goalPage()
  const box = textarea()
  fireEvent.change(box, { target: { value: 'Follow up' } })
  const paragraph = screen.getByText(passage)
  const timestamp = paragraph.closest('article')!.querySelector('time')!.firstChild!
  const range = document.createRange()
  // A native drag from after the timestamp starts at the end of its text node.
  range.setStart(timestamp, timestamp.textContent!.length)
  range.setEnd(paragraph.firstChild!, passage.length)
  window.getSelection()!.removeAllRanges()
  window.getSelection()!.addRange(range)
  fireEvent.keyUp(paragraph, { key: 'Shift' })
  fireEvent.click(quote())

  expect(box.value).toBe(`Follow up\n\n> ${passage}\n\n`)
  expect(document.activeElement).toBe(box)
  expect(box.selectionStart).toBe(box.value.length)
  expect(posted()).toHaveLength(0)
})

it('ignores a stale goal quote shortcut after the selection moves outside that chat', () => {
  goalPage()
  const other = workspacePage([assistantMessage(2, { text: 'A different workspace reply.' })])
  selectReply()
  expect(quote()).toBeTruthy()
  select(screen.getByText('A different workspace reply.'))
  fireEvent.keyDown(document, { key: 'L', ctrlKey: !isApplePlatform(), metaKey: isApplePlatform(), shiftKey: true })

  expect(screen.queryByRole('toolbar')).toBeNull()
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Write about Checkout' }).value).toBe('')
  expect(other.container.querySelector('textarea')?.value).toBe('')
})

it('keeps a touch selection available across the browser’s native-menu collapse and operates only on the originating chat', async () => {
  goalPage()
  const other = workspacePage([assistantMessage(2, { text: 'A different workspace reply.' })])
  const paragraph = screen.getByText(passage)
  const touchDown = new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' })
  fireEvent(paragraph, touchDown)
  select(paragraph)
  fireEvent(paragraph, new PointerEvent('pointercancel', { bubbles: true, pointerType: 'touch' }))
  fireEvent(document, new Event('selectionchange'))
  expect(screen.queryByRole('toolbar')).toBeNull()
  await waitFor(() => expect(quote()).toBeTruthy(), { timeout: SETTLE_MS + 500 })
  act(() => window.getSelection()!.removeAllRanges())
  fireEvent(document, new Event('selectionchange'))
  fireEvent.click(quote())
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Write about Checkout' }).value).toBe(`> ${passage}\n\n`)
  expect(other.container.querySelector('textarea')?.value).toBe('')
})

it('opens a goal draft from a waiting approval without acting on the card or losing its free reply', async () => {
  const approval: ManagerMessage = {
    kind: 'action', seq: 3, at, id: 'approval', status: 'pending',
    action: { type: 'merge-pr', number: 12, projectId: 'alpha' },
  }
  goalPage([...messages, approval])
  fireEvent.change(screen.getByRole('textbox', { name: /Answer: Propose merge/ }), { target: { value: 'Needs a rebase' } })
  selectReply()
  fireEvent.click(quote())
  const draft = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Write about Checkout' })
  expect(draft.value).toBe(`> ${passage}\n\n`)
  expect(document.activeElement).toBe(draft)
  expect(posted()).toHaveLength(0)
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: '1 question waiting' }))
  expect(textarea().value).toBe('Needs a rebase')
  expect(screen.getByRole('button', { name: 'Approve and merge' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Back to your draft' }))
  expect(textarea().value).toBe(`> ${passage}\n\n`)
  fireEvent.keyDown(textarea(), { key: 'Enter' })
  await waitFor(() => expect(posted()).toHaveLength(1))
  const [url, request] = posted()[0]!
  expect(String(url)).toContain('/goals/checkout/messages')
  expect(JSON.parse(String(request?.body))).not.toHaveProperty('askId')
})

it('quotes each line, including blank lines, and leaves the caret after the Markdown separator', () => {
  expect(insertMarkdownQuote('Before\n\nAfter', 6, 'One\r\n\r\nTwo')).toEqual({
    text: 'Before\n\n> One\n>\n> Two\n\nAfter',
    caret: 'Before\n\n> One\n>\n> Two\n\n'.length,
  })
})

it('keeps a workspace quotation through proposal mode, thread switches, and a rejected send', async () => {
  const proposal: ManagerMessage = {
    kind: 'action', seq: 3, at, id: 'proposal', status: 'pending',
    action: { type: 'goal-proposal', proposalKind: 'quick-task', sourceMessageId: 'u1', title: 'Check the build' },
  }
  const { client, show } = workspacePage([...messages, proposal])
  const draft = `Follow up\n\n> ${passage}\n\n`
  fireEvent.change(textarea(), { target: { value: 'Follow up' } })
  selectReply()
  fireEvent.click(quote())
  expect(textarea().value).toBe(draft)
  act(() => {
    client.setQueryData(managerKeys.messages(workspace.id), { pages: [{ messages, hasMore: false }], pageParams: [undefined] })
  })
  expect(textarea().value).toBe(draft)
  show(<WorkspaceChat workspace={{ ...workspace, id: 'other' }} />)
  expect(textarea().value).toBe('')
  show(<WorkspaceChat workspace={workspace} />)
  expect(textarea().value).toBe(draft)
  fireEvent.keyDown(textarea(), { key: 'Enter' })
  await waitFor(() => expect(posted()).toHaveLength(1))
  await waitFor(() => expect(textarea().value).toBe(draft))
})

it.each([['Classic manager', classic], ['workspace', workspacePage], ['goal', goalPage], ['task', task]] as const)(
  'restores a late refusal into the same %s chat alongside newer words', async (_name, open) => {
    const resolve = deferMessage()
    const page = open()
    selectReply()
    fireEvent.click(quote())
    fireEvent.keyDown(textarea(), { key: 'Enter' })
    await waitFor(() => expect(posted()).toHaveLength(1))
    page.show(<p>Another thread</p>)
    page.show()
    const box = textarea()
    fireEvent.change(box, { target: { value: 'New words in this draft.' } })
    await act(async () => resolve(json({ error: 'Synthetic rejection' }, 500)))
    expect(box.value).toBe(`> ${passage}\n\n\nNew words in this draft.`)
  },
)

it('keeps a second quote typed in task chat while the first send lands', async () => {
  const resolve = deferMessage()
  task()
  fireEvent.change(textarea(), { target: { value: 'First message' } })
  fireEvent.keyDown(textarea(), { key: 'Enter' })
  await waitFor(() => expect(posted()).toHaveLength(1))
  selectReply()
  fireEvent.click(quote())
  await act(async () => resolve(json({ ok: true, queued: false })))
  expect(textarea().value).toBe(`> ${passage}\n\n`)
})
