import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  workspaces: [] as { id: string; name: string; projects: 'all' | string[] }[],
  dialog: vi.fn(),
}))
vi.mock('@/api/queries', () => ({
  useProjects: () => ({ data: { projects: [{ id: 'shop', name: 'Storefront' }] } }),
  useProjectRun: () => ({ data: { id: 'r1', projectId: 'shop', title: 'Synthetic task', status: 'done' } }),
}))
vi.mock('./workspace-index', () => ({
  useWorkspaceIndex: () => ({ workspaces: mocks.workspaces, goals: new Map(), routines: new Map(), loading: false, confirmedEmpty: false }),
  placeTasks: () => new Map(),
  placeOf: () => ({ workspace: mocks.workspaces[0], goal: undefined }),
}))
vi.mock('./hand-off-dialog', async (original) => ({
  ...(await original<typeof import('./hand-off-dialog')>()),
  HandOffDialog: (props: { task?: { title: string; projectName: string } }) => {
    mocks.dialog(props.task)
    return props.task ? <p>Dialog for {props.task.title} in {props.task.projectName}</p> : null
  },
}))

import { TaskHandOffButton } from './task-hand-off'

afterEach(() => {
  cleanup()
  mocks.workspaces = []
})

describe('TaskHandOffButton', () => {
  it('is hidden while no other workspace can take the task', () => {
    mocks.workspaces = [{ id: 'home', name: 'Home', projects: 'all' }, { id: 'docs', name: 'Docs', projects: ['site'] }]
    render(<TaskHandOffButton projectId="shop" runId="r1" />)
    expect(screen.queryByRole('button', { name: /Hand off/ })).toBeNull()
  })

  it('opens the hand-off dialog for the task', () => {
    mocks.workspaces = [{ id: 'home', name: 'Home', projects: 'all' }, { id: 'ops', name: 'Ops', projects: ['shop'] }]
    render(<TaskHandOffButton projectId="shop" runId="r1" />)
    fireEvent.click(screen.getByRole('button', { name: /Hand off/ }))
    expect(screen.getByText('Dialog for Synthetic task in Storefront')).toBeTruthy()
  })
})
