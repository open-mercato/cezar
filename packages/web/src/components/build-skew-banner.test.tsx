import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SelfUpdateStatus } from '@open-mercato/cezar-api-client'
import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import { BuildSkewBanner } from '@/components/build-skew-banner'
import { noteServerBuild, resetBuildIdentityForTest } from '@/lib/build-identity'
import * as buildIdentity from '@/lib/build-identity'

const restartCezar = vi.hoisted(() => vi.fn())
const cancelScheduledSelfUpdate = vi.hoisted(() => vi.fn())
const getSelfUpdate = vi.hoisted(() => vi.fn())
const getHealth = vi.hoisted(() => vi.fn())
vi.mock('@/api/client', async (original) => ({
  ...(await original<typeof import('@/api/client')>()),
  restartCezar,
  cancelScheduledSelfUpdate,
  getSelfUpdate,
  getHealth,
}))

/** `n` tasks a restart would interrupt. */
const working = (n: number) => [`${n} task${n === 1 ? '' : 's'}`]

const status: SelfUpdateStatus = {
  version: '0.21.0',
  installKind: 'managed',
  entry: '/home/u/.cezar/versions/current/node_modules/@open-mercato/cezar/dist/index.js',
  canSelfUpdate: true,
  channel: 'stable',
  restartMode: 'supervisor',
  latest: { stable: '0.21.0', nightly: null },
  updateAvailable: null,
  checkedAt: null,
  installed: [{ id: '0.21.0+local', version: '0.21.0', source: 'local', installedAt: '2026-11-15T08:00:00.000Z', active: true }],
  available: [],
  job: null,
  scheduled: null,
  activeRuns: 0,
  restartBlockers: [],
}

async function skew(disk: string, page: string, server: string) {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(`<meta name="cezar-build" content="${disk}">`)))
  resetBuildIdentityForTest(page)
  noteServerBuild(server)
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

function renderBanner(state?: SelfUpdateStatus, { localHandoff = true } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  if (state) client.setQueryData(workspaceQueryKeys.selfUpdate, state)
  client.setQueryData(queryKeys.health, { capabilities: { localHandoff } })
  getSelfUpdate.mockResolvedValue(state ?? { ...status, canSelfUpdate: false, installed: [] })
  return render(
    <QueryClientProvider client={client}>
      <BuildSkewBanner />
    </QueryClientProvider>,
  )
}

describe('BuildSkewBanner', () => {
  afterEach(() => {
    cleanup()
    resetBuildIdentityForTest(null)
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    vi.restoreAllMocks()
    vi.useRealTimers()
    sessionStorage.clear()
  })

  it('says New version ready with Refresh after an in-place web rebuild', async () => {
    resetBuildIdentityForTest('w1')
    noteServerBuild('w1', { web: 'w2', server: 'same' })
    renderBanner(status)
    expect(screen.getByRole('status').textContent).toContain('New version ready.')
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy()
  })

  it('says Restart to update, through the self-update restart, after an in-place server rebuild', async () => {
    restartCezar.mockResolvedValue({ ...status, job: { status: 'restarting', target: '0.21.0+local', startedAt: 'now', finishedAt: null, log: [] } })
    resetBuildIdentityForTest('w1')
    noteServerBuild('w1', { web: 'w2', server: 'changed' })
    renderBanner(status)
    expect(screen.getByRole('status').textContent).toContain('Restart to update.')
    expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    await waitFor(() => expect(restartCezar).toHaveBeenCalledWith({ whenIdle: false }))
  })

  it('renders nothing while the builds agree', () => {
    renderBanner(status)
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('offers the self-update restart, held until idle', async () => {
    restartCezar.mockResolvedValue({ ...status, activeRuns: 2, restartBlockers: working(2), scheduled: { target: '0.21.0+local', requestedAt: 'now' } })
    renderBanner({ ...status, activeRuns: 2, restartBlockers: working(2) })
    await skew('new', 'new', 'old')
    expect(screen.getByRole('status').textContent).toContain('Restart to update.')
    fireEvent.click(screen.getByRole('button', { name: 'Restart when idle' }))
    await waitFor(() => expect(restartCezar).toHaveBeenCalledWith({ whenIdle: true }))
    expect((await screen.findByText(/Waiting for 2 tasks to finish/)).textContent).toContain('New tasks wait until then')
  })

  it('names what a pending restart waits for, and offers Restart now and Cancel', async () => {
    const scheduled = { target: '0.21.0+local', requestedAt: 'now' }
    const blockers = ['1 task (CI watcher)', '1 manager (Ops)']
    restartCezar.mockResolvedValue({ ...status, scheduled: null, job: { status: 'restarting', target: scheduled.target, startedAt: 'now', finishedAt: 'now', log: [] } })
    cancelScheduledSelfUpdate.mockResolvedValue({ ...status, restartBlockers: blockers })
    renderBanner({ ...status, activeRuns: 1, restartBlockers: blockers, scheduled })
    await skew('new', 'new', 'old')
    expect(screen.getByRole('status').textContent).toContain('Waiting for 1 task (CI watcher) and 1 manager (Ops) to finish')

    fireEvent.click(screen.getByRole('button', { name: 'Restart now' }))
    await waitFor(() => expect(restartCezar).toHaveBeenCalledWith({ whenIdle: false }))
  })

  it('Cancel drops a pending restart', async () => {
    const scheduled = { target: '0.21.0+local', requestedAt: 'now' }
    const blockers = working(1)
    cancelScheduledSelfUpdate.mockResolvedValue({ ...status, restartBlockers: blockers })
    renderBanner({ ...status, activeRuns: 1, restartBlockers: blockers, scheduled })
    await skew('new', 'new', 'old')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(cancelScheduledSelfUpdate).toHaveBeenCalled())
    expect(await screen.findByRole('button', { name: 'Restart when idle' })).toBeTruthy()
  })

  it('names the command when this install cannot restart itself', async () => {
    renderBanner({ ...status, canSelfUpdate: false, installKind: 'global-npm' })
    await skew('new', 'new', 'old')
    expect(screen.getByRole('status').textContent).toContain('Stop cezar and start it again')
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('names the host command when hosted and this install cannot self-update', async () => {
    renderBanner({ ...status, canSelfUpdate: false, installed: [] }, { localHandoff: false })
    await skew('new', 'new', 'old')
    expect(screen.getByRole('status').textContent).toContain('Run cezar server-deploy on the host')
    expect(screen.queryByRole('button')).toBeNull()
    expect(restartCezar).not.toHaveBeenCalled()
  })

  it('offers Restart over the mobile relay (localHandoff=false) when the install is managed', async () => {
    restartCezar.mockResolvedValue({ ...status, job: { status: 'restarting', target: '0.21.0+local', startedAt: 'now', finishedAt: 'now', log: [] } })
    renderBanner(status, { localHandoff: false })
    await skew('new', 'new', 'old')
    fireEvent.click(screen.getByRole('button', { name: 'Restart' }))
    await waitFor(() => expect(restartCezar).toHaveBeenCalledWith({ whenIdle: false }))
  })

  it('suggests a reload and also offers Restart cezar on mobile when this page is the old one', async () => {
    restartCezar.mockResolvedValue({ ...status, job: { status: 'restarting', target: '0.21.0+local', startedAt: 'now', finishedAt: 'now', log: [] } })
    renderBanner(status, { localHandoff: false })
    await skew('new', 'old', 'new')
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Restart cezar' }))
    await waitFor(() => expect(restartCezar).toHaveBeenCalledWith({ whenIdle: false }))
    expect(screen.getByRole('status').textContent).toContain('Restarting…')
  })

  it('polls until the restarted server comes back and reloads the page', async () => {
    const reload = vi.fn()
    vi.stubGlobal('location', { ...window.location, reload })
    getHealth
      .mockRejectedValueOnce(new TypeError('down'))
      .mockResolvedValue({ version: '0.21.0' })
    getSelfUpdate.mockResolvedValue({ ...status, job: null })
    restartCezar.mockResolvedValue({ ...status, job: { status: 'running', target: '0.21.0+local', startedAt: 'now', finishedAt: null, log: [] } })

    renderBanner(status, { localHandoff: false })
    await skew('new', 'old', 'new')
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: 'Restart cezar' }))
    await act(() => vi.advanceTimersByTimeAsync(0))
    expect(screen.getByRole('status').textContent).toContain('Restarting…')
    await act(() => vi.advanceTimersByTimeAsync(1_500))
    expect(reload).not.toHaveBeenCalled()
    await act(() => vi.advanceTimersByTimeAsync(1_000))
    expect(screen.getByRole('status').textContent).toContain('Back — reloading…')
    await act(() => vi.advanceTimersByTimeAsync(400))
    expect(reload).toHaveBeenCalledOnce()
  })

  it('ignores repeated taps and offers retry after an offline error', async () => {
    renderBanner(status)
    await skew('new', 'old', 'new')
    let rejectAttempt: ((reason: Error) => void) | undefined
    const reload = vi.spyOn(buildIdentity, 'reloadUpdatedPage').mockImplementation(() => new Promise((_resolve, reject) => { rejectAttempt = reject }))
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    fireEvent.click(screen.getByRole('button', { name: 'Refreshing…' }))
    expect(reload).toHaveBeenCalledOnce()
    expect(screen.getByRole('button', { name: 'Refreshing…' }).hasAttribute('disabled')).toBe(true)
    await act(async () => rejectAttempt?.(new TypeError('offline')))
    expect(screen.getByRole('alert').textContent).toContain('Cannot reach cezar')
    reload.mockResolvedValueOnce()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    expect(reload).toHaveBeenCalledTimes(2)
  })

  it('recovers the button if navigation never finishes, without automatically reloading', async () => {
    renderBanner(status)
    await skew('new', 'old', 'new')
    vi.useFakeTimers()
    const reload = vi.spyOn(buildIdentity, 'reloadUpdatedPage').mockResolvedValue()
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await act(() => vi.advanceTimersByTimeAsync(30_000))
    expect(screen.getByRole('alert').textContent).toContain('Refresh did not finish')
    expect(screen.getByRole('button', { name: 'Refresh' }).hasAttribute('disabled')).toBe(false)
    expect(reload).toHaveBeenCalledOnce()
  })
})
