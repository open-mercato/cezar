import { queryScope, type AutomationListEntry, type AutomationLogRecord, type AutomationLogResponse } from '@open-mercato/cezar-api-client'
import type { QueryClient } from '@tanstack/react-query'

import { defineScenarios, type DesignApiRequest } from '../../../design/types'
import { AutomationLog } from './log'

const ID = 'auto-hourly'
const AUTOMATION = { id: ID, name: 'Hourly widget sync' } as AutomationListEntry

const row = (seq: number, ts: string, result: AutomationLogRecord['result'], rest: Partial<AutomationLogRecord> = {}): AutomationLogRecord =>
  ({ seq, ts, automationId: ID, revision: 1, result, ...rest })

/** An hourly schedule whose 10:00 run outlasted the next three rounds. */
const OVERLAP: AutomationLogResponse = {
  records: [
    row(7, '2026-09-16T14:00:02.000Z', 'launched', { reason: 'Scheduled run at Wed 14:00.', runId: 'run-b' }),
    row(6, '2026-09-16T13:00:01.000Z', 'skipped', { reason: 'Skipped the 13:00 run: the 10:00 run was still running.', overlapRunId: 'run-a' }),
    row(5, '2026-09-16T12:00:01.000Z', 'skipped', { reason: 'Skipped the 12:00 run: the 10:00 run was still running.', overlapRunId: 'run-a' }),
    row(4, '2026-09-16T11:00:01.000Z', 'skipped', { reason: 'Skipped the 11:00 run: the 10:00 run was still running.', overlapRunId: 'run-a' }),
    row(3, '2026-09-16T10:00:02.000Z', 'launched', { reason: 'Scheduled run at Wed 10:00.', runId: 'run-a' }),
    row(2, '2026-09-16T09:00:01.000Z', 'skipped', { reason: 'Missed 2 older occurrences while cezar was not running; only the latest one caught up.' }),
    row(1, '2026-09-16T09:00:02.000Z', 'catch-up', { reason: 'Caught up the Wed 09:00 occurrence missed while cezar was not running.', runId: 'run-0' }),
  ],
  runs: {
    'run-b': { title: 'Sync widgets', status: 'running', children: [] },
    'run-a': { title: 'Sync widgets', status: 'done', children: [] },
    'run-0': { title: 'Sync widgets', status: 'done', children: [] },
  },
}

const SINGLE: AutomationLogResponse = { records: OVERLAP.records.filter((record) => record.seq !== 4 && record.seq !== 5), runs: OVERLAP.runs }

/** A nightly audit with quiet rounds, findings, and two rounds that can be retried. */
const SCRIPTED: AutomationLogResponse = {
  records: [
    row(5, '2026-09-17T04:01:07.000Z', 'skipped', { reason: 'Another launch held the automation lease after the script finished. Retry it from the log.', receiptId: 'rcpt-lease', script: { verdict: 'work', exitCode: 0, durationMs: 7_000, agentStarted: false } }),
    row(4, '2026-09-16T04:00:09.000Z', 'nothing-to-do', { reason: 'Nothing to do: the script printed nothing.', script: { verdict: 'nothing', exitCode: 0, durationMs: 8_400, agentStarted: false } }),
    row(3, '2026-09-15T04:00:31.000Z', 'launched', { reason: 'Scheduled run at Tue 04:00. The script found work: 2 advisories.', runId: 'run-s', script: { verdict: 'work', exitCode: 0, durationMs: 30_200, agentStarted: true, stdoutTail: 'widget-core 2.1.0 → 2.1.4 (moderate)\nsample-lib 0.9.2 → 0.9.3 (low)' } }),
    row(2, '2026-09-14T04:00:05.000Z', 'failed', { reason: 'The script failed with exit code 2: registry unreachable.', receiptId: 'rcpt-s', script: { verdict: 'failed', exitCode: 2, durationMs: 5_100, agentStarted: false, stderrTail: 'error: registry unreachable' } }),
    row(1, '2026-09-13T04:00:07.000Z', 'nothing-to-do', { reason: 'Nothing to do: the script printed nothing.', script: { verdict: 'nothing', exitCode: 0, durationMs: 7_000, agentStarted: false } }),
  ],
  retryableReceiptIds: ['rcpt-lease', 'rcpt-s'],
  runs: { 'run-s': { title: 'Bump two advisories', status: 'done', children: [] } },
}

/** The overlapped run is still going: its link reads "Open running task". */
const RUNNING: AutomationLogResponse = {
  records: [
    row(3, '2026-09-16T13:00:01.000Z', 'skipped', { reason: 'Skipped the 13:00 run: the 11:00 run was still running.', overlapRunId: 'run-c' }),
    row(2, '2026-09-16T12:00:01.000Z', 'skipped', { reason: 'Skipped the 12:00 run: the 11:00 run was still running.', overlapRunId: 'run-c' }),
    row(1, '2026-09-16T11:00:02.000Z', 'launched', { reason: 'Scheduled run at Wed 11:00.', runId: 'run-c' }),
  ],
  runs: { 'run-c': { title: 'Sync widgets', status: 'running', children: [] } },
}

const LOGS: Record<string, AutomationLogResponse> = { [ID]: OVERLAP, 'auto-single': SINGLE, 'auto-running': RUNNING, 'auto-scripted': SCRIPTED }

function api(request: DesignApiRequest): unknown {
  if (request.path === '/automation-log') return LOGS[request.query.get('automationId') ?? ''] ?? { records: [], runs: {} }
  return undefined
}

export default defineScenarios({
  component: 'AutomationLog',
  tags: ['list', 'status'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api,
  scenarios: [
    {
      id: 'overlap',
      label: 'Rounds skipped behind a long run',
      group: 'Overlap',
      seed: (queryClient: QueryClient) => queryClient.setQueryData([queryScope(), 'automation-log', ID], OVERLAP),
      render: () => <AutomationLog automationId={ID} automation={AUTOMATION} timeZone="UTC" onBack={() => undefined} />,
    },
    {
      id: 'still-running',
      label: 'Skipped behind a run still going',
      group: 'Overlap',
      seed: (queryClient: QueryClient) => queryClient.setQueryData([queryScope(), 'automation-log', 'auto-running'], RUNNING),
      render: () => <AutomationLog automationId="auto-running" automation={AUTOMATION} timeZone="UTC" onBack={() => undefined} />,
    },
    {
      id: 'single-skip',
      label: 'One round skipped',
      group: 'Overlap',
      seed: (queryClient: QueryClient) => queryClient.setQueryData([queryScope(), 'automation-log', 'auto-single'], SINGLE),
      render: () => <AutomationLog automationId="auto-single" automation={AUTOMATION} timeZone="UTC" onBack={() => undefined} />,
    },
    {
      id: 'prepare-script',
      label: 'Prepare script rounds',
      group: 'Prepare script',
      seed: (queryClient: QueryClient) => queryClient.setQueryData([queryScope(), 'automation-log', 'auto-scripted'], SCRIPTED),
      render: () => <AutomationLog automationId="auto-scripted" automation={{ id: 'auto-scripted', name: 'Nightly dependency audit' } as AutomationListEntry} timeZone="UTC" onBack={() => undefined} />,
    },
  ],
})
