import type { QueryClient } from '@tanstack/react-query'

import { workspaceQueryKeys } from '@/api/queries'

import { defineScenarios } from '../../../design/types'
import { SessionCard } from './manager-session-card'

// Synthetic project and tasks only. Ages count from now, so each card's relative age ("3m", "3h") stays stable.
const PROJECT = 'widget'
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString()

const RUNS = [
  { id: 'run-running', title: 'Add retries to widget sync', status: 'running', minutes: 3, diffStat: { adds: 128, dels: 14, files: 6 } },
  { id: 'run-waiting', title: 'Choose a cache for the gadget API', status: 'waiting', minutes: 12, parkReportedAt: ago(12) },
  { id: 'run-asking', title: 'Pick a retry policy for gizmo uploads', status: 'waiting', minutes: 5 },
  { id: 'run-sign-in', title: 'Sync the sprocket catalog', status: 'waiting', minutes: 8, parked: { kind: 'auth', provider: 'claude', profileId: 'main', at: ago(8) } },
  { id: 'run-review', title: 'Fix badge spacing on the order summary', status: 'review', minutes: 40, diffStat: { adds: 9, dels: 3, files: 1 } },
  { id: 'run-done', title: 'Upgrade the test runner', status: 'done', minutes: 180, diffStat: { adds: 42, dels: 61, files: 8 } },
  { id: 'run-failed', title: 'Migrate the sprocket build to the new bundler', status: 'failed', minutes: 25 },
  { id: 'run-cancelled', title: 'Spike: render the dashboard on the server', status: 'cancelled', minutes: 600 },
  { id: 'run-queued', title: 'Rename the legacy gizmo flags', status: 'queued', minutes: 1 },
  { id: 'run-long', title: 'Make every dialog in the storefront and the admin panel reachable and dismissable from the keyboard, legacy ones included', status: 'running', minutes: 7, diffStat: { adds: 1520, dels: 980, files: 47 } },
] as const

function seed(queryClient: QueryClient) {
  queryClient.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: PROJECT, name: 'widget', root: '/work/widget', repoUrl: 'https://github.com/acme/widget', status: 'ok' }] })
  queryClient.setQueryData(workspaceQueryKeys.runsIndex, {
    runs: RUNS.map(({ minutes, ...run }) => ({
      projectId: PROJECT, archived: false, createdAt: ago(minutes + 30), lastActivityAt: ago(minutes), workflow: 'quick-task', ...run,
    })),
    referenceStatuses: {}, perProjectLimit: 200, truncated: [],
  })
}

const ORIGIN = { id: 'design-manager', name: 'Release desk' }
const card = (runId: string) => <SessionCard projectId={PROJECT} runId={runId} origin={ORIGIN} />

export default defineScenarios({
  component: 'SessionCard',
  tags: ['card', 'status', 'chat'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    { id: 'running', label: 'Running, with its diff', group: 'Working', seed, render: () => card('run-running') },
    { id: 'queued', label: 'Queued', group: 'Working', seed, render: () => card('run-queued') },
    { id: 'long-title', label: 'Long title, large diff', group: 'Working', seed, render: () => card('run-long') },
    { id: 'asking', label: 'Needs your answer', group: 'Needs you', seed, render: () => card('run-asking') },
    { id: 'sign-in', label: 'Needs an account sign-in', group: 'Needs you', seed, render: () => card('run-sign-in') },
    { id: 'review', label: 'Ready for review', group: 'Needs you', seed, render: () => card('run-review') },
    { id: 'done', label: 'Done', group: 'Settled', seed, render: () => card('run-done') },
    { id: 'waiting', label: 'Parked: its manager took it, off', group: 'Settled', seed, render: () => card('run-waiting') },
    { id: 'failed', label: 'Failed', group: 'Settled', seed, render: () => card('run-failed') },
    { id: 'cancelled', label: 'Cancelled', group: 'Settled', seed, render: () => card('run-cancelled') },
    { id: 'every-state', label: 'A stack of cards, one per state', group: 'Overview', seed, render: () => <div>{RUNS.map((run) => <div key={run.id}>{card(run.id)}</div>)}</div> },
    { id: 'unknown', label: 'Task not in the index', group: 'Loading & missing', seed, render: () => card('de81d115abcdef') },
    { id: 'loading', label: 'Index still loading', group: 'Loading & missing', render: () => card('run-running') },
  ],
})
