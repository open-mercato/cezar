import { useState } from 'react'

import { queryKeys, workspaceQueryKeys } from '@/api/queries'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { defineScenarios } from '../../../design/types'
import { ManagerAgentDialog } from './manager-agent-dialog'
import { managerFixture } from './manager-fixtures'
import type { ManagerPatch } from './manager-pickers'

const noop = () => {}

/** Applies a patch the way the server stores it: null clears a field, an empty chain is none. */
function applied(manager: ManagerSummary, patch: ManagerPatch): ManagerSummary {
  const next: Record<string, unknown> = { ...manager }
  for (const [key, value] of Object.entries(patch)) {
    if (value === null || (Array.isArray(value) && value.length === 0)) delete next[key]
    else next[key] = value
  }
  return next as unknown as ManagerSummary
}

function Dialog({ initial }: { initial: ManagerSummary }) {
  const [manager, setManager] = useState(initial)
  return <ManagerAgentDialog manager={manager} onPatch={(patch) => setManager((current) => applied(current, patch))} onClose={noop} onCloseAutoFocus={noop} />
}

// Synthetic accounts only.
export default defineScenarios({
  component: 'ManagerAgentDialog',
  tags: ['dialog', 'list', 'button'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    {
      id: 'chain',
      label: 'Primary with backups',
      group: 'Chain',
      seed: (client) => {
        client.setQueryData(workspaceQueryKeys.providerStatus, { providers: ['claude', 'codex'].map((provider) => ({ provider, status: 'connected', enabled: true })) })
        client.setQueryData(workspaceQueryKeys.agentProfiles, {
          profiles: [{ id: 'work', provider: 'claude', label: 'Work' }, { id: 'spare', provider: 'claude', label: 'Spare' }],
          defaults: {},
        })
        client.setQueryData(queryKeys.health, { ok: true, defaultRunner: 'claude' })
      },
      render: () => (
        <Dialog initial={managerFixture({
          runner: 'claude', agentProfile: 'work',
          backups: [{ runner: 'codex', model: 'gpt-5.5' }, { runner: 'claude', agentProfile: 'spare', model: 'opus', effort: 'medium' }],
        })} />
      ),
    },
    {
      id: 'single',
      label: 'Only one agent',
      group: 'Chain',
      seed: (client) => {
        client.setQueryData(workspaceQueryKeys.providerStatus, { providers: [{ provider: 'claude', status: 'connected', enabled: true }] })
        client.setQueryData(queryKeys.health, { ok: true, defaultRunner: 'claude' })
      },
      render: () => <Dialog initial={managerFixture({ runner: 'claude' })} />,
    },
  ],
})
