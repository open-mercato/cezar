import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { workspaceQueryKeys } from '@/api/queries'

import { TASK_STATE_META, type GoalTask } from './goal-data'
import { checklistTaskRefs, GoalPrStatusesContext, isItemLinkedTask } from './goal-tasks'
import { AllTasksView, GoalPanel, GoalScopeContext, goalRailSections, groupCodeChanges, taskHref } from './goal-panel'

afterEach(cleanup)

let seq = 0
const task = (overrides: Partial<GoalTask> = {}): GoalTask => {
  seq++
  return {
    projectId: 'alpha', runId: `run${seq}`, linkedAt: 't', title: `Task ${seq}`, status: 'done', taskState: 'done', workflow: 'quick-task',
    lastActivityAt: `2026-11-${String(10 + seq).padStart(2, '0')}T10:00:00.000Z`, createdAt: '2026-11-01T10:00:00.000Z', ...overrides,
  }
}

function renderPanel(tasks: GoalTask[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalPanel tasks={tasks} allOpen={false} onToggleAll={vi.fn()} onHide={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const titles = (slot: string) => [...document.querySelectorAll(`[data-slot="${slot}"] [data-slot="goal-panel-task"] a`)].map((a) => a.textContent)

describe('GoalPanel', () => {
  it('links the verified base on a grouped PR, and omits the label when repository URLs disagree', () => {
    const url = 'https://github.com/acme/shop/pull/2341'
    const base = { number: 2318, url: 'https://github.com/acme/shop/pull/2318' }
    const change = task({ prNumber: 2341, prUrl: url, prStatus: 'open', prBase: base })
    const review = task({ prNumber: 2341, prUrl: url, workflow: 'review' })
    const unexplained = task({ prNumber: 2318, prUrl: base.url, prStatus: 'open' })
    renderPanel([change, review, unexplained])
    const link = screen.getByRole('link', { name: 'Stacked on #2318' })
    expect(link.getAttribute('href')).toBe(base.url)
    expect(link.closest('[data-slot="pr-group-2341"]')).toBeTruthy()
    expect(groupCodeChanges([change, { ...review, prUrl: 'https://github.com/elsewhere/shop/pull/2341' }])[0]?.prBase).toBeUndefined()
  })

  it('marks the open task, and its link goes back to the goal chat (rail-select)', () => {
    const open = task({ title: 'Open one' })
    const other = task({ title: 'Another' })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
            <GoalPanel tasks={[open, other]} allOpen={false} onToggleAll={vi.fn()} onHide={vi.fn()} selected={{ projectId: open.projectId, runId: open.runId }} />
          </GoalScopeContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const marked = screen.getByRole('link', { current: 'page' })
    expect(marked.textContent).toBe('Open one')
    expect(marked.getAttribute('href')).toBe('/ws/ws/goals/g1')
    expect(screen.getByRole('link', { name: 'Another' }).getAttribute('href')).toContain(other.runId)
  })


  it('pins code changes still in play first; a merged or finished PR and finished tasks go under Done', () => {
    const tasks = [
      task({ title: 'Old PR', prNumber: 3 }),
      task({ title: 'Live PR', prNumber: 4, taskState: 'in_progress' }),
      task({ title: 'Broken PR', prNumber: 5, taskState: 'failed' }),
      task({ title: 'Chore' }),
      task({ title: 'Live chore', taskState: 'in_progress' }),
    ]
    renderPanel(tasks)
    expect(titles('goal-panel-code')).toEqual(['Live PR', 'Broken PR'])
    expect(titles('goal-panel-other')).toEqual(['Live chore'])
    expect(titles('goal-panel-done')).toEqual(['Chore', 'Old PR'])
    expect(screen.getByText('Other tasks')).toBeTruthy()
    expect(screen.getByText('Done')).toBeTruthy()
  })

  it('lists the merged PRs of a goal under Done, with no Waiting on you', () => {
    // The report: four merged PRs whose tasks the server now reads done (`supersedingPrEnd`).
    const merged = [17, 16, 14, 12].map((pr) => task({ title: `Telemetry #${pr}`, prNumber: pr, status: 'waiting', taskState: 'done' }))
    renderPanel(merged)
    expect(document.querySelector('[data-slot="goal-panel-code"]')).toBeNull()
    expect(titles('goal-panel-done')).toHaveLength(4)
    expect(document.body.textContent).not.toContain('Waiting on you')
  })

  it('with many tasks keeps the live ones and the last three finished', () => {
    const finished = Array.from({ length: 8 }, (_, i) => task({ title: `Done ${i}` }))
    const live = task({ title: 'Running', taskState: 'waiting_on_you', lastActivityAt: '2026-01-01T00:00:00.000Z' })
    renderPanel([...finished, live])
    expect(titles('goal-panel-other')).toEqual(['Running'])
    expect(titles('goal-panel-done')).toEqual(['Done 7', 'Done 6', 'Done 5'])
    // The section still counts every finished task, and search reaches the hidden ones.
    expect(within(document.querySelector('[data-slot="goal-panel-done"]')!).getByText('8')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Find a task or pull request'), { target: { value: 'done 0' } })
    expect(titles('goal-panel-done')).toEqual(['Done 0'])
  })

  it('shows search only past three tasks, and says when nothing matches', () => {
    renderPanel([task(), task()])
    expect(screen.queryByLabelText('Find a task or pull request')).toBeNull()
    cleanup()
    renderPanel([task(), task(), task(), task({ title: 'Ship', prNumber: 9 })])
    fireEvent.change(screen.getByLabelText('Find a task or pull request'), { target: { value: 'nothing like it' } })
    expect(screen.getByText('No task matches.')).toBeTruthy()
  })

  it('names each task dot and keeps it above the row link, so hovering it shows the state', () => {
    renderPanel([task({ taskState: 'failed' })])
    const dot = screen.getByRole('img', { name: TASK_STATE_META.failed.label })
    expect(dot.closest('.z-10')).toBeTruthy()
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

  it('folds implementing, review and fix tasks on the same PR into one expandable row and caps the panel at 5', () => {
    const impl = task({ title: 'Add checkout retries', prNumber: 42, workflow: 'quick-task', lastActivityAt: '2026-11-20T09:00:00.000Z' })
    const rev = task({ title: 'Review PR #42', prNumber: 42, workflow: 'pr-review', lastActivityAt: '2026-11-20T10:00:00.000Z' })
    const fix = task({ title: 'Fix review comments on #42', prNumber: 42, workflow: 'quick-task', taskState: 'waiting_on_you', lastActivityAt: '2026-11-20T11:00:00.000Z' })
    const morePrs = Array.from({ length: 5 }, (_, i) => task({ title: `PR ${i + 1}`, prNumber: 100 + i, taskState: 'in_progress' }))
    const onShowAllCode = vi.fn()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GoalPanel tasks={[impl, rev, fix, ...morePrs]} allOpen={false} onToggleAll={vi.fn()} onShowAllCode={onShowAllCode} onHide={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    // 6 distinct PRs total, capped at 5 shown in panel, with #42 first (waiting_on_you) and titled by the implementing task.
    expect(titles('goal-panel-code')).toHaveLength(5)
    expect(titles('goal-panel-code')[0]).toBe('Add checkout retries')
    const foldBtn = document.querySelector('[data-slot="pr-fold-42"]') as HTMLButtonElement
    expect(foldBtn.textContent).toBe('3 tasks')
    expect(document.querySelector('[data-slot="pr-nested-42"]')).toBeNull()
    fireEvent.click(foldBtn)
    expect(document.querySelectorAll('[data-slot="pr-nested-42"] [data-slot="goal-panel-nested-task"]')).toHaveLength(3)
    const showAll = document.querySelector('[data-slot="goal-panel-code-all"]') as HTMLButtonElement
    expect(showAll.textContent).toBe('Show all 6')
    fireEvent.click(showAll)
    expect(onShowAllCode).toHaveBeenCalledTimes(1)
  })
})

describe('a rail task\'s menu', () => {
  function Where() {
    return <output data-testid="where">{useLocation().pathname}</output>
  }

  it('opens on a touch hold without following the row link, and a tap still opens the task', () => {
    vi.useFakeTimers()
    try {
      const one = task({ title: 'Held one', taskState: 'in_progress', prNumber: 9, prUrl: 'https://github.com/o/r/pull/9' })
      const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter>
            <GoalPanel tasks={[one]} allOpen={false} onToggleAll={vi.fn()} onHide={vi.fn()} />
            <Where />
          </MemoryRouter>
        </QueryClientProvider>,
      )
      const link = screen.getByRole('link', { name: 'Held one' })
      expect(screen.getByRole('button', { name: 'More for “Held one”' })).toBeTruthy()

      fireEvent.pointerDown(link, { button: 0, pointerType: 'touch', clientX: 10, clientY: 10 })
      act(() => vi.advanceTimersByTime(450))
      fireEvent.pointerUp(link, { pointerType: 'touch' })
      fireEvent.click(link, { detail: 1 })
      expect(screen.getByTestId('where').textContent).toBe('/')
      const menu = document.querySelector('[data-slot="row-menu"]')
      expect(menu?.textContent).toContain('Open task')
      expect(menu?.textContent).toContain('Open pull request #9')

      act(() => vi.advanceTimersByTime(1_000))
      fireEvent.pointerDown(link, { button: 0, pointerType: 'touch' })
      fireEvent.pointerUp(link, { pointerType: 'touch' })
      fireEvent.click(link)
      expect(screen.getByTestId('where').textContent).toContain(one.runId)
    } finally {
      vi.useRealTimers()
    }
  })
  it('keeps native context menus on task and PR links and uses the chip’s fallback URL', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
    client.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: 'alpha', repoUrl: 'https://github.com/example/sample/' }] })
    const one = task({ title: 'Update the guide', taskState: 'in_progress', prNumber: 9 })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GoalPanel tasks={[one]} allOpen={false} onToggleAll={vi.fn()} onHide={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const link = screen.getByRole('link', { name: one.title })
    const chip = screen.getByRole('link', { name: /Open the pull request for Update the guide/ })
    expect(fireEvent.contextMenu(link, { button: 2 })).toBe(true)
    expect(fireEvent.contextMenu(chip, { button: 2 })).toBe(true)
    expect(screen.queryByRole('menu')).toBeNull()

    expect(fireEvent.contextMenu(link.closest('[data-slot="goal-panel-task"]')!, { button: 2 })).toBe(false)
    const open = vi.spyOn(window, 'open').mockImplementation(() => null)
    try {
      fireEvent.click(screen.getByRole('menuitem', { name: 'Open pull request #9' }))
      expect(chip.getAttribute('href')).toBe('https://github.com/example/sample/pull/9')
      expect(open).toHaveBeenCalledWith(chip.getAttribute('href'), '_blank', 'noreferrer')
    } finally {
      open.mockRestore()
    }
  })
})

describe('the rail\'s PR chip', () => {
  it('says merged when the page\'s task source knows the PR merged', () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GoalPrStatusesContext.Provider value={new Map([['alpha#17', 'merged' as const]])}>
            <GoalPanel tasks={[task({ title: 'Telemetry', prNumber: 17 })]} allOpen={false} onToggleAll={vi.fn()} onHide={vi.fn()} />
          </GoalPrStatusesContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const chip = document.querySelector('[data-slot="goal-panel-done"] [data-slot="pr-chip"]')
    expect(chip?.getAttribute('data-status')).toBe('merged')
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
})

describe('the rail\'s checklist-item children', () => {
  const lead = () => task({ runId: 'lead', title: 'Lead', taskState: 'in_progress', prNumber: 2616 })
  const kid = (overrides: Partial<GoalTask> = {}) =>
    task({ viaItem: true, leadRunId: 'lead', items: [{ id: 'a', title: 'Fix the header' }], taskState: 'in_progress', ...overrides })
  const itemTasks = (slot: string) => [...document.querySelectorAll(`[data-slot="${slot}"] [data-slot="goal-panel-item-task"] a`)].map((a) => a.textContent)

  it('shows a child an item links under that item, nested under the lead that dispatched it', () => {
    renderPanel([lead(), kid({ title: 'Header child' })])
    const nest = document.querySelector('[data-slot="goal-panel-code"] [data-slot="goal-panel-item-children"]')!
    expect(nest).toBeTruthy()
    expect(within(nest as HTMLElement).getByText('Fix the header')).toBeTruthy()
    expect(itemTasks('goal-panel-code')).toEqual(['Header child'])
    expect(titles('goal-panel-code')).toEqual(['Lead'])
  })

  it('counts nested children in their lead\'s section', () => {
    renderPanel([task({ runId: 'lead', title: 'Lead', taskState: 'in_progress' }), kid({ title: 'One' }), kid({ title: 'Two', items: [{ id: 'b', title: 'Other item' }] })])
    expect(document.querySelector('[data-slot="goal-panel-other"] h3')?.textContent).toBe('Tasks 3')
    expect(itemTasks('goal-panel-other').sort()).toEqual(['One', 'Two'])
  })

  it('a child with no lead row in the rail stands under its item title', () => {
    renderPanel([kid({ title: 'Orphan', leadRunId: undefined })])
    expect(document.querySelector('[data-slot="goal-panel-item-loose"]')?.textContent).toContain('Fix the header')
    expect(itemTasks('goal-panel-other')).toEqual(['Orphan'])
  })

  it('shows a task once when it is both linked to the goal and to an item', () => {
    const both = task({ title: 'Linked twice', taskState: 'in_progress', items: [{ id: 'a', title: 'Fix the header' }] })
    renderPanel([lead(), both])
    expect(screen.getAllByText('Linked twice')).toHaveLength(1)
  })

  it('moves a done child to Done, with its item title', () => {
    renderPanel([lead(), kid({ title: 'Live child' }), kid({ title: 'Finished child', taskState: 'done', items: [{ id: 'b', title: 'Tidy the footer' }] })])
    expect(itemTasks('goal-panel-code')).toEqual(['Live child'])
    expect(itemTasks('goal-panel-done')).toEqual(['Finished child'])
    expect(document.querySelector('[data-slot="goal-panel-done"]')?.textContent).toContain('Tidy the footer')
    const sections = goalRailSections([lead(), kid({ taskState: 'done' })])
    expect(sections.looseDone[0]?.tasks).toHaveLength(1)
    expect(sections.nested.size).toBe(0)
  })
})

describe('the panel under a goal checklist', () => {
  it('puts the checklist first and lists only the tasks no item covers, under Other tasks', () => {
    const lead = task({ title: 'Item lead', taskState: 'in_progress', runId: 'lead' })
    const child = task({ title: 'Dispatched child', taskState: 'in_progress', runId: 'kid', leadRunId: 'lead' })
    const via = task({ title: 'Reached via item', taskState: 'in_progress', viaItem: true })
    const worksOn = task({ title: 'Works on an item', taskState: 'in_progress', items: [{ id: 'i2', title: 'Badge' }] })
    const loose = task({ title: 'Loose chore', taskState: 'in_progress' })
    const refs = checklistTaskRefs({ checklist: { mine: [{ id: 'i1', title: 'Fix it', done: false, task: { projectId: 'alpha', runId: 'lead' } }] } })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <GoalPanel
            tasks={[lead, child, via, worksOn, loose]}
            allOpen={false}
            onToggleAll={vi.fn()}
            onHide={vi.fn()}
            checklist={<section data-slot="goal-checklist">Checklist</section>}
            isItemLinked={(entry) => isItemLinkedTask(entry, refs)}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const panel = document.querySelector('[data-slot="goal-panel"]')!
    expect(panel.firstElementChild!.querySelector('[data-slot="goal-checklist"]')).toBeTruthy()
    expect(panel.querySelector('[data-slot="goal-panel-tasks-head"]')!.textContent).toContain('Other tasks1')
    expect([...panel.querySelectorAll('[data-slot="goal-panel-task"] a')].map((a) => a.textContent)).toEqual(['Loose chore'])
    // The full list still has every task.
    expect(panel.querySelector('[data-slot="goal-panel-all"]')).toBeTruthy()
  })

  it('a dismissed item no longer claims its task', () => {
    const refs = checklistTaskRefs({ checklist: { dismissed: { i1: true }, mine: [{ id: 'i1', title: 'Fix it', done: false, task: { projectId: 'alpha', runId: 'lead' } }] } })
    expect(isItemLinkedTask(task({ runId: 'lead' }), refs)).toBe(false)
  })
})
