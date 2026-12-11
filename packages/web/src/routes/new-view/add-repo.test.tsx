import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { managerKeys } from '@/api/managers'
import { managerFixture } from '@/routes/manager/manager-fixtures'

const state = vi.hoisted(() => ({ mutate: vi.fn(), toast: vi.fn() }))

vi.mock('@/api/managers', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUpdateManager: () => ({ mutate: state.mutate, isPending: false }),
}))
vi.mock('@/components/ui/toaster', async (importOriginal) => ({ ...(await importOriginal<object>()), toast: state.toast }))

import { projectsWithRepo, useConnectAddedRepo, wantsAddRepo } from './add-repo'

afterEach(() => {
  cleanup()
  state.mutate.mockReset()
  state.toast.mockReset()
})

function hook(workspace: Parameters<typeof useConnectAddedRepo>[0], cached?: ReturnType<typeof managerFixture>) {
  const client = new QueryClient()
  if (cached) client.setQueryData(managerKeys.list, { managers: [cached] })
  const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
  return renderHook(() => useConnectAddedRepo(workspace), { wrapper }).result
}

describe('wantsAddRepo', () => {
  it('shows for a workspace without repos, whatever the draft says', () => {
    expect(wantsAddRepo('', 0)).toBe(true)
  })
  it('shows when the draft is about adding a repo', () => {
    for (const text of ['add the payments repo', 'Can you clone a repository for me', 'connect the docs project', 'open a new folder']) {
      expect(wantsAddRepo(text, 3)).toBe(true)
    }
  })
  it('stays out of the way otherwise, and before the projects answer', () => {
    expect(wantsAddRepo('fix the flaky checkout test', 3)).toBe(false)
    expect(wantsAddRepo('', undefined)).toBe(false)
    expect(wantsAddRepo('the repo is slow', 2)).toBe(false)
  })
})

describe('projectsWithRepo', () => {
  it('appends a new id, and leaves "all" and an already listed id alone', () => {
    expect(projectsWithRepo(['a'], 'b')).toEqual(['a', 'b'])
    expect(projectsWithRepo(['a', 'b'], 'b')).toBeNull()
    expect(projectsWithRepo('all', 'b')).toBeNull()
  })
})

describe('useConnectAddedRepo', () => {
  it('connects the repo to the workspace and confirms once saved', () => {
    const workspace = managerFixture({ id: 'ws1', name: 'Delivery', projects: ['storefront'] })
    const connect = hook(workspace)
    act(() => connect.current('payments', 'payments-ui'))
    expect(state.mutate).toHaveBeenCalledWith({ projects: ['storefront', 'payments'] }, expect.anything())
    expect(state.toast).not.toHaveBeenCalled()
    state.mutate.mock.calls[0]![1].onSuccess()
    expect(state.toast).toHaveBeenCalledWith('Added payments-ui to Delivery.')
  })

  it('patches from the freshest cached workspace, not the one captured at open', () => {
    const stale = managerFixture({ id: 'ws1', name: 'Delivery', projects: ['storefront'] })
    const fresh = managerFixture({ id: 'ws1', name: 'Delivery', projects: ['storefront', 'docs'] })
    const connect = hook(stale, fresh)
    act(() => connect.current('payments', 'payments-ui'))
    expect(state.mutate).toHaveBeenCalledWith({ projects: ['storefront', 'docs', 'payments'] }, expect.anything())
  })

  it('only confirms when the workspace already sees every project', () => {
    const connect = hook(managerFixture({ id: 'ws1', name: 'Delivery', projects: 'all' }))
    act(() => connect.current('payments', 'payments-ui'))
    expect(state.mutate).not.toHaveBeenCalled()
    expect(state.toast).toHaveBeenCalledWith('Added payments-ui to Delivery.')
  })

  it('says the repo was added but not connected when the patch fails', () => {
    const connect = hook(managerFixture({ id: 'ws1', name: 'Delivery', projects: ['storefront'] }))
    act(() => connect.current('payments', 'payments-ui'))
    state.mutate.mock.calls[0]![1].onError(new Error('locked'))
    expect(state.toast).toHaveBeenCalledWith('Added payments-ui, but could not connect it to Delivery: locked', { tone: 'danger' })
  })
})
