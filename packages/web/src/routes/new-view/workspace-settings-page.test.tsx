import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { managerFixture } from '@/routes/manager/manager-fixtures'

import { NewViewPhoneProvider } from './new-view-shell'
import { WorkspaceSettingsPage } from './workspace-settings-page'

vi.mock('@/api/goals', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useWorkspaceRoutines: () => ({ data: { routines: [] } }),
}))

const updateMutate = vi.hoisted(() => vi.fn())
vi.mock('@/api/managers', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useUpdateManager: () => ({ mutate: updateMutate, mutateAsync: vi.fn(), isPending: false }),
  useDeleteManager: () => ({ mutate: vi.fn(), isPending: false }),
}))

vi.mock('@/api/queries', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useProjects: () => ({ data: { bootProject: 'cezar', projects: [] } }),
}))

vi.mock('@/routes/manager/manager-agent-dialog', () => ({
  ManagerAgentDialog: ({ focusAccount, onClose }: { focusAccount?: boolean; onClose: () => void }) =>
    <button onClick={onClose}>{focusAccount ? 'Close focused account picker' : 'Close agent dialog'}</button>,
}))
vi.mock('@/routes/manager/manager-memory', () => ({ MemoryDialog: () => null }))
vi.mock('./use-workspace-workflows', () => ({
  useWorkspaceWorkflows: () => ({ groups: [], loading: false }),
  resolveWorkspaceProjects: () => [],
}))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

it('opens the focused account picker directly from the usage-limit notice link', () => {
  const workspace = managerFixture({ id: 'ws1', name: 'Delivery' })
  const qc = new QueryClient()
  render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/ws/ws1/settings?agent=pick#agent']}>
        <WorkspaceSettingsPage workspace={workspace} />
      </MemoryRouter>
    </QueryClientProvider>,
  )

  fireEvent.click(screen.getByRole('button', { name: 'Close focused account picker' }))
  expect(screen.queryByRole('button', { name: 'Close focused account picker' })).toBeNull()
})

describe('WorkspaceSettingsPage (no Checks row guard)', () => {
  for (const phone of [false, true] as const) {
    it(`never renders the Checks row, Check now button, or check interval select (${phone ? 'phone' : 'desktop'})`, () => {
      const workspace = managerFixture({ id: 'ws1', name: 'Delivery', cronMinutes: 15 })
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      render(
        <QueryClientProvider client={qc}>
          <MemoryRouter initialEntries={['/ws/ws1/settings']}>
            <NewViewPhoneProvider value={phone}>
              <WorkspaceSettingsPage workspace={workspace} />
            </NewViewPhoneProvider>
          </MemoryRouter>
        </QueryClientProvider>,
      )

      expect(screen.queryByText('Checks')).toBeNull()
      expect(screen.queryByRole('button', { name: /Check now/i })).toBeNull()
      expect(screen.queryByLabelText(/Check every/i)).toBeNull()
      expect(document.getElementById('checks')).toBeNull()
    })
  }
})

describe('WorkspaceSettingsPage Add repo (item-5b4756)', () => {
  it('offers Add repo under Projects, opening the folder, clone and new-project choices', async () => {
    const workspace = managerFixture({ id: 'ws1', name: 'Delivery' })
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={qc}>
        <MemoryRouter initialEntries={['/ws/ws1/settings']}>
          <WorkspaceSettingsPage workspace={workspace} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const button = document.querySelector<HTMLButtonElement>('#projects [data-slot="nv-settings-add-repo"]')
    expect(button?.textContent).toBe('Add repo')
    fireEvent.pointerDown(button!, { button: 0, ctrlKey: false })
    expect(await screen.findByText('Add a repo to Delivery')).toBeTruthy()
    for (const slot of ['add-project-local', 'add-project-clone', 'add-project-create']) {
      expect(document.querySelector(`[data-slot="${slot}"]`)).not.toBeNull()
    }
  })
})

describe('WorkspaceSettingsPage Merges', () => {
  const renderWith = (mergeProposals?: 'card' | 'chip' | 'off' | 'auto', mergeWithoutReview?: boolean) => {
    const workspace = managerFixture({ id: 'ws1', name: 'Delivery', ...(mergeProposals ? { mergeProposals } : {}), ...(mergeWithoutReview !== undefined ? { mergeWithoutReview } : {}) })
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={['/ws/ws1/settings']}>
          <WorkspaceSettingsPage workspace={workspace} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }

  it('offers the three modes, Ask first by default, and saves Merge automatically', () => {
    renderWith()
    const group = screen.getByRole('radiogroup', { name: 'Merges' })
    const radios = Array.from(group.querySelectorAll<HTMLInputElement>('input[type="radio"]'))
    expect(radios.map((radio) => radio.value)).toEqual(['off', 'card', 'auto'])
    expect(radios.find((radio) => radio.checked)?.value).toBe('card')
    fireEvent.click(screen.getByRole('radio', { name: /Merge automatically/ }))
    expect(updateMutate).toHaveBeenCalledWith({ mergeProposals: 'auto' }, expect.anything())
  })

  it('offers merging without a review only under Merge automatically, off by default', () => {
    renderWith('card')
    expect(document.querySelector('[data-slot="merge-without-review"]')).toBeNull()
    cleanup()
    renderWith('auto')
    const box = screen.getByRole('checkbox', { name: /Merge without a review approval/ }) as HTMLInputElement
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    expect(updateMutate).toHaveBeenCalledWith({ mergeWithoutReview: true }, expect.anything())
  })

  it('offers waiting for checks under Ask first and Merge automatically, off by default', () => {
    renderWith('off')
    expect(document.querySelector('[data-slot="merge-wait-for-checks"]')).toBeNull()
    cleanup()
    renderWith('card')
    const box = screen.getByRole('checkbox', { name: /Wait for checks to finish/ }) as HTMLInputElement
    expect(box.checked).toBe(false)
    fireEvent.click(box)
    expect(updateMutate).toHaveBeenCalledWith({ mergeWaitForChecks: true }, expect.anything())
    cleanup()
    renderWith('auto')
    expect(screen.getByRole('checkbox', { name: /Wait for checks to finish/ })).toBeTruthy()
  })

  it.each([['chip', 'card'], ['auto', 'auto'], ['off', 'off']] as const)('shows a stored %s as %s', (stored, shown) => {
    renderWith(stored)
    expect(document.querySelector<HTMLInputElement>('input[name="merge-mode"]:checked')?.value).toBe(shown)
  })
})
