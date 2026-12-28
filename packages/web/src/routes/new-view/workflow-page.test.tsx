import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary, WorkflowCatalogEntry } from '@open-mercato/cezar-api-client'

const createWorkflowForProject = vi.fn()

vi.mock('@/api/client', async () => ({
  // `api/extensions` reads its routes from `cez` on import.
  cez: (await import('hono/client')).hc(''),
  createWorkflowForProject: (...args: unknown[]) => createWorkflowForProject(...args),
  deleteWorkflowForProject: vi.fn(),
  getSkillsForProject: vi.fn(async () => []),
  getWorkflowsForProject: vi.fn(async () => ({ workflows: [REVIEW] })),
}))
vi.mock('@/api/queries', () => ({
  useProjects: () => ({ data: { projects: [{ id: 'p1', name: 'repo', status: 'ok' }] } }),
  useRunsForProject: () => ({ data: [] }),
}))
vi.mock('@/api/goals', () => ({ useWorkspaceRoutines: () => ({ data: { routines: [] } }) }))

const REVIEW = {
  name: 'review',
  source: 'file',
  path: '.ai/cezar/workflows/review.yaml',
  description: 'Reviews a change',
  capabilities: { push: true, openPr: true, postToGithub: false },
  steps: [{ id: 'look', name: 'Look', prompt: '{{task}}' }],
} as unknown as WorkflowCatalogEntry

const WORKSPACE = { id: 'm1', name: 'Shop', projects: ['p1'], projectAccess: { p1: 'write' } } as unknown as ManagerSummary

afterEach(() => {
  cleanup()
  createWorkflowForProject.mockReset()
})

describe('WorkflowDetailPage', () => {
  it('leaves the editor after a save even when the URL does not change', async () => {
    const { WorkflowDetailPage } = await import('./workflow-page')
    createWorkflowForProject.mockResolvedValue({ name: 'review', path: '.ai/cezar/workflows/review.yaml' })
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/ws/m1/workflows/review?project=p1']}>
          <Routes>
            <Route path="/ws/:workspaceId/workflows/:workflowName" element={<WorkflowDetailPage workspace={WORKSPACE} mode="view" workflowName="review" />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    fireEvent.click(await screen.findByRole('button', { name: /edit/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'Save workflow' }))
    await waitFor(() => expect(createWorkflowForProject).toHaveBeenCalledTimes(1))
    expect(createWorkflowForProject.mock.calls[0]?.[0]).toBe('p1')
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Save workflow' })).toBeNull())
    expect(await screen.findByRole('button', { name: /edit/i })).toBeTruthy()
  })
})
