import { QueryClient, QueryClientProvider, useMutation } from '@tanstack/react-query'
import { act, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ManagerSummary } from '@open-mercato/cezar-api-client'

const api = vi.hoisted(() => ({ updateManager: vi.fn() }))
// The real hook calls its module's own `updateManager`, which a module mock cannot reach.
vi.mock('@/api/managers', () => ({
  useUpdateManager: (id: string) => useMutation({ mutationFn: (patch: unknown) => api.updateManager(id, patch) }),
}))
vi.mock('@/api/queries', () => ({
  useRunsIndex: () => ({ data: { runs: ['Search box', 'Search ranking', 'Search results'].map((title, i) => ({ id: `r${i}`, projectId: 'p', title, createdAt: '2026-12-01T00:00:00.000Z', status: 'done', archived: false })) } }),
  useProjects: () => ({ data: { projects: [{ id: 'p', name: 'Shop' }] } }),
}))
vi.mock('./workspace-index', () => ({
  useWorkspaceIndex: () => ({ workspaces: [], goals: new Map(), routines: new Map(), loading: false }),
  placeTasks: () => new Map(),
  placeOf: () => ({ workspace: { id: 'ws' } }),
}))

import { useWorkspaceHints } from './workspace-hint'

const LEGACY = 'cez-new-view-hints-dismissed:ws'
const keys = ['p/r0', 'p/r1', 'p/r2']
const workspace = (hints?: ManagerSummary['hints']) => ({ id: 'ws', name: 'Shop', ...(hints ? { hints } : {}) }) as ManagerSummary

function setup(ws: ManagerSummary) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useWorkspaceHints(ws), { wrapper })
}

describe('hint dismissals on the workspace record', () => {
  afterEach(() => {
    localStorage.clear()
    api.updateManager.mockReset()
  })

  it('hides a hint the record dismissed, with nothing written', () => {
    const { result } = setup(workspace({ dismissed: [keys] }))
    expect(result.current.hints).toEqual([])
    expect(api.updateManager).not.toHaveBeenCalled()
  })

  it('writes a dismissal to the record, not to this browser', async () => {
    api.updateManager.mockResolvedValue(workspace({ dismissed: [keys] }))
    const { result } = setup(workspace())
    expect(result.current.hints).toHaveLength(1)
    act(() => result.current.dismiss(result.current.hints[0]!))
    expect(result.current.hints).toEqual([])
    await waitFor(() => expect(api.updateManager).toHaveBeenCalledWith('ws', { hints: { dismissed: [keys] } }))
    expect(localStorage.getItem(LEGACY)).toBeNull()
  })

  it('moves an older browser copy to the record once, then removes it', async () => {
    localStorage.setItem(LEGACY, JSON.stringify([keys]))
    api.updateManager.mockResolvedValue(workspace({ dismissed: [['p/x'], keys] }))
    const { result } = setup(workspace({ dismissed: [['p/x']] }))
    expect(result.current.hints).toEqual([])
    await waitFor(() => expect(localStorage.getItem(LEGACY)).toBeNull())
    expect(api.updateManager).toHaveBeenCalledOnce()
    expect(api.updateManager).toHaveBeenCalledWith('ws', { hints: { dismissed: [['p/x'], keys] } })
  })

  it('keeps the browser copy when the move fails, to try again next visit', async () => {
    localStorage.setItem(LEGACY, JSON.stringify([keys]))
    api.updateManager.mockRejectedValue(new Error('offline'))
    setup(workspace())
    await waitFor(() => expect(api.updateManager).toHaveBeenCalledOnce())
    expect(localStorage.getItem(LEGACY)).not.toBeNull()
  })
})
