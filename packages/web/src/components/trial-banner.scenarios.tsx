import type { HealthResponse } from '@open-mercato/cezar-api-client'

import { queryKeys } from '@/api/queries'

import { defineScenarios } from '../../design/types'
import { TrialBanner } from './trial-banner'

// Synthetic health: only the capability the banner reads is meaningful.
function health(trial: boolean): HealthResponse {
  return {
    version: '0.0.0-design',
    runtimeId: '00000000-0000-4000-8000-000000000001',
    repoRoot: '/repos/acme-widget',
    repo: { root: '/repos/acme-widget', branch: 'main' },
    checks: [],
    defaultRunner: 'claude',
    forge: null,
    projects: [],
    bootProject: 'acme-widget',
    capabilities: { localHandoff: true, terminal: false, designMode: false, followups: true, phonePairing: false, singleProject: true, automations: false, webhooks: false, dispatch: false, fileEdit: false, trial },
  } as unknown as HealthResponse
}

export default defineScenarios({
  component: 'TrialBanner',
  tags: ['banner', 'status'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    {
      id: 'trial-on',
      label: 'Trial copy (reset command hidden on a phone)',
      group: 'Trial',
      seed: (queryClient) => queryClient.setQueryData(queryKeys.health, health(true)),
      render: () => <TrialBanner />,
    },
  ],
  // Health is seeded; a refetch stays pending so the seeded answer holds.
  api: () => undefined,
})
