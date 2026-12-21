import type { SetWorkspaceConfigInput, WorkspaceConfigResponse } from '@open-mercato/cezar-api-client'

import { defineScenarios, type DesignApiRequest } from '../../../design/types'
import { ResourcesForm } from './resources-section'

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

let saved = base

export default defineScenarios({
  component: 'ResourcesForm',
  tags: ['form', 'card'],
  scenarios: [
    { id: 'defaults', label: 'Defaults', group: 'Disk', render: () => <ResourcesForm config={base} /> },
    {
      id: 'auto-reclaim-off',
      label: 'Automatic low-disk reclaim off',
      group: 'Disk',
      render: () => <ResourcesForm config={withResources({ autoReclaimOnLowDisk: false })} />,
    },
    {
      id: 'guard-off',
      label: 'Disk guard thresholds off',
      group: 'Disk',
      render: () => <ResourcesForm config={withResources({ diskGuard: { minFreePercent: 0, minFreeGb: 0, maxWorktreesGb: 0 } })} />,
    },
  ],
  api(request: DesignApiRequest) {
    if (request.path !== '/workspace/config') return undefined
    if (request.method === 'PUT') {
      const patch = request.body as SetWorkspaceConfigInput
      const { diskGuard, ...rest } = patch.resources ?? {}
      saved = {
        ...saved,
        resources: { ...saved.resources, ...rest, diskGuard: { ...saved.resources.diskGuard, ...diskGuard } } as WorkspaceConfigResponse['resources'],
      }
    }
    return saved
  },
})
