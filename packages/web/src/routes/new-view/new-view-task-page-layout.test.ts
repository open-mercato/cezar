import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, screen } from '@testing-library/react'
import { createElement } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

// The rendered cases below stand in for the lists the route waits on; the source checks ignore them.
const goalLists = vi.hoisted(() => ({ answer: undefined as undefined | (() => unknown) }))
vi.mock('./new-view-sidebar', () => ({ useWorkspaces: () => ({ workspaces: [{ id: 'ws-1' }], loading: false, confirmedEmpty: false }) }))
vi.mock('./new-view-shell', () => ({ useNewViewPhone: () => false }))
vi.mock('./task-hand-off', () => ({ TaskHandOffButton: () => null }))
vi.mock('./goal/goal-task-view', () => ({ GoalTaskView: () => createElement('div', { 'data-testid': 'task-opened' }) }))
vi.mock('@/api/goals', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/api/goals')>(),
  getGoals: () => new Promise((resolve) => { goalLists.answer = () => resolve({ goals: [{ id: 'goal-1', taskRefs: [{ projectId: 'proj', runId: 'run-1' }] }] }) }),
}))

const { NewViewTaskRoute } = await import('./new-view-task-page')

function renderTaskRoute() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, { initialEntries: ['/w/tasks/proj/run-1'] },
      createElement(Routes, null,
        createElement(Route, { path: '/w/tasks/:projectId/:id', element: createElement(NewViewTaskRoute) }),
        createElement(Route, { path: '*', element: createElement('div', { 'data-testid': 'moved-away' }) }),
      ))))
}

describe('new-view task page when goal lists do not load', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    goalLists.answer = undefined
  })

  it('opens the task after the wait instead of loading forever', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    renderTaskRoute()
    expect(screen.queryByTestId('task-opened')).toBeNull()
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    expect(screen.getByTestId('task-opened')).toBeTruthy()
  })

  it('stays on the opened task when the goal lists arrive late', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    renderTaskRoute()
    await act(async () => { await vi.advanceTimersByTimeAsync(8_000) })
    expect(screen.getByTestId('task-opened')).toBeTruthy()
    await act(async () => { goalLists.answer?.(); await vi.advanceTimersByTimeAsync(50) })
    expect(screen.queryByTestId('moved-away')).toBeNull()
    expect(screen.getByTestId('task-opened')).toBeTruthy()
  })

  it('still sends a task to its goal when the lists answer in time', async () => {
    renderTaskRoute()
    await act(async () => { goalLists.answer?.() })
    await vi.waitFor(() => expect(screen.getByTestId('moved-away')).toBeTruthy())
  })
})

const read = (relative: string) => readFileSync(resolve(__dirname, relative), 'utf8')

// jsdom has no layout. The overflow bug was a flex child without min-w-0 plus overflow-y-auto
// (CSS overflow pairing turns that into a page-wide horizontal scroller). Pin the containment.
describe('new-view task page containment', () => {
  it('the standalone task page fills and clips, so the shell main is not a horizontal scroller', () => {
    const src = read('new-view-task-page.tsx')
    const page = src.match(/data-slot="new-view-task-page"[^>]*className="[^"]*"/)?.[0]
    expect(src).toContain('data-fill-page')
    expect(page).toContain('min-w-0')
    expect(page).toContain('overflow-clip')
    expect(page).not.toContain('overflow-y-auto')
  })

  it('GoalTaskView shrinks and does not host a paired overflow-x scroller around the workspace', () => {
    const src = read('goal/goal-task-view.tsx')
    const root = src.match(/data-slot="goal-task-view"[^>]*className="[^"]*"/)?.[0]
    expect(root).toContain('min-w-0')
    expect(root).toContain('overflow-clip')
    expect(src).not.toMatch(/className="min-h-0 flex-1 overflow-y-auto"/)
    expect(src).toMatch(/className="min-h-0 min-w-0 flex-1 overflow-clip"/)
  })

  // item-aabe93: a task opened from a goal scrolled sideways on a 390px phone, cutting off the tab
  // row and "Start of session". main is overflow-clip on fill pages, which is not a scroll
  // container, so it needs min-w-0 or the grid item grows to the page's min-content.
  it('the shell main can shrink below a fill page, and the phone tab row scrolls inside itself', () => {
    const shell = read('new-view-shell.tsx')
    expect(shell).toMatch(/<main data-slot="main" className="[^"]*\bmin-w-0\b[^"]*has-\[\[data-fill-page\]\]:overflow-clip/)
    expect(shell).toContain('grid-cols-[minmax(0,1fr)]')
    const strip = read('../task-workspace/layout-cards.tsx')
    expect(strip).toContain("phone ? 'overflow-x-auto")
    expect(strip).toContain('data-slot="strip-fade"')
  })

  // item-fd376e: a hidden box is a scroll container script can move; scrollIntoView shifted the whole app.
  it('the shell and its grid clip instead of hiding overflow', () => {
    const shell = read('new-view-shell.tsx')
    expect(shell).toMatch(/className="flex h-dvh overflow-clip /)
    expect(shell).toMatch(/'relative grid min-w-0 flex-1 grid-cols-\[minmax\(0,1fr\)\] grid-rows-\[auto_1fr_auto\] overflow-clip'/)
    expect(shell).not.toMatch(/h-dvh overflow-hidden|grid-rows-\[auto_1fr_auto\] overflow-hidden/)
  })

  it('the session status line stays inside the pane, and the composer dock can shrink', () => {
    const items = read('../task-thread/thread-items.tsx')
    expect(items).toMatch(/data-slot="note-group-summary"[^>]*min-w-0 truncate/)
    expect(items).toMatch(/data-slot="note-line"[\s\S]*?wrap-anywhere/)
    const dock = read('../task-thread/task-composer.tsx')
    const dockTag = dock.match(/data-slot="thread-dock"[\s\S]*?className=\{cn\([\s\S]*?'[^']*'/ )?.[0]
    expect(dock).toContain("'sticky bottom-[var(--kb,0px)] z-10 min-w-0")
    expect(dock).toContain('[&>*]:min-w-0')
    expect(dockTag).toBeDefined()
  })
})
