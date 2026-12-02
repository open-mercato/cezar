import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ProjectListEntry } from '@open-mercato/cezar-api-client'

import { GoalStep, workspaceNameFor } from './goal-step'

const api = vi.hoisted(() => ({
  createManager: vi.fn(),
  updateManager: vi.fn(),
  invalidate: vi.fn(),
  createGoal: vi.fn(),
  sendGoalMessage: vi.fn(),
  markFresh: vi.fn(),
  toast: vi.fn(),
}))

vi.mock('@/api/goals', () => ({ createGoal: api.createGoal, sendGoalMessage: api.sendGoalMessage }))
vi.mock('@/api/managers', () => ({
  managerKeys: { list: ['workspace', 'managers'] },
  updateManager: api.updateManager,
  useCreateManager: () => ({ mutateAsync: api.createManager, isPending: false }),
}))
vi.mock('@tanstack/react-query', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => ({ invalidateQueries: api.invalidate }),
}))
vi.mock('@/api/new-view-setup', () => ({
  useProjectBranches: () => ({ data: undefined, isPending: true }),
  useMarkSetupFresh: () => ({ mutateAsync: api.markFresh, isPending: false }),
}))
vi.mock('@/api/queries', () => ({
  useAgentProfiles: () => ({ data: undefined }),
  useGithubOwners: () => ({ data: { available: true } }),
  useProjects: () => ({ isPending: false, data: { projects: [project({ id: 'shop', name: 'shop' })], bootProject: 'shop' } }),
  useProviderStatus: () => ({ data: undefined }),
  useRegisterProject: () => ({ mutate: vi.fn() }),
  useRepoSuggestions: () => ({ data: { repos: [] }, isPending: false }),
  useWorkspaceConfig: () => ({ data: undefined }),
}))
vi.mock('@/components/add-account/add-account-dialog', () => ({ AddAccountDialog: () => null }))
vi.mock('@/components/ui/toaster', () => ({ toast: api.toast }))
vi.mock('@/components/add-project-menu', () => ({ AddProjectMenu: () => null }))
vi.mock('../new-view-shell', () => ({ useNewViewPhone: () => false, useNewViewSidebarMode: () => undefined }))

function project(over: Partial<ProjectListEntry> = {}): ProjectListEntry {
  return {
    id: 'p',
    name: 'p',
    root: '/home/me/p',
    addedAt: '2026-11-01T00:00:00.000Z',
    lastOpenedAt: '2026-11-01T00:00:00.000Z',
    source: 'local',
    status: 'ok',
    ...over,
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

const input = () => screen.getByLabelText('Describe one outcome') as HTMLTextAreaElement
const startButton = () => document.querySelector('[data-slot="first-go"]') as HTMLButtonElement

function renderStep() {
  const onDone = vi.fn()
  render(<GoalStep onAgents={vi.fn()} onGithub={vi.fn()} onDone={onDone} />)
  fireEvent.change(input(), { target: { value: 'Ship the checkout redesign' } })
  return { onDone }
}

beforeEach(() => {
  api.createGoal.mockResolvedValue({ goal: { id: 'g1', title: 'Ship the checkout redesign' } })
  api.sendGoalMessage.mockResolvedValue(undefined)
  api.markFresh.mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('GoalStep', () => {
  it('a double Enter, or a click while busy, makes one workspace', async () => {
    const manager = deferred<{ id: string; name: string }>()
    api.createManager.mockReturnValue(manager.promise)
    const { onDone } = renderStep()
    fireEvent.keyDown(input(), { key: 'Enter' })
    fireEvent.keyDown(input(), { key: 'Enter' })
    fireEvent.click(startButton())
    expect(api.createManager).toHaveBeenCalledTimes(1)
    await act(async () => manager.resolve({ id: 'm1', name: 'shop' }))
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(api.createGoal).toHaveBeenCalledTimes(1)
    expect(api.createManager.mock.calls[0]?.[0]).toMatchObject({ name: 'shop', projects: ['shop'], projectAccess: { shop: 'write' } })
  })

  it('a retry after the goal failed reuses the workspace it already made', async () => {
    api.createManager.mockResolvedValue({ id: 'm1', name: 'shop' })
    api.updateManager.mockResolvedValue({ id: 'm1', name: 'shop' })
    api.createGoal.mockRejectedValueOnce(new Error('Goal store is busy'))
    const { onDone } = renderStep()
    fireEvent.click(startButton())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Goal store is busy'))
    expect(onDone).not.toHaveBeenCalled()

    fireEvent.click(startButton())
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(api.createManager).toHaveBeenCalledTimes(1)
    expect(api.updateManager).toHaveBeenCalledTimes(1)
    expect(api.createGoal).toHaveBeenCalledTimes(2)
    expect(api.createGoal.mock.calls.map((call) => call[0])).toEqual(['m1', 'm1'])
    expect(onDone.mock.calls[0]?.[0]).toMatchObject({ workspaceId: 'm1', goalId: 'g1' })
  })
})

describe('GoalStep first message', () => {
  it('tells the user when their request did not reach the new goal chat, and still opens the goal', async () => {
    api.createManager.mockResolvedValue({ id: 'm1', name: 'shop' })
    api.sendGoalMessage.mockRejectedValueOnce(new Error('offline'))
    const { onDone } = renderStep()
    fireEvent.click(startButton())
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(api.toast).toHaveBeenCalledWith(expect.stringContaining('did not reach its chat'), { tone: 'danger' })
  })
})

describe('GoalStep retry', () => {
  it('brings the reused workspace up to what the form says now', async () => {
    api.createManager.mockResolvedValue({ id: 'm1', name: 'shop' })
    api.updateManager.mockResolvedValue({ id: 'm1', name: 'Renamed' })
    api.createGoal.mockRejectedValueOnce(new Error('Goal store is busy'))
    renderStep()
    fireEvent.click(startButton())
    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy())
    fireEvent.click(startButton())
    await waitFor(() => expect(api.updateManager).toHaveBeenCalledTimes(1))
    expect(api.updateManager.mock.calls[0]?.[0]).toBe('m1')
    expect(api.updateManager.mock.calls[0]?.[1]).toMatchObject({ name: 'shop', projects: ['shop'], projectAccess: { shop: 'write' }, projectBranches: {} })
    expect(api.invalidate).toHaveBeenCalledWith({ queryKey: ['workspace', 'managers'] })
  })
})

describe('workspaceNameFor', () => {
  const gh = (name: string, owner: string) => project({ id: name, name, repoUrl: `https://github.com/${owner}/${name}` })

  it('names an empty pick, one repository, and a shared owner', () => {
    expect(workspaceNameFor([])).toEqual({ name: 'My work', why: '' })
    expect(workspaceNameFor([gh('shop', 'acme')])).toEqual({ name: 'shop', why: 'from the repository' })
    expect(workspaceNameFor([gh('shop', 'acme'), gh('api', 'acme')])).toEqual({ name: 'acme', why: 'from the repositories’ owner' })
  })

  it('takes the owner of most of them, else the first repository', () => {
    expect(workspaceNameFor([gh('shop', 'acme'), gh('api', 'acme'), gh('blog', 'me')])).toEqual({ name: 'acme', why: 'from the owner of most of them' })
    expect(workspaceNameFor([gh('shop', 'acme'), gh('blog', 'me')])).toEqual({ name: 'shop', why: 'from the first repository' })
  })
})
