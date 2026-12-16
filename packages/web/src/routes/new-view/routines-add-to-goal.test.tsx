import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary, Routine as ReadModelRoutine } from '@open-mercato/cezar-api-client'

import { goalQueryKeys, useWorkspaceRoutines } from '@/api/goals'
import { AddToGoal } from './routines-page'
import { routineFromReadModel, useRoutineActions } from './routines-source'

const toasts = vi.hoisted(() => [] as Array<{ message: string; tone?: string }>)
vi.mock('@/components/ui/toaster', () => ({ toast: (message: string, opts: { tone?: string } = {}) => { toasts.push({ message, ...(opts.tone ? { tone: opts.tone } : {}) }); return 1 } }))

const workspace = { id: 'm1', name: 'Synthetic', jobs: [], connectedProjectIds: ['alpha'] } as unknown as ManagerSummary
const WEEK = { runs: 0, done: 0, nothing: 0, cancelled: 0, failed: 0, running: 0, queued: 0 }
const gate = {
  id: 'automation:alpha:a1',
  source: { kind: 'automation', projectId: 'alpha', automationId: 'a1', automationKind: 'schedule' },
  managerId: 'm1',
  goalId: null,
  name: 'Nightly gate',
  enabled: true,
  pausedWithGoal: false,
  trigger: { kind: 'schedule', schedules: [{ type: 'daily', at: '03:00' }], label: 'Every day at 03:00' },
  target: { kind: 'run-task', projectId: 'alpha', workflow: 'quick-task', prompt: 'check', prepareMode: 'script' },
  reportMode: 'failure',
  runs: [],
  week: WEEK,
} as unknown as ReadModelRoutine
const goals = [{ id: 'g1', title: 'Synthetic goal', done: false }]
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** The page's own wiring: the routine as the cache has it, the real actions, and the picker. */
function Row() {
  const actions = useRoutineActions(workspace)
  const read = useWorkspaceRoutines(workspace.id)
  const routine = read.data?.routines[0]
  if (!routine) return null
  return (
    <div>
      <p data-testid="goal">{routine.goalId ?? 'none'}</p>
      <AddToGoal routine={routineFromReadModel(routine, workspace, new Map())} goals={goals} actions={actions} />
    </div>
  )
}

let linkAnswer: () => Promise<Response>
let posts: Array<{ url: string; body: unknown }>
beforeAll(() => { Element.prototype.scrollIntoView = vi.fn() })
beforeEach(() => {
  toasts.length = 0
  posts = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input)
    const method = (input instanceof Request ? input.method : init?.method) ?? 'GET'
    if (method === 'POST') {
      posts.push({ url, body: JSON.parse(String(input instanceof Request ? await input.text() : init?.body)) })
      return linkAnswer()
    }
    if (url.includes('/routines')) return json({ routines: [gate] })
    // A busy workspace's goal reads (git and PR state per goal) that never settle here.
    return new Promise<Response>(() => {})
  }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

function view() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(goalQueryKeys.list(workspace.id), { goals: [] })
  render(<QueryClientProvider client={client}><Row /></QueryClientProvider>)
}
const pick = async () => {
  fireEvent.click(await screen.findByRole('combobox', { name: 'Add “Nightly gate” to a goal' }))
  fireEvent.click(await screen.findByRole('option', { name: 'Synthetic goal' }))
}

describe('Add to goal for a project automation (item-86662e)', () => {
  it('moves the row at once and confirms without waiting on the goal reads', async () => {
    let answer!: (response: Response) => void
    linkAnswer = () => new Promise((resolve) => { answer = resolve })
    view()
    await pick()
    // The row is already in the goal and only this picker says it is saving.
    await waitFor(() => expect(screen.getByTestId('goal').textContent).toBe('g1'))
    expect(screen.getByRole('combobox', { name: 'Add “Nightly gate” to a goal' }).textContent).toContain('Adding to Synthetic goal…')
    expect(posts).toEqual([{ url: expect.stringContaining('/workspace/managers/m1/goals/g1/routines'), body: { kind: 'automation', projectId: 'alpha', automationId: 'a1' } }])
    answer(json({ goal: {} }))
    // The goal list refetch never settles, and the toast does not wait for it.
    await waitFor(() => expect(toasts).toEqual([{ message: '“Nightly gate” is in “Synthetic goal”. The tasks it starts show there.' }]))
  })

  it('puts the row back, says why and re-enables the picker when the link fails', async () => {
    linkAnswer = async () => json({ error: 'this manager is not connected to project alpha' }, 403)
    view()
    await pick()
    await waitFor(() => expect(toasts).toEqual([{ message: expect.stringContaining('not connected to project alpha'), tone: 'danger' }]))
    expect(screen.getByTestId('goal').textContent).toBe('none')
    const picker = screen.getByRole('combobox', { name: 'Add “Nightly gate” to a goal' })
    await waitFor(() => expect(picker.hasAttribute('disabled')).toBe(false))
    expect(picker.textContent).toContain('Add to goal…')
  })
})
