import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import type { ReactElement } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GoalSummary, GoalTaskEntry, ManagerMessage, QuestionItem } from '@open-mercato/cezar-api-client'

import { goalQueryKeys } from '@/api/goals'
import { managerKeys } from '@/api/managers'
import { questionKeys } from '@/api/questions'
import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import { ManagerChatRoute, forgetChatPlaces } from '@/routes/manager/manager-chat'
import { assistantMessage, managerFixture, userMessage } from '@/routes/manager/manager-fixtures'
import { GoalPage, groupTaskUpdates } from '@/routes/new-view/goal/goal-page'

import { isTaskReport, taskReportStatus, taskUpdateChips, type TaskReportMessage } from './chat-task-chips'

const at = '2026-12-04T09:00:00.000Z'
const workspace = managerFixture({ id: 'delivery', connectedProjectIds: ['alpha'] })
const goal: GoalSummary = {
  id: 'parser', managerId: workspace.id, title: 'Ship the parser', kind: 'once', status: 'active',
  taskRefs: [], routineRefs: [], createdAt: at, updatedAt: at,
  taskCount: 0, activeTaskCount: 0, waitingTaskCount: 0, routineCount: 0, memoryCount: 0,
  effectiveMergeProposals: 'card',
  checklist: { mine: [{ id: 'item-1', title: 'Lexer handles tabs', done: false, task: { projectId: 'alpha', runId: 'lexer' } }] },
}
const report = (seq: number, runId: string, state: NonNullable<Extract<ManagerMessage, { kind: 'assistant' }>['taskReport']>['state'], title: string, line: string): TaskReportMessage =>
  assistantMessage(seq, {
    turn: 'watch',
    text: `[[task:alpha/${runId}]]\n\n**${line}**\n\nThe whole final message, long enough to be a card.`,
    taskReport: { projectId: 'alpha', runId, state, title },
  }) as TaskReportMessage
const task = (runId: string, title: string, taskState: GoalTaskEntry['taskState']): GoalTaskEntry => ({
  projectId: 'alpha', runId, linkedAt: at, title, status: 'running', taskState, workflow: 'quick-task', lastActivityAt: at, createdAt: at,
})

afterEach(() => {
  cleanup()
  forgetChatPlaces()
  localStorage.clear()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('taskUpdateChips (item-f3b833)', () => {
  it('keeps one chip per task, its newest update, with the live state and the linked checklist item', () => {
    const chips = taskUpdateChips([
      report(1, 'parser', 'needs-you', 'Fix the parser', 'Waiting for you: which grammar?'),
      report(2, 'lexer', 'review', 'Fix the lexer', 'Finished, ready for review.'),
      report(3, 'parser', 'failed', 'Fix the parser', 'Failed: tests failed'),
    ], { workspaceId: 'delivery', goalId: 'parser', tasks: [task('lexer', 'Lexer: tabs', 'done')], checklist: goal.checklist })
    expect(chips).toEqual([
      { messageId: 'm2', projectId: 'alpha', runId: 'lexer', title: 'Lexer: tabs', state: 'done', status: 'Finished, ready for review.', href: '/ws/delivery/goals/parser/tasks/alpha/lexer', item: 'Lexer handles tabs' },
      { messageId: 'm3', projectId: 'alpha', runId: 'parser', title: 'Fix the parser', state: 'failed', status: 'Failed: tests failed', href: '/ws/delivery/goals/parser/tasks/alpha/parser' },
    ])
  })

  it('reads the status line out of the card, and leaves a main-chat pointer out of the chips', () => {
    expect(taskReportStatus('[[task:alpha/x]]\n\n**Failed: boom.**\n\nrest')).toBe('Failed: boom.')
    const pointer = assistantMessage(4, { turn: 'watch', text: 'x', taskReport: { projectId: 'alpha', runId: 'x', state: 'failed', goal: { id: 'parser', title: 'Ship the parser' } } })
    expect(isTaskReport(pointer)).toBe(false)
    expect(isTaskReport(report(5, 'x', 'done', 'X', 'Finished.'))).toBe(true)
  })

  it('groups only consecutive updates; an open question stays its own row', () => {
    const rows = groupTaskUpdates([report(1, 'a', 'done', 'A', 'Finished.'), report(2, 'b', 'done', 'B', 'Finished.'), userMessage(3, 'thanks'), report(4, 'c', 'needs-you', 'C', 'Waiting.')], new Set(['m4']))
    expect(rows.map((row) => 'reports' in row ? row.reports.map((message) => message.id) : row.id)).toEqual([['m1', 'm2'], 'm3', 'm4'])
  })
})

describe('goal task updates in the chats', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (input: string) => {
      const data = input.includes('/ref-status') ? { available: true, prs: {}, issues: {}, recheckAfterMs: null } : {}
      return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } })
    }))
  })

  function surface(path: string, route: string, page: ReactElement, goalMessages: ManagerMessage[], mainMessages: ManagerMessage[], tasks: GoalTaskEntry[]) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    client.setQueryData(queryKeys.health, { capabilities: { managers: true }, defaultRunner: 'claude', bootProject: 'alpha', checks: [] })
    client.setQueryData(workspaceQueryKeys.projects, { projects: [], bootProject: 'alpha', projectsDir: '' })
    client.setQueryData(workspaceQueryKeys.runsIndex, { runs: [] })
    client.setQueryData(managerKeys.list, { managers: [workspace] })
    client.setQueryData(managerKeys.messages(workspace.id), { pages: [{ messages: mainMessages, hasMore: false }], pageParams: [undefined] })
    client.setQueryData(goalQueryKeys.messages(workspace.id, goal.id), { messages: goalMessages, hasMore: false })
    client.setQueryData(goalQueryKeys.detail(workspace.id, goal.id), { goal, tasks })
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

  it('the new view’s goal chat shows each task update as a collapsible card tagged with its branch, and follows the task live (item-879fef)', async () => {
    const messages = [
      userMessage(1, 'Fix the parser and the lexer'),
      report(2, 'parser', 'review', 'Fix the parser', 'Finished, ready for review.'),
      report(3, 'lexer', 'needs-you', 'Fix the lexer', 'Waiting for you: tabs or spaces?'),
      report(4, 'docs', 'done', 'Write the docs', 'Finished.'),
    ]
    const page = <GoalPage manager={workspace} goalId={goal.id} back={{ to: '/ws/delivery', label: 'Delivery' }} />
    const lexer = { ...task('lexer', 'Fix the lexer', 'waiting_on_you'), branch: 'cez/lexer' }
    const { container, client } = surface('/ws/delivery/goals/parser', '/ws/:workspaceId/goals/:goalId', page, messages, [], [lexer])
    const cards = () => [...container.querySelectorAll<HTMLElement>('[data-slot="task-report-card"]')]
    await waitFor(() => expect(cards()).toHaveLength(3))
    expect(cards().map((card) => card.getAttribute('data-task-state'))).toEqual(['waiting_on_you', 'waiting_on_you', 'done'])
    // Collapsed until asked: the report text shows only once a card opens.
    expect(container.textContent).not.toContain('The whole final message')
    const branch = cards()[1]!.querySelector('[data-slot="task-report-branch"]')!
    // The branch is named once, by its task's title, and that name is the link (item-879fef).
    expect(branch.textContent).toBe('Fix the lexer')
    expect(cards()[1]!.textContent).not.toContain('cez/lexer')
    expect(branch.getAttribute('href')).toBe('/ws/delivery/goals/parser/tasks/alpha/lexer')
    expect(cards()[0]!.querySelector('[data-slot="task-report-branch"]')).toBeNull()
    const toggle = cards()[1]!.querySelector<HTMLElement>('[data-slot="task-report-toggle"]')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(cards()[1]!.textContent).toContain('The whole final message')

    act(() => client.setQueryData(goalQueryKeys.detail(workspace.id, goal.id), { goal, tasks: [{ ...lexer, taskState: 'in_progress' }] }))
    await waitFor(() => expect(cards()[1]!.getAttribute('data-task-state')).toBe('in_progress'))
  }, 15_000)

  it('a task’s own question opens its card and is answered in place, through the Questions inbox (item-879fef)', async () => {
    const question: QuestionItem = {
      key: 'r:alpha:lexer:req-1',
      source: { kind: 'task', projectId: 'alpha', runId: 'lexer', title: 'Fix the lexer', status: 'waiting' },
      askedAt: at,
      questions: [{ header: 'Indent', question: 'Tabs or spaces?', options: [{ label: 'Tabs' }, { label: 'Spaces' }] }],
      older: false,
    }
    const fetchMock = vi.fn(async (input: string) => {
      const data = input.includes('/answer') ? { item: { ...question, closed: true } }
        : input.includes('/ref-status') ? { available: true, prs: {}, issues: {}, recheckAfterMs: null } : {}
      return new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const page = <GoalPage manager={workspace} goalId={goal.id} back={{ to: '/ws/delivery', label: 'Delivery' }} />
    const { container, client } = surface('/ws/delivery/goals/parser', '/ws/:workspaceId/goals/:goalId', page, [report(1, 'lexer', 'needs-you', 'Fix the lexer', 'Tabs or spaces?')], [], [task('lexer', 'Fix the lexer', 'waiting_on_you')])
    act(() => client.setQueryData(questionKeys.all, { open: [question], closed: [], counts: { live: 1, older: 0 } }))
    const card = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-slot="task-report-card"][data-asking]')
      expect(found).toBeTruthy()
      return found!
    })
    expect(card.querySelector('[data-slot="task-report-toggle"]')!.getAttribute('aria-expanded')).toBe('true')
    expect(card.textContent).toContain('Asks you')
    fireEvent.click(within(card).getByRole('button', { name: /^Spaces/ }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/answer'))).toBe(true))
  }, 15_000)

  it('the main chat shows only a pointer to the goal chat for a goal task', async () => {
    const pointer = assistantMessage(2, {
      turn: 'watch', important: true, headline: 'Fix the parser: failed',
      text: '[[task:alpha/parser]] failed: the update is in the goal chat "Ship the parser".',
      taskReport: { projectId: 'alpha', runId: 'parser', state: 'failed', goal: { id: 'parser', title: 'Ship the parser' } },
    })
    const { container } = surface('/manager/delivery', '/manager/:id', <ManagerChatRoute />, [], [pointer], [])
    await waitFor(() => expect(container.querySelector('[data-slot="manager-task-report-goal"]')).not.toBeNull())
    const link = container.querySelector('[data-slot="manager-task-report-goal"]')!
    expect(link.getAttribute('href')).toBe('/ws/delivery/goals/parser#message-m2')
    expect(link.textContent).toBe('→ Goal:Ship the parser')
  }, 15_000)
})
