import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createQueryClient } from '@/api/query-client'

const api = vi.hoisted(() => ({
  live: undefined as undefined | { mergeable: 'mergeable' | 'conflicting' | 'unknown'; pushable?: boolean; state?: 'open' | 'merged' | 'closed'; available?: false },
  liveAt: 1_000,
  /** The chip entry for PR p#42, the card's own PR; any other reference reads idle. */
  chip: { state: 'idle' } as { state: 'idle' | 'ready'; status?: string; conflicting?: boolean; at?: number },
  chipAsks: [] as string[],
  refresh: vi.fn(async (_client: unknown, _projectId: string, _number: number) => undefined),
  everyMs: [] as Array<number | false>,
  refetch: vi.fn(async () => undefined),
  resolve: vi.fn(async (_id: string, _actionId: string, input: { optionsOnly?: boolean }) => ({
    resolveConflicts: { projectId: 'p', runId: 'r1', startedAt: '2026-12-04T08:05:00.000Z', ...(input.optionsOnly ? {} : { continued: true as const }) },
  })),
}))
vi.mock('@/components/ui/toaster', () => ({ toast: vi.fn() }))
vi.mock('@/api/queries', async (load) => ({
  ...(await load<object>()),
  useMergeCardState: (_projectId: string, _number: number, everyMs: number | false) => {
    api.everyMs.push(everyMs)
    return {
      refetch: api.refetch,
      isPending: !api.live,
      dataUpdatedAt: api.liveAt,
      data: api.live?.available === false
        ? { available: false, reason: 'GitHub merge state is unavailable' }
        : api.live
          ? { available: true, mergeState: { state: api.live.state ?? 'open', baseRef: 'main', defaultMethod: 'squash', mergeable: api.live.mergeable, ...(api.live.pushable !== undefined ? { pushable: api.live.pushable } : {}) } }
          : undefined,
    }
  },
  refreshMergeCardState: api.refresh,
}))
vi.mock('@/components/reference-status', async (load) => ({
  ...(await load<object>()),
  useReferenceStatus: (kind: string, number: number | undefined, projectId?: string) => {
    api.chipAsks.push(`${projectId}/${kind}#${number}`)
    return kind === 'PR' && number === 42 && projectId === 'p' ? api.chip : { state: 'idle' }
  },
}))
vi.mock('@/api/managers', async (load) => ({
  ...(await load<object>()),
  resolveManagerConflicts: api.resolve,
  refreshManagerChat: vi.fn(async () => undefined),
}))

import type { Decision } from './goal-reply'
import { GoalScopeContext } from './goal-panel'
import { GoalReplyLine } from './goal-reply-line'
import { conflictPhase, liveConflicts } from './goal-merge-conflicts'

const merge = {
  id: 'merge-1',
  seq: 1,
  at: '2026-12-04T08:00:00.000Z',
  kind: 'action',
  status: 'pending',
  action: { type: 'merge-pr', projectId: 'p', number: 42, title: 'Synthetic change', method: 'squash', headSha: 'a'.repeat(40), prUrl: 'https://github.com/example-org/demo/pull/42' },
} as unknown as Decision

const resolving = (extra: object = {}) => ({ ...merge, resolveConflicts: { projectId: 'p', runId: 'r1', startedAt: '2026-12-04T08:05:00.000Z', continued: true, ...extra } }) as unknown as Decision

function renderCard(decision: Decision, onDecide = vi.fn(() => Promise.resolve())) {
  const client = createQueryClient()
  const tree = () => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalScopeContext.Provider value={{ workspaceId: 'ws', goalId: 'g1' }}>
          <GoalReplyLine decision={decision} position={1} total={1} tasks={[]} ownerId="ws" onDecide={onDecide} onAnswerSplit={vi.fn()} onAnswerAsk={vi.fn()} onSkipAsk={vi.fn()} onSend={vi.fn()} />
        </GoalScopeContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const { rerender } = render(tree())
  return { onDecide, rerender: () => rerender(tree()) }
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
  api.live = undefined
  api.liveAt = 1_000
  api.chip = { state: 'idle' }
  api.chipAsks = []
  api.everyMs = []
  api.refetch.mockClear()
  api.refresh.mockClear()
  api.resolve.mockClear()
})
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('conflictPhase', () => {
  const live = (mergeable: 'mergeable' | 'conflicting' | 'unknown', pushable?: boolean) => ({ conflicting: mergeable === 'conflicting', mergeable: mergeable === 'mergeable', pushable })
  const started = { projectId: 'p', runId: 'r1', startedAt: 'x' }

  it('reads each state of the card', () => {
    expect(conflictPhase(undefined, undefined)).toBe('normal')
    expect(conflictPhase(undefined, live('mergeable'))).toBe('normal')
    expect(conflictPhase(undefined, live('conflicting'))).toBe('conflict')
    // Unknown push access still offers the button: the task says so if it cannot push.
    expect(conflictPhase(undefined, live('conflicting', undefined))).toBe('conflict')
    expect(conflictPhase(undefined, live('conflicting', false))).toBe('fork')
    expect(conflictPhase(started, live('conflicting'))).toBe('resolving')
    expect(conflictPhase(started, undefined)).toBe('resolving')
    expect(conflictPhase(started, live('mergeable'))).toBe('resolved')
    const resolvedAt = '2026-12-04T08:20:00.000Z'
    expect(conflictPhase({ ...started, resolvedAt }, live('mergeable'))).toBe('resolved')
    // A conflict read after the server saw it resolve: the base moved, ask again.
    expect(conflictPhase({ ...started, resolvedAt }, { ...live('conflicting'), at: Date.parse(resolvedAt) + 1_000 })).toBe('conflict')
    // A cached read from before it resolved never takes the resolve back.
    expect(conflictPhase({ ...started, resolvedAt }, { ...live('conflicting'), at: Date.parse(resolvedAt) - 1_000 })).toBe('resolved')
    expect(conflictPhase({ ...started, failed: { reason: 'r', at: 'z' } }, live('conflicting'))).toBe('failed')
  })
})

const sub = () => document.querySelector('[data-slot="merge-card-sub"]')?.textContent ?? ''
const baseRow = () => document.querySelector('[data-slot="merge-card-status"] [data-row="base"]')?.textContent ?? ''
const openMethods = () => fireEvent.pointerDown(document.querySelector('[data-slot="goal-merge-method"]')!, { button: 0, ctrlKey: false })
const whenResolved = async () => { openMethods(); return screen.findByRole('menuitemcheckbox', { name: 'Merge when resolved' }) }

describe('merge card with conflicts (design v-b)', () => {
  it('makes an orange Resolve conflicts the primary action in place of the merge', async () => {
    api.live = { mergeable: 'conflicting', pushable: true }
    renderCard(merge)
    expect(baseRow()).toContain('Conflicts')
    expect(screen.queryByRole('button', { name: 'Squash and merge' })).toBeNull()
    const resolve = screen.getByRole('button', { name: 'Resolve conflicts' })
    expect(resolve.getAttribute('data-slot')).toBe('goal-merge-resolve')
    expect(resolve.className).toContain('bg-conflict')
    expect((await whenResolved()).getAttribute('aria-checked')).toBe('false')
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    // Skip sits in the same row as Resolve conflicts.
    expect(document.querySelector('[data-slot="goal-merge-actions"]')?.textContent).toContain('Skip for now')
    fireEvent.click(resolve)
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith('ws', 'merge-1', { mergeWhenResolved: false }))
  })

  it('sends Merge when resolved with the card’s method when ticked first', async () => {
    api.live = { mergeable: 'conflicting' }
    renderCard(merge)
    fireEvent.click(await whenResolved())
    expect(api.resolve).not.toHaveBeenCalled()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Resolve conflicts' }))
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith('ws', 'merge-1', { mergeWhenResolved: true, method: 'squash' }))
  })

  it('shows a calm working line with the task while it resolves, and polls GitHub', () => {
    api.live = { mergeable: 'conflicting' }
    renderCard(resolving())
    expect(sub()).toContain('Resolving conflicts')
    expect(screen.getByRole('link', { name: /the task/ }).getAttribute('href')).toContain('/r1')
    expect(screen.getByRole('button', { name: 'Resolving…' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Resolve conflicts' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Squash and merge' })).toBeNull()
    expect(api.everyMs).toContain(30_000)
  })

  it('stores a Merge when resolved change made while it resolves', async () => {
    api.live = { mergeable: 'conflicting' }
    renderCard(resolving())
    fireEvent.click(await whenResolved())
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith('ws', 'merge-1', { optionsOnly: true, mergeWhenResolved: true, method: 'squash' }))
  })

  it('stores a method picked while it resolves with Merge when resolved on', async () => {
    api.live = { mergeable: 'conflicting' }
    renderCard(resolving({ mergeWhenResolved: true, method: 'squash' }))
    openMethods()
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Rebase and merge' }))
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith('ws', 'merge-1', { optionsOnly: true, mergeWhenResolved: true, method: 'rebase' }))
  })

  it('stores a method picked while it waits to merge by itself', async () => {
    api.live = { mergeable: 'mergeable' }
    renderCard(resolving({ resolvedAt: '2026-12-04T08:20:00.000Z', mergeWhenResolved: true, method: 'squash' }))
    openMethods()
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Rebase and merge' }))
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith('ws', 'merge-1', { optionsOnly: true, mergeWhenResolved: true, method: 'rebase' }))
  })

  it('returns to the merge with a green line once resolved', () => {
    api.live = { mergeable: 'mergeable' }
    renderCard(resolving({ resolvedAt: '2026-12-04T08:20:00.000Z' }))
    expect(sub()).toBe('Conflicts resolved — the branch merges cleanly.')
    expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeTruthy()
  })

  it('says it merges by itself when Merge when resolved is on, and offers to cancel it', async () => {
    api.live = { mergeable: 'mergeable' }
    const { onDecide } = renderCard(resolving({ resolvedAt: '2026-12-04T08:20:00.000Z', mergeWhenResolved: true, method: 'squash' }))
    expect(sub()).toContain('Merges as you once its checks pass.')
    expect(screen.queryByRole('button', { name: 'Squash and merge' })).toBeNull()
    expect(screen.getAllByRole('button', { name: 'Skip for now' })).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel auto-merge' }))
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith('ws', 'merge-1', { optionsOnly: true, mergeWhenResolved: false }))
    fireEvent.click(screen.getByRole('button', { name: 'Don’t merge' }))
    expect(onDecide).toHaveBeenCalledWith('merge-1', 'reject', undefined)
  })

  it('gives the merge back when a moved head or a refusal holds the merge', () => {
    api.live = { mergeable: 'mergeable' }
    renderCard({ ...resolving({ resolvedAt: '2026-12-04T08:20:00.000Z', mergeWhenResolved: true }), autoMergeHeld: true } as unknown as Decision)
    expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeTruthy()
    cleanup()
    renderCard({ ...resolving({ resolvedAt: '2026-12-04T08:20:00.000Z' }), mergeError: { reason: 'Blocked by a rule', at: '2026-12-04T08:25:00.000Z' } } as unknown as Decision)
    expect(screen.getByRole('button', { name: 'Retry merge' })).toBeTruthy()
  })

  it('offers Resolve conflicts on a conflicting card that holds an older merge refusal', () => {
    api.live = { mergeable: 'conflicting', pushable: true }
    renderCard({ ...merge, mergeError: { reason: 'The branch has conflicts', at: '2026-12-04T08:25:00.000Z' } } as unknown as Decision)
    expect(screen.getByRole('button', { name: 'Resolve conflicts' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry merge' })).toBeNull()
  })

  it('shows Skip for now exactly once on an ordinary merge card', () => {
    api.live = { mergeable: 'mergeable' }
    renderCard(merge)
    expect(screen.getAllByRole('button', { name: 'Skip for now' })).toHaveLength(1)
  })

  it('shows why it failed with Try again', async () => {
    api.live = { mergeable: 'conflicting' }
    renderCard(resolving({ failed: { reason: 'the task failed', at: '2026-12-04T08:30:00.000Z' } }))
    expect(sub()).toContain('Couldn’t resolve: the task failed')
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith('ws', 'merge-1', { mergeWhenResolved: false }))
  })

  it('turns Merge when resolved off on Try again when the user unticks it', async () => {
    api.live = { mergeable: 'conflicting' }
    renderCard(resolving({ mergeWhenResolved: true, method: 'squash', failed: { reason: 'the task failed', at: '2026-12-04T08:30:00.000Z' } }))
    const box = await whenResolved()
    expect(box.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(box)
    expect(api.resolve).not.toHaveBeenCalled()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(api.resolve).toHaveBeenCalledWith('ws', 'merge-1', { mergeWhenResolved: false }))
  })

  it('sends a fork it cannot push to to GitHub, with no Resolve conflicts', () => {
    api.live = { mergeable: 'conflicting', pushable: false }
    const { onDecide } = renderCard(merge)
    expect(sub()).toContain('its author must resolve the conflicts')
    expect(screen.queryByRole('button', { name: 'Resolve conflicts' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Squash and merge' })).toBeNull()
    expect(document.querySelector('[data-slot="goal-merge-github"]')?.getAttribute('href')).toBe('https://github.com/example-org/demo/pull/42')
    fireEvent.click(screen.getByRole('button', { name: 'Don’t merge' }))
    expect(onDecide).toHaveBeenCalledWith('merge-1', 'reject', undefined)
  })

  it('keeps the ordinary merge while GitHub has not answered', () => {
    renderCard(merge)
    expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeTruthy()
    expect(baseRow()).not.toContain('Conflicts')
  })
})

describe('merge card follows the PR chip’s live state', () => {
  const chip = (status: string, conflicting: boolean, at: number) => ({ state: 'ready' as const, status, ...(conflicting ? { conflicting: true } : {}), at })
  const resolvedAt = '2026-12-04T08:20:00.000Z'

  it('lets the newer of the two reads decide the conflict, the chip on a tie', () => {
    expect(liveConflicts({ mergeable: 'conflicting', at: 1 }, { conflicting: false, at: 2 })).toMatchObject({ conflicting: false, mergeable: false, at: 2 })
    expect(liveConflicts({ mergeable: 'mergeable', at: 1 }, { conflicting: true, at: 2 })).toMatchObject({ conflicting: true, mergeable: false })
    expect(liveConflicts({ mergeable: 'mergeable', at: 3 }, { conflicting: true, at: 2 })).toMatchObject({ conflicting: false, mergeable: true, at: 3 })
    expect(liveConflicts({ mergeable: 'mergeable', at: 2 }, { conflicting: true, at: 2 })).toMatchObject({ conflicting: true, at: 2 })
    expect(liveConflicts({ mergeable: 'conflicting', at: 2 }, { conflicting: false, at: 2 })).toMatchObject({ conflicting: false, at: 2 })
    expect(liveConflicts({ mergeable: 'conflicting', at: 1 }, undefined)).toMatchObject({ conflicting: true, at: 1 })
  })

  it('claims no conflict without a readable merge state, whatever the chip says', () => {
    expect(liveConflicts(undefined, { conflicting: true, at: 2 })).toBeUndefined()
    expect(liveConflicts(undefined, undefined)).toBeUndefined()
  })

  it('asks the chip about the card’s own PR', () => {
    api.live = { mergeable: 'mergeable' }
    renderCard(merge)
    expect(api.chipAsks).toContain('p/PR#42')
  })

  it('switches from Resolve conflicts to Approve and merge once the chip sees the conflict clear', () => {
    api.live = { mergeable: 'conflicting', pushable: true }
    api.chip = chip('checks-failing', true, 500)
    const { rerender } = renderCard(merge)
    expect(screen.getByRole('button', { name: 'Resolve conflicts' })).toBeTruthy()
    // A push to the base: the chip now reads checks running and no conflict, the card's own read is older.
    api.chip = chip('checks-pending', false, 2_000)
    rerender()
    expect(screen.queryByRole('button', { name: 'Resolve conflicts' })).toBeNull()
    expect(baseRow()).not.toContain('Conflicts')
        const approve = screen.getByRole('button', { name: 'Squash and merge' }) as HTMLButtonElement
    // The card's method still preselects, so it can merge at once.
    expect(approve.disabled).toBe(false)
    expect(api.refresh).toHaveBeenCalledTimes(1)
    expect(api.refresh).toHaveBeenCalledWith(expect.anything(), 'p', 42)
  })

  it('switches from Approve and merge to Resolve conflicts once the chip sees a new conflict', () => {
    api.live = { mergeable: 'mergeable', pushable: true }
    api.chip = chip('checks-pending', false, 500)
    const { rerender } = renderCard(merge)
    expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeTruthy()
    api.chip = chip('checks-pending', true, 2_000)
    rerender()
    expect(baseRow()).toContain('Conflicts')
    expect(screen.getByRole('button', { name: 'Resolve conflicts' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Squash and merge' })).toBeNull()
    expect(api.refresh).toHaveBeenCalledTimes(1)
  })

  it('keeps the approve flow and re-reads the merge state when checks move from running to passed', () => {
    api.live = { mergeable: 'mergeable' }
    api.chip = chip('checks-pending', false, 500)
    const { rerender } = renderCard(merge)
    expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeTruthy()
    api.chip = chip('ready', false, 2_000)
    rerender()
    expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeTruthy()
    expect(baseRow()).not.toContain('Conflicts')
    expect(api.refresh).toHaveBeenCalledTimes(1)
  })

  it('lets the re-read merge state win once it arrives newer than the chip', () => {
    api.live = { mergeable: 'conflicting', pushable: true }
    api.chip = chip('checks-failing', true, 500)
    const { rerender } = renderCard(merge)
    api.chip = chip('checks-pending', false, 2_000)
    rerender()
    expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeTruthy()
    // The fresh read says the base moved again.
    api.live = { mergeable: 'conflicting', pushable: true }
    api.liveAt = 3_000
    rerender()
    expect(screen.getByRole('button', { name: 'Resolve conflicts' })).toBeTruthy()
  })

  it('does not re-read on the chip’s first answer, nor when it answers the same again', () => {
    api.live = { mergeable: 'mergeable' }
    const { rerender } = renderCard(merge)
    api.chip = chip('checks-pending', false, 500)
    rerender()
    api.chip = chip('checks-pending', false, 2_000)
    rerender()
    expect(api.refresh).not.toHaveBeenCalled()
    expect(api.refetch).not.toHaveBeenCalled()
  })

  it('offers no Resolve conflicts when the merge state is unavailable or the PR is not open', () => {
    api.chip = chip('checks-pending', true, 2_000)
    for (const live of [{ mergeable: 'conflicting' as const, available: false as const }, { mergeable: 'conflicting' as const, state: 'merged' as const }]) {
      api.live = live
      renderCard(merge)
      expect(screen.queryByRole('button', { name: 'Resolve conflicts' })).toBeNull()
      expect(baseRow()).not.toContain('Conflicts')
      // Only the chip answered, and it says checks still run: merging now asks first.
      expect(screen.getByRole('button', { name: 'Squash now' })).toBeTruthy()
      cleanup()
    }
  })

  it('keeps a resolve when only a chip read from before it says conflicting', () => {
    api.live = { mergeable: 'mergeable' }
    api.liveAt = Date.parse(resolvedAt) - 60_000
    api.chip = chip('checks-pending', true, Date.parse(resolvedAt) - 1_000)
    renderCard(resolving({ resolvedAt }))
    expect(sub()).toBe('Conflicts resolved — the branch merges cleanly.')
    expect(screen.getByRole('button', { name: 'Squash and merge' })).toBeTruthy()
  })

  it('asks again when the chip sees a conflict after the resolve', () => {
    api.live = { mergeable: 'mergeable', pushable: true }
    api.liveAt = Date.parse(resolvedAt) - 60_000
    api.chip = chip('checks-pending', true, Date.parse(resolvedAt) + 1_000)
    renderCard(resolving({ resolvedAt }))
    expect(screen.getByRole('button', { name: 'Resolve conflicts' })).toBeTruthy()
  })

  it('moves a running resolve to resolved only once the merge state says it merges cleanly', () => {
    api.live = { mergeable: 'conflicting' }
    api.chip = chip('checks-failing', true, 500)
    const { rerender } = renderCard(resolving())
    expect(sub()).toContain('Resolving conflicts')
    // The chip sees it clear first: still resolving until the merge state confirms.
    api.chip = chip('checks-pending', false, 2_000)
    rerender()
    expect(sub()).toContain('Resolving conflicts')
    api.live = { mergeable: 'mergeable' }
    api.liveAt = 3_000
    rerender()
    expect(sub()).toBe('Conflicts resolved — the branch merges cleanly.')
  })
})
