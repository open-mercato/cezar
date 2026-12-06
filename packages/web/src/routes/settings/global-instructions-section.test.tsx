import { QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen } from '@testing-library/react'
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
  composerDefaults: { autonomous: null, worktree: null, inheritedAutonomous: 'source-dependent', inheritedWorktree: true },
  resources: {
    maxParallel: 2,
    maxMonitoringSessions: 2,
    idleTimeoutMinutes: 15,
    stallTimeoutMinutes: 10,
    monitoringWakeIntervalMinutes: null,
    autoResumeOnUsageLimit: true,
    memoryLimitMb: null,
    maxActiveWorktrees: 6, maxHeavyRuns: 2, worktreeRetentionDefault: 10, worktreeIdleDaysDefault: 7, archivedTaskDeleteDaysDefault: 90, worktreeRemoveGraceHours: 24, runsKept: 300, automationRunsKept: 300, diskGuard: { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 },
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
})
