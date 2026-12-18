import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { TASK_STATE_META, type GoalTask } from './goal-data'
import { GoalPrStatusesContext } from './goal-tasks'
import { AllTasksView, GoalPanel, goalRailSections, groupCodeChanges, taskHref } from './goal-panel'

afterEach(cleanup)

let seq = 0
const task = (overrides: Partial<GoalTask> = {}): GoalTask => {
  seq++
  return {
    projectId: 'alpha', runId: `run${seq}`, linkedAt: 't', title: `Task ${seq}`, status: 'done', taskState: 'done', workflow: 'quick-task',
    lastActivityAt: `2026-11-${String(10 + seq).padStart(2, '0')}T10:00:00.000Z`, createdAt: '2026-11-01T10:00:00.000Z', ...overrides,
  }
}

function renderPanel(tasks: GoalTask[], props: Partial<React.ComponentProps<typeof GoalPanel>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalPanel tasks={tasks} allOpen={false} onToggleAll={vi.fn()} onHide={vi.fn()} {...props} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const checklist = (rows: number) => (
  <section data-slot="goal-checklist">
    {Array.from({ length: rows }, (_, i) => <p key={i}>Checklist item {i + 1}</p>)}
  </section>
)

describe('GoalPanel', () => {
  it('shows the checklist, then Routines, and no task list of its own (item-70e2dc)', () => {
    const tasks = [
      task({ title: 'Live PR', prNumber: 4, taskState: 'in_progress' }),
      task({ title: 'Live chore', taskState: 'in_progress' }),
      task({ title: 'Finished chore' }),
      task({ title: 'Merged PR', prNumber: 3, prStatus: 'merged' }),
    ]
    renderPanel(tasks, { checklist: checklist(2), routines: <section data-slot="goal-routines">Routines</section> })
    const scroller = document.querySelector('[data-slot="goal-panel-scroll"]')!
    expect(scroller.querySelector('[data-slot="goal-checklist"]')).toBeTruthy()
    // Routines sit under the checklist, pinned right above See all tasks (variant C).
    const dock = document.querySelector('[data-slot="goal-panel-routines-dock"]')!
    expect(scroller.contains(dock)).toBe(false)
    expect(dock.querySelector('[data-slot="goal-routines"]')).toBeTruthy()
    expect(dock.nextElementSibling?.getAttribute('data-slot')).toBe('goal-panel-footer')
    for (const title of ['Live PR', 'Live chore', 'Finished chore', 'Merged PR']) expect(screen.queryByText(title)).toBeNull()
    for (const text of ['Other tasks', 'Code changes', 'Done']) expect(screen.queryByText(text)).toBeNull()
    expect(screen.queryByLabelText('Find a task or pull request')).toBeNull()
    expect(screen.getByRole('button', { name: 'Hide the goal panel' })).toBeTruthy()
  })

  it('gives the checklist, routines and See all tasks one even 16px inset, the checklist grip gutter', () => {
    renderPanel([task()], { checklist: checklist(2), routines: <section data-slot="goal-routines">Routines</section> })
    // The grip overlays 16px left of the rows (CHECKLIST_GRIP_GUTTER): a narrower inset clips it.
    for (const slot of ['goal-panel-scroll', 'goal-panel-routines-dock', 'goal-panel-footer']) {
      const classes = document.querySelector(`[data-slot="${slot}"]`)!.className.split(/\s+/)
      expect(classes, slot).toContain('px-4')
      expect(classes.filter((name) => /^p[lrx]-/.test(name)), slot).toEqual(['px-4'])
    }
  })

  it('pins See all tasks outside the scroller, so a long checklist never pushes it away', () => {
    const onToggleAll = vi.fn()
    renderPanel([task()], { checklist: checklist(200), onToggleAll })
    const panel = document.querySelector('[data-slot="goal-panel"]')!
    const scroller = panel.querySelector('[data-slot="goal-panel-scroll"]')!
    const footer = panel.querySelector('[data-slot="goal-panel-footer"]')!
    const all = panel.querySelector('[data-slot="goal-panel-all"]') as HTMLButtonElement
    expect(panel.className).toContain('overflow-hidden')
    expect(panel.className).not.toContain('overflow-y-auto')
    expect(scroller.className).toMatch(/\bmin-h-0\b.*\bflex-1\b|\bflex-1\b.*\bmin-h-0\b/)
    expect(scroller.className).toContain('overflow-y-auto')
    expect(footer.parentElement).toBe(panel)
    expect(scroller.parentElement).toBe(panel)
    expect(scroller.contains(all)).toBe(false)
    expect(footer.className).toContain('shrink-0')
    fireEvent.click(all)
    expect(onToggleAll).toHaveBeenCalledTimes(1)
  })

  it('shows See all tasks only once the goal has tasks', () => {
    renderPanel([], { checklist: checklist(1) })
    expect(document.querySelector('[data-slot="goal-panel-all"]')).toBeNull()
  })

  it('opens a task with changes on its Changes tab, in the new view', () => {
    expect(taskHref(task({ projectId: 'a b', runId: 'r1', prNumber: 1 }))).toBe('/w/tasks/a%20b/r1/changes')
    expect(taskHref(task({ projectId: 'alpha', runId: 'r2' }))).toBe('/w/tasks/alpha/r2')
  })

  it('opens a task inside its goal page when the panel knows its goal', () => {
    const scope = { workspaceId: 'ws', goalId: 'g1' }
    expect(taskHref(task({ projectId: 'alpha', runId: 'r1', prNumber: 1 }), scope)).toBe('/ws/ws/goals/g1/tasks/alpha/r1/changes')
    expect(taskHref(task({ projectId: 'alpha', runId: 'r2' }), scope)).toBe('/ws/ws/goals/g1/tasks/alpha/r2')
  })
})

describe('goalRailSections', () => {
  it('splits by real state: PRs in play, other live tasks, and Done newest first', () => {
    const merged = task({ title: 'Merged', prNumber: 7, taskState: 'done', lastActivityAt: '2026-11-21T10:00:00.000Z' })
    const review = task({ title: 'Review #8', prNumber: 8, taskState: 'waiting_on_you' })
    const chore = task({ title: 'Chore', taskState: 'cancelled', lastActivityAt: '2026-11-22T10:00:00.000Z' })
    const sections = goalRailSections([merged, review, chore])
    expect(sections.code.map((group) => group.prNumber)).toEqual([8])
    expect(sections.other).toEqual([])
    expect(sections.done.map((item) => (item.kind === 'group' ? `#${item.group.prNumber}` : item.task.title))).toEqual(['Chore', '#7'])
  })
})

describe('groupCodeChanges', () => {
  it('prioritises open merge links and waiting_on_you above in_progress and done', () => {
    const donePr = task({ title: 'Done PR', prNumber: 10, taskState: 'done', lastActivityAt: '2026-11-25T10:00:00.000Z' })
    const mergePr = task({ title: 'Merge PR', prNumber: 11, taskState: 'done', lastActivityAt: '2026-11-20T10:00:00.000Z' })
    const groups = groupCodeChanges([donePr, mergePr], new Map([['alpha#11', '/ws/w/goals/g#decision-1']]))
    expect(groups.map((g) => g.prNumber)).toEqual([11, 10])
    expect(groups[0]!.state).toBe('waiting_on_you')
  })
})

describe('AllTasksView', () => {
  const renderAll = (tasks: GoalTask[]) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
      <MemoryRouter><AllTasksView tasks={tasks} onClose={vi.fn()} /></MemoryRouter>
    </QueryClientProvider>,
  )

  it('widens to All goals from its scope switch (design all-tasks Variant A)', () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter><AllTasksView tasks={[task()]} onClose={vi.fn()} allGoalsTo="/w/tasks?from=w1~g1&ws=w1" /></MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByRole('link', { name: 'All goals' }).getAttribute('href')).toBe('/w/tasks?from=w1~g1&ws=w1')
    expect(screen.getByText('This goal').getAttribute('aria-current')).toBe('true')
  })

  it('filters by state and pages in forties', () => {
    const tasks = [...Array.from({ length: 45 }, () => task()), task({ title: 'Broke', taskState: 'failed' })]
    renderAll(tasks)
    expect(screen.queryByRole('button', { name: /Running/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Failed/ }))
    expect(screen.getAllByRole('link').map((a) => a.textContent)).toEqual(['Broke'])
    fireEvent.click(screen.getByRole('button', { name: /^All/ }))
    expect(screen.getAllByRole('link')).toHaveLength(40)
    fireEvent.click(screen.getByRole('button', { name: 'Show 6 more of 6' }))
    expect(screen.getAllByRole('link')).toHaveLength(46)
  })

  it('dates the record from the earliest-created task, not the least recently active one', () => {
    renderAll([
      task({ createdAt: '2026-11-05T10:00:00.000Z', lastActivityAt: '2026-11-06T10:00:00.000Z' }),
      task({ createdAt: '2026-11-02T10:00:00.000Z', lastActivityAt: '2026-11-20T10:00:00.000Z' }),
    ])
    const since = new Date('2026-11-02T10:00:00.000Z').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
    expect(screen.getByText(`Since ${since}`)).toBeTruthy()
  })

  it('offers the Code changes filter tab and groups PR tasks with an expandable fold', () => {
    const prA1 = task({ title: 'Implement billing', prNumber: 77, workflow: 'quick-task' })
    const prA2 = task({ title: 'Review PR #77', prNumber: 77, workflow: 'pr-review' })
    const chore = task({ title: 'Clean cache' })
    renderAll([prA1, prA2, chore])
    const codeTab = document.querySelector('[data-slot="all-tasks-filter-code"]') as HTMLButtonElement
    expect(codeTab.textContent).toContain('Code changes 1')
    fireEvent.click(codeTab)
    expect(document.querySelector('[data-slot="all-pr-77"]')).toBeTruthy()
    expect(screen.queryByText('Clean cache')).toBeNull()
    fireEvent.click(document.querySelector('[data-slot="all-pr-fold-77"]')!)
    expect(screen.getByText('Review PR #77')).toBeTruthy()
  })

  it('links the verified base on a grouped PR, and omits the label when repository URLs disagree', () => {
    const url = 'https://github.com/acme/shop/pull/2341'
    const base = { number: 2318, url: 'https://github.com/acme/shop/pull/2318' }
    const change = task({ prNumber: 2341, prUrl: url, prStatus: 'open', prBase: base })
    const review = task({ prNumber: 2341, prUrl: url, workflow: 'review' })
    const unexplained = task({ prNumber: 2318, prUrl: base.url, prStatus: 'open' })
    renderAll([change, review, unexplained])
    const link = screen.getByRole('link', { name: 'Stacked on #2318' })
    expect(link.getAttribute('href')).toBe(base.url)
    expect(link.closest('[data-slot="all-pr-2341"]')).toBeTruthy()
    expect(groupCodeChanges([change, { ...review, prUrl: 'https://github.com/elsewhere/shop/pull/2341' }])[0]?.prBase).toBeUndefined()
  })

  it('names each task dot and keeps it above the row link, so hovering it shows the state', () => {
    renderAll([task({ taskState: 'failed' })])
    const dot = screen.getByRole('img', { name: TASK_STATE_META.failed.label })
    expect(dot.closest('.z-10')).toBeTruthy()
  })

  it('says merged on a PR chip when the page\'s task source knows the PR merged', () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { enabled: false } } })}>
        <MemoryRouter>
          <GoalPrStatusesContext.Provider value={new Map([['alpha#17', 'merged' as const]])}>
            <AllTasksView tasks={[task({ title: 'Telemetry', prNumber: 17 })]} onClose={vi.fn()} />
          </GoalPrStatusesContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(document.querySelector('[data-slot="pr-chip"]')?.getAttribute('data-status')).toBe('merged')
  })
})


describe('goalRailSections with checklist-item children', () => {
  const lead = () => task({ runId: 'lead', title: 'Lead', taskState: 'in_progress', prNumber: 2616 })
  const kid = (overrides: Partial<GoalTask> = {}) =>
    task({ viaItem: true, leadRunId: 'lead', items: [{ id: 'a', title: 'Fix the header' }], taskState: 'in_progress', ...overrides })

  it('nests a live child under its lead, and a finished one stands loose under Done', () => {
    const live = goalRailSections([lead(), kid({ title: 'Header child' })])
    expect(live.nested.get('alpha/lead')?.[0]?.label).toBe('Fix the header')
    const finished = goalRailSections([lead(), kid({ taskState: 'done' })])
    expect(finished.looseDone[0]?.tasks).toHaveLength(1)
    expect(finished.nested.size).toBe(0)
  })
})
