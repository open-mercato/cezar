import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, waitFor } from '@testing-library/react'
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
import { ThreadView } from '@/routes/task-thread/task-thread'
import { messageWithReview } from '@/routes/task-thread/diff-comments'
import { reduceThread } from '@/routes/task-thread/thread-state'
import type { ApiRun, GoalSummary, ManagerMessage, RunEvent } from '@open-mercato/cezar-api-client'

const at = '2026-10-31T09:18:00.000Z'
const workspace = managerFixture({ id: 'delivery', connectedProjectIds: ['alpha'] })
const alpha = { id: 'alpha', name: 'Alpha', repoUrl: 'https://github.com/acme/alpha' }
const beta = { id: 'beta', name: 'Beta', repoUrl: 'https://github.com/acme/beta' }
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

const text = [
  '## Build report',
  '',
  '- **Passed**',
  '- See [[pr:alpha/12]] and [[issue:alpha/42]].',
  '',
  '| Check | State |',
  '| --- | --- |',
  '| Lint | Ready |',
  '',
  '> Reproduce with the [guide](https://example.com/guide).',
  '',
  '```ts',
  'const name = "[[task:alpha/example]]";',
  '```',
  '',
  'Run [[task:alpha/compile]] and file #43.',
  '',
  '[[task:alpha/compile]]',
].join('\n')

const content = '[data-slot="chat-message-content"]'
const managerReply = `[data-slot="manager-assistant"] ${content}`
const managerUser = `[data-slot="manager-user-bubble"] ${content}`
const taskReply = `[data-slot="assistant-message"] ${content}`
const taskUser = `[data-slot="user-bubble"] ${content}`
const event = (seq: number, type: string, fields: object = {}) => ({ seq, ts: at, type, ...fields }) as RunEvent

function renderSurface(path: string, route: string, ui: ReactElement, messages: ManagerMessage[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  client.setQueryData(queryKeys.health, { capabilities: { managers: true }, defaultRunner: 'claude', bootProject: alpha.id, checks: [] })
  client.setQueryData(workspaceQueryKeys.projects, { projects: [alpha, beta], bootProject: alpha.id, projectsDir: '' })
  client.setQueryData(workspaceQueryKeys.runsIndex, { runs: [] })
  client.setQueryData(managerKeys.list, { managers: [workspace] })
  client.setQueryData(managerKeys.messages(workspace.id), { pages: [{ messages, hasMore: false }], pageParams: [undefined] })
  client.setQueryData(goalQueryKeys.messages(workspace.id, goal.id), { messages, hasMore: false })
  client.setQueryData(goalQueryKeys.detail(workspace.id, goal.id), { goal, tasks: [] })
  client.setQueryData(goalQueryKeys.list(workspace.id), { goals: [goal] })
  const tree = (page: ReactElement) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <Routes><Route path={route} element={page} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const view = render(tree(ui))
  return { ...view, client, update: (page: ReactElement) => view.rerender(tree(page)) }
}

function mountSurfaces(messages: ManagerMessage[], events: RunEvent[]) {
  const thread = (frames: RunEvent[]) => <ThreadView run={run} thread={reduceThread(frames)} embedded />
  const manager = renderSurface('/manager/delivery', '/manager/:id', <ManagerChatRoute />, messages)
  const workspaceChat = renderSurface('/ws/delivery/chat', '/ws/:workspaceId/chat', <WorkspaceChat workspace={workspace} />, messages)
  const goalChat = renderSurface('/ws/delivery/goals/checkout', '/ws/:workspaceId/goals/:goalId', <GoalPage manager={workspace} goalId={goal.id} back={{ to: '/ws/delivery', label: 'Delivery' }} />, messages)
  const task = renderSurface('/p/alpha/tasks/task-run', '/p/:projectId/tasks/:id', thread(events), [])
  return {
    pages: [manager, workspaceChat, goalChat, task],
    goalChat,
    task,
    update(next: ManagerMessage[], frames: RunEvent[]) {
      act(() => {
        for (const { client } of [manager, workspaceChat]) {
          client.setQueryData(managerKeys.messages(workspace.id), { pages: [{ messages: next, hasMore: false }], pageParams: [undefined] })
        }
        goalChat.client.setQueryData(goalQueryKeys.messages(workspace.id, goal.id), { messages: next, hasMore: false })
        task.update(thread(frames))
      })
    },
  }
}

function inspect(body: Element) {
  const strings = (selector: string) => [...body.querySelectorAll(selector)].map((node) => node.textContent?.trim())
  const links = (selector: string) => [...body.querySelectorAll(selector)].map((node) => node.getAttribute('href'))
  return {
    titles: strings('h2'),
    bold: strings('[data-streamdown="strong"]'),
    listSize: strings('li').length,
    table: strings('th, td'),
    quotes: strings('blockquote'),
    code: strings('[data-streamdown="code-block-body"] code'),
    links: links('[data-streamdown="link"]'),
    prs: links('[data-slot="pr-chip"]'),
    issues: links('[data-slot="issue-chip"]'),
    taskLinks: links('[data-slot="task-marker-link"]'),
    sessionCards: links('[data-slot="session-card"]'),
  }
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const data = input.includes('/ref-status') ? { available: true, prs: {}, issues: {}, recheckAfterMs: null } : {}
    return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } })
  }))
})
afterEach(() => {
  cleanup()
  forgetChatPlaces()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('shared chat message body on the four surfaces', () => {
  it('renders the same markdown and scoped rich references for both roles, with one session card per task', async () => {
    const messages = [userMessage(1, text), assistantMessage(2, { text })]
    const { pages } = mountSurfaces(messages, [
      event(1, 'user-message', { text }),
      event(2, 'turn.started', { turnId: 't' }),
      event(3, 'item.completed', { item: { kind: 'message', id: 'm', role: 'assistant', text } }),
    ])
    const bodies = pages.flatMap(({ container }, index) => {
      const rowSlots = index === 3 ? ['assistant-message', 'user-bubble'] : ['manager-assistant', 'manager-user-bubble']
      return rowSlots.map((slot) => {
        const row = container.querySelector(`[data-slot="${slot}"]`)!
        return row.querySelector(content) ?? row
      })
    })
    for (const body of bodies) {
      expect(body.className).toContain('min-w-0')
      expect(body.className).toContain('wrap-anywhere')
      expect(inspect(body).sessionCards).toEqual(['/p/alpha/tasks/compile'])
      expect(inspect(body).titles).toEqual(['Build report'])
    }
    await waitFor(() => {
      for (const body of bodies) {
        expect(body.querySelector('[data-streamdown="code-block"]')?.getAttribute('data-language')).toBe('ts')
        const tokens = [...body.querySelectorAll<HTMLElement>('[data-streamdown="code-block-body"] span')]
        expect(tokens.map((token) => token.style.getPropertyValue('--sdm-c'))).toContain('var(--syn-key)')
      }
    }, { timeout: 10_000 })
    const prose = inspect(bodies[0]!)
    expect(prose).toEqual({
      titles: ['Build report'], bold: ['Passed'], listSize: 2, table: ['Check', 'State', 'Lint', 'Ready'],
      quotes: ['Reproduce with the guide.'], code: ['const name = "[[task:alpha/example]]";'],
      links: ['https://example.com/guide'], prs: ['https://github.com/acme/alpha/pull/12'],
      issues: ['https://github.com/acme/alpha/issues/42', 'https://github.com/acme/alpha/issues/43'],
      taskLinks: ['/p/alpha/tasks/compile'], sessionCards: ['/p/alpha/tasks/compile'],
    })
    for (const body of bodies.slice(1)) expect(inspect(body!)).toEqual(prose)
  }, 15_000)

  it('renders an active publish question once at its host location and leaves its prose in the stream', () => {
    const questions = [{ id: 'q1', header: 'Publish', question: 'Send the review for [[pr:alpha/12]]?', options: [{ label: 'Comment' }, { label: 'Keep draft' }] }]
    const preview = { kind: 'review' as const, items: [{ file: 'build.ts', line: 12, body: 'Keep the fallback.' }] }
    const message = assistantMessage(2, { text: 'Review **ready**.', ask: { questions, preview } })
    const { pages, goalChat } = mountSurfaces([message], [
      event(1, 'turn.started', { turnId: 't' }),
      event(2, 'item.completed', { item: { kind: 'message', id: 'm', role: 'assistant', text: 'Review **ready**.' } }),
      event(3, 'ask.requested', { requestId: 'ask-review', questions, preview }),
    ])
    for (const { container } of pages) {
      expect(container.querySelector(`${content} [data-streamdown="strong"]`)?.textContent).toBe('ready')
      expect(container.querySelectorAll('[data-slot="ask-preview-item"]')).toHaveLength(1)
      expect(container.querySelector('[data-slot="ask-preview-item"]')?.textContent).toContain('Keep the fallback.')
      expect(container.querySelector('[data-slot="pr-chip"]')?.getAttribute('href')).toBe('https://github.com/acme/alpha/pull/12')
    }
    const goalPage = goalChat.container
    expect(goalPage.querySelector('[data-slot="goal-reply"] [data-slot="ask-preview"]')).not.toBeNull()
    expect(goalPage.querySelector('[data-slot="goal-transcript"] [data-slot="ask-preview"]')).toBeNull()
  })

  it('closes a goal’s blind publish card in the transcript when its drafts replace it', () => {
    const about = [{ task: 'alpha/compile' }, { pr: 12 }]
    const questions = [{ header: 'Publish', question: 'Post the review drafts?', options: [{ label: 'Post' }, { label: 'Keep draft' }] }]
    const original = assistantMessage(2, { text: 'I drafted the review.', ask: { about, questions } })
    const replacement = assistantMessage(3, {
      at: '2026-10-31T09:19:00.000Z',
      text: 'I found the exact drafts.',
      ask: {
        about,
        questions: [{ ...questions[0]!, header: 'Re-review' }],
        preview: { kind: 'review', items: [{ body: 'Keep the fallback.' }] },
      },
    })
    const { goalChat } = mountSurfaces([original, replacement], [])
    const stream = goalChat.container.querySelector('[data-slot="goal-transcript"]')!
    expect(stream.textContent).toContain('I drafted the review.')
    expect(stream.querySelectorAll('[data-resolved="false"]')).toHaveLength(0)
    expect(stream.querySelectorAll('[data-slot="ask-closed"]')).toHaveLength(1)
    expect(goalChat.container.querySelectorAll('[data-slot="ask-preview-item"]')).toHaveLength(1)
  })

  it('updates a streamed reference in the same row on every surface', async () => {
    const partial = 'Working on **checkout** and [[task:alpha/comp'
    const finished = 'Working on **checkout** and [[task:alpha/compile]].'
    const frames = (text: string, type: 'item.updated' | 'item.completed') => [
      event(1, 'turn.started', { turnId: 't' }),
      event(2, type, { item: { kind: 'message', id: 'm', role: 'assistant', text } }),
    ]
    const { pages, update } = mountSurfaces([assistantMessage(2, { text: partial, streaming: true })], frames(partial, 'item.updated'))
    const bodies = pages.map(({ container }, index) => container.querySelector(index === 3 ? taskReply : managerReply)!)
    for (const body of bodies) {
      expect(body.textContent).toContain('checkout')
      expect(body.textContent).not.toContain('[[task:')
      expect(body.querySelector('[data-slot="session-card"]')).toBeNull()
    }
    update([assistantMessage(2, { text: finished })], frames(finished, 'item.completed'))
    await waitFor(() => {
      for (const body of bodies) {
        expect(inspect(body).sessionCards).toEqual(['/p/alpha/tasks/compile'])
        expect(inspect(body).taskLinks).toEqual(['/p/alpha/tasks/compile'])
      }
    })
  })

  it('keeps sent quote cards and renders each transport’s image and file once', () => {
    const quoted = messageWithReview('Keep **this**.', [{ kind: 'quote', id: 'q', excerpt: 'A prior reply.', body: 'We agreed.' }])
    const user = { ...userMessage(1, quoted), attachments: [
      { file: 'shot.png', name: 'Screenshot', mediaType: 'image/png' },
      { file: 'output.txt', name: 'Output', mediaType: 'text/plain' },
    ] } as ManagerMessage
    const { pages, task } = mountSurfaces([user], [
      event(1, 'user-message', { text: quoted, imageCount: 2, images: ['/run-assets/shot.png', '/run-assets/output.txt'] }),
      event(2, 'image', { url: '/run-assets/agent.png', name: 'Agent image' }),
    ])
    for (const { container } of pages) {
      expect(container.querySelector(`${content} [data-streamdown="strong"]`)?.textContent).toBe('this')
      expect(container.querySelectorAll('[data-slot="review-comment-quote"]')).toHaveLength(1)
      expect(container.querySelector('[data-slot="review-comment-quote"]')?.textContent).toBe('A prior reply.')
    }
    for (const { container } of pages.slice(0, 3)) {
      expect(container.querySelectorAll('[data-slot="manager-attachments"] img')).toHaveLength(1)
      expect(container.querySelector('[data-slot="manager-attachments"] img')?.getAttribute('src')).toContain('/managers/delivery/attachments/shot.png')
      expect(container.querySelector('[data-slot="manager-file"]')?.getAttribute('download')).toBe('Output')
    }
    expect(task.container.querySelector('[data-slot="user-images"] img')?.getAttribute('src')).toBe('/run-assets/shot.png')
    expect(task.container.querySelector('[data-slot="user-file"]')?.getAttribute('href')).toBe('/run-assets/output.txt')
    expect(task.container.querySelector('img[data-slot="thread-image"]')?.getAttribute('src')).toBe('/run-assets/agent.png')
  })

})
