import type { SetWorkspaceConfigInput, WorkspaceConfigResponse } from '@open-mercato/cezar-api-client'

import { useQueryClient } from '@tanstack/react-query'

import { workspaceQueryKeys } from '@/api/queries'
import { defineScenarios, type DesignApiContext, type DesignApiRequest } from '../../../design/types'
import { ResourcesCards } from './resources-section'

// Synthetic workspace settings only.
const base: WorkspaceConfigResponse = {
  branding: { name: 'cezar', logoUrl: null },
  computerName: 'Sample Mac',
  agentDefaults: {},
  browseRoot: '~/',
  projectsDir: '~/cezar/projects',
  skillsAutoUpdate: null,
  effectiveSkillsAutoUpdate: true,
  orgSkillsRepos: [],
  systemPrompt: null,
  responseStyle: 'short',
  workStyle: 'lean',
  composerDefaults: { autonomous: null, worktree: null, inheritedAutonomous: 'source-dependent', inheritedWorktree: true },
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
    worktreeRetentionDefault: 10,
    worktreeIdleDaysDefault: 7,
    archivedTaskDeleteDaysDefault: 90,
    taskFinishDefault: 'stop',
    worktreeRemoveGraceHours: 24,
    runsKept: 300,
    automationRunsKept: 300,
    diskGuard: { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 },
  },
}

const withResources = (resources: Partial<WorkspaceConfigResponse['resources']>): WorkspaceConfigResponse => ({
  ...base,
  resources: { ...base.resources, ...resources },
})

/** Seeds this cell's own query cache, so a save stays in the scenario that made it. */
function Seeded({ config }: { config: WorkspaceConfigResponse }) {
  const queryClient = useQueryClient()
  if (!queryClient.getQueryData(workspaceQueryKeys.config)) queryClient.setQueryData(workspaceQueryKeys.config, config)
  if (!queryClient.getQueryData(workspaceQueryKeys.diskGuard)) {
    queryClient.setQueryData(workspaceQueryKeys.diskGuard, {
      thresholds: config.resources.diskGuard ?? { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 },
      freeBytes: 42 * 1024 ** 3,
      totalBytes: 500 * 1024 ** 3,
      worktreesBytes: 14 * 1024 ** 3,
    })
  }
  return <ResourcesCards />
}

export default defineScenarios({
  component: 'ResourcesCards',
  tags: ['form', 'card'],
  scenarios: [
    { id: 'defaults', label: 'Defaults', group: 'Disk', render: () => <Seeded config={base} /> },
    {
      id: 'auto-reclaim-off',
      label: 'Automatic low-disk reclaim off',
      group: 'Disk',
      render: () => <Seeded config={withResources({ autoReclaimOnLowDisk: false })} />,
    },
    {
      id: 'guard-off',
      label: 'Disk guard thresholds off',
      group: 'Disk',
      render: () => <Seeded config={withResources({ diskGuard: { minFreePercent: 0, minFreeGb: 0, maxWorktreesGb: 0 } })} />,
    },
  ],
  api(request: DesignApiRequest, { queryClient }: DesignApiContext) {
    if (request.path === '/workspace/disk-guard/reclaim' && request.method === 'POST') {
      const status = {
        thresholds: base.resources.diskGuard!,
        freeBytes: 48 * 1024 ** 3,
        totalBytes: 500 * 1024 ** 3,
        worktreesBytes: 8 * 1024 ** 3,
      }
      return { reclaimed: 4, orphans: 1, slimmed: 2, agentExecPruned: 0, freedBytes: 6 * 1024 ** 3, status }
    }
    if (request.path !== '/workspace/config') return undefined
    const current = queryClient.getQueryData<WorkspaceConfigResponse>(workspaceQueryKeys.config) ?? base
    if (request.method !== 'PUT') return current
    const { diskGuard, ...rest } = (request.body as SetWorkspaceConfigInput).resources ?? {}
    return {
      ...current,
      resources: { ...current.resources, ...rest, diskGuard: { ...current.resources.diskGuard, ...diskGuard } } as WorkspaceConfigResponse['resources'],
    }
  },
})
