import type { QueryClient } from '@tanstack/react-query'
import type { TerminalState } from '@open-mercato/cezar-api-client'

import { defineScenarios, type DesignApiRequest } from '../../../../design/types'
import { TerminalStatusBar } from './branch-terminal'

// Synthetic project, runs and shells only.
const PROJECT = 'widget'
const at = '2026-12-04T09:00:00.000Z'
const shell = (label: string, busy: boolean | null, exitCode: number | null = null) => ({
  id: `term-${label.length}`, runId: 'run', cwd: '/tmp/design/widget-parser', shell: '/bin/zsh', cols: 120, rows: 30, startedAt: at,
  exitCode, label, busy, topic: `terminal:${label.length}`,
})

const STATES: Record<string, TerminalState> = {
  'run-dev': { available: true, sessions: [shell('npm run dev', true)] },
  'run-long': { available: true, sessions: [shell('npm run test -- packages/widget/src/parser --watch --reporter=verbose --coverage', true)] },
  'run-idle': { available: true, sessions: [shell('Terminal 1', false)] },
  'run-none': { available: true, sessions: [] },
  'run-off': { available: false, reason: 'The terminal is not available on this host.', sessions: [] },
}

const seed = (runId: string) => (queryClient: QueryClient) => queryClient.setQueryData(['branch-terminal', PROJECT, runId], STATES[runId])

function api({ method, path }: DesignApiRequest): unknown {
  const match = /^\/runs\/([^/]+)\/terminal$/.exec(path)
  return method === 'GET' && match ? STATES[decodeURIComponent(match[1]!)] : undefined
}

function Bar({ runId }: { runId: string }) {
  return (
    <div className="flex h-48 flex-col justify-end border border-border bg-background">
      <TerminalStatusBar projectId={PROJECT} runId={runId} onOpen={() => {}} />
    </div>
  )
}

export default defineScenarios({
  component: 'TerminalStatusBar',
  tags: ['status', 'button', 'code'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  scenarios: [
    { id: 'running', label: 'Dev server running', group: 'Running', seed: seed('run-dev'), render: () => <Bar runId="run-dev" /> },
    { id: 'running-long', label: 'A long command, truncated', group: 'Running', seed: seed('run-long'), render: () => <Bar runId="run-long" /> },
    { id: 'idle', label: 'Shell open, nothing running', group: 'Idle', seed: seed('run-idle'), render: () => <Bar runId="run-idle" /> },
    { id: 'no-shells', label: 'No shells yet', group: 'Idle', seed: seed('run-none'), render: () => <Bar runId="run-none" /> },
    { id: 'unavailable', label: 'Host has no terminal: nothing drawn', group: 'Unavailable', seed: seed('run-off'), render: () => <Bar runId="run-off" /> },
  ],
})
