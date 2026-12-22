import type { QueryClient } from '@tanstack/react-query'

import { workspaceQueryKeys } from '@/api/queries'

import { defineScenarios } from '../../../design/types'
import { managerFixture } from './manager-fixtures'
import { WatchingPanel, WatchingSheet } from './manager-watching'

// Synthetic project and manager only. Times count from now so "in 12 min" stays stable.
const PROJECT = 'widget'
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString()
const FOLLOWED = { waitingForHuman: 0, monitoring: 0, queued: 0, running: 0, unknown: 0 }

function seed(queryClient: QueryClient) {
  queryClient.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: PROJECT, name: 'widget', root: '/work/widget', repoUrl: 'https://github.com/acme/widget', status: 'ok' }] })
  queryClient.setQueryData(workspaceQueryKeys.runsIndex, { runs: [], referenceStatuses: {}, perProjectLimit: 200, truncated: [] })
}

const panel = (overrides: Parameters<typeof managerFixture>[0]) => (
  <div className="flex">
    <WatchingPanel id="design-watching" manager={managerFixture({ connectedProjectIds: [PROJECT], jobs: [], ...overrides })} messages={[]} loadedAll onPatch={() => {}} onAddJob={() => {}} />
  </div>
)

const sheet = (overrides: Parameters<typeof managerFixture>[0]) => (
  <WatchingSheet open onOpenChange={() => {}} everyWidth id="design-sheet" manager={managerFixture({ connectedProjectIds: [PROJECT], jobs: [], ...overrides })} messages={[]} loadedAll onPatch={() => {}} onAddJob={() => {}} />
)

export default defineScenarios({
  component: 'WatchingPanel',
  tags: ['card', 'status', 'list'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    { id: 'scheduled', label: 'Idle, next check scheduled', group: 'Scheduled', seed, render: () => panel({ cronMinutes: 15, nextCheckAt: at(12), idleStatus: { reason: 'scheduled', nextWake: { at: at(12), source: 'watch' }, followed: FOLLOWED } }) },
    { id: 'goal-routine', label: 'Goal-driven, timer off, routine next', group: 'Scheduled', seed, render: () => panel({ cronMinutes: 0, idleStatus: { reason: 'scheduled', nextWake: { at: at(95), source: 'goal-routine' }, followed: FOLLOWED } }) },
    { id: 'waiting', label: 'Tasks wait for you, monitoring, queued', group: 'Blocked', seed, render: () => panel({ cronMinutes: 15, idleStatus: { reason: 'waiting-for-you', also: ['queued', 'monitoring', 'scheduled'], nextWake: { at: at(40), source: 'job' }, followed: { ...FOLLOWED, waitingForHuman: 2, monitoring: 1, queued: 1 } } }) },
    { id: 'monitoring', label: 'Monitoring an external event', group: 'Blocked', seed, render: () => panel({ cronMinutes: 0, idleStatus: { reason: 'monitoring', nextWake: { source: 'event-driven' }, followed: { ...FOLLOWED, monitoring: 2 } } }) },
    { id: 'usage-limit', label: 'Held by a usage limit', group: 'Blocked', seed, render: () => panel({ cronMinutes: 15, idleStatus: { reason: 'usage-limit', nextWake: { at: at(180), source: 'usage-limit-reset' }, followed: FOLLOWED } }) },
    { id: 'phone-sheet', label: 'Phone sheet, tasks wait for you', group: 'Blocked', seed, render: () => sheet({ cronMinutes: 15, idleStatus: { reason: 'waiting-for-you', also: ['scheduled'], nextWake: { at: at(40), source: 'job' }, followed: { ...FOLLOWED, waitingForHuman: 2, monitoring: 1 } } }) },
    { id: 'event-driven', label: 'Wakes only on an event', group: 'Not scheduled', seed, render: () => panel({ cronMinutes: 0, idleStatus: { reason: 'event-driven', nextWake: { source: 'event-driven' }, followed: FOLLOWED } }) },
    { id: 'no-routine', label: 'Goals, but no runnable routine', group: 'Not scheduled', seed, render: () => panel({ cronMinutes: 0, idleStatus: { reason: 'no-runnable-routine', nextWake: { source: 'event-driven' }, followed: FOLLOWED } }) },
    { id: 'unknown', label: 'Unknown', group: 'Not scheduled', seed, render: () => panel({ cronMinutes: 0, idleStatus: { reason: 'unknown', nextWake: { source: 'unknown' }, followed: { ...FOLLOWED, unknown: 1 } } }) },
    { id: 'deactivated', label: 'Deactivated', group: 'Not scheduled', seed, render: () => panel({ cronMinutes: 15, inactive: { since: at(-600) }, idleStatus: { reason: 'deactivated', nextWake: { source: 'event-driven' }, followed: FOLLOWED } }) },
    { id: 'working', label: 'Working: no idle status', group: 'Not scheduled', seed, render: () => panel({ status: 'working', cronMinutes: 15 }) },
  ],
})
