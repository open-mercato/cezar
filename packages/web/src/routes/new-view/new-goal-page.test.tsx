import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { writeChatDraft } from '@/lib/chat-drafts'

import { NewGoalPage } from './new-goal-page'
import { NewViewPhoneProvider } from './new-view-shell'
import type { NewGoalDraftState } from './paths'

const api = vi.hoisted(() => ({
  createGoal: vi.fn(),
  sendGoalMessage: vi.fn(),
  updateManager: vi.fn(),
  linkRoutine: vi.fn(),
}))

vi.mock('@/api/goals', () => ({
  createGoal: api.createGoal,
  sendGoalMessage: api.sendGoalMessage,
  linkRoutineToGoal: api.linkRoutine,
  goalQueryKeys: {
    list: (id: string) => ['goals', id],
    messages: (id: string, goalId: string) => ['goals', id, goalId, 'messages'],
  },
}))
vi.mock('@/api/managers', () => ({
  MANAGER_SEND_TIMEOUT_MS: 30_000,
  useUpdateManager: () => ({ mutateAsync: api.updateManager }),
}))
vi.mock('@/api/queries', () => ({
  useProjects: () => ({ data: { projects: [{ id: 'shop', name: 'Shop' }] } }),
}))

const job = { id: 'j1', name: 'Check stock', prompt: 'Check stock', everyMinutes: 1440, enabled: true }
const workspace = { id: 'delivery', name: 'Delivery', jobs: [job], connectedProjectIds: ['shop', 'inventory'] } as ManagerSummary
const goal = { id: 'checkout', title: 'Improve checkout' }
const recoveryKey = (workspaceId: string) => `goal-first-message:${workspaceId}:new-goal`

function openPage(ws = workspace, search = '', state?: NewGoalDraftState, phone = false) {
  const queryClient = new QueryClient()
  return render(
    <QueryClientProvider client={queryClient}>
      <NewViewPhoneProvider value={phone}>
        <MemoryRouter initialEntries={[{ pathname: `/ws/${ws.id}/goals/new`, search, state }]}>
          <Routes>
            <Route path="/ws/:id/goals/new" element={<NewGoalPage workspace={ws} />} />
            <Route path="/ws/:id/goals/checkout" element={<h2>Checkout chat</h2>} />
            <Route path="/ws/:id/goals" element={<h2>Goals list</h2>} />
            <Route path="/ws/:id/chat" element={<h2>Workspace chat</h2>} />
          </Routes>
        </MemoryRouter>
      </NewViewPhoneProvider>
    </QueryClientProvider>,
  )
}

describe('Cancel', () => {
  it.each([[false, 'Workspace chat'], [true, 'Goals list']])('returns to the workspace (phone=%s)', (phone, page) => {
    openPage(workspace, '', undefined, phone)
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByRole('heading', { name: page })).toBeTruthy()
  })
})

afterEach(() => {
  cleanup()
  vi.resetAllMocks()
  localStorage.clear()
})

describe('the new goal’s first message', () => {
  it('starts new goal routines with all days and saves the chosen days without changing existing schedules', async () => {
    const scheduled = { ...job, schedules: [{ type: 'weekdays' as const, hour: 7 }], timeZone: 'Europe/Warsaw' }
    api.createGoal.mockResolvedValue({ goal })
    api.updateManager.mockResolvedValue({ jobs: [scheduled, { id: 'new-job' }] })
    api.linkRoutine.mockResolvedValue({})
    api.sendGoalMessage.mockResolvedValue({})
    openPage({ ...workspace, jobs: [scheduled] })
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: 'Count sample items' } })
    fireEvent.click(screen.getByRole('radio', { name: 'Recurring' }))
    fireEvent.click(screen.getByText('Every day at 09:00', { selector: 'summary' }))
    const days = within(screen.getByRole('group', { name: 'Days of the week' }))
    expect(days.getAllByRole('button', { pressed: true })).toHaveLength(7)
    fireEvent.click(screen.getByRole('button', { name: 'weekdays' }))
    for (const day of ['Tuesday', 'Thursday', 'Friday']) fireEvent.click(days.getByRole('button', { name: day }))
    expect(screen.queryByRole('button', { name: 'Save schedule' })).toBeNull()
    fireEvent.change(screen.getByLabelText('What the manager does each time'), { target: { value: 'Count items in the sample queue' } })
    fireEvent.click(screen.getByRole('button', { name: 'Create goal' }))
    await screen.findByRole('heading', { name: 'Checkout chat' })
    expect(api.updateManager).toHaveBeenCalledExactlyOnceWith({ jobs: [scheduled, {
      name: 'Count items in the sample queue', prompt: 'Count items in the sample queue', enabled: true,
      everyMinutes: expect.any(Number), schedules: [{ type: 'cron', expr: '0 9 * * 1,3' }],
    }] })
  })

  it('sends the original Brief text when the adjusted goal is created', async () => {
    const text = '  Reduce checkout friction.\nKeep guest checkout.  '
    api.createGoal.mockResolvedValue({ goal })
    api.sendGoalMessage.mockResolvedValue({})
    openPage(workspace, `?${new URLSearchParams({ title: goal.title, kind: 'ongoing', purpose: text })}`)
    fireEvent.change(screen.getByLabelText(/^Done when/), { target: { value: 'The cart loads in 300 ms' } })
    fireEvent.click(screen.getByRole('button', { name: 'inventory' }))
    fireEvent.click(screen.getByRole('button', { name: 'Create goal' }))

    await screen.findByRole('heading', { name: 'Checkout chat' })
    expect(api.createGoal).toHaveBeenCalledExactlyOnceWith(workspace.id, {
      title: goal.title, kind: 'ongoing', purpose: `${text}\n\nDone when: The cart loads in 300 ms`, projects: ['shop'],
    })
    expect(api.sendGoalMessage).toHaveBeenCalledExactlyOnceWith(workspace.id, goal.id, {
      text, idempotencyKey: expect.stringMatching(/^[0-9a-f-]{36}$/),
    })
    expect(localStorage.length).toBe(0)
  })

  it('prefills the typed draft and preserves its complete original text when the purpose exceeds the goal limit', async () => {
    const text = `  Keep checkout ready\nRetain <details> & punctuation.\n${'Context '.repeat(280)}  `
    api.createGoal.mockResolvedValue({ goal })
    api.sendGoalMessage.mockResolvedValue({})
    openPage(workspace, '', { goalDraft: { title: goal.title, kind: 'ongoing', purpose: text } })
    expect((screen.getByLabelText('Goal') as HTMLInputElement).value).toBe(goal.title)
    expect(screen.getByRole('radio', { name: 'Recurring' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(screen.getByRole('button', { name: 'Create goal' }))
    await screen.findByRole('heading', { name: 'Checkout chat' })
    expect(api.createGoal).toHaveBeenCalledExactlyOnceWith(workspace.id, { title: goal.title, kind: 'ongoing', purpose: text.trim().slice(0, 2000) })
    expect(api.sendGoalMessage).toHaveBeenCalledExactlyOnceWith(workspace.id, goal.id, { text, idempotencyKey: expect.any(String) })
  })

  it('keeps the message after a failed send and retries without recreating the goal or its routine', async () => {
    const text = '  Improve  checkout  '
    api.createGoal.mockResolvedValue({ goal })
    api.updateManager.mockResolvedValue({ jobs: [job, { id: 'new-job' }] })
    api.linkRoutine.mockResolvedValue({})
    api.sendGoalMessage.mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({})

    const page = openPage()
    fireEvent.change(screen.getByLabelText('Goal'), { target: { value: text } })
    fireEvent.click(screen.getByRole('radio', { name: 'Recurring' }))
    fireEvent.change(screen.getByLabelText('What the manager does each time'), { target: { value: 'Measure speed' } })
    const create = screen.getByRole('button', { name: 'Create goal' })
    act(() => { fireEvent.click(create); fireEvent.click(create) })

    expect((await screen.findByRole('alert')).textContent).toContain('couldn’t confirm delivery')
    expect(screen.getByText('503')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.getByText(text, { normalizer: (value) => value }).textContent).toBe(text)
    page.unmount()
    openPage()
    const retry = screen.getByRole('button', { name: 'Retry' })
    act(() => { fireEvent.click(retry); fireEvent.click(retry) })

    await screen.findByRole('heading', { name: 'Checkout chat' })
    expect(api.createGoal).toHaveBeenCalledTimes(1)
    expect(api.updateManager).toHaveBeenCalledTimes(1)
    expect(api.linkRoutine).toHaveBeenCalledExactlyOnceWith(workspace.id, goal.id, { kind: 'manager-job', jobId: 'new-job' })
    expect(api.sendGoalMessage).toHaveBeenCalledTimes(2)
    expect(api.sendGoalMessage).toHaveBeenNthCalledWith(1, workspace.id, goal.id, { text, idempotencyKey: expect.any(String) })
    expect(api.sendGoalMessage.mock.calls[1]).toEqual(api.sendGoalMessage.mock.calls[0])
    expect(localStorage.length).toBe(0)
  })

  it('recovers a saved send after a reload of its own workspace', async () => {
    const id = 'restored-workspace'
    const pending = { goalId: goal.id, title: goal.title, text: 'Keep guest checkout.\nDo not require an account.', idempotencyKey: '81b71648-db37-4390-9fc9-d97e6d147baf' }
    writeChatDraft(recoveryKey(id), JSON.stringify(pending))
    api.sendGoalMessage.mockResolvedValue({})
    const other = openPage()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    other.unmount()

    openPage({ ...workspace, id })
    expect(screen.getByText(goal.title, { exact: true }).nextElementSibling?.textContent).toBe(pending.text)
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await screen.findByRole('heading', { name: 'Checkout chat' })
    expect(api.createGoal).not.toHaveBeenCalled()
    expect(api.sendGoalMessage).toHaveBeenCalledExactlyOnceWith(id, goal.id, { text: pending.text, idempotencyKey: pending.idempotencyKey })
    expect(localStorage.length).toBe(0)
  })
})
