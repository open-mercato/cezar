import type { DiskGuardStatusResponse, SetWorkspaceConfigInput, WorkspaceConfigResponse } from '@open-mercato/cezar-api-client'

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

const defaultDiskGuard: DiskGuardStatusResponse = {
  thresholds: { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 },
  freeBytes: 42 * 1024 ** 3,
  totalBytes: 500 * 1024 ** 3,
  worktreesBytes: 14 * 1024 ** 3,
}

/** Seeds this cell's own query cache, so a save stays in the scenario that made it. */
function Seeded({ config, diskGuard = defaultDiskGuard }: { config: WorkspaceConfigResponse; diskGuard?: DiskGuardStatusResponse }) {
  const queryClient = useQueryClient()
  if (!queryClient.getQueryData(workspaceQueryKeys.config)) queryClient.setQueryData(workspaceQueryKeys.config, config)
  if (!queryClient.getQueryData(workspaceQueryKeys.diskGuard)) {
    queryClient.setQueryData(workspaceQueryKeys.diskGuard, {
      ...diskGuard,
      thresholds: config.resources.diskGuard ?? diskGuard.thresholds,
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
      id: 'reclaim-running',
      label: 'Reclaim running',
      group: 'Disk',
      render: () => (
        <Seeded
          config={base}
          diskGuard={{
            ...defaultDiskGuard,
            freeBytes: 12 * 1024 ** 3,
            worktreesBytes: 64 * 1024 ** 3,
            reclaim: {
              state: 'running',
              startedAt: new Date(Date.now() - 45_000).toISOString(),
              currentProject: 'sample-app',
              step: 'worktrees',
              reclaimed: 18,
              orphans: 4,
              slimmed: 0,
              agentExecPruned: 3,
              freedBytes: 14.5 * 1024 ** 3,
            },
          }}
        />
      ),
    },
    {
      id: 'reclaim-finished',
      label: 'Reclaim finished',
      group: 'Disk',
      render: () => (
        <Seeded
          config={base}
          diskGuard={{
            ...defaultDiskGuard,
            freeBytes: 184 * 1024 ** 3,
            worktreesBytes: 6 * 1024 ** 3,
            reclaim: {
              state: 'idle',
              lastResult: {
                at: new Date(Date.now() - 2 * 60_000).toISOString(),
                reclaimed: 38,
                orphans: 4,
                slimmed: 2,
                agentExecPruned: 3,
                freedBytes: 48 * 1024 ** 3,
              },
            },
          }}
        />
      ),
    },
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
    if (request.path === '/workspace/disk-guard' && request.method === 'GET') {
      return queryClient.getQueryData<DiskGuardStatusResponse>(workspaceQueryKeys.diskGuard) ?? defaultDiskGuard
    }
    if (request.path === '/workspace/disk-guard/reclaim' && request.method === 'POST') {
      const status: DiskGuardStatusResponse = {
        ...defaultDiskGuard,
        reclaim: {
          state: 'running',
          startedAt: new Date().toISOString(),
          currentProject: 'sample-app',
          step: 'worktrees',
          reclaimed: 2,
          orphans: 0,
          slimmed: 0,
          agentExecPruned: 0,
          freedBytes: 1.5 * 1024 ** 3,
        },
      }
      return { started: true, status }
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
