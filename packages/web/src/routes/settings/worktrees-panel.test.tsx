import { QueryClientProvider, focusManager } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router'

import { createQueryClient } from '@/api/query-client'
import { WORKTREE_SIZE_POLL_MS } from '@/api/queries'
import type { WorktreesResponse, WorktreeLifecycleSummary } from '@open-mercato/cezar-api-client'
import { Toaster, resetToasts } from '@/components/ui/toaster'
import { WorktreesPanel } from './worktrees-panel'

/**
 * Settings → Resources: the worktrees management panel (#483). Renders rows,
 * per-row Delete and "Reclaim now" call their routes (behind a confirm), and the
 * empty state shows when there is nothing on disk.
 */

let requests: Array<{ method: string; url: string }> = []

function serve(data: WorktreesResponse, managed: WorktreeLifecycleSummary[] = []) {
  requests = []
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      requests.push({ method, url })
      if (url === '/api/v1/worktrees' && method === 'GET') return json(data)
      if (url.startsWith('/api/v1/worktree-lifecycle?')) return json({worktrees: managed})
      if (url === '/api/v1/worktree-lifecycle/operations' && method === 'POST') return json({operation: {id: 'cccccccc-3333-4333-8333-cccccccccccc', state: 'queued'}})
      if (url === '/api/v1/worktrees/reclaim' && method === 'POST') return json({ reclaimed: ['r1'] })
      if (/\/api\/v1\/runs\/.+\/remove-worktree$/.test(url) && method === 'POST') return json({ removed: true })
      return new Promise<never>(() => {})
    }),
  )
}

function renderPanel() {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter><WorktreesPanel /><Toaster /></MemoryRouter>
    </QueryClientProvider>,
  )
}

const rows = () => document.querySelectorAll('[data-slot="worktree-row"]')
const posts = (match: RegExp) => requests.filter((r) => r.method === 'POST' && match.test(r.url))
const confirmButton = () => document.querySelector<HTMLButtonElement>('[data-action="worktrees-confirm"]')

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const sample: WorktreesResponse = {
  worktrees: [
    {
      runId: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa',
      title: 'fix the login bug',
      status: 'done',
      branch: 'cez/aaaaaaaa',
      sizeBytes: 5 * 1024 * 1024,
      finishedAt: '2026-07-01T00:00:00Z',
      lastActivityAt: '2026-07-01T00:00:00.000Z',
      reclaimable: true,
    },
    {
      runId: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb',
      title: 'review dialog',
      status: 'review',
      branch: 'cez/bbbbbbbb',
      sizeBytes: null,
      finishedAt: null,
      lastActivityAt: '2026-07-02T00:00:00.000Z',
      reclaimable: false,
    },
  ],
  totalBytes: null,
  keep: 10,
  idleDays: 7,
}

describe('Settings → Resources: worktrees panel (#483)', () => {
  it('renders a row per worktree with size (or — when unavailable) and the keep footer', async () => {
    serve(sample)
    renderPanel()
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(document.body.textContent).toContain('fix the login bug')
    expect(document.body.textContent).toContain('5 MB')
    // Null size degrades to an em dash; null total degrades the footer.
    expect(document.querySelector('[data-slot="worktrees-footer"]')?.textContent).toContain('keeping the last 10')
    expect(document.querySelector('[data-slot="worktrees-footer"]')?.textContent).toContain('size unavailable')
  })

  it('does not refetch on window focus, so focusing the cockpit starts no new du burst', async () => {
    serve({ ...sample, worktrees: [sample.worktrees[0]!], totalBytes: 5 * 1024 * 1024 })
    renderPanel()
    await waitFor(() => expect(rows()).toHaveLength(1))
    act(() => {
      focusManager.setFocused(false)
      focusManager.setFocused(true)
    })
    await new Promise((resolve) => setTimeout(resolve, 20))
    act(() => focusManager.setFocused(undefined))
    expect(requests.filter((r) => r.method === 'GET' && r.url === '/api/v1/worktrees')).toHaveLength(1)
  })

  describe('size polling', () => {
    const gets = () => requests.filter((r) => r.method === 'GET' && r.url === '/api/v1/worktrees').length
    const measuring: WorktreesResponse = { ...sample, sizesPending: true }

    afterEach(() => vi.useRealTimers())

    it('polls while the server is still measuring, then fills the sizes in', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      serve(measuring)
      renderPanel()
      await waitFor(() => expect(rows()).toHaveLength(2))
      serve({ ...sample, worktrees: sample.worktrees.map((w) => ({ ...w, sizeBytes: 1024 * 1024 })), totalBytes: 2 * 1024 * 1024 })
      await act(() => vi.advanceTimersByTimeAsync(WORKTREE_SIZE_POLL_MS + 100))
      await waitFor(() => expect(document.body.textContent).toContain('2 MB'))
    })

    it('does not poll when sizes stay null and nothing is measuring (no du, e.g. Windows)', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      serve(sample)
      renderPanel()
      await waitFor(() => expect(rows()).toHaveLength(2))
      await act(() => vi.advanceTimersByTimeAsync(WORKTREE_SIZE_POLL_MS * 4))
      expect(gets()).toBe(1)
    })

    it('stops polling once the budget runs out, even if the server keeps measuring', async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      serve(measuring)
      renderPanel()
      await waitFor(() => expect(rows()).toHaveLength(2))
      await act(() => vi.advanceTimersByTimeAsync(20 * 60_000))
      const afterBudget = gets()
      expect(afterBudget).toBeGreaterThan(1)
      await act(() => vi.advanceTimersByTimeAsync(WORKTREE_SIZE_POLL_MS * 4))
      expect(gets()).toBe(afterBudget)
    })
  })

  it('Delete calls the per-run remove-worktree route (after confirming the dialog)', async () => {
    serve(sample)
    renderPanel()
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(document.querySelector('[data-action="worktree-delete"]')!)
    await waitFor(() => expect(confirmButton()).not.toBeNull())
    fireEvent.click(confirmButton()!)
    await waitFor(() => expect(posts(/\/remove-worktree$/)).toHaveLength(1))
  })

  it('Reclaim now calls the reclaim route (after confirming the dialog)', async () => {
    serve(sample)
    renderPanel()
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(document.querySelector('[data-action="worktrees-reclaim-now"]')!)
    await waitFor(() => expect(confirmButton()).not.toBeNull())
    fireEvent.click(confirmButton()!)
    await waitFor(() => expect(posts(/\/api\/v1\/worktrees\/reclaim$/)).toHaveLength(1))
  })

  it('does not call the route when the confirm dialog is dismissed', async () => {
    serve(sample)
    renderPanel()
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(document.querySelector('[data-action="worktrees-reclaim-now"]')!)
    await waitFor(() => expect(confirmButton()).not.toBeNull())
    // "Keep it" (AlertDialogCancel) closes without acting.
    fireEvent.click(document.querySelector('[data-slot="alert-dialog-cancel"]')!)
    await waitFor(() => expect(confirmButton()).toBeNull())
    expect(posts(/reclaim$|remove-worktree$/)).toHaveLength(0)
  })

  it('marks a worktree a running cezar uses as protected, with the reason, and disables its Delete', async () => {
    const reason = 'selected as the active cezar version (desktop app / cezar link)'
    serve({ ...sample, worktrees: [{ ...sample.worktrees[0]!, reclaimable: false, inUse: reason }] })
    renderPanel()
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(document.querySelector('[data-slot="worktree-in-use"]')?.textContent).toBe(`Protected — ${reason}`)
    expect(document.querySelector('[data-slot="worktree-reclaimable"]')).toBeNull()
    expect(document.querySelector<HTMLButtonElement>('[data-action="worktree-delete"]')?.disabled).toBe(true)
  })

  it('shows the empty state when nothing is on disk', async () => {
    serve({ worktrees: [], totalBytes: 0, keep: 0, idleDays: 7 })
    renderPanel()
    await waitFor(() => expect(document.querySelector('[data-slot="worktrees-empty"]')).not.toBeNull())
    expect(document.querySelector('[data-slot="worktrees-footer"]')?.textContent).toContain('unlimited')
  })
})


describe('Worktrees lifecycle management', () => {
  const managed: WorktreeLifecycleSummary = {
    worktreeId: 'dddddddd-4444-4444-8444-dddddddddddd', runId: sample.worktrees[0]!.runId,
    task: {id: sample.worktrees[0]!.runId, title: 'fix the login bug'}, worktreePath: '/project/.ai/cezar/worktrees/task',
    generation: 1, onDisk: true, prepared: true, needsAttention: false, autoCleanupSuppressed: false,
  }
  it('uses the operation API for a managed worktree and does not claim it is removed when queued', async () => {
    serve(sample, [managed]); renderPanel()
    await waitFor(() => expect(rows()).toHaveLength(2))
    fireEvent.click(document.querySelector('[data-action="worktree-delete"]')!)
    fireEvent.click(confirmButton()!)
    await waitFor(() => expect(posts(/worktree-lifecycle\/operations$/)).toHaveLength(1))
    expect(posts(/remove-worktree$/)).toHaveLength(0)
    expect(document.body.textContent).not.toContain('Worktree removed')
    expect(document.body.textContent).toContain('Cleanup requested')
  })
  it('retains independent orphan attention and suppression explanations without a task page', async () => {
    serve({worktrees: [], totalBytes: 0, keep: 10, idleDays: 7}, [{...managed, task: null, needsAttention: true, autoCleanupSuppressed: true, error: 'Lifecycle metadata is invalid; directory retained'}])
    renderPanel()
    await waitFor(() => expect(document.querySelector('[data-slot="lifecycle-worktree-row"]')).not.toBeNull())
    expect(document.body.textContent).toContain('Orphan worktree')
    expect(document.body.textContent).toContain('Cleanup needs attention')
    expect(document.body.textContent).toContain('Automatic cleanup is suppressed')
    expect(document.body.textContent).toContain('Lifecycle metadata is invalid')
    expect(document.body.textContent).not.toContain('Remove orphan worktree') // Unknown context has no force shortcut.
  })
})

describe('Worktrees panel: age retention (spec 2026-11-19-worktree-disk-usage)', () => {
  it('shows each row\'s last activity, the idle age in the footer and the total size', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-07-04T00:00:00.000Z'))
    serve({ ...sample, totalBytes: 3 * 1024 * 1024 * 1024 })
    renderPanel()
    await waitFor(() => expect(rows()).toHaveLength(2))
    const activity = [...document.querySelectorAll('[data-slot="worktree-last-activity"]')].map((cell) => cell.textContent)
    expect(activity).toEqual(['3d ago', '2d ago'])
    const footer = document.querySelector('[data-slot="worktrees-footer"]')?.textContent
    expect(footer).toContain('3.0 GB on disk')
    expect(footer).toContain('idle trees reclaimed after 7 days')
    vi.useRealTimers()
  })

  it('marks an idle in-review tree reclaimable and says so in the reclaim dialog', async () => {
    serve({ ...sample, worktrees: [{ ...sample.worktrees[1]!, reclaimable: true }] })
    renderPanel()
    await waitFor(() => expect(rows()).toHaveLength(1))
    expect(document.querySelector('[data-slot="worktree-reclaimable"]')).not.toBeNull()
    fireEvent.click(document.querySelector('[data-action="worktrees-reclaim-now"]')!)
    await waitFor(() => expect(confirmButton()).not.toBeNull())
    expect(document.body.textContent).toContain('in review and waiting included')
  })

  it('says the age limit is off when idleDays is 0', async () => {
    serve({ ...sample, idleDays: 0 })
    renderPanel()
    await waitFor(() => expect(rows()).toHaveLength(2))
    expect(document.querySelector('[data-slot="worktrees-footer"]')?.textContent).toContain('no idle age limit')
  })
})
