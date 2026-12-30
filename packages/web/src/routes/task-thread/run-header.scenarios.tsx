import type { ApiRun } from '@open-mercato/cezar-api-client'

import { defineScenarios } from '../../../design/types'
import { RunHeader } from './run-header'

const base = {
  id: '0f8b6c2a-1111-4222-8333-944455556666',
  title: 'Add keyboard navigation to the command list',
  workflow: 'quick-task',
  task: 'Add keyboard navigation to the command list',
  status: 'running',
  createdAt: '2026-12-01T10:00:00Z',
  steps: [{ id: 'task', name: 'Task', kind: 'agent', status: 'running', iteration: 1, costUsd: 0 }],
  tokens: { input: 0, output: 0 },
  costUsd: 0,
  branch: 'cez/0f8b6c2a',
  autonomous: true,
} as unknown as ApiRun

export default defineScenarios({
  component: 'RunHeader',
  tags: ['header', 'menu'],
  scenarios: [
    { id: 'autonomous', label: 'Autonomous, running', render: () => <RunHeader run={base} /> },
    { id: 'supervised', label: 'Supervised, waiting', render: () => <RunHeader run={{ ...base, status: 'waiting', autonomous: false }} /> },
  ],
})
