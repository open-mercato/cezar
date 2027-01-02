import { QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { GlobalEventsProvider } from '@/api/global-events'
import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import { createQueryClient } from '@/api/query-client'
import type { WorkspaceConfigResponse } from '@open-mercato/cezar-api-client'
import { Toaster, resetToasts } from '@/components/ui/toaster'
import { AppRoutes } from '@/routes'
import { ThemeProvider } from '@/components/theme-provider'

/**
 * Global settings → Resources (step 3.5): `maxParallel` and `memoryLimitMb` moved out of the
 * per-repo config into `~/.cezar/config.json` (spec §"Resource governance" — they protect the
 * host, not a repo). What this pins is the store: every read and write goes to
 * `/api/v1/workspace/config`, and the per-repo `/api/v1/config` is never touched from here — a
 * regression there would silently re-introduce a value the engine no longer reads.
 *
 * The route contract itself (bounds, the semaphore refresh) is pinned server-side in
 * src/server/workspace-api.test.ts.
 */

let requests: Array<{ method: string; url: string; body?: unknown }> = []

function serve(
  resources: Partial<WorkspaceConfigResponse['resources']> = {},
  diskGuardOverride?: Record<string, unknown> | (() => Record<string, unknown>),
  reclaimPostHandler?: () => Response | Promise<Response>,
) {
  requests = []
  const state: WorkspaceConfigResponse = {
    branding: { name: 'cezar', logoUrl: null },
    computerName: 'Test Mac',
    agentDefaults: {},
    browseRoot: '~/',
    projectsDir: '~/cezar/projects',
    skillsAutoUpdate: null,
    effectiveSkillsAutoUpdate: true,
    orgSkillsRepos: [],
    systemPrompt: null,
    responseStyle: 'short',
    workStyle: 'lean',
    composerDefaults: {
      autonomous: null,
      worktree: null,
      inheritedAutonomous: 'source-dependent',
      inheritedWorktree: true,
    },
    resources: {
      maxParallel: 2,
      maxMonitoringSessions: 2,
      maxActiveWorktrees: 6,
      maxHeavyRuns: 2,
      idleTimeoutMinutes: 15,
      stallTimeoutMinutes: 10,
      monitoringWakeIntervalMinutes: null,
      autoResumeOnUsageLimit: true,
      autoReclaimOnLowDisk: true,
      memoryLimitMb: null,
      worktreeRetentionDefault: 10, worktreeIdleDaysDefault: 7, archivedTaskDeleteDaysDefault: 90, taskFinishDefault: 'stop', worktreeRemoveGraceHours: 24, runsKept: 300, automationRunsKept: 300, diskGuard: { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 },
      ...resources,
    },
  }
  const json = (payload: unknown, status = 200) =>
    new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined
      requests.push({ method, url, body })
      if (url === '/api/v1/workspace/config' && method === 'GET') return json(state)
      if (url === '/api/v1/workspace/config' && method === 'PUT') {
        const { diskGuard, ...rest } = (body?.resources ?? {}) as Partial<WorkspaceConfigResponse['resources']>
        Object.assign(state.resources, rest)
        if (diskGuard) state.resources.diskGuard = { ...state.resources.diskGuard, ...diskGuard }
        return json(state)
      }
      if (url === '/api/v1/workspace/disk-guard' && method === 'GET') {
        const override = typeof diskGuardOverride === 'function' ? diskGuardOverride() : diskGuardOverride
        return json({
          thresholds: state.resources.diskGuard,
          freeBytes: 40 * 1024 ** 3,
          totalBytes: 500 * 1024 ** 3,
          worktreesBytes: 12 * 1024 ** 3,
          ...override,
        })
      }
      if (url === '/api/v1/workspace/disk-guard/reclaim' && method === 'POST') {
        if (reclaimPostHandler) return reclaimPostHandler()
        return json({
          started: true,
          status: {
            thresholds: state.resources.diskGuard,
            freeBytes: 40 * 1024 ** 3,
            totalBytes: 500 * 1024 ** 3,
            worktreesBytes: 12 * 1024 ** 3,
            reclaim: {
              state: 'running',
              startedAt: new Date().toISOString(),
              currentProject: 'sample-app',
              step: 'worktrees',
              reclaimed: 3,
              orphans: 0,
              slimmed: 0,
              agentExecPruned: 0,
              freedBytes: 2 * 1024 ** 3,
            },
          },
        })
      }
      return new Promise<never>(() => {})
    }),
  )
}

/** Seeds the step-3.2 route gates so the shell renders immediately. The global settings area is
 *  unscoped, but the gates still answer for the chrome rendered around it. */
function gateSeededClient() {
  const client = createQueryClient()
  client.setQueryData(queryKeys.health, { bootProject: 'boot' })
  client.setQueryData(workspaceQueryKeys.projects, {
    projects: [],
    bootProject: 'boot',
    projectsDir: '~/cezar/projects',
  })
  return client
}

function renderResources(entry = '/settings/global/resources') {
  render(
    <QueryClientProvider client={gateSeededClient()}>
      <ThemeProvider>
        <MemoryRouter initialEntries={[entry]}>
          <AppRoutes />
          <Toaster />
        </MemoryRouter>
      </ThemeProvider>
    </QueryClientProvider>,
  )
}

const parallelSelect = () =>
  document.querySelector<HTMLInputElement>('[data-slot="resources-max-parallel"]')
const memoryInput = () =>
  document.querySelector<HTMLInputElement>('[data-slot="resources-memory-limit"]')
const puts = () => requests.filter((r) => r.method === 'PUT' && r.url === '/api/v1/workspace/config')
const monitoringSelect = () => document.querySelector<HTMLInputElement>('[data-slot="resources-max-monitoring"]')
const idleTimeout = () => document.querySelector<HTMLInputElement>('[data-slot="resources-idle-timeout"]')
const stallTimeout = () => document.querySelector<HTMLInputElement>('[data-slot="resources-stall-timeout"]')
const wakeMode = () => document.querySelector<HTMLButtonElement>('[data-slot="resources-monitoring-wake-mode"]')
const wakeInterval = () => document.querySelector<HTMLInputElement>('[data-slot="resources-monitoring-wake-interval"]')

/** Radix Select in jsdom: open from the keyboard, pick with a pointer-up (the item's touch path). */
async function pick(trigger: HTMLElement, option: string | RegExp) {
  fireEvent.keyDown(trigger, { key: 'ArrowDown' })
  fireEvent.click(await screen.findByRole('option', { name: option }))
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
})

afterEach(() => {
  act(() => resetToasts())
  cleanup()
  vi.unstubAllGlobals()
})

describe('Settings → Behaviour (the old Resources page)', () => {
  it('renders the workspace values, read from /api/v1/workspace/config', async () => {
    serve({ maxParallel: 5, memoryLimitMb: 4096 })
    renderResources()

    await waitFor(() => expect(parallelSelect()).not.toBeNull())
    expect(parallelSelect()!.value).toBe('5')
    expect(memoryInput()!.value).toBe('4096')
    // The per-repo config is not even read by this pane.
    expect(requests.some((r) => r.url === '/api/v1/config')).toBe(false)
  })

  it('saves maxParallel to the WORKSPACE config, never the per-repo one', async () => {
    serve({ maxParallel: 2 })
    renderResources()
    await waitFor(() => expect(parallelSelect()).not.toBeNull())

    fireEvent.change(parallelSelect()!, { target: { value: '6' } })
    fireEvent.keyDown(parallelSelect()!, { key: 'Enter' })

    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { maxParallel: 6 } })
    expect(requests.some((r) => r.method === 'PUT' && r.url === '/api/v1/config')).toBe(false)
  })

  it('links workspace limits to the per-project controls', async () => {
    serve()
    renderResources()

    const link = await screen.findByRole('link', { name: 'Configure per-project limits' })
    expect(link.getAttribute('href')).toBe('/settings/global/projects')
    expect(screen.getByText(/Need a different limit for one project/)).not.toBeNull()
  })

  it('saves the extra monitoring capacity and explains the two pools', async () => {
    serve({ maxParallel: 4, maxMonitoringSessions: 2 })
    renderResources()
    await waitFor(() => expect(monitoringSelect()).not.toBeNull())
    expect(screen.getByText(/Capacity: 4 active \+ 2 monitoring/)).not.toBeNull()
    fireEvent.change(monitoringSelect()!, { target: { value: '3' } })
    fireEvent.blur(monitoringSelect()!)
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { maxMonitoringSessions: 3 } })
  })

  it('renders and saves the machine-wide worktree and heavy-run caps (spec 2026-12-04-machine-resource-caps)', async () => {
    serve({ maxActiveWorktrees: 6, maxHeavyRuns: 2 })
    renderResources()
    const worktrees = () => document.querySelector<HTMLInputElement>('[data-slot="resources-max-active-worktrees"]')
    const heavy = () => document.querySelector<HTMLInputElement>('[data-slot="resources-max-heavy-runs"]')
    await waitFor(() => expect(worktrees()).not.toBeNull())
    expect(worktrees()!.value).toBe('6')
    expect(heavy()!.value).toBe('2')
    fireEvent.change(worktrees()!, { target: { value: '4' } })
    fireEvent.blur(worktrees()!)
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { maxActiveWorktrees: 4 } })
    fireEvent.change(heavy()!, { target: { value: '1' } })
    fireEvent.blur(heavy()!)
    await waitFor(() => expect(puts()).toHaveLength(2))
    expect(puts()[1]?.body).toEqual({ resources: { maxHeavyRuns: 1 } })
    // Past the server bound: refused inline, nothing PUT.
    fireEvent.change(heavy()!, { target: { value: '17' } })
    fireEvent.blur(heavy()!)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(puts()).toHaveLength(2)
  })

  it('saves the waiting-session idle timeout and allows disabling it', async () => {
    serve({ idleTimeoutMinutes: 15 })
    renderResources()
    await waitFor(() => expect(idleTimeout()).not.toBeNull())
    expect(idleTimeout()!.value).toBe('15')
    fireEvent.change(idleTimeout()!, { target: { value: '0' } })
    fireEvent.blur(idleTimeout()!)
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { idleTimeoutMinutes: 0 } })
  })

  it('saves the stalled-task timeout and allows turning the watchdog off', async () => {
    serve({ stallTimeoutMinutes: 10 })
    renderResources()
    await waitFor(() => expect(stallTimeout()).not.toBeNull())
    expect(stallTimeout()!.value).toBe('10')
    fireEvent.change(stallTimeout()!, { target: { value: '0' } })
    fireEvent.blur(stallTimeout()!)
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { stallTimeoutMinutes: 0 } })
  })

  it('is a typed integer field with arrows, not a dropdown — stepping saves once', async () => {
    serve({ maxParallel: 2, maxMonitoringSessions: 2 })
    renderResources()
    await waitFor(() => expect(parallelSelect()).not.toBeNull())
    expect(parallelSelect()!.tagName).toBe('INPUT')
    expect(monitoringSelect()!.tagName).toBe('INPUT')

    const increase = screen.getByRole('button', { name: 'Increase Max parallel tasks' })
    fireEvent.click(increase)
    fireEvent.click(increase)
    expect(parallelSelect()!.value).toBe('4')
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { maxParallel: 4 } })
  })

  it('refuses a limit outside the range the server accepts', async () => {
    serve({ maxParallel: 2 })
    renderResources()
    await waitFor(() => expect(parallelSelect()).not.toBeNull())
    fireEvent.change(parallelSelect()!, { target: { value: '40' } })
    fireEvent.blur(parallelSelect()!)
    expect(screen.getByText('Enter a whole number from 1 to 16.')).not.toBeNull()
    expect(puts()).toHaveLength(0)
  })

  it('keeps wake-ups parked by default and saves an explicit interval on change', async () => {
    serve({ monitoringWakeIntervalMinutes: null })
    renderResources()
    await waitFor(() => expect(wakeMode()).not.toBeNull())
    expect(wakeMode()!.getAttribute('data-value')).toBe('park')
    expect(wakeInterval()).toBeNull()
    // Switching the mode saves at once with the default cadence…
    await pick(wakeMode()!, 'Re-check on an interval')
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { monitoringWakeIntervalMinutes: 5 } })
    // …and the cadence field then saves on blur or Enter, with "Saved" inline.
    await waitFor(() => expect(wakeInterval()?.value).toBe('5'))
    fireEvent.change(wakeInterval()!, { target: { value: '10' } })
    fireEvent.keyDown(wakeInterval()!, { key: 'Enter' })
    await waitFor(() => expect(puts()).toHaveLength(2))
    expect(puts()[1]?.body).toEqual({ resources: { monitoringWakeIntervalMinutes: 10 } })
    await waitFor(() => expect(wakeInterval()!.closest('[data-slot="form-row"]')?.querySelector('[data-slot="saved-indicator"]')?.textContent).toBe('Saved'))
    // An invalid cadence is refused inline and never sent.
    fireEvent.change(wakeInterval()!, { target: { value: '90' } })
    fireEvent.blur(wakeInterval()!)
    expect(document.querySelector('[data-slot="stepper-invalid"]')).not.toBeNull()
    expect(wakeInterval()!.getAttribute('aria-invalid')).toBe('true')
    expect(puts()).toHaveLength(2)
  })

  it('shows auto-resume on by default and saves the opt-out', async () => {
    serve()
    renderResources()
    const toggle = await screen.findByRole('switch', { name: 'Auto-resume after a usage limit' })
    // The shipped default (spec 2026-08-03-auto-resume-after-usage-limit) — a user who never
    // opens this pane still gets their limited tasks finished.
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(toggle)
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { autoResumeOnUsageLimit: false } })
  })

  it.each(['/settings/global/behaviour#auto-resume', '/settings/global/resources#auto-resume'])(
    '%s lands on the auto-resume switch in the Monitoring card, once the config has loaded',
    async (entry) => {
      const scrolled: string[] = []
      Element.prototype.scrollIntoView = vi.fn(function (this: Element) {
        scrolled.push(this.id)
      })
      serve()
      renderResources(entry)
      await waitFor(() => expect(scrolled).toContain('auto-resume'))
      const row = document.getElementById('auto-resume')!
      expect(row.querySelector('[data-slot="resources-auto-resume"]')).not.toBeNull()
      expect(row.closest('section')?.id).toBe('monitoring')
    },
  )

  it('saves a memory limit, and an empty field clears it back to "no limit"', async () => {
    serve({ memoryLimitMb: null })
    renderResources()
    await waitFor(() => expect(memoryInput()).not.toBeNull())

    fireEvent.change(memoryInput()!, { target: { value: '2048' } })
    fireEvent.blur(memoryInput()!)
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { memoryLimitMb: 2048 } })
    // Blurring again with the same value is not a second save.
    fireEvent.blur(memoryInput()!)
    expect(puts()).toHaveLength(1)

    fireEvent.change(memoryInput()!, { target: { value: '' } })
    fireEvent.keyDown(memoryInput()!, { key: 'Enter' })
    await waitFor(() => expect(puts()).toHaveLength(2))
    expect(puts()[1]?.body).toEqual({ resources: { memoryLimitMb: null } })
  })

  it('rejects a memory limit below the floor — said inline, and nothing is PUT', async () => {
    serve()
    renderResources()
    await waitFor(() => expect(memoryInput()).not.toBeNull())

    for (const bad of ['12', '1024.5', '-1']) {
      fireEvent.change(memoryInput()!, { target: { value: bad } })
      fireEvent.blur(memoryInput()!)
      expect(document.querySelector('[data-slot="stepper-invalid"]')).not.toBeNull()
      expect(memoryInput()!.getAttribute('aria-invalid')).toBe('true')
    }
    expect(puts()).toHaveLength(0)
  })

  it('every numeric field is an IntegerStepper — no native number input, no native select (redesign 2026-11)', async () => {
    serve({ memoryLimitMb: 4096, monitoringWakeIntervalMinutes: 5 })
    renderResources()
    await waitFor(() => expect(wakeInterval()).not.toBeNull())
    const section = document.querySelector('[data-slot="resources-section"]')!
    expect(section.querySelector('input[type="number"]')).toBeNull()
    expect(section.querySelector('select')).toBeNull()
    for (const field of [memoryInput(), wakeInterval()]) {
      expect(field!.getAttribute('role')).toBe('spinbutton')
      expect(field!.closest('[data-slot="form-row"]')).not.toBeNull()
    }
    // Stepping from "no limit" lands on a sane first limit, not the floor.
    serve({ memoryLimitMb: null })
    cleanup()
    renderResources()
    await waitFor(() => expect(memoryInput()).not.toBeNull())
    expect(memoryInput()!.placeholder).toBe('No limit')
    fireEvent.click(document.querySelector('[data-slot="resources-memory-limit"]')!.parentElement!.querySelector('[data-action="stepper-increment"]')!)
    expect(memoryInput()!.value).toBe('2048')
    // …and the arrows move it in 256 MiB steps, as main's number input did.
    fireEvent.click(document.querySelector('[data-slot="resources-memory-limit"]')!.parentElement!.querySelector('[data-action="stepper-increment"]')!)
    expect(memoryInput()!.value).toBe('2304')
    fireEvent.keyDown(memoryInput()!, { key: 'ArrowDown' })
    fireEvent.keyDown(memoryInput()!, { key: 'ArrowDown' })
    expect(memoryInput()!.value).toBe('1792')
  })

  it('worktree retention is NOT here — it stayed with the project', async () => {
    serve()
    renderResources()
    await waitFor(() => expect(parallelSelect()).not.toBeNull())
    expect(document.querySelector('[data-slot="resources-worktree-retention"]')).toBeNull()
    expect(screen.queryByText('Keep last N worktrees')).toBeNull()
  })

  it('renders and saves New task On/Off/Inherit policy', async () => {
    serve()
    renderResources()
    const autonomous = await screen.findByLabelText('Autonomous by default')
    const worktree = screen.getByLabelText('Use a worktree by default')
    expect(autonomous.getAttribute('data-value')).toBe('inherit')
    expect(screen.getByText(/source-dependent — skills on, workflows off/)).toBeTruthy()

    await pick(autonomous, 'Off')
    await waitFor(() => expect(puts().at(-1)?.body).toEqual({
      composerDefaults: { autonomous: false },
    }))
    await pick(worktree, 'On')
    await waitFor(() => expect(puts().at(-1)?.body).toEqual({
      composerDefaults: { worktree: true },
    }))
  })
})

describe('Settings → Resources → Worktrees (spec 2026-11-19-worktree-disk-usage)', () => {
  const field = (slot: string) => document.querySelector<HTMLInputElement>(`[data-slot="${slot}"]`)
  const commit = (input: HTMLInputElement, value: string) => {
    fireEvent.change(input, { target: { value } })
    fireEvent.blur(input)
  }

  it('renders the age default and the disk guard thresholds from the workspace config', async () => {
    serve({ worktreeIdleDaysDefault: 14, diskGuard: { minFreePercent: 15, minFreeGb: 8, maxWorktreesGb: 40 } })
    renderResources()
    await waitFor(() => expect(field('resources-worktree-idle-days')).not.toBeNull())
    expect(field('resources-worktree-idle-days')!.value).toBe('14')
    expect(field('resources-disk-guard-min-free-percent')!.value).toBe('15')
    expect(field('resources-disk-guard-min-free-gb')!.value).toBe('8')
    expect(field('resources-disk-guard-max-worktrees-gb')!.value).toBe('40')
    expect(screen.getByText(/Currently 14 days/)).not.toBeNull()
  })

  it('saves the age default, 0 included (off), to the workspace config', async () => {
    serve()
    renderResources()
    await waitFor(() => expect(field('resources-worktree-idle-days')).not.toBeNull())
    commit(field('resources-worktree-idle-days')!, '0')
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { worktreeIdleDaysDefault: 0 } })
    await waitFor(() => expect(screen.getByText(/0 = off\. Off\./)).not.toBeNull())
  })

  it('renders and saves the archived-task lifetime default, 0 included (never)', async () => {
    serve({ archivedTaskDeleteDaysDefault: 30 })
    renderResources()
    await waitFor(() => expect(field('resources-archived-delete-days')).not.toBeNull())
    expect(field('resources-archived-delete-days')!.value).toBe('30')
    expect(screen.getByText(/Currently 30 days/)).not.toBeNull()
    commit(field('resources-archived-delete-days')!, '0')
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { archivedTaskDeleteDaysDefault: 0 } })
    await waitFor(() => expect(screen.getByText(/0 = never\. Never\./)).not.toBeNull())
  })

  it('"When a task finishes" defaults to Stop and ask and saves a new workspace default', async () => {
    serve()
    renderResources()
    const trigger = await waitFor(() => {
      const el = document.querySelector<HTMLElement>('[data-slot="resources-task-finish"]')
      expect(el).not.toBeNull()
      return el!
    })
    expect(trigger.dataset.value).toBe('stop')
    expect(trigger.textContent).toContain('Stop and ask')
    await pick(trigger, 'Open a draft PR')
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { taskFinishDefault: 'draft-pr' } })
    await waitFor(() => expect(trigger.dataset.value).toBe('draft-pr'))
  })

  it('a refused "When a task finishes" save toasts once and leaves no unhandled rejection', async () => {
    serve()
    const served = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      if (init?.method === 'PUT') return new Response(JSON.stringify({ error: 'Synthetic refusal' }), { status: 400, headers: { 'content-type': 'application/json' } })
      return served(input, init)
    })
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    try {
      renderResources()
      const trigger = await waitFor(() => {
        const el = document.querySelector<HTMLElement>('[data-slot="resources-task-finish"]')
        expect(el).not.toBeNull()
        return el!
      })
      await pick(trigger, 'Open a draft PR')
      expect(await screen.findByText('Synthetic refusal')).toBeTruthy()
      await new Promise((resolve) => setTimeout(resolve, 0))
      expect(unhandled).not.toHaveBeenCalled()
    } finally {
      process.off('unhandledRejection', unhandled)
    }
  })

    it('renders and saves the two task history pools separately', async () => {
    serve({ runsKept: 800, automationRunsKept: 120 })
    renderResources()
    await waitFor(() => expect(field('resources-runs-kept')).not.toBeNull())
    expect(field('resources-runs-kept')!.value).toBe('800')
    expect(field('resources-automation-runs-kept')!.value).toBe('120')
    commit(field('resources-automation-runs-kept')!, '50')
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { automationRunsKept: 50 } })
    commit(field('resources-runs-kept')!, '2000')
    await waitFor(() => expect(puts()).toHaveLength(2))
    expect(puts()[1]?.body).toEqual({ resources: { runsKept: 2000 } })
  })

  it('refuses an empty task history pool', async () => {
    serve()
    renderResources()
    await waitFor(() => expect(field('resources-runs-kept')).not.toBeNull())
    commit(field('resources-runs-kept')!, '0')
    expect(document.querySelector('[data-slot="stepper-invalid"]')).not.toBeNull()
    expect(puts()).toHaveLength(0)
  })

  it('renders and saves the worktree removal grace, 0 included (immediate)', async () => {
    serve({ worktreeRemoveGraceHours: 48 })
    renderResources()
    await waitFor(() => expect(field('resources-worktree-remove-grace-hours')).not.toBeNull())
    expect(field('resources-worktree-remove-grace-hours')!.value).toBe('48')
    expect(screen.getByText(/Currently 48 hours/)).not.toBeNull()
    commit(field('resources-worktree-remove-grace-hours')!, '0')
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { worktreeRemoveGraceHours: 0 } })
    await waitFor(() => expect(screen.getByText(/Immediate\./)).not.toBeNull())
  })

  it('refuses an archived-task lifetime past the server bound (3650)', async () => {
    serve()
    renderResources()
    await waitFor(() => expect(field('resources-archived-delete-days')).not.toBeNull())
    commit(field('resources-archived-delete-days')!, '3651')
    expect(document.querySelector('[data-slot="stepper-invalid"]')).not.toBeNull()
    expect(puts()).toHaveLength(0)
  })

  it('shows automatic low-disk reclaim on by default beside the guard, and saves the opt-out', async () => {
    serve()
    renderResources()
    const toggle = await screen.findByRole('switch', { name: 'Reclaim automatically when the disk runs low' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    expect(toggle.closest('[data-slot="resources-worktrees"]')).not.toBeNull()
    fireEvent.click(toggle)
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { autoReclaimOnLowDisk: false } })
  })

  it('shows a saved off', async () => {
    serve({ autoReclaimOnLowDisk: false })
    renderResources()
    const toggle = await screen.findByRole('switch', { name: 'Reclaim automatically when the disk runs low' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
  })

  it('saves each guard threshold alone, so the others keep their value', async () => {
    serve()
    renderResources()
    await waitFor(() => expect(field('resources-disk-guard-min-free-gb')).not.toBeNull())
    commit(field('resources-disk-guard-min-free-gb')!, '0')
    await waitFor(() => expect(puts()).toHaveLength(1))
    expect(puts()[0]?.body).toEqual({ resources: { diskGuard: { minFreeGb: 0 } } })
    commit(field('resources-disk-guard-max-worktrees-gb')!, '50')
    await waitFor(() => expect(puts()).toHaveLength(2))
    expect(puts()[1]?.body).toEqual({ resources: { diskGuard: { maxWorktreesGb: 50 } } })
    expect(field('resources-disk-guard-min-free-percent')!.value).toBe('10')
    await waitFor(() =>
      expect(field('resources-disk-guard-max-worktrees-gb')!.closest('[data-slot="form-row"]')!.getAttribute('data-saved')).toBe(''),
    )
  })

  it('refuses a free-space percentage past the server bound (50)', async () => {
    serve()
    renderResources()
    await waitFor(() => expect(field('resources-disk-guard-min-free-percent')).not.toBeNull())
    commit(field('resources-disk-guard-min-free-percent')!, '51')
    expect(document.querySelector('[data-slot="stepper-invalid"]')).not.toBeNull()
    expect(puts()).toHaveLength(0)
  })

  it('shows workspace disk usage, starts reclaim with live progress, and disables button while running', async () => {
    serve()
    renderResources()
    const btn = await screen.findByRole('button', { name: 'Reclaim now' })
    await waitFor(() => expect(screen.getByText(/in task worktrees/)).toBeTruthy())
    fireEvent.click(btn)
    await waitFor(() =>
      expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/workspace/disk-guard/reclaim')).toBe(true),
    )
    const busyBtn = await screen.findByRole('button', { name: 'Reclaiming…' })
    expect((busyBtn as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/Reclaiming worktrees in sample-app · 3 worktrees · 2\.0 GB freed so far/)).toBeTruthy()
  })

  it('rehydrates running reclaim state from the server on mount after returning to Settings', async () => {
    serve({}, {
      reclaim: {
        state: 'running',
        startedAt: new Date(Date.now() - 30_000).toISOString(),
        currentProject: 'sample-api',
        step: 'orphans',
        reclaimed: 10,
        orphans: 2,
        freedBytes: 15 * 1024 ** 3,
      },
    })
    renderResources()
    const busyBtn = await screen.findByRole('button', { name: 'Reclaiming…' })
    expect((busyBtn as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/Pruning orphans in sample-api · 12 worktrees · 15\.0 GB freed so far/)).toBeTruthy()
  })

  it('shows finished reclaim summary and plain error state from server', async () => {
    serve({}, {
      freeBytes: 180 * 1024 ** 3,
      worktreesBytes: 4 * 1024 ** 3,
      reclaim: {
        state: 'idle',
        lastResult: {
          at: new Date(Date.now() - 2 * 60_000).toISOString(),
          reclaimed: 38,
          orphans: 4,
          slimmed: 0,
          agentExecPruned: 0,
          freedBytes: 48 * 1024 ** 3,
        },
      },
    })
    renderResources()
    await waitFor(() => expect(screen.getByText(/Freed 48\.0 GB from 42 worktrees, 2 min ago/)).toBeTruthy())
    expect(screen.getByText(/180\.0 GB free/)).toBeTruthy()

    cleanup()
    serve({}, {
      reclaim: {
        state: 'idle',
        lastResult: {
          at: new Date().toISOString(),
          reclaimed: 0,
          orphans: 0,
          slimmed: 0,
          agentExecPruned: 0,
          error: 'disk probe failed',
        },
      },
    })
    renderResources()
    await waitFor(() => expect(screen.getByText(/Reclaim failed: disk probe failed/)).toBeTruthy())
  })

  it('clears a stale POST reclaim error when a new run starts or a newer result arrives', async () => {
    const client = gateSeededClient()
    let diskGuardState: Record<string, unknown> = {
      freeBytes: 40 * 1024 ** 3,
      worktreesBytes: 12 * 1024 ** 3,
      reclaim: { state: 'idle' },
    }
    serve(
      {},
      () => diskGuardState,
      () => new Response(JSON.stringify({ error: 'temporary network hiccup' }), { status: 500, headers: { 'content-type': 'application/json' } }),
    )
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <MemoryRouter initialEntries={['/settings/global/resources']}>
            <AppRoutes />
            <Toaster />
          </MemoryRouter>
        </ThemeProvider>
      </QueryClientProvider>,
    )

    const btn = await screen.findByRole('button', { name: 'Reclaim now' })
    fireEvent.click(btn)
    await waitFor(() => expect(screen.getByText(/Reclaim failed: temporary network hiccup/)).toBeTruthy())

    // A newer successful result arrives from the server — stale POST error must clear and not hide it
    diskGuardState = {
      freeBytes: 95 * 1024 ** 3,
      worktreesBytes: 4 * 1024 ** 3,
      reclaim: {
        state: 'idle',
        lastResult: {
          at: new Date(Date.now() - 60_000).toISOString(),
          reclaimed: 8,
          orphans: 0,
          slimmed: 0,
          agentExecPruned: 0,
          freedBytes: 12 * 1024 ** 3,
        },
      },
    }
    await act(async () => {
      await client.invalidateQueries({ queryKey: workspaceQueryKeys.diskGuard })
    })
    await waitFor(() => expect(screen.getByText(/Freed 12\.0 GB from 8 worktrees, 1 min ago/)).toBeTruthy())
    expect(document.querySelector('[data-slot="resources-disk-reclaim-error"]')).toBeNull()

    // Trigger another failed POST, then verify starting a new run clears it too
    fireEvent.click(screen.getByRole('button', { name: 'Reclaim now' }))
    await waitFor(() => expect(screen.getByText(/Reclaim failed: temporary network hiccup/)).toBeTruthy())

    diskGuardState = {
      freeBytes: 95 * 1024 ** 3,
      worktreesBytes: 4 * 1024 ** 3,
      reclaim: {
        state: 'running',
        startedAt: new Date().toISOString(),
        currentProject: 'sample-app',
        step: 'scanning',
        reclaimed: 0,
        orphans: 0,
        slimmed: 0,
        agentExecPruned: 0,
      },
    }
    await act(async () => {
      await client.invalidateQueries({ queryKey: workspaceQueryKeys.diskGuard })
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reclaiming…' })).toBeTruthy())
    expect(document.querySelector('[data-slot="resources-disk-reclaim-error"]')).toBeNull()
  })

  it('does not hide a newer result that arrived while a failing POST was still in flight', async () => {
    const client = gateSeededClient()
    let diskGuardState: Record<string, unknown> = {
      freeBytes: 40 * 1024 ** 3,
      worktreesBytes: 12 * 1024 ** 3,
      reclaim: { state: 'idle' },
    }
    let failPost!: () => void
    const postDeferred = new Promise<Response>((resolve) => {
      failPost = () =>
        resolve(new Response(JSON.stringify({ error: 'late post timeout' }), { status: 504, headers: { 'content-type': 'application/json' } }))
    })
    serve({}, () => diskGuardState, () => postDeferred)
    render(
      <QueryClientProvider client={client}>
        <ThemeProvider>
          <MemoryRouter initialEntries={['/settings/global/resources']}>
            <AppRoutes />
            <Toaster />
          </MemoryRouter>
        </ThemeProvider>
      </QueryClientProvider>,
    )

    const btn = await screen.findByRole('button', { name: 'Reclaim now' })
    fireEvent.click(btn)
    await waitFor(() =>
      expect(requests.some((r) => r.method === 'POST' && r.url === '/api/v1/workspace/disk-guard/reclaim')).toBe(true),
    )

    // A quick pass finishes and its result arrives BEFORE the POST fails
    diskGuardState = {
      freeBytes: 110 * 1024 ** 3,
      worktreesBytes: 3 * 1024 ** 3,
      reclaim: {
        state: 'idle',
        lastResult: {
          at: new Date(Date.now() - 10_000).toISOString(),
          reclaimed: 6,
          orphans: 0,
          slimmed: 0,
          agentExecPruned: 0,
          freedBytes: 18 * 1024 ** 3,
        },
      },
    }
    await act(async () => {
      await client.invalidateQueries({ queryKey: workspaceQueryKeys.diskGuard })
    })
    await waitFor(() => expect(screen.getByText(/Freed 18\.0 GB from 6 worktrees, just now/)).toBeTruthy())

    // Now the in-flight POST fails — the newer successful result must remain shown
    await act(async () => {
      failPost()
    })
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reclaim now' })).toBeTruthy())
    expect(screen.getByText(/Freed 18\.0 GB from 6 worktrees, just now/)).toBeTruthy()
    expect(document.querySelector('[data-slot="resources-disk-reclaim-error"]')).toBeNull()
  })

  it('transitions from running to finished via the disk-guard SSE event and via polling', async () => {
    // 1. SSE path: GlobalEventsProvider receives `disk-guard` and invalidates the query
    const listeners = new Map<string, Set<EventListener>>()
    class FakeEventSource {
      readyState = 1
      onopen: (() => void) | null = null
      onerror: (() => void) | null = null
      constructor(_url: string) {}
      addEventListener(type: string, cb: EventListener) {
        let set = listeners.get(type)
        if (!set) { set = new Set(); listeners.set(type, set) }
        set.add(cb)
      }
      removeEventListener(type: string, cb: EventListener) {
        listeners.get(type)?.delete(cb)
      }
      close() { this.readyState = 2 }
    }
    vi.stubGlobal('EventSource', FakeEventSource)

    let serverState: Record<string, unknown> = {
      freeBytes: 25 * 1024 ** 3,
      worktreesBytes: 30 * 1024 ** 3,
      reclaim: {
        state: 'running',
        startedAt: new Date().toISOString(),
        currentProject: 'sample-web',
        step: 'worktrees',
        reclaimed: 4,
        orphans: 0,
        slimmed: 0,
        agentExecPruned: 0,
        freedBytes: 5 * 1024 ** 3,
      },
    }
    serve({}, () => serverState)
    render(
      <QueryClientProvider client={gateSeededClient()}>
        <GlobalEventsProvider>
          <ThemeProvider>
            <MemoryRouter initialEntries={['/settings/global/resources']}>
              <AppRoutes />
              <Toaster />
            </MemoryRouter>
          </ThemeProvider>
        </GlobalEventsProvider>
      </QueryClientProvider>,
    )

    const busyBtn = await screen.findByRole('button', { name: 'Reclaiming…' })
    expect((busyBtn as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByText(/Reclaiming worktrees in sample-web · 4 worktrees · 5\.0 GB freed so far/)).toBeTruthy()
    expect(listeners.get('disk-guard')?.size).toBeGreaterThan(0)

    serverState = {
      freeBytes: 75 * 1024 ** 3,
      worktreesBytes: 2 * 1024 ** 3,
      reclaim: {
        state: 'idle',
        lastResult: {
          at: new Date().toISOString(),
          reclaimed: 16,
          orphans: 1,
          slimmed: 0,
          agentExecPruned: 0,
          freedBytes: 28 * 1024 ** 3,
        },
      },
    }
    act(() => {
      for (const cb of listeners.get('disk-guard') ?? []) cb(new MessageEvent('disk-guard', { data: '{}' }))
    })

    await waitFor(() => expect(screen.getByText(/Freed 28\.0 GB from 17 worktrees, just now/)).toBeTruthy())
    expect(screen.getByText(/75\.0 GB free/)).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Reclaim now' }) as HTMLButtonElement).disabled).toBe(false)

    // 2. Polling path: without SSE, the 2s refetchInterval transitions running → finished
    cleanup()
    vi.unstubAllGlobals()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      serverState = {
        freeBytes: 30 * 1024 ** 3,
        worktreesBytes: 20 * 1024 ** 3,
        reclaim: {
          state: 'running',
          startedAt: new Date().toISOString(),
          currentProject: 'sample-cli',
          step: 'slimming',
          reclaimed: 2,
          orphans: 0,
          slimmed: 1,
          agentExecPruned: 0,
          freedBytes: 4 * 1024 ** 3,
        },
      }
      serve({}, () => serverState)
      renderResources()

      await waitFor(() => expect(screen.getByRole('button', { name: 'Reclaiming…' })).toBeTruthy())

      serverState = {
        freeBytes: 60 * 1024 ** 3,
        worktreesBytes: 5 * 1024 ** 3,
        reclaim: {
          state: 'idle',
          lastResult: {
            at: new Date().toISOString(),
            reclaimed: 10,
            orphans: 0,
            slimmed: 2,
            agentExecPruned: 0,
            freedBytes: 15 * 1024 ** 3,
          },
        },
      }
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2_100)
      })

      await waitFor(() => expect(screen.getByText(/Freed 15\.0 GB from 10 worktrees, 2 slimmed, just now/)).toBeTruthy())
      expect(screen.getByText(/60\.0 GB free/)).toBeTruthy()
      expect((screen.getByRole('button', { name: 'Reclaim now' }) as HTMLButtonElement).disabled).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})
