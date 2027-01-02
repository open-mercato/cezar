import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { workspaceQueryKeys } from '@/api/queries'
import { createQueryClient } from '@/api/query-client'
import type { WorkspaceConfigResponse } from '@open-mercato/cezar-api-client'
import { GlobalInstructionsCard } from './global-instructions-section'

const CONFIG: WorkspaceConfigResponse = {
  branding: { name: 'cezar', logoUrl: null },
  computerName: 'Test Mac',
  browseRoot: '~/',
  projectsDir: '~/cezar/projects',
  skillsAutoUpdate: null,
  effectiveSkillsAutoUpdate: true,
  orgSkillsRepos: [],
  systemPrompt: 'be brief',
  responseStyle: 'short',
  workStyle: 'lean',
  composerDefaults: { autonomous: null, worktree: null, inheritedAutonomous: 'source-dependent', inheritedWorktree: true },
  resources: {
    maxParallel: 2,
    maxMonitoringSessions: 2,
    idleTimeoutMinutes: 15,
    stallTimeoutMinutes: 10,
    monitoringWakeIntervalMinutes: null,
    autoResumeOnUsageLimit: true, autoReclaimOnLowDisk: true,
    memoryLimitMb: null,
    maxActiveWorktrees: 6, maxHeavyRuns: 2, worktreeRetentionDefault: 10, worktreeIdleDaysDefault: 7, archivedTaskDeleteDaysDefault: 90, taskFinishDefault: 'stop', worktreeRemoveGraceHours: 24, runsKept: 300, automationRunsKept: 300, diskGuard: { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 },
  },
  agentDefaults: {},
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('Settings → Agents → Global instructions', () => {
  it('says an edit reaches running tasks and managers from their next session', () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<never>(() => {})))
    const client = createQueryClient()
    client.setQueryData(workspaceQueryKeys.config, CONFIG)
    render(
      <QueryClientProvider client={client}>
        <GlobalInstructionsCard />
      </QueryClientProvider>,
    )
    expect(screen.getByText(/every task in every project, and by every manager/)).toBeTruthy()
    expect(screen.getByText(/reaches running tasks and managers from their next session\./)).toBeTruthy()
  })

  it('shows the response style as a radio group with one tab stop, and arrows select and save', async () => {
    const puts: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { responseStyle?: string }
      puts.push(body)
      return new Response(JSON.stringify({ ...CONFIG, ...body }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    const client = createQueryClient()
    client.setQueryData(workspaceQueryKeys.config, CONFIG)
    render(
      <QueryClientProvider client={client}>
        <GlobalInstructionsCard />
      </QueryClientProvider>,
    )
    const group = screen.getByRole('radiogroup', { name: 'Response style' })
    const short = within(group).getByRole('radio', { name: 'Short (default)' })
    const native = within(group).getByRole('radio', { name: "Agent's native" })
    expect(group.contains(short)).toBe(true)
    expect(short.getAttribute('aria-checked')).toBe('true')
    expect(short.getAttribute('aria-describedby')).toBeTruthy()
    expect([short.tabIndex, native.tabIndex]).toEqual([0, -1])

    short.focus()
    fireEvent.keyDown(short, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(native)
    await waitFor(() => expect(native.getAttribute('aria-checked')).toBe('true'))
    expect(puts).toEqual([{ responseStyle: 'native' }])
    await waitFor(() => expect([short.tabIndex, native.tabIndex]).toEqual([-1, 0]))
    expect(native.hasAttribute('disabled')).toBe(false)

    // Clicking the option already chosen saves nothing.
    fireEvent.click(native)
    expect(puts).toHaveLength(1)
  })

  it('shows the work style, lean by default, and saves the native choice', async () => {
    const puts: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { workStyle?: string }
      puts.push(body)
      return new Response(JSON.stringify({ ...CONFIG, ...body }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))
    const client = createQueryClient()
    client.setQueryData(workspaceQueryKeys.config, CONFIG)
    render(
      <QueryClientProvider client={client}>
        <GlobalInstructionsCard />
      </QueryClientProvider>,
    )
    const group = screen.getByRole('radiogroup', { name: 'Work style' })
    const lean = within(group).getByRole('radio', { name: 'Lean (default)' })
    const native = within(group).getByRole('radio', { name: "Agent's native" })
    expect(lean.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(native)
    await waitFor(() => expect(native.getAttribute('aria-checked')).toBe('true'))
    expect(puts).toEqual([{ workStyle: 'native' }])
  })
})
