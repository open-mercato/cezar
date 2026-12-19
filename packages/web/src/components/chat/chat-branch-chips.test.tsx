import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { GoalTaskEntry } from '@open-mercato/cezar-api-client'

import { GoalBranchList } from '@/routes/new-view/goal/goal-branch-list'

import { BranchChipsContext, branchChipIndex, branchChipLabel, branchChipState, ChatBranchChips, chipPrs } from './chat-branch-chips'

afterEach(cleanup)

const at = (minute: number) => `2026-12-04T09:${String(minute).padStart(2, '0')}:00.000Z`
const task = (runId: string, extra: Partial<GoalTaskEntry> = {}): GoalTaskEntry => ({
  projectId: 'alpha', runId, linkedAt: at(0), title: `Task ${runId}`, status: 'running', taskState: 'in_progress', workflow: 'quick-task', lastActivityAt: at(0), createdAt: at(0), ...extra,
})
const scope = { workspaceId: 'ws', goalId: 'g1' }
const keys = (index: Map<string, { key: string }[]>, message: string) => index.get(message)?.map((chip) => chip.key)

describe('branchChipIndex (R1)', () => {
  it('one task: its chip under the message, by its title and Working… before commits', () => {
    const index = branchChipIndex([task('a', { branch: 'cez/a', fromMessageIds: ['m1'] })], scope)
    const [chip] = index.get('m1')!
    // Known empty (or no branch yet): not a panel row, so the chip opens the task itself.
    expect(branchChipIndex([task('b', { branch: 'cez/b', hasBranchChanges: false, fromMessageIds: ['m1'] })], scope).get('m1')![0]).toMatchObject({ kind: 'task' })
    expect(chip).toMatchObject({ kind: 'task', href: '/ws/ws/goals/g1/tasks/alpha/a' })
    expect(branchChipLabel(chip!)).toEqual({ text: 'Task a', mono: false })
    expect(branchChipState(chip!)).toMatchObject({ word: 'Working…', shimmer: true })
  })

  it('a queued task before commits says why it waits, in the same words as the footer', () => {
    const [chip] = branchChipIndex([task('q', { status: 'queued', taskState: 'queued', fromMessageIds: ['m1'], queueWaitReason: { kind: 'worktree-slot', limit: 3 } })], scope).get('m1')!
    expect(branchChipState(chip!)).toMatchObject({ word: 'Queued · 3/3 worktrees open', tone: 'muted' })
  })

  it('a queued continuation with commits, and a queued review, also say why they wait', () => {
    const waiting = { status: 'queued', taskState: 'queued', queueWaitReason: { kind: 'restart-pending' } } as const
    const [branch] = branchChipIndex([task('w', { ...waiting, branch: 'cez/w', hasBranchChanges: true, fromMessageIds: ['m1'] })], scope).get('m1')!
    expect(branchChipState(branch!).word).toBe('Queued · restart pending')
    expect(branchChipState({ kind: 'review', task: task('r', { ...waiting, workflow: 'review', prNumber: 9 }) }).word).toBe('Queued · restart pending')
  })

  it('uncommitted worktree changes count as changes; a running task with none stays Working…', () => {
    // hasBranchChanges comes from the run's diffStat: commits ahead of the base plus uncommitted edits.
    const [dirty] = branchChipIndex([task('d', { branch: 'cez/d', hasBranchChanges: true, fromMessageIds: ['m1'] })], scope).get('m1')!
    expect(branchChipLabel(dirty!)).toEqual({ text: 'cez/d', mono: true })
    const [fresh] = branchChipIndex([task('f', { branch: 'cez/f', fromMessageIds: ['m1'] })], scope).get('m1')!
    expect(fresh).toMatchObject({ kind: 'task' })
    expect(branchChipState(fresh!)).toMatchObject({ word: 'Working…' })
    // A dispatched child never gets a chip of its own.
    expect(branchChipIndex([task('c', { branch: 'cez/c', hasBranchChanges: true, leadRunId: 'x', fromMessageIds: ['m1'] })], scope).get('m1')).toBeUndefined()
  })

  it('a task moved to another goal keeps a "Moved to …" chip under the message that started it', () => {
    const moved = task('m', { branch: 'cez/m', hasBranchChanges: true, fromMessageIds: ['u1'] })
    const index = branchChipIndex([], { ...scope, messages: [{ id: 'u1', kind: 'user' }], otherGoals: [{ id: 'g2', title: 'Polish it', tasks: [moved] }] })
    const [chip] = index.get('u1')!
    expect(chip).toMatchObject({ kind: 'moved', href: '/ws/ws/goals/g2/tasks/alpha/m' })
    expect(branchChipState(chip!).word).toBe('Moved to Polish it')
    // A message id from another chat places nothing.
    expect(branchChipIndex([], { ...scope, messages: [], otherGoals: [{ id: 'g2', title: 'Polish it', tasks: [moved] }] }).size).toBe(0)
  })

  it('once the branch has commits the chip names the branch, and its PR state', () => {
    const [chip] = branchChipIndex([task('a', { branch: 'cez/a', hasBranchChanges: true, fromMessageIds: ['m1'] })], scope).get('m1')!
    expect(branchChipLabel(chip!)).toEqual({ text: 'cez/a', mono: true })
    expect(branchChipState(chip!).word).toBe('Working')
    const pr = { ...chip!, task: { ...chip!.task, status: 'review' as const, taskState: 'waiting_on_you' as const, prNumber: 4 } }
    expect(branchChipState(pr).word).toBe('Needs you')
    expect(branchChipState(pr, { status: 'merged' })).toMatchObject({ word: 'Merged', tone: 'merged' })
    expect(branchChipState(pr, { status: 'closed' }).word).toBe('Closed')
    expect(branchChipState(pr, { conflicting: true }).word).toBe('Conflicts')
  })

  it('a task continued after its PR merged reads Working, and its hover names every PR', () => {
    const [chip] = branchChipIndex([task('a', { branch: 'cez/a', hasBranchChanges: true, prNumber: 4, prStatus: 'merged', fromMessageIds: ['m1'] })], scope).get('m1')!
    expect(branchChipState(chip!, { status: 'merged' })).toMatchObject({ word: 'Working', tone: 'working' })
    expect(chipPrs({ prNumber: 6, prStatus: 'ready', earlierPrs: [{ number: 4, status: 'merged' }] })).toEqual(['#6 ready', '#4 merged'])
    expect(chipPrs({ prNumber: 6 })).toEqual([])
  })

  it('a wait from before the merge reads Merged; a wait that starts after it reads Needs you (the panel rule)', () => {
    const waiting: Partial<GoalTaskEntry> = { branch: 'cez/a', hasBranchChanges: true, status: 'review', taskState: 'waiting_on_you', prNumber: 4, prStatus: 'merged', fromMessageIds: ['m1'] }
    const chipOf = (extra: Partial<GoalTaskEntry>) => branchChipIndex([task('a', { ...waiting, ...extra })], scope).get('m1')![0]!
    expect(branchChipState(chipOf({ finishedAt: at(5), prEndedAt: at(6) }), { status: 'merged' }).word).toBe('Merged')
    expect(branchChipState(chipOf({ finishedAt: at(5) }), { status: 'merged' }).word).toBe('Merged')
    expect(branchChipState(chipOf({ finishedAt: at(8), prEndedAt: at(6) }), { status: 'merged' }).word).toBe('Needs you')
    // A plain `waiting` park has no finishedAt: its waitingSince dates it, as on the server.
    expect(branchChipState(chipOf({ status: 'waiting', waitingSince: at(8), prEndedAt: at(6) }), { status: 'merged' }).word).toBe('Needs you')
    expect(branchChipState(chipOf({ status: 'waiting', waitingSince: at(5), prEndedAt: at(6) }), { status: 'merged' }).word).toBe('Merged')
  })

  it('several branches from one message: one chip each; tasks sharing a branch make one', () => {
    const index = branchChipIndex([
      task('a', { branch: 'cez/a', hasBranchChanges: true, fromMessageIds: ['m1'], createdAt: at(1) }),
      task('b', { branch: 'cez/b', hasBranchChanges: true, fromMessageIds: ['m1'], createdAt: at(2) }),
      task('b2', { branch: 'cez/b', hasBranchChanges: true, fromMessageIds: ['m1'], createdAt: at(3) }),
    ], scope)
    expect(keys(index, 'm1')).toEqual(['alpha:cez/a', 'alpha:cez/b'])
  })

  it('a turn with several user messages links its tasks once, under the last of them', () => {
    const index = branchChipIndex([task('a', { branch: 'cez/a', fromMessageIds: ['m1', 'm2', 'm3'] })], scope)
    expect([...index.keys()]).toEqual(['m3'])
  })

  it('a task with no recorded message chips under the reply that started it, or the user message before it', () => {
    const reply = (id: string, runId: string) => ({ id, kind: 'assistant', startedTasks: [{ projectId: 'alpha', runId }] })
    const tasks = [task('a', { branch: 'cez/a', hasBranchChanges: true }), task('b', { branch: 'cez/b', hasBranchChanges: true }), task('c', { branch: 'cez/c', hasBranchChanges: true, fromMessageIds: ['m9'] })]
    const index = branchChipIndex(tasks, { ...scope, messages: [reply('brief', 'a'), { id: 'm1', kind: 'user' }, reply('r1', 'b'), reply('r2', 'c')] })
    expect(keys(index, 'brief')).toEqual(['alpha:cez/a'])
    expect(keys(index, 'm1')).toEqual(['alpha:cez/b'])
    expect(keys(index, 'm9')).toEqual(['alpha:cez/c'])
    expect(index.has('r2')).toBe(false)
  })

  it('a review-only task opens the review itself; a dispatched child folds into its lead', () => {
    const index = branchChipIndex([
      task('impl', { branch: 'cez/impl', hasBranchChanges: true, prNumber: 9, fromMessageIds: ['m1'] }),
      task('review', { workflow: 'review', title: 'Review #9', branch: 'cez/rev', prNumber: 9, taskState: 'waiting_on_you', fromMessageIds: ['m2'] }),
      task('child', { branch: 'cez/child', hasBranchChanges: true, leadRunId: 'impl', fromMessageIds: ['m3'] }),
    ], scope)
    const [review] = index.get('m2')!
    expect(review).toMatchObject({ kind: 'review', href: '/ws/ws/goals/g1/tasks/alpha/review' })
    expect(branchChipLabel(review!).text).toBe('Review of #9')
    expect(branchChipState(review!).word).toBe('Review ready')
    expect(index.has('m3')).toBe(false)
  })

  it('no task, no chip; an archived task says so; a moved one names its new goal', () => {
    const messages = [
      { id: 'm1', kind: 'user' },
      { id: 'm2', kind: 'user' },
      { id: 'r1', kind: 'assistant', startedTasks: [{ projectId: 'alpha', runId: 'gone' }, { projectId: 'alpha', runId: 'deleted' }] },
      { id: 'm3', kind: 'user' },
    ]
    const index = branchChipIndex([task('old', { archived: true, fromMessageIds: ['m3'] })], {
      ...scope,
      messages,
      otherGoals: [{ id: 'g2', title: 'Checkout polish', tasks: [task('gone', { branch: 'cez/gone' })] }],
    })
    expect(index.has('m1')).toBe(false)
    const [moved] = index.get('m2')!
    expect(moved).toMatchObject({ kind: 'moved', href: '/ws/ws/goals/g2/tasks/alpha/gone' })
    expect(branchChipState(moved!).word).toBe('Moved to Checkout polish')
    expect(branchChipState(index.get('m3')![0]!).word).toBe('Archived')
  })
})

describe('ChatBranchChips', () => {
  const renderChips = (tasks: GoalTaskEntry[], open?: string) => {
    const index = branchChipIndex(tasks, scope)
    return render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })}>
        <MemoryRouter>
          <BranchChipsContext.Provider value={{ index, open }}>
            <ChatBranchChips messageId="m1" />
            <GoalBranchList tasks={tasks} workspaceId="ws" goalId="g1" prStatuses={new Map()} open={open} />
          </BranchChipsContext.Provider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('a chip opens exactly what its panel row opens, and marks the open branch', () => {
    renderChips([
      task('lead', { branch: 'cez/shared', hasBranchChanges: true, fromMessageIds: ['m1'], lastActivityAt: at(2) }),
      task('later', { title: 'Fix review notes', branch: 'cez/shared', hasBranchChanges: true, lastActivityAt: at(1) }),
    ], 'alpha/later')
    const chip = document.querySelector<HTMLAnchorElement>('[data-slot="chat-branch-chip"]')!
    const row = document.querySelector<HTMLAnchorElement>('[data-slot="goal-branch-link"]')!
    expect(chip.getAttribute('href')).toBe(row.getAttribute('href'))
    expect(chip.textContent).toContain('cez/shared')
    expect(chip.getAttribute('title')).toBe('Task lead · cez/shared')
    expect(chip.getAttribute('aria-current')).toBe('page')
  })

  it('a pointer crossing the keyboard-focused chip keeps its warm-up; leaving an unfocused one cancels it', async () => {
    const urls: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      urls.push(String(input))
      return new Response(JSON.stringify({ files: [] }), { headers: { 'content-type': 'application/json' } })
    }))
    try {
      renderChips(['a', 'b'].map((id) => task(id, { branch: `cez/${id}`, hasBranchChanges: true, fromMessageIds: ['m1'] })))
      const [first, second] = document.querySelectorAll<HTMLAnchorElement>('[data-slot="chat-branch-chip"]')
      // Tabbed to, so it matches :focus-visible whatever the earlier tests clicked.
      fireEvent.keyDown(document.body, { key: 'Tab' })
      act(() => { first!.focus() })
      fireEvent.pointerLeave(first!)
      const runOf = (chip: HTMLAnchorElement) => chip.getAttribute('href')!.split('/').at(-1)
      await waitFor(() => expect(urls.some((url) => url.endsWith(`/runs/${runOf(first!)}/changes`))).toBe(true))
      fireEvent.pointerEnter(second!)
      fireEvent.pointerLeave(second!)
      // A clicked chip is focused but not focus-visible: leaving it cancels too.
      fireEvent.pointerEnter(second!)
      fireEvent.mouseDown(second!)
      act(() => { second!.focus() })
      fireEvent.pointerLeave(second!)
      await new Promise((resolve) => setTimeout(resolve, 300))
      expect(urls.some((url) => url.endsWith(`/runs/${runOf(second!)}/changes`))).toBe(false)
    } finally { vi.unstubAllGlobals() }
  })

  it('three or more fold to the first and "+N branches", which expands', () => {
    renderChips(['a', 'b', 'c'].map((id, n) => task(id, { branch: `cez/${id}`, hasBranchChanges: true, fromMessageIds: ['m1'], createdAt: at(n) })))
    expect(document.querySelectorAll('[data-slot="chat-branch-chip"]')).toHaveLength(1)
    const more = screen.getByRole('button', { name: 'Show 2 more branches' })
    expect(more.textContent).toBe('+2 branches')
    fireEvent.click(more)
    expect(document.querySelectorAll('[data-slot="chat-branch-chip"]')).toHaveLength(3)
  })

  it('draws nothing outside a goal chat', () => {
    render(<MemoryRouter><ChatBranchChips messageId="m1" /></MemoryRouter>)
    expect(document.querySelector('[data-slot="chat-branch-chips"]')).toBeNull()
  })

  it('agrees with the side panel for a done live-worktree task with no PR and no diff', () => {
    const sandbox = task('sandbox', {
      title: 'Sandbox base worktree',
      branch: 'sandbox/main',
      status: 'done',
      taskState: 'done',
      hasBranchChanges: false,
      hasWorktree: true,
      fromMessageIds: ['m1'],
    })
    renderChips([sandbox], 'alpha/sandbox')
    const chip = document.querySelector<HTMLAnchorElement>('[data-slot="chat-branch-chip"]')!
    const row = document.querySelector<HTMLAnchorElement>('[data-slot="goal-branch-link"]')!
    expect(chip.getAttribute('data-kind')).toBe('branch')
    expect(chip.getAttribute('href')).toBe(row.getAttribute('href'))
    expect(chip.textContent).toContain('sandbox/main')
    expect(chip.textContent).toContain('Ready')
    expect(chip.getAttribute('aria-current')).toBe('page')
    expect(document.querySelector('[data-slot="goal-branch-ref"]')?.textContent).toBe('sandbox/main')
  })

  it('keeps task title and Working…/Queued on a running or queued live-worktree task before commits', () => {
    const running = task('run-wt', {
      title: 'Refresh sandbox worktree',
      branch: 'sandbox/main',
      status: 'running',
      taskState: 'in_progress',
      hasBranchChanges: false,
      hasWorktree: true,
      fromMessageIds: ['m1'],
    })
    const queued = task('queue-wt', {
      title: 'Queued sandbox sync',
      branch: 'sandbox/queued',
      status: 'queued',
      taskState: 'queued',
      hasBranchChanges: false,
      hasWorktree: true,
      fromMessageIds: ['m2'],
    })
    const index = branchChipIndex([running, queued], scope)
    const [runningChip] = index.get('m1')!
    const [queuedChip] = index.get('m2')!
    expect(runningChip).toMatchObject({ kind: 'branch' })
    expect(branchChipLabel(runningChip!)).toEqual({ text: 'Refresh sandbox worktree', mono: false })
    expect(branchChipState(runningChip!)).toMatchObject({ word: 'Working…', shimmer: true })
    expect(queuedChip).toMatchObject({ kind: 'branch' })
    expect(branchChipLabel(queuedChip!)).toEqual({ text: 'Queued sandbox sync', mono: false })
    expect(branchChipState(queuedChip!)).toMatchObject({ word: 'Queued · starting soon', shimmer: true })
  })
})
