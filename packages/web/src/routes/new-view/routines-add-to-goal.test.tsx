import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary, Routine as ReadModelRoutine } from '@open-mercato/cezar-api-client'

import { goalQueryKeys } from '@/api/goals'
import { AttachRoutinesDialog } from './goal/goal-routine-dialogs'
import { AddToGoal } from './routines-page'
import { routineFromReadModel, useRoutineActions, useWorkspaceRoutines, type RoutineActions } from './routines-source'

const toasts = vi.hoisted(() => [] as Array<{ message: string; tone?: string }>)
vi.mock('@/components/ui/toaster', () => ({ toast: (message: string, opts: { tone?: string } = {}) => { toasts.push({ message, ...(opts.tone ? { tone: opts.tone } : {}) }); return 1 } }))

const workspace = { id: 'm1', name: 'Synthetic', jobs: [], connectedProjectIds: ['alpha'] } as unknown as ManagerSummary
const WEEK = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0, waiting: 0 }
const automation = (id: string, name: string, goalId: string | null = null) => ({
  id: `automation:alpha:${id}`,
  source: { kind: 'automation', projectId: 'alpha', automationId: id, automationKind: 'schedule' },
  managerId: 'm1',
  goalId,
  name,
  enabled: true,
  pausedWithGoal: false,
  trigger: { kind: 'schedule', schedules: [{ type: 'daily', at: '03:00' }], label: 'Every day at 03:00' },
  target: { kind: 'run-task', projectId: 'alpha', workflow: 'quick-task', prompt: 'check', prepareMode: 'script' },
  reportMode: 'failure',
  runs: [],
  week: WEEK,
}) as unknown as ReadModelRoutine
const goals = [{ id: 'g1', title: 'Synthetic goal', done: false }]
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/**
 * The real list's shape: a routine in no goal shows the picker, one in a goal (or moving into
 * one) does not, so the optimistic move unmounts `AddToGoal` as the page does.
 */
let listActions: RoutineActions
function List() {
  const data = useWorkspaceRoutines(workspace)
  const actions = useRoutineActions(workspace)
  listActions = actions
  return (
    <ul>
      {data.routines.map((routine) => (
        <li key={routine.id} data-testid={routine.id}>
          {routine.title}: {routine.goalId ?? 'none'}{routine.goalMove ? ' · adding' : ''}
          {routine.goalId === null ? <AddToGoal routine={routine} goals={goals} actions={actions} /> : null}
        </li>
      ))}
    </ul>
  )
}

/** The server: its routine list, and each link's answer, held until the test releases it. */
let served: ReadModelRoutine[]
let links: Map<string, { resolve: (response: Response) => void }>
let routineReads: number
let holdReads: boolean
let offline: boolean
beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })
beforeEach(() => {
  toasts.length = 0
  links = new Map()
  routineReads = 0
  holdReads = false
  offline = false
  served = [automation('a1', 'Nightly gate'), automation('a2', 'Weekly sweep')]
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const method = (input instanceof Request ? input.method : init?.method) ?? 'GET'
    if (offline && method !== 'GET') throw new TypeError('Failed to fetch')
    if (method === 'DELETE') return json({ goal: {} })
    if (method === 'POST' && url.includes('/goals/')) {
      if (offline) throw new TypeError('Failed to fetch')
      const body = JSON.parse(String(input instanceof Request ? await input.text() : init?.body)) as { automationId: string }
      return new Promise<Response>((resolve) => links.set(body.automationId, { resolve }))
    }
    if (url.includes('/routines')) { routineReads += 1; return holdReads ? new Promise<Response>(() => {}) : json({ routines: served }) }
    // A busy workspace's goal reads (git and PR state per goal) that never settle here.
    return new Promise<Response>(() => {})
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function view() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(goalQueryKeys.list(workspace.id), { goals: [{ id: 'g0', title: 'Old goal' }] })
  render(<QueryClientProvider client={client}><List /></QueryClientProvider>)
  return client
}
const row = (id: string) => screen.getByTestId(`automation:alpha:${id}`)
const pick = async (id: string, title: string) => {
  fireEvent.click(await within(await screen.findByTestId(`automation:alpha:${id}`)).findByRole('combobox', { name: `Add “${title}” to a goal` }))
  fireEvent.click(await screen.findByRole('option', { name: 'Synthetic goal' }))
  await waitFor(() => expect(links.has(id)).toBe(true))
}
const answer = (id: string, response: Response, goalId: string | null) => act(async () => {
  served = served.map((entry) => (entry.id === `automation:alpha:${id}` ? { ...entry, goalId } : entry))
  links.get(id)!.resolve(response)
})
const succeed = (id: string) => answer(id, json({ goal: {} }), 'g1')
const refuse = (id: string) => answer(id, json({ error: 'this manager is not connected to project alpha' }, 403), null)

describe('Add to goal for a project automation (item-86662e)', () => {
  it('moves the row at once and confirms without waiting on the goal reads', async () => {
    view()
    await pick('a1', 'Nightly gate')
    // The picker is gone with the move; the row says it is saving.
    expect(row('a1').textContent).toBe('Nightly gate: g1 · adding')
    expect(within(row('a1')).queryByRole('combobox')).toBeNull()
    await succeed('a1')
    // The goal list refetch never settles, and the toast does not wait for it.
    await waitFor(() => expect(toasts).toEqual([{ message: '“Nightly gate” is in “Synthetic goal”. The tasks it starts show there.' }]))
    expect(row('a1').textContent).toBe('Nightly gate: g1')
  })

  it('puts the row back, says why and re-enables the picker when the link fails', async () => {
    view()
    await pick('a1', 'Nightly gate')
    await refuse('a1')
    await waitFor(() => expect(toasts).toEqual([{ message: expect.stringContaining('not connected to project alpha'), tone: 'danger' }]))
    const picker = within(row('a1')).getByRole('combobox', { name: 'Add “Nightly gate” to a goal' })
    expect(picker.hasAttribute('disabled')).toBe(false)
    expect(picker.textContent).toContain('Add to goal…')
  })

  it('rolls back only the failed row: another row’s move and the rest of the list stay', async () => {
    view()
    await pick('a1', 'Nightly gate')
    await pick('a2', 'Weekly sweep')
    await succeed('a2')
    await waitFor(() => expect(row('a2').textContent).toBe('Weekly sweep: g1'))
    // No refetch heals the list afterwards: what the rollback leaves is what shows.
    holdReads = true
    await refuse('a1')
    await waitFor(() => expect(toasts.map((toast) => toast.tone ?? 'ok')).toEqual(['ok', 'danger']))
    expect(row('a2').textContent).toBe('Weekly sweep: g1')
    expect(row('a1').textContent).toContain('Nightly gate: none')
  })

  it('keeps a saving row moved through a refetch, so no second pick can link it twice', async () => {
    const client = view()
    await pick('a1', 'Nightly gate')
    const before = routineReads
    // An SSE or focus refetch lands mid-save with the server still answering "no goal".
    await act(async () => { await client.invalidateQueries({ queryKey: goalQueryKeys.routines(workspace.id) }) })
    await waitFor(() => expect(routineReads).toBeGreaterThan(before))
    expect(row('a1').textContent).toBe('Nightly gate: g1 · adding')
    expect(within(row('a1')).queryByRole('combobox')).toBeNull()
    await succeed('a1')
    await waitFor(() => expect(row('a1').textContent).toBe('Nightly gate: g1'))
    expect(links.size).toBe(1)
  })
})

describe('Goal moves that cannot finish (item-86662e)', () => {
  it('fails fast offline instead of pausing: the row comes back with a toast', async () => {
    view()
    const picker = await within(await screen.findByTestId('automation:alpha:a1')).findByRole('combobox', { name: 'Add “Nightly gate” to a goal' })
    act(() => onlineManager.setOnline(false))
    offline = true
    try {
      fireEvent.click(picker)
      fireEvent.click(await screen.findByRole('option', { name: 'Synthetic goal' }))
      await waitFor(() => expect(toasts).toEqual([{ message: expect.any(String), tone: 'danger' }]))
      expect(row('a1').textContent).toContain('Nightly gate: none')
      expect(within(row('a1')).getByRole('combobox').hasAttribute('disabled')).toBe(false)
    } finally {
      act(() => onlineManager.setOnline(true))
    }
  })

  it('shows a routine that left its goal but could not join the next one in no goal, and says so', async () => {
    served = [automation('a1', 'Nightly gate', 'g0')]
    view()
    await waitFor(() => expect(row('a1').textContent).toBe('Nightly gate: g0'))
    let moved!: Promise<unknown>
    act(() => { moved = listActions.setGoal(routineFromReadModel(served[0]!, workspace, new Map()), 'g1').then(() => null, (error: unknown) => error) })
    await waitFor(() => expect(links.has('a1')).toBe(true))
    holdReads = true
    await act(async () => links.get('a1')!.resolve(json({ error: 'goal is archived' }, 409)))
    const failure = await moved
    expect(String(failure)).toMatch(/left “Old goal” but could not join the new one.*goal is archived/)
    expect((failure as Error).cause).toBeInstanceOf(Error)
    await waitFor(() => expect(row('a1').textContent).toContain('Nightly gate: none'))
  })

  it('fails a pause fast offline, so busy does not stay on', async () => {
    view()
    await waitFor(() => expect(row('a1').textContent).toContain('Nightly gate: none'))
    act(() => onlineManager.setOnline(false))
    offline = true
    try {
      let paused!: Promise<unknown>
      act(() => { paused = listActions.setOn(routineFromReadModel(served[0]!, workspace, new Map()), false).then(() => null, (error: unknown) => error) })
      expect(await paused).toBeInstanceOf(Error)
      await waitFor(() => expect(listActions.busy).toBe(false))
    } finally {
      act(() => onlineManager.setOnline(true))
    }
  })

  it('reads Moving…, not Adding, while a routine leaves its goal, and keeps the picker off', () => {
    const leaving = { ...routineFromReadModel(automation('a1', 'Nightly gate'), workspace, new Map()), goalMove: { goalId: null } }
    render(<AddToGoal routine={leaving} goals={goals} actions={{ busy: false, setGoal: vi.fn() } as unknown as RoutineActions} />)
    const picker = screen.getByRole('combobox', { name: 'Add “Nightly gate” to a goal' })
    expect(picker.textContent).toBe('Moving…')
    expect(picker.hasAttribute('disabled')).toBe(true)
  })
})

describe('Attach routines dialog while it saves (item-86662e)', () => {
  afterEach(cleanup)

  it('holds Add and every Connect button until the whole attach settles', async () => {
    let finish!: () => void
    const setGoal = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    const onConnect = vi.fn()
    const routines = [routineFromReadModel(automation('a1', 'Nightly gate'), workspace, new Map())]
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AttachRoutinesDialog open onOpenChange={() => {}} goalId="g1" goalTitle="Synthetic goal" routines={routines} suggested
          actions={{ busy: false, setGoal } as unknown as RoutineActions}
          outside={[{ key: 'beta:b1', title: 'Outside sweep', projectId: 'beta', project: 'beta' }]}
          outsideEmpty={[{ projectId: 'gamma', project: 'gamma' }]}
          onConnect={onConnect} />
      </QueryClientProvider>,
    )
    const confirm = document.querySelector('[data-slot="goal-routine-attach-confirm"]') as HTMLButtonElement
    fireEvent.click(confirm)
    await waitFor(() => expect(setGoal).toHaveBeenCalledTimes(1))
    expect(confirm.disabled).toBe(true)
    const connects = [...document.querySelectorAll('[data-slot="goal-routine-attach-connect"]')] as HTMLButtonElement[]
    expect(connects).toHaveLength(2)
    expect(connects.every((button) => button.disabled)).toBe(true)
    fireEvent.click(confirm)
    expect(setGoal).toHaveBeenCalledTimes(1)
    await act(async () => finish())
    await waitFor(() => expect(toasts).toContainEqual({ message: '“Nightly gate” is in “Synthetic goal”.' }))
    expect(setGoal).toHaveBeenCalledTimes(1)
  })
})
