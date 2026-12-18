import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GoalTask } from './goal-data'
import { foldActivity, GoalWorkingLine, QUIET_AFTER_MS, useTasksActivityStore } from './goal-working-line'

const T0 = Date.parse('2026-12-14T10:00:00.000Z')
const iso = (ms: number) => new Date(ms).toISOString()
const tool = (title: string, at: number, type = 'item.started') => ({ type, ts: iso(at), item: { kind: 'tool', id: title, name: 'Bash', toolKind: 'execute', title } })
const task = (runId: string, title: string, extra: Partial<GoalTask> = {}): GoalTask => ({
  projectId: 'alpha', runId, linkedAt: iso(T0), title, status: 'running', taskState: 'in_progress', workflow: 'quick-task', lastActivityAt: iso(T0), createdAt: iso(T0), ...extra,
}) as GoalTask

class FakeSource {
  static all: FakeSource[] = []
  listeners: Record<string, ((message: { data: string }) => void)[]> = {}
  closed = false
  constructor(readonly url: string) { FakeSource.all.push(this) }
  addEventListener(name: string, listener: (message: { data: string }) => void) { (this.listeners[name] ??= []).push(listener) }
  close() { this.closed = true }
  emit(name: string, payload: unknown) { for (const listener of this.listeners[name] ?? []) listener({ data: JSON.stringify(payload) }) }
}

let history: Record<string, unknown[]>

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
  vi.setSystemTime(T0)
  FakeSource.all = []
  history = {}
  vi.stubGlobal('EventSource', FakeSource)
})

/** The server's opening frame per run, from `history`. */
const seed = () => act(() => {
  for (const [runId, events] of Object.entries(history)) FakeSource.all[0]!.emit('activity', { projectId: 'alpha', runId, seed: true, events })
})
const live = (runId: string, event: unknown) => act(() => FakeSource.all[0]!.emit('activity', { projectId: 'alpha', runId, events: [event] }))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function renderLine(active: GoalTask[], queued: GoalTask[] = []) {
  return render(
    <MemoryRouter>
      <GoalWorkingLine managerWorking={false} hasAssistantReply activeTasks={active} queuedTasks={queued} workspaceId="ws" goalId="g1" />
    </MemoryRouter>,
  )
}

describe('foldActivity (item-879fef)', () => {
  it('keeps the newest few steps, counts a start and its end once, and hears every frame', () => {
    const feed = foldActivity({ recent: [] }, [
      tool('Read a.ts', T0), tool('Read a.ts', T0 + 1, 'item.completed'), { type: 'item.delta', ts: iso(T0 + 5) },
      tool('Ran npm test', T0 + 2), tool('Edited b.ts', T0 + 3), tool('Read c.ts', T0 + 4), tool('Ran tsc', T0 + 4),
      { type: 'item.started', ts: iso(T0 + 4), item: { kind: 'tool', toolKind: 'plan', title: 'Plan' } },
    ])
    expect(feed.recent.map((activity) => activity.text)).toEqual(['Ran npm test', 'Edited b.ts', 'Read c.ts', 'Ran tsc'])
    expect(feed.heardAt).toBe(T0 + 5)
  })
})

describe('GoalWorkingLine (item-879fef)', () => {
  it('moves: a spinner, Working…, the task and its current step from the live stream, with no View task', async () => {
    history.r1 = [tool('Read goal-page.tsx', T0 - 1_000)]
    const { container } = renderLine([task('r1', 'Fix the parser', { branch: 'cez/r1' })])
    seed()
    const line = container.querySelector('[data-slot="goal-working-line"]')!
    expect(line.querySelector('[data-slot="goal-working-spinner"]')!.getAttribute('class')).toContain('animate-spin')
    expect(line.textContent).toBe('Working…Fix the parser· Read goal-page.tsx')
    expect(container.textContent).not.toContain('View task')
    // The name opens the branch beside the chat.
    expect(line.querySelector('[data-slot="goal-working-task"]')!.getAttribute('href')).toBe('/ws/ws/goals/g1/tasks/alpha/r1')
    expect(FakeSource.all[0]!.url).toContain('/api/v1/workspace/activity?runs=alpha%2Fr1')

    live('r1', tool('Ran npm test', T0))
    expect(line.textContent).toBe('Working…Fix the parser· Ran npm test')
  })

  it('says how long a task has been quiet, so a slow step reads apart from a hang', async () => {
    history.r1 = [tool('Ran npm test', T0)]
    const { container } = renderLine([task('r1', 'Fix the parser')])
    seed()
    expect(container.querySelector('[data-slot="goal-working-quiet"]')).toBeNull()
    act(() => vi.advanceTimersByTime(QUIET_AFTER_MS + 61_000))
    expect(container.querySelector('[data-slot="goal-working-quiet"]')!.textContent).toBe('· last activity 2m ago')
    live('r1', { type: 'item.delta', ts: iso(Date.now()) })
    expect(container.querySelector('[data-slot="goal-working-quiet"]')).toBeNull()
  })

  it('two running jobs: "2 working" rotates between them; the chevron lists every job with its last steps', async () => {
    history.r1 = [tool('Read a.ts', T0), tool('Edited a.ts', T0)]
    history.r2 = [tool('Ran npm test', T0)]
    const { container } = renderLine([task('r1', 'Fix the parser'), task('r2', 'Write the docs')], [task('r3', 'Ship it', { taskState: 'queued' })])
    seed()
    const line = () => container.querySelector('[data-slot="goal-working-line"]')!.textContent
    expect(line()).toBe('2 working…Fix the parser· Edited a.ts')
    act(() => vi.advanceTimersByTime(4_000))
    expect(line()).toBe('2 working…Write the docs· Ran npm test')

    const jobs = container.querySelector<HTMLElement>('[data-slot="goal-working-jobs"]')!
    expect(jobs.hidden).toBe(true)
    fireEvent.click(container.querySelector('[data-slot="goal-working-expand"]')!)
    expect(jobs.hidden).toBe(false)
    expect([...jobs.querySelectorAll('[data-slot="goal-working-job"]')].map((job) => job.textContent)).toEqual([
      'Fix the parserRead a.tsEdited a.ts',
      'Write the docsRan npm test',
      'Ship it· queued',
    ])
    fireEvent.click(container.querySelector('[data-slot="goal-working-expand"]')!)
    expect(jobs.hidden).toBe(true)
  })

  it('follows every running task on ONE connection, so the browser keeps connections for requests', () => {
    renderLine([task('r1', 'Fix the parser'), task('r2', 'Write the docs'), task('r3', 'Ship it'), task('r4', 'Tidy up'), task('r5', 'Add tests')])
    expect(FakeSource.all).toHaveLength(1)
    expect(decodeURIComponent(FakeSource.all[0]!.url)).toContain('/api/v1/workspace/activity?runs=alpha/r1,alpha/r2,alpha/r3,alpha/r4,alpha/r5')
  })

  it('a reconnect\'s seed replaces the feed instead of repeating it', () => {
    history.r1 = [tool('Read a.ts', T0), tool('Edited a.ts', T0)]
    const { container } = renderLine([task('r1', 'Fix the parser')])
    seed()
    seed()
    fireEvent.click(container.querySelector('[data-slot="goal-working-expand"]')!)
    expect(container.querySelector('[data-slot="goal-working-job"]')!.textContent).toBe('Fix the parserRead a.tsEdited a.ts')
  })

  it('closes every stream when the jobs settle', async () => {
    const view = renderLine([task('r1', 'Fix the parser')])
    view.rerender(<MemoryRouter><GoalWorkingLine managerWorking={false} hasAssistantReply activeTasks={[]} queuedTasks={[]} workspaceId="ws" goalId="g1" /></MemoryRouter>)
    expect(FakeSource.all[0]!.closed).toBe(true)
  })

  it('a live step re-renders the line, never the page that owns the shared stream (#2924 loading)', async () => {
    const active = [task('r1', 'Fix the parser')]
    let pageRenders = 0
    function Page() {
      pageRenders += 1
      const store = useTasksActivityStore(active)
      return <GoalWorkingLine managerWorking={false} hasAssistantReply activeTasks={active} queuedTasks={[]} workspaceId="ws" goalId="g1" feeds={store} />
    }
    const { container } = render(<MemoryRouter><Page /></MemoryRouter>)
    seed()
    const before = pageRenders
    live('r1', tool('Read parser.ts', T0 + 1000))
    live('r1', tool('Edit parser.ts', T0 + 2000))
    expect(container.textContent).toContain('Edit parser.ts')
    expect(pageRenders).toBe(before)
  })
})
