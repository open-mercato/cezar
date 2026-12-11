import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { MigrationProposal, SetupPlanResponse, SortStateResponse } from '@open-mercato/cezar-api-client'

import { mergeGoal, moveItem, NewViewFirstVisit, sortDurationLabel, undoNoteFor } from './first-visit'

const api = vi.hoisted(() => ({
  plan: { isPending: true, data: undefined, error: null, refetch: () => undefined } as Record<string, unknown>,
  availability: 'on' as 'on' | 'off' | 'unknown',
  sort: { isPending: false, data: undefined, error: null, refetch: () => undefined } as Record<string, unknown>,
  createManager: vi.fn(),
  propose: vi.fn(),
  save: vi.fn(),
  drop: vi.fn(),
  apply: vi.fn(),
  undo: vi.fn(),
}))

vi.mock('@/api/new-view-setup', () => ({
  useSetupPlan: () => api.plan,
  useSetupAvailability: () => api.availability,
  useSortState: () => api.sort,
  useStartSort: () => ({ mutateAsync: api.propose, isPending: false }),
  useSortJobEvents: () => undefined,
  useProposeSort: () => ({ mutateAsync: api.propose, isPending: false }),
  useSaveSort: () => ({ mutate: api.save, mutateAsync: api.save, isPending: false }),
  useDropSort: () => ({ mutate: api.drop, isPending: false }),
  useApplySort: () => ({ mutateAsync: api.apply, isPending: false }),
  useUndoSetup: () => ({ mutateAsync: api.undo, isPending: false }),
}))
vi.mock('@/api/managers', () => ({ useCreateManager: () => ({ mutateAsync: api.createManager, isPending: false }) }))
vi.mock('@/api/queries', () => ({ useWorkspaceConfig: () => ({ data: undefined }), useReferenceStatuses: () => () => ({ state: 'idle' }), useAgentProfiles: () => ({ data: undefined }) }))
vi.mock('./new-view-shell', () => ({ useNewViewPhone: () => false, useNewViewSidebarMode: () => undefined }))

const T = (run: string, over: Partial<MigrationProposal['items'][number]> = {}): MigrationProposal['items'][number] => ({
  id: `task:shop/${run}`,
  kind: 'task',
  title: `Task ${run}`,
  projectId: 'shop',
  where: 'shop',
  taskState: 'in_progress',
  runId: run,
  notSure: false,
  managerId: null,
  ...over,
})

function proposal(over: Partial<MigrationProposal> = {}): MigrationProposal {
  return {
    version: 1,
    createdAt: '2026-12-01T12:00:00.000Z',
    updatedAt: '2026-12-01T12:00:00.000Z',
    source: 'ai',
    unsure: false,
    goals: [
      { id: 'checkout', title: 'Ship checkout', why: 'Checkout titles.', sure: true, kind: 'once', managerId: null, itemIds: ['task:shop/r1', 'task:shop/r2'] },
      { id: 'other', title: 'Other work', why: 'Did not fit.', sure: false, kind: 'once', managerId: null, itemIds: ['task:shop/r3'] },
    ],
    items: [T('r1', { prNumber: 212 }), T('r2'), T('r3', { notSure: true })],
    earlier: 4,
    ...over,
  }
}

function sortState(over: Partial<SortStateResponse> = {}): SortStateResponse {
  return { proposal: proposal(), count: 3, earlier: 4, managers: 0, ai: { available: true }, ...over }
}

function plan(over: Partial<SetupPlanResponse> = {}): SetupPlanResponse {
  return {
    status: 'pending',
    found: { projects: [{ id: 'shop', name: 'shop', tasks: 3 }], tasks: 3, openTasks: 2, automations: 0, managers: 0, jobs: 0 },
    workspaces: [],
    created: [],
    ...over,
  }
}

function LocationProbe() {
  return <span data-testid="location">{useLocation().pathname}</span>
}

function renderVisit() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/w/setup']}>
        <NewViewFirstVisit />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`) as HTMLButtonElement

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  api.plan = { isPending: false, data: plan(), error: null, refetch: () => undefined }
  api.availability = 'on'
  api.sort = { isPending: false, data: sortState(), error: null, refetch: () => undefined }
  api.save.mockImplementation(async (input: { goals: Array<{ id: string; title: string; itemIds: string[] }> }) => ({
    ...proposal(),
    goals: input.goals.map((g) => ({ ...g, why: '', sure: true, kind: 'once', managerId: null })),
  }))
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('moveItem and mergeGoal', () => {
  const draft = [{ id: 'a', title: 'A', itemIds: ['1', '2'] }, { id: 'b', title: 'B', itemIds: ['3'] }]
  it('moves one item, keeping every item in exactly one goal', () => {
    expect(moveItem(draft, '1', 'b')).toEqual([{ id: 'a', title: 'A', itemIds: ['2'] }, { id: 'b', title: 'B', itemIds: ['3', '1'] }])
  })
  it('folds a goal into another', () => {
    expect(mergeGoal(draft, 'b', 'a')).toEqual([{ id: 'a', title: 'A', itemIds: ['1', '2', '3'] }])
    expect(mergeGoal(draft, 'a', 'a')).toBe(draft)
  })
})

describe('sortDurationLabel', () => {
  it('scales the rough time estimate for the main model with the batch count', () => {
    expect(sortDurationLabel(40)).toBe('About 1–2 minutes')
    expect(sortDurationLabel(100)).toBe('About 1–2 minutes')
    expect(sortDurationLabel(150)).toBe('About 2–3 minutes')
    expect(sortDurationLabel(506)).toBe('About 3–5 minutes')
  })
})

describe('undoNoteFor', () => {
  it('says what was removed and kept', () => {
    expect(undoNoteFor({ status: 'pending', removed: 2, kept: 1 })).toBe('Removed 2 goals; kept 1 you had worked in. The review shows again.')
    expect(undoNoteFor({ status: 'nothing', removed: 1, kept: 0 })).toBe('Removed 1 goal.')
    expect(undoNoteFor({ status: 'pending', removed: 0, kept: 0 })).toBe('The review shows again.')
  })
})

describe('NewViewFirstVisit', () => {
  it('offers to propose goals, and says so when no AI is there', async () => {
    api.sort = { isPending: false, data: sortState({ proposal: null }), error: null, refetch: () => undefined }
    renderVisit()
    fireEvent.click(slot('sort-go'))
    expect(api.propose).toHaveBeenCalledWith('ai')
    // Only the two ways to sort: nothing is left without a goal (#2605).
    expect(slot('sort-manual').textContent).toBe('Sort them myself')
    expect(slot('sort-skip')).toBeNull()
    expect(document.body.textContent).not.toContain('Leave them as they are')
    cleanup()
    api.sort = { isPending: false, data: sortState({ proposal: null, ai: { available: false, reason: 'no-agent' } }), error: null, refetch: () => undefined }
    renderVisit()
    expect(slot('sort-noai-note').textContent).toContain('No agent is signed in')
    expect(slot('sort-go')).toBeNull()
    fireEvent.click(slot('sort-manual'))
    expect(api.propose).toHaveBeenLastCalledWith('project')
  })

  it('lists every goal with its count and the quiet "not sure" tags; a move saves and clears the tag', async () => {
    renderVisit()
    const review = slot('sort-review').textContent ?? ''
    expect(review).toContain('Two goals from your work')
    expect(review).toContain('All 3 sorted into two goals · 1 marked not sure')
    expect(slot('sort-goal-other').textContent).toContain('Check this')
    expect(slot('sort-item-task:shop/r3').textContent).toContain('not sure')
    expect(slot('sort-item-task:shop/r1').querySelector('[data-slot="pr-chip"]')?.textContent).toBe('#212')
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Move Task r3' }), { key: 'ArrowDown' })
    fireEvent.click(await screen.findByRole('option', { name: 'Ship checkout' }))
    expect(api.save).toHaveBeenCalledWith({ goals: [{ id: 'checkout', title: 'Ship checkout', itemIds: ['task:shop/r1', 'task:shop/r2', 'task:shop/r3'] }, { id: 'other', title: 'Other work', itemIds: [] }] }, expect.anything())
    expect(slot('sort-item-task:shop/r3').textContent).not.toContain('not sure')
  })

  it('renames a goal', () => {
    renderVisit()
    fireEvent.click(slot('sort-ren-checkout'))
    fireEvent.change(slot('sort-name'), { target: { value: 'Ship the checkout redesign' } })
    fireEvent.click(slot('sort-ren-ok'))
    expect(api.save.mock.calls[0]?.[0].goals[0].title).toBe('Ship the checkout redesign')
  })

  it('shows the unsure banner when most items are guesses', () => {
    api.sort = { isPending: false, data: sortState({ proposal: proposal({ unsure: true }) }), error: null, refetch: () => undefined }
    renderVisit()
    expect(slot('sort-unsure-note').textContent).toContain('Only one goal was clear')
  })

  it('makes the "All projects" workspace once across a failed and a retried apply', async () => {
    api.createManager.mockResolvedValue({ id: 'm-new', name: 'All projects' })
    api.apply.mockRejectedValueOnce(new Error('Apply refused')).mockResolvedValueOnce({ created: [{ managerId: 'm-new', goalId: 'g1', title: 'Ship checkout', kind: 'once', tasks: 2, routines: 0 }], skipped: 0 })
    renderVisit()

    fireEvent.click(slot('sort-apply'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Apply refused'))
    fireEvent.click(slot('sort-apply'))
    await waitFor(() => expect(document.querySelector('[data-slot="new-view-first-visit-done"]')).toBeTruthy())
    expect(api.createManager).toHaveBeenCalledTimes(1)
    expect(api.apply).toHaveBeenLastCalledWith('m-new')
    expect(slot('ob-made').textContent).toContain('Ship checkout')
  })

  it('the review offers Apply and Start over, never a way to leave work without a goal', () => {
    renderVisit()
    expect(slot('sort-apply')).toBeTruthy()
    fireEvent.click(slot('sort-restart'))
    expect(api.drop).toHaveBeenCalled()
    expect(slot('sort-skip')).toBeNull()
    expect(slot('sort-review').textContent).not.toContain('Leave them as they are')
  })

  it('makes a workspace for Earlier work even when no goal needs one', async () => {
    api.createManager.mockResolvedValue({ id: 'm-new', name: 'All projects' })
    api.save.mockResolvedValueOnce({ ...proposal({ goals: [], items: [] }) })
    api.apply.mockResolvedValueOnce({ created: [{ managerId: 'm-new', goalId: 'g1', title: 'Earlier work', kind: 'once', tasks: 4, routines: 0 }], skipped: 0 })
    api.sort = { isPending: false, data: sortState({ proposal: proposal({ goals: [], items: [], source: 'project', fallback: 'manual' }), count: 0 }), error: null, refetch: () => undefined }
    renderVisit()
    fireEvent.click(slot('sort-apply'))
    await waitFor(() => expect(api.apply).toHaveBeenCalledWith('m-new'))
  })

  it('says managers are off instead of spinning on a query that never runs', () => {
    api.availability = 'off'
    api.plan = { isPending: true, fetchStatus: 'idle', data: undefined, error: null, refetch: () => undefined }
    renderVisit()
    expect(document.querySelector('[data-slot="new-view-first-visit-off"]')?.textContent).toContain('Managers are off')
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('shows an undo failure on the finished screen', async () => {
    api.plan = { isPending: false, data: plan({ status: 'applied', created: [] }), error: null, refetch: () => undefined }
    api.undo.mockRejectedValueOnce(new Error('Undo refused'))
    renderVisit()
    fireEvent.click(slot('setup-undo'))
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Undo refused'))
  })

  it('a user who started fresh can still sort their work later', async () => {
    api.plan = { isPending: false, data: plan({ status: 'fresh', created: [] }), error: null, refetch: () => undefined }
    api.undo.mockResolvedValueOnce({ status: 'pending', created: [], reused: 0, removed: 0, kept: 0, skipped: 0 })
    renderVisit()
    expect(slot('new-view-setup-done').textContent).toContain('Started fresh')
    expect(slot('setup-undo').textContent).toBe('Sort my work into goals')
    fireEvent.click(slot('setup-undo'))
    await waitFor(() => expect(api.undo).toHaveBeenCalled())
  })

  it('reuses PickerPill on one quiet line, shows disabled reasons inside the menu, and sends the picked account', async () => {
    api.sort = {
      isPending: false,
      data: sortState({
        proposal: null,
        ai: {
          available: true,
          selectedAccountId: 'claude:second',
          accounts: [
            { id: 'claude:second-account', runner: 'claude', agentProfile: 'second-account', label: 'Claude · Klaudiusz US', model: 'opus', role: 'main', available: false, unavailableReason: 'Out of usage credits until Jan 1' },
            { id: 'claude:second', runner: 'claude', agentProfile: 'second', label: 'Claude · Second Co', model: 'opus', role: 'main', available: true },
            { id: 'codex:default', runner: 'codex', label: 'Codex · Default', model: 'gpt-6.2-sol', role: 'backup', available: true },
          ],
        },
      }),
      error: null,
      refetch: () => undefined,
    }
    renderVisit()
    const trigger = slot('sort-account-pill')
    expect(trigger.textContent).toContain('Claude · Second Co (opus)')
    expect(document.querySelector('[role="radiogroup"]')).toBeNull()

    fireEvent.pointerDown(trigger)
    const blocked = await screen.findByRole('menuitemradio', { name: /Claude · Klaudiusz US/ })
    expect(blocked.hasAttribute('data-disabled')).toBe(true)
    expect(blocked.textContent).toContain('Out of usage credits until Jan 1')

    const codex = screen.getByRole('menuitemradio', { name: /Codex · Default/ })
    fireEvent.click(codex)
    await waitFor(() => expect(slot('sort-account-pill').textContent).toContain('Codex · Default (gpt-6.2-sol)'))

    fireEvent.click(slot('sort-go'))
    expect(api.propose).toHaveBeenCalledWith({ mode: 'ai', accountId: 'codex:default' })
  })

  it('on a failed AI sort, names the account and reason, offers Try again with another account, and never silently shows the by-project guess', () => {
    api.sort = {
      isPending: false,
      data: sortState({
        proposal: proposal({
          source: 'project',
          fallback: 'failed',
          failure: { accountId: 'claude:second-account', accountLabel: 'Claude · Klaudiusz US', reason: "You're out of usage credits · resets Jan 1" },
        }),
        ai: {
          available: true,
          selectedAccountId: 'claude:second',
          accounts: [
            { id: 'claude:second-account', runner: 'claude', agentProfile: 'second-account', label: 'Claude · Klaudiusz US', model: 'opus', role: 'main', available: false, unavailableReason: "You're out of usage credits · resets Jan 1" },
            { id: 'claude:second', runner: 'claude', agentProfile: 'second', label: 'Claude · Second Co', model: 'opus', role: 'main', available: true },
          ],
        },
      }),
      error: null,
      refetch: () => undefined,
    }
    renderVisit()
    expect(slot('sort-review')).toBeNull()
    expect(document.querySelector('[role="radiogroup"]')).toBeNull()
    expect(slot('sort-account-pill').textContent).toContain('Claude · Second Co (opus)')
    expect(slot('sort-failed-reason').textContent).toContain('Claude · Klaudiusz US')
    expect(slot('sort-failed-reason').textContent).toContain("You're out of usage credits · resets Jan 1")
    fireEvent.click(slot('sort-retry'))
    expect(api.propose).toHaveBeenCalledWith({ mode: 'ai', accountId: 'claude:second' })
    fireEvent.click(slot('sort-manual'))
    expect(api.propose).toHaveBeenLastCalledWith('project')
  })

  it('explains a legacy failed sort without a recorded failure honestly instead of claiming an invalid goal list', () => {
    api.sort = {
      isPending: false,
      data: sortState({
        proposal: proposal({ source: 'project', fallback: 'failed' }),
        ai: {
          available: true,
          selectedAccountId: 'claude:default',
          accounts: [
            { id: 'claude:default', runner: 'claude', agentProfile: 'default', label: 'Claude · Default', model: 'opus', role: 'main', available: true },
          ],
        },
      }),
      error: null,
      refetch: () => undefined,
    }
    renderVisit()
    expect(slot('sort-failed-reason').textContent).toContain('A previous sort attempt did not finish')
    expect(slot('sort-failed-reason').textContent).not.toContain('did not return a valid goal list')
  })

  it('a fresh user gets the first-run copy, not "already belongs to a goal"', () => {
    api.plan = { isPending: false, data: plan({ status: 'new', workspaces: [] }), error: null, refetch: () => undefined }
    renderVisit()
    const text = document.querySelector('[data-slot="new-view-setup-done"]')?.textContent ?? ''
    expect(text).toContain('Start your first workspace')
    expect(text).not.toContain('already belongs to a goal')
  })

  it('streams live sort progress with real batches, emerging goals, recent titles and merge notes', () => {
    api.sort = {
      isPending: false,
      data: sortState({
        proposal: null,
        count: 516,
        job: {
          status: 'running',
          startedAt: new Date(Date.now() - 65_000).toISOString(),
          accountLabel: 'Claude · Second Co',
          model: 'opus',
          readUpto: 200,
          readTotal: 516,
          parallel: 4,
          goals: [
            { id: 'g1', title: 'Ship the new manager workspace view', itemCount: 18 },
            { id: 'g2', title: 'Improve PR review speed', itemCount: 7 },
          ],
          newestGoalId: 'g2',
          recentTitles: ['Review PR #2410', 'Fix flaky review hook'],
          notes: ['Merged 2 goals into “Ship the new manager workspace view”'],
        },
      }),
      error: null,
      refetch: () => undefined,
    }
    renderVisit()
    expect(slot('srp-read').textContent).toContain('Reading 200 of 516 tasks and routines · 4 batches at once')
    expect(slot('srp-goal-g1').textContent).toContain('Ship the new manager workspace view')
    expect(slot('srp-goal-g1').textContent).toContain('18 items')
    expect(slot('srp-recent').textContent).toContain('Review PR #2410')
    expect(slot('srp-note').textContent).toContain('Merged 2 goals into “Ship the new manager workspace view”')
    expect(slot('srp-foot').textContent).toContain('on Claude · Second Co (opus)')
    expect(slot('srp-foot').textContent).toContain('Nothing changes until you apply.')
  })
})
