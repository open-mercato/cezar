import type { SelfUpdateStatus } from '@open-mercato/cezar-api-client'
import { z } from 'zod'

import { workspaceQueryKeys } from '@/api/queries'

import { defineScenarios } from '../../design/types'
import { BuildSkewBannerView } from './build-skew-banner'

const dataSchema = z.object({
  /** `page`: the server moved on, reload. `server`: the files are newer than the process, restart. */
  skew: z.enum(['page', 'server']),
  /** A managed install can restart itself (shows the Restart buttons). */
  managed: z.boolean(),
  /** What a restart would interrupt; non-empty turns Restart into "Restart when idle". */
  blockers: z.array(z.string()),
  /** "Restart when idle" was already asked for. */
  scheduled: z.boolean(),
  jobError: z.string(),
})
type Data = z.infer<typeof dataSchema>

const base: Data = { skew: 'page', managed: true, blockers: [], scheduled: false, jobError: '' }

function selfUpdate(data: Data): SelfUpdateStatus {
  return {
    version: '1.4.0',
    installKind: data.managed ? 'managed' : 'global-npm',
    entry: 'cezar.js',
    canSelfUpdate: data.managed,
    channel: 'stable',
    restartMode: 'reexec',
    latest: { stable: '1.4.0', nightly: null },
    updateAvailable: null,
    checkedAt: '2026-12-01T10:00:00Z',
    installed: data.managed ? [{ id: 'v1.4.0', version: '1.4.0', source: 'registry', installedAt: '2026-12-01T09:00:00Z', active: true }] : [],
    available: [],
    job: data.jobError ? { status: 'failed', target: '1.4.0', startedAt: '2026-12-01T10:00:00Z', finishedAt: '2026-12-01T10:01:00Z', log: [], error: data.jobError } : null,
    scheduled: data.scheduled ? { target: '1.4.0', requestedAt: '2026-12-01T10:00:00Z' } : null,
    activeRuns: data.blockers.length,
    restartBlockers: data.blockers,
  }
}

export default defineScenarios<Data>({
  component: 'BuildSkewBanner',
  tags: ['banner', 'status', 'button'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  controls: {
    schema: dataSchema,
    seed: (queryClient, data) => queryClient.setQueryData(workspaceQueryKeys.selfUpdate, selfUpdate(data)),
    render: (data) => <BuildSkewBannerView skew={data.skew} />,
  },
  scenarios: [
    { id: 'page-refresh', label: 'New version ready · Refresh', group: 'Reload the page', data: base },
    { id: 'page-unmanaged', label: 'Refresh only (no self-restart)', group: 'Reload the page', data: { ...base, managed: false } },
    { id: 'page-busy', label: 'Busy · Restart when idle', group: 'Reload the page', data: { ...base, blockers: ['2 tasks (Fix parser, Docs)'] } },
    { id: 'page-scheduled', label: 'Restart scheduled, waiting', group: 'Reload the page', data: { ...base, blockers: ['1 task (Fix parser)'], scheduled: true } },
    { id: 'server-restart', label: 'Restart to update · Restart', group: 'Restart the server', data: { ...base, skew: 'server' } },
    { id: 'server-unmanaged', label: 'Restart by hand', group: 'Restart the server', data: { ...base, skew: 'server', managed: false } },
    { id: 'server-restart-failed', label: 'Restart failed', group: 'Restart the server', data: { ...base, skew: 'server', jobError: 'npm exited with code 1' } },
  ],
})
