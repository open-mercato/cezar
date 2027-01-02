import type { ApiRun } from '@open-mercato/cezar-api-client'

import { defineScenarios } from '../../../design/types'
import type { StepUpdate } from './artifact-bridge'
import { AssetsAskComposer } from './ask-composer'
import { holdStepReport } from './pending-steps'

const run = {
  id: 'run-1',
  title: 'Move the status page',
  workflow: 'quick-task',
  task: 'Move the status page.',
  status: 'waiting',
  createdAt: '2026-12-01T10:00:00.000Z',
  tokensUsed: 0,
  archived: false,
  steps: [{ id: 'task', name: 'Do the task', kind: 'agent', status: 'done', iterations: 1, tokensUsed: 0, sessionId: 'sess-1' }],
} as unknown as ApiRun
const noop = () => {}

const PLAN = 'fernhill-status-page-move'
const steps: StepUpdate[] = [
  { plan: PLAN, step: 'test-subscriber-mail', status: 'done', at: '2026-12-29T16:48:05+01:00' },
  { plan: PLAN, step: 'switch-dns', status: 'failed', note: 'The old address still answers after 20 minutes.', at: '2026-12-29T16:54:31+01:00' },
  { plan: PLAN, step: 'remove-old-host', status: 'blocked', at: '2026-12-29T16:55:02+01:00' },
]

// Each cell holds its own updates, as a plan page's messages would have left them.
function withSteps(id: string, status: ApiRun['status'], held: StepUpdate[]) {
  const asset = `${id}.html`
  for (const step of held) holdStepReport(run.id, asset, step)
  return <AssetsAskComposer run={{ ...run, status }} asset={asset} reference={null} onClearReference={noop} />
}

export default defineScenarios({
  component: 'AssetsAskComposer',
  tags: ['form', 'chat'],
  scenarios: [
    { id: 'steps', label: 'Step updates, task waiting', render: () => withSteps('steps', 'waiting', steps) },
    { id: 'steps-ended', label: 'One step update, task ended', render: () => withSteps('steps-ended', 'done', steps.slice(0, 1)) },
    {
      id: 'reference',
      label: 'Element referenced',
      render: () => <AssetsAskComposer run={run} asset="impact.html" reference={{ ref: 'cap-review-gate', label: 'Review gate' }} onClearReference={noop} />,
    },
  ],
  api: ({ path }) => (path === '/providers/status' ? { providers: [{ provider: 'claude', status: 'connected', enabled: true }] } : undefined),
})
