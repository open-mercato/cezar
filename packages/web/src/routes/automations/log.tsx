import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftIcon, ArrowUpRightIcon, PencilIcon, RotateCcwIcon } from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'

import { getAutomationLog, retryAutomationReceipt } from '@/api/client'
import { onWorkspaceEvent } from '@/api/global-events'
import { useRuns } from '@/api/queries'
import { Pill } from '@/components/pill'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/toaster'
import { logTime, resultTone, usd, AUTOMATION_COST_VISIBLE } from '@/lib/automation-format'
import { Link, useNavigate } from '@/lib/project-router'
import {
  queryScope,
  type AutomationEvent,
  type AutomationListEntry,
  type AutomationLogRecord,
  type AutomationLogResult,
  type AutomationLogRun,
  type ApiRun,
} from '@open-mercato/cezar-api-client'

import { PageState } from './automations-route'
import { runAttention } from './automation-state'

/**
 * `/automations/:id/log` — one automation's execution log (spec 2026-09-14-automations-redesign
 * § UI/UX 5, kit `AutomationLogView`). Newest first, the server's 100-row cap; every stamp is in
 * the SERVER's zone, the one the schedule fires in. A launched row links to its task and, when
 * the run dispatched children, lists them indented under it with each child's cost beside it.
 *
 * The result/event filters narrow the loaded rows client-side: the query key stays one per
 * automation, so a filter flip never costs a request and the `automation-change` invalidation
 * has exactly one entry to refresh.
 */
export function AutomationLog({ automationId, automation, timeZone, onBack }: {
  automationId: string
  automation?: AutomationListEntry
  timeZone?: string
  onBack: () => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const scope = queryScope()
  const queryKey = useMemo(() => [scope, 'automation-log', automationId] as const, [scope, automationId])
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getAutomationLog(automationId, { signal }),
  })
  const [result, setResult] = useState<AutomationLogResult | 'all'>('all')
  const [event, setEvent] = useState<AutomationEvent | 'all'>('all')

  // A fire, a retry or a pause from anywhere (the scheduler, the CLI, another tab) lands as a
  // workspace event; the log is authoritative on disk, so refetch rather than patch.
  useEffect(() => onWorkspaceEvent((name, payload) => {
    if (name !== 'automation-change') return
    const changed = payload as { automationId?: unknown }
    if (changed.automationId === automationId) void queryClient.invalidateQueries({ queryKey })
  }), [automationId, queryClient, queryKey])

  const retry = useMutation({
    mutationFn: (receiptId: string) => retryAutomationReceipt(receiptId),
    onSuccess: () => queryClient.invalidateQueries({ queryKey }),
    onError: (error) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }),
  })

  // The run an overlap skip waited behind, live: its link reads "Open task" once it finishes.
  const overlapIds = useMemo(() => [...new Set((query.data?.records ?? []).flatMap((record) => record.overlapRunId ?? []))].sort().join(' '), [query.data?.records])
  const selectOverlapStatuses = useMemo(() => {
    const ids = new Set(overlapIds.split(' '))
    return (runs: ApiRun[]) => Object.fromEntries(runs.filter((run) => ids.has(run.id)).map((run) => [run.id, run.status]))
  }, [overlapIds])
  const liveStatuses = useRuns(selectOverlapStatuses)

  const zone = timeZone ?? 'UTC'
  const retryableIds = useMemo(() => query.data?.retryableReceiptIds && new Set(query.data.retryableReceiptIds), [query.data?.retryableReceiptIds])
  const latestReceiptRows = useMemo(() => {
    const latest = new Map<string, AutomationLogRecord>()
    for (const record of query.data?.records ?? []) {
      if (record.receiptId && !latest.has(record.receiptId)) latest.set(record.receiptId, record)
    }
    return latest
  }, [query.data?.records])
  const records = useMemo(() => {
    const rows = query.data?.records.filter((record) =>
      (result === 'all' || record.result === result) && (event === 'all' || record.event === event))
    return rows === undefined ? undefined : collapseOverlaps(rows)
  }, [query.data?.records, result, event])

  return (
    <div data-route="automations" data-slot="automation-log" className="flex min-h-full flex-col">
      <header className="sticky top-0 z-10 flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-background px-3 py-2 sm:h-14 sm:flex-nowrap sm:gap-3 sm:px-5 sm:py-0">
        <Button variant="ghost" size="icon-sm" aria-label="Back" onClick={onBack}>
          <ArrowLeftIcon className="size-[15px]" />
        </Button>
        <h1 className="m-0 min-w-0 flex-1 truncate text-base font-semibold sm:flex-none">{automation ? automation.name : 'Automation'}</h1>
        <span className="hidden text-ui text-muted-foreground sm:inline">· execution log</span>
        <div className="order-last flex basis-full items-center gap-2 sm:order-none sm:flex-1 sm:basis-auto sm:justify-end">
          <Select value={result} onValueChange={(next) => setResult(next as AutomationLogResult | 'all')}>
            <SelectTrigger size="sm" aria-label="Filter by result" className="text-label">
              <SelectValue placeholder="All results" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All results</SelectItem>
              {RESULTS.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}
            </SelectContent>
          </Select>
          <Select value={event} onValueChange={(next) => setEvent(next as AutomationEvent | 'all')}>
            <SelectTrigger size="sm" aria-label="Filter by event" className="text-label">
              <SelectValue placeholder="All events" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All events</SelectItem>
              {EVENTS.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <Button variant="outline" size="sm" onClick={() => navigate(`/automations/${encodeURIComponent(automationId)}`)}>
          <PencilIcon className="size-[13px]" />
          Edit
        </Button>
      </header>

      <div className="flex justify-center p-3 sm:p-5">
        {query.isError ? (
          <div className="w-full max-w-[820px]"><PageState text={query.error instanceof Error ? query.error.message : String(query.error)} /></div>
        ) : records === undefined ? (
          <div className="w-full max-w-[820px]"><PageState text="Loading execution log…" /></div>
        ) : records.length === 0 ? (
          <div className="w-full max-w-[820px]"><PageState text="No checks have run yet." /></div>
        ) : (
          <Card flush className="w-full max-w-[820px]">
            {records.map(({ record, count }, index) => (
              <LogRow
                key={record.seq}
                record={record}
                count={count}
                run={record.runId === undefined ? undefined : query.data?.runs[record.runId]}
                overlapStatus={record.overlapRunId === undefined ? undefined
                  : liveStatuses.data?.[record.overlapRunId] ?? query.data?.runs[record.overlapRunId]?.status}
                last={index === records.length - 1}
                timeZone={zone}
                retryable={record.receiptId && latestReceiptRows.get(record.receiptId) === record ? retryReceipt(record, retryableIds) : undefined}
                retrying={retry.isPending && retry.variables === record.receiptId}
                onRetry={(receiptId) => retry.mutate(receiptId)}
              />
            ))}
          </Card>
        )}
      </div>
    </div>
  )
}

/** Every result the log can hold, in the contract's order — the filter's menu. */
const RESULTS: readonly AutomationLogResult[] = [
  'launched', 'no-match', 'duplicate', 'rate-limited', 'error', 'baseline', 'preview',
  'manual', 'catch-up', 'skipped', 'failed', 'nothing-to-do', 'script-ok',
]

/** The twelve bounded polls a GitHub automation can watch. */
const EVENTS: readonly AutomationEvent[] = [
  'pull_request.opened', 'pull_request.ready_for_review', 'issue.opened', 'issue.labeled', 'issue.unlabeled',
  'pull_request.labeled', 'pull_request.unlabeled',
  'pull_request.reviewed', 'pull_request.review_requested', 'pull_request.rereview_requested',
  'pull_request.closed', 'pull_request.merged',
]

/** Consecutive rounds skipped behind the same in-flight run collapse into one row with a count
 *  (newest first, so the row keeps the latest skip's reason and time). */
export function collapseOverlaps(records: AutomationLogRecord[]): Array<{ record: AutomationLogRecord; count: number }> {
  const rows: Array<{ record: AutomationLogRecord; count: number }> = []
  for (const record of records) {
    const previous = rows.at(-1)
    if (record.overlapRunId !== undefined && previous?.record.overlapRunId === record.overlapRunId) previous.count += 1
    else rows.push({ record, count: 1 })
  }
  return rows
}

/** The overlapped run's link follows its state: it is only "running" while it still is. */
export function overlapLinkLabel(status: AutomationLogRun['status'] | undefined): string {
  if (status === 'running') return 'Open running task'
  if (status === 'queued') return 'Open queued task'
  return 'Open task'
}

/** Older servers only offered retry for failed launches. New servers identify eligible receipts. */
function retryReceipt(record: AutomationLogRecord, eligible: ReadonlySet<string> | undefined): string | undefined {
  if (!record.receiptId || record.runId !== undefined) return undefined
  if (record.result !== 'failed' && record.result !== 'skipped') return undefined
  return (eligible?.has(record.receiptId) ?? record.result === 'failed') ? record.receiptId : undefined
}

/** One log row — kit values 1:1: grid `90px 110px 1fr auto auto`, `12px 16px`, 13px, gaps 8/12. */
function LogRow({ record, count = 1, run, overlapStatus, last, timeZone, retryable, retrying, onRetry }: {
  record: AutomationLogRecord
  count?: number
  /** The current status of the run an overlap skip waited behind, when known. */
  overlapStatus?: AutomationLogRun['status']
  run: AutomationLogRun | undefined
  last: boolean
  timeZone: string
  retryable?: string
  retrying: boolean
  onRetry: (receiptId: string) => void
}) {
  // A round skipped behind a still-running run warns that the schedule is too tight.
  const overlap = record.overlapRunId
  const tone = overlap !== undefined ? 'pending' : resultTone(record.result)
  const children = run?.children ?? []
  const actionClass = AUTOMATION_COST_VISIBLE ? 'justify-self-end' : 'col-start-2 justify-self-end sm:col-start-auto'
  return (
    <div
      data-slot="log-row"
      data-result={record.result}
      {...(overlap !== undefined ? { 'data-warning': 'overlap' } : {})}
      className={`grid grid-cols-[auto_1fr] ${AUTOMATION_COST_VISIBLE ? 'sm:grid-cols-[90px_110px_1fr_auto_auto]' : 'sm:grid-cols-[90px_110px_1fr_auto]'} items-center gap-x-3 gap-y-2 px-4 py-3 text-ui ${last ? '' : 'border-b border-border'}`}
    >
      <span className="text-label font-medium text-muted-foreground tabular-nums">{logTime(record.ts, timeZone)}</span>
      <Pill dot={tone} className="w-fit">{record.result}</Pill>
      <span className={`col-span-full min-w-0 break-words sm:col-span-1 ${tone === 'danger' ? 'text-danger' : overlap !== undefined ? 'text-warning' : 'text-muted-foreground'}`}>
        {record.reason ?? ''}
        {count > 1 ? ` ${count} rounds in a row were skipped behind this run; the schedule may be too tight.` : ''}
      </span>
      {AUTOMATION_COST_VISIBLE ? <span className="text-label text-soft-foreground tabular-nums">{run?.costUsd === undefined ? '—' : usd(run.costUsd)}</span> : null}
      {record.runId !== undefined ? (
        <Button variant="ghost" size="sm" className={actionClass} asChild>
          <Link to={`/tasks/${encodeURIComponent(record.runId)}`}>
            Open task
            <ArrowUpRightIcon className="size-3" />
          </Link>
        </Button>
      ) : overlap !== undefined ? (
        <Button variant="ghost" size="sm" className={actionClass} asChild>
          <Link to={`/tasks/${encodeURIComponent(overlap)}`}>
            {overlapLinkLabel(overlapStatus)}
            <ArrowUpRightIcon className="size-3" />
          </Link>
        </Button>
      ) : retryable !== undefined ? (
        <Button variant="ghost" size="sm" className={actionClass} disabled={retrying} onClick={() => onRetry(retryable)}>
          <RotateCcwIcon className="size-3" />
          {record.result === 'skipped' ? 'Retry round' : 'Retry task'}
        </Button>
      ) : (
        <span className="hidden sm:block" />
      )}
      {record.script && (record.script.stdoutTail || record.script.stderrTail) ? <ScriptOutput script={record.script} /> : null}
      {children.length > 0 ? (
        <div className="col-span-full flex flex-col gap-1 pl-3.5">
          {children.map((child) => {
            const attention = runAttention(child.status)
            return (
            <div key={child.runId} data-slot="log-child" className={`grid ${AUTOMATION_COST_VISIBLE ? 'grid-cols-[14px_70px_1fr_auto_auto]' : 'grid-cols-[14px_70px_1fr_auto]'} items-center gap-2.5 text-label`}>
              <span className="font-mono text-meta text-soft-foreground">└</span>
              <span className="w-fit rounded-full bg-muted px-1.5 py-px text-micro font-medium text-muted-foreground">{child.kind ?? 'implement'}</span>
              <span className="flex min-w-0 items-center gap-2">
                <StatusDot tone={attention.tone} pulse={attention.pulse} />
                <span className="overflow-hidden text-ellipsis whitespace-nowrap">{child.title}</span>
              </span>
              {AUTOMATION_COST_VISIBLE ? <span className="text-meta text-soft-foreground tabular-nums">{child.costUsd === undefined ? '—' : usd(child.costUsd)}</span> : null}
              <Button variant="ghost" size="sm" className="h-6" asChild>
                <Link to={`/tasks/${encodeURIComponent(child.runId)}`}>
                  Open
                  <ArrowUpRightIcon className="size-[11px]" />
                </Link>
              </Button>
            </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

/** The prepare script's output tails (spec 2026-12-15-automation-prepare-scripts), folded by default. */
function ScriptOutput({ script }: { script: NonNullable<AutomationLogRecord['script']> }) {
  const seconds = (script.durationMs / 1000).toFixed(1)
  return (
    <details data-slot="log-script" className="col-span-full pl-3.5 text-label text-muted-foreground">
      <summary className="cursor-pointer select-none">
        Script output · exit {script.exitCode} · {seconds} s{script.agentStarted ? ' · agent started' : ''}
      </summary>
      {script.stderrTail ? <pre className={`mt-1.5 max-h-48 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-meta whitespace-pre-wrap ${script.verdict === 'failed' ? 'text-danger' : 'text-muted-foreground'}`}>{script.stderrTail}</pre> : null}
      {script.stdoutTail ? <pre className="mt-1.5 max-h-48 overflow-auto rounded-md bg-muted px-2.5 py-2 font-mono text-meta whitespace-pre-wrap">{script.stdoutTail}</pre> : null}
    </details>
  )
}
