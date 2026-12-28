import { CheckIcon, CircleDollarSignIcon, ClockIcon, CoinsIcon, CopyIcon, CpuIcon, FolderIcon, GitBranchIcon, GitForkIcon, PencilIcon, TimerIcon } from 'lucide-react'
import { useState, type ComponentType, type ReactNode } from 'react'

import { useRunClaudeAccount } from '@/api/agent-accounts'
import { usePlanUsageConsumers } from '@/api/plan-usage'
import { useHealth, useProjects } from '@/api/queries'
import type { ApiRun } from '@open-mercato/cezar-api-client'
import { accountPart, LIVE_USAGE_STALE_MS, liveUsageParts, liveUsageTone, timeLeft, type LiveUsageTone } from '@/components/live-usage'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { toast } from '@/components/ui/toaster'
import { writeClipboard } from '@/lib/clipboard'
import { compactTokens, formatDuration, shortAge } from '@/lib/format'
import { approxPp, PLAN_LIMIT_RUNNERS, taskWindows } from '@/lib/plan-usage'
import { useActiveProjectId } from '@/lib/project-router'
import { formatCost } from '@/lib/tasks-table'
import { usageMetricVisibility } from '@/lib/token-metrics'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'

import { isRunActive } from './run-actions'
import { useRunEngine } from './run-engine'

type Icon = ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' }>

const BAR_CLASS: Record<LiveUsageTone, string> = { neutral: 'bg-muted-foreground', success: 'bg-success', warning: 'bg-warning', danger: 'bg-danger' }
const TEXT_CLASS: Record<LiveUsageTone, string> = { neutral: 'text-foreground', success: 'text-success', warning: 'text-warning', danger: 'text-danger' }
const LIMIT_LABELS: Record<string, string> = { five_hour: '5-hour', seven_day: 'Weekly' }
const SHA = /^[0-9a-f]{7,40}$/i

/**
 * The new view's task details: the title opens a card of what the task is (project, age, branch,
 * what it forked from), what it spent, and how much plan limit is left. Rename sits on the card.
 */
export function TaskDetailsCard({ run, title, onRename }: { run: ApiRun; title: string; onRename: () => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button type="button" data-slot="run-title-details" title={run.task} className="flex min-w-0 items-center gap-1 rounded-md text-left outline-none hover:text-foreground/80 focus-visible:ring-[3px] focus-visible:ring-ring/50">
          <h1 className="min-w-0 truncate text-lead font-semibold">{title}</h1>
        </button>
      </PopoverTrigger>
      <PopoverContent align="start" data-slot="run-title-details-content" className="w-[340px] max-w-[calc(100vw-2rem)] gap-0 overflow-hidden rounded-xl p-0">
        {open ? <Details run={run} title={title} onRename={() => { setOpen(false); onRename() }} /> : null}
      </PopoverContent>
    </Popover>
  )
}

function Details({ run, title, onRename }: { run: ApiRun; title: string; onRename: () => void }) {
  const projectId = useActiveProjectId()
  const project = useProjects().data?.projects.find((p) => p.id === projectId)
  const visibility = usageMetricVisibility(useHealth().data)
  const { modelLabel, actualModel, model } = useRunEngine(run)
  const live = isRunActive(run.status) && !run.finishedAt
  const now = useNow(live ? 1000 : 30_000)
  const startedAt = run.startedAt ? Date.parse(run.startedAt) : Number.NaN
  const duration = Number.isFinite(startedAt) ? formatDuration((run.finishedAt ? Date.parse(run.finishedAt) : now) - startedAt) : ''
  const age = shortAge(run.createdAt, now)
  const tokens = visibility.tokens && (run.inputTokens !== undefined || run.outputTokens !== undefined)
    ? (run.inputTokens ?? 0) + (run.outputTokens ?? 0)
    : undefined
  const cost = visibility.cost && run.costUsd ? formatCost(run.costUsd) : ''
  const base = run.baseBranch && !SHA.test(run.baseBranch) ? run.baseBranch : undefined

  return (
    <div data-slot="task-details" className="flex flex-col text-label">
      <div className="flex items-start gap-2 px-4 pt-3.5 pb-2">
        <p className="line-clamp-2 min-w-0 flex-1 text-ui leading-snug font-semibold">{title}</p>
        <IconTooltip label="Rename task">
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Rename task" data-command="rename-task" className="-mt-0.5 -mr-1.5 text-muted-foreground" onClick={onRename}>
            <PencilIcon aria-hidden="true" />
          </Button>
        </IconTooltip>
      </div>
      <dl className="flex flex-col gap-0.5 px-4 pb-3">
        {project ? <Row icon={FolderIcon} label="Project">{project.name}</Row> : null}
        {age ? <Row icon={ClockIcon} label="Created" title={new Date(run.createdAt).toLocaleString()}>{age} ago</Row> : null}
        {duration ? <Row icon={TimerIcon} label="Running time">{duration}</Row> : null}
        {cost ? <Row icon={CircleDollarSignIcon} label="Agent cost">{cost}</Row> : null}
        {tokens !== undefined ? (
          <Row icon={CoinsIcon} label="Tokens" title={`${compactTokens(run.inputTokens ?? 0)} in · ${compactTokens(run.outputTokens ?? 0)} out`}>{compactTokens(tokens)}</Row>
        ) : null}
        <Row icon={CpuIcon} label="Model" title={modelLabel}>{actualModel ?? model}</Row>
      </dl>
      {run.branch || base ? (
        <dl className="flex flex-col gap-0.5 border-t border-border px-4 py-3">
          {run.branch ? <BranchRow branch={run.branch} /> : null}
          {base ? <Row icon={GitForkIcon} label="Based on" mono>{base}</Row> : null}
        </dl>
      ) : null}
      <PlanLimits run={run} now={now} />
    </div>
  )
}

function Row({ icon: RowIcon, label, title, mono, children }: { icon: Icon; label: string; title?: string; mono?: boolean; children: ReactNode }) {
  return (
    <div className="flex h-7 min-w-0 items-center gap-2.5">
      <RowIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd title={title} className={cn('min-w-0 flex-1 truncate text-right tabular-nums', mono && 'font-mono text-meta')}>{children}</dd>
    </div>
  )
}

function BranchRow({ branch }: { branch: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => {
    void writeClipboard(branch)
      .then(() => {
        setCopied(true)
        setTimeout(() => setCopied(false), 1500)
      })
      .catch(() => toast('Could not copy the branch name', { tone: 'danger' }))
  }
  return (
    <div className="flex h-7 min-w-0 items-center gap-2.5">
      <GitBranchIcon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
      <dt className="shrink-0 text-muted-foreground">Branch</dt>
      <dd className="flex min-w-0 flex-1 justify-end">
        <button
          type="button"
          data-command="copy-branch"
          aria-label={`Copy branch name ${branch}`}
          title={copied ? 'Copied' : 'Copy branch name'}
          onClick={copy}
          className="group -mr-1.5 flex min-w-0 items-center gap-1.5 rounded-md px-1.5 py-0.5 font-mono text-meta outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <span className="truncate">{branch}</span>
          {copied
            ? <CheckIcon aria-hidden="true" className="size-3 shrink-0 text-success" />
            : <CopyIcon aria-hidden="true" className="size-3 shrink-0 text-muted-foreground group-hover:text-foreground" />}
        </button>
      </dd>
    </div>
  )
}

/** The account's plan windows and the context fill as meters, plus this task's share. */
function PlanLimits({ run, now }: { run: ApiRun; now: number }) {
  const { runner } = useRunEngine(run)
  const usage = run.liveUsage
  const account = accountPart(useRunClaudeAccount(run, liveUsageParts(usage).length > 0))
  const consumers = usePlanUsageConsumers(Boolean(run.startedAt) && PLAN_LIMIT_RUNNERS.has(runner))
  const share = taskWindows(consumers.data?.entries, run.id, 'five-hour')[0]?.consumer.estimatePp
  const limits = (usage?.limits ?? []).filter((limit) => Date.parse(limit.resetsAt) > now)
  const fill = usage?.contextTokens !== undefined && usage.contextWindow ? usage.contextTokens / usage.contextWindow : undefined
  if (limits.length === 0 && usage?.contextTokens === undefined && !(share && share > 0)) return null
  const stale = usage ? now - Date.parse(usage.at) > LIVE_USAGE_STALE_MS : false
  return (
    <div data-slot="task-details-limits" className={cn('flex flex-col gap-2.5 border-t border-border bg-muted/30 px-4 py-3', stale && '[&_[data-slot=meter]]:opacity-50')}>
      <div className="flex min-w-0 items-baseline gap-2 text-meta text-muted-foreground">
        <span className="shrink-0 font-medium">Plan limits</span>
        {account ? <span className="min-w-0 flex-1 truncate text-right" title={account.title}>{account.text}</span> : null}
      </div>
      {limits.map((limit) => (
        <Meter
          key={limit.window}
          label={LIMIT_LABELS[limit.window] ?? limit.window.replace(/_/g, ' ')}
          used={limit.utilization}
          value={`${Math.round((1 - limit.utilization) * 100)}% left`}
          note={`resets in ${timeLeft(Date.parse(limit.resetsAt) - now)}`}
        />
      ))}
      {usage?.contextTokens !== undefined ? (
        <Meter label="Context" used={fill ?? 0} value={compactTokens(usage.contextTokens)} note={fill === undefined ? undefined : `${Math.round(fill * 100)}% full`} />
      ) : null}
      {share !== undefined && share > 0 ? (
        <p data-slot="task-details-share" className="text-meta text-muted-foreground">
          This task used <span className="text-foreground tabular-nums">{approxPp(share)}</span> of the 5-hour limit
        </p>
      ) : null}
    </div>
  )
}

function Meter({ label, used, value, note }: { label: string; used: number; value: string; note?: string }) {
  const tone = liveUsageTone(used)
  return (
    <div data-slot="meter" data-tone={tone} className="flex flex-col gap-1">
      <div className="flex min-w-0 items-baseline gap-2">
        <span className="shrink-0">{label}</span>
        <span className={cn('tabular-nums', TEXT_CLASS[tone])}>{value}</span>
        {note ? <span className="min-w-0 flex-1 truncate text-right text-meta text-muted-foreground">{note}</span> : null}
      </div>
      <div className="h-1 overflow-hidden rounded-full bg-muted" role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(used * 100)}>
        <div className={cn('h-full rounded-full', BAR_CLASS[tone])} style={{ width: `${Math.min(100, Math.max(2, used * 100))}%` }} />
      </div>
    </div>
  )
}
