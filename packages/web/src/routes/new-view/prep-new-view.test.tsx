import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { MigrationProposal, SetupPlanResponse, SortStateResponse } from '@open-mercato/cezar-api-client'

import { openPrepModal, PrepBanner, PrepNewViewDialog, setPrepModalOpen } from './prep-new-view'

const api = vi.hoisted(() => ({
  plan: { data: undefined } as { data?: SetupPlanResponse },
  sort: { data: undefined } as { data?: SortStateResponse },
  startSort: vi.fn(),
  applySort: vi.fn(),
  createManager: vi.fn(),
  switchView: vi.fn(),
}))

vi.mock('@/api/new-view-setup', () => ({
  useSetupPlan: () => api.plan,
  useSortState: () => api.sort,
  useStartSort: () => ({ mutateAsync: api.startSort, isPending: false }),
  useSortJobEvents: () => undefined,
  useApplySort: () => ({ mutateAsync: api.applySort, isPending: false }),
}))
vi.mock('@/api/managers', () => ({
  useCreateManager: () => ({ mutateAsync: api.createManager, isPending: false }),
}))
vi.mock('./view-preference', () => ({
  useSwitchView: () => api.switchView,
}))

const proposal: MigrationProposal = {
  version: 1,
  createdAt: '2026-12-01T12:00:00.000Z',
  updatedAt: '2026-12-01T12:00:00.000Z',
  source: 'ai',
  unsure: false,
  goals: [
    { id: 'g1', title: 'Ship checkout', why: '', sure: true, kind: 'once', managerId: 'm1', itemIds: ['task:shop/r1'] },
  ],
  items: [{
    id: 'task:shop/r1', kind: 'task', title: 'Checkout retry', projectId: 'shop', where: 'shop',
    taskState: 'in_progress', runId: 'r1', notSure: false, managerId: 'm1',
  }],
  earlier: 0,
}

const pendingPlan: SetupPlanResponse = {
  status: 'pending',
  found: { projects: [{ id: 'shop', name: 'shop', tasks: 1 }], tasks: 1, openTasks: 1, automations: 0, managers: 1, jobs: 0 },
  workspaces: [{ managerId: 'm1', name: 'Main', projects: 'all', memoryCount: 0, goalCount: 0, suggestions: [], workspaceRoutines: [] }],
  created: [],
}

beforeEach(() => {
  setPrepModalOpen(false)
  api.plan = { data: pendingPlan }
  api.sort = {
    data: {
      proposal: null,
      count: 42,
      earlier: 0,
      managers: 1,
      ai: {
        available: true,
        selectedAccountId: 'claude:second',
        accounts: [
          { id: 'claude:second', runner: 'claude', agentProfile: 'second', label: 'Claude · Second Co', model: 'opus', role: 'main', available: true },
        ],
      },
    },
  }
})

afterEach(() => {
  setPrepModalOpen(false)
  cleanup()
  vi.clearAllMocks()
})

function renderPrep() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PrepBanner />
        <PrepNewViewDialog />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('PrepNewViewDialog & PrepBanner', () => {
  it('opens over Classic, starts a background sort with the picked account, and closes cleanly', async () => {
    renderPrep()
    expect(document.querySelector('[data-slot="prep-modal"]')).toBeNull()
    openPrepModal()
    await waitFor(() => expect(document.querySelector('[data-slot="prep-modal"]')).toBeTruthy())
    expect(screen.getByText(/42 tasks and routines/)).toBeTruthy()
    fireEvent.click(document.querySelector('[data-slot="prep-start"]')!)
    expect(api.startSort).toHaveBeenCalledWith({ mode: 'ai', accountId: 'claude:second' })
  })

  it('shows the Classic ready banner and switches straight into the new view with no review step', async () => {
    api.sort = {
      data: {
        ...api.sort.data!,
        proposal,
        job: {
          status: 'ready',
          startedAt: '2026-12-01T12:00:00.000Z',
          finishedAt: '2026-12-01T12:01:00.000Z',
          readUpto: 42,
          readTotal: 42,
          parallel: 4,
          goals: [{ id: 'g1', title: 'Ship checkout', itemCount: 1 }],
          recentTitles: [],
          notes: [],
        },
      },
    }
    api.applySort.mockResolvedValueOnce({ created: [{ managerId: 'm1', goalId: 'g1', title: 'Ship checkout', kind: 'once', tasks: 1, routines: 0 }], skipped: 0 })
    renderPrep()
    const banner = document.querySelector('[data-slot="prep-banner-ready"]')!
    expect(banner.textContent).toContain('Your new view is ready.')
    fireEvent.click(document.querySelector('[data-slot="prep-banner-switch"]')!)
    await waitFor(() => expect(api.applySort).toHaveBeenCalledWith(undefined))
    expect(api.switchView).toHaveBeenCalledWith('new')
  })

  it('shows a prominent close-and-notify message, "Close, notify me" button, quiet account footer, and fires browser notifications on completion', async () => {
    const requestPermission = vi.fn().mockResolvedValue('granted')
    const constructed: Array<{ title: string; options?: NotificationOptions }> = []
    class FakeNotification {
      static permission: NotificationPermission = 'default'
      static requestPermission = requestPermission
      onclick: (() => void) | null = null
      close = vi.fn()
      constructor(title: string, options?: NotificationOptions) {
        constructed.push({ title, options })
      }
    }
    vi.stubGlobal('Notification', FakeNotification)
    try {
      api.sort = {
        data: {
          ...api.sort.data!,
          job: {
            status: 'running',
            startedAt: '2026-12-01T12:00:00.000Z',
            accountLabel: 'Claude · Second Co',
            model: 'opus',
            readUpto: 100,
            readTotal: 517,
            parallel: 4,
            goals: [{ id: 'g1', title: 'Ship checkout', itemCount: 12 }],
            recentTitles: ['Retry card payment'],
            notes: [],
          },
        },
      }
      const view = renderPrep()
      openPrepModal()
      await waitFor(() => expect(document.querySelector('[data-slot="prep-close-hint"]')).toBeTruthy())
      expect(document.querySelector('[data-slot="prep-close-hint"]')?.textContent).toContain('You can close this window and keep working')
      const footText = document.querySelector('[data-slot="srp-foot"]')?.textContent ?? ''
      expect(footText).toContain('on Claude · Second Co (opus)')
      expect(footText).not.toContain('You can close this')

      fireEvent.click(document.querySelector('[data-slot="prep-close-notify"]')!)
      expect(requestPermission).toHaveBeenCalledTimes(1)
      await waitFor(() => expect(document.querySelector('[data-slot="prep-modal"]')).toBeNull())

      // Grant permission and settle to ready: banner appears + browser Notification fires.
      FakeNotification.permission = 'granted'
      api.sort = {
        data: {
          ...api.sort.data!,
          proposal,
          job: {
            ...api.sort.data!.job!,
            status: 'ready',
            finishedAt: '2026-12-01T12:03:00.000Z',
          },
        },
      }
      view.rerender(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })}>
          <MemoryRouter>
            <PrepBanner />
            <PrepNewViewDialog />
          </MemoryRouter>
        </QueryClientProvider>,
      )
      await waitFor(() => expect(document.querySelector('[data-slot="prep-banner-ready"]')).toBeTruthy())
      expect(constructed).toHaveLength(1)
      expect(constructed[0]!.title).toBe('Your new view is ready')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('shows the Classic failure banner with account + reason and opens the modal on Try again', async () => {
    api.sort = {
      data: {
        ...api.sort.data!,
        job: {
          status: 'failed',
          startedAt: '2026-12-01T12:00:00.000Z',
          readUpto: 10,
          readTotal: 42,
          parallel: 4,
          goals: [],
          recentTitles: [],
          notes: [],
          failure: { accountLabel: 'Claude · Default', reason: 'Out of usage credits' },
        },
      },
    }
    renderPrep()
    const banner = document.querySelector('[data-slot="prep-banner-fail"]')!
    expect(banner.textContent).toContain('Claude · Default: Out of usage credits')
    fireEvent.click(document.querySelector('[data-slot="prep-banner-retry"]')!)
    await waitFor(() => expect(document.querySelector('[data-slot="prep-err"]')).toBeTruthy())
  })
  it('closes on Escape through the shared Dialog', async () => {
    renderPrep()
    openPrepModal()
    await waitFor(() => expect(document.querySelector('[data-slot="prep-modal"]')).toBeTruthy())
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })
    await waitFor(() => expect(document.querySelector('[data-slot="prep-modal"]')).toBeNull())
  })

  it('offers the by-project sort when a failed AI sort has no agent left to retry', async () => {
    api.sort = {
      data: {
        ...api.sort.data!,
        ai: { available: false, accounts: [] },
        job: {
          status: 'failed', readUpto: 0, readTotal: 42, parallel: 1, goals: [], recentTitles: [], notes: [],
          failure: { reason: 'No agent signed in' },
        },
      },
    }
    renderPrep()
    openPrepModal()
    await waitFor(() => expect(document.querySelector('[data-slot="prep-err"]')).toBeTruthy())
    expect((document.querySelector('[data-slot="prep-retry"]') as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(document.querySelector('[data-slot="prep-manual"]')!)
    expect(api.startSort).toHaveBeenCalledWith('project')
  })
})
