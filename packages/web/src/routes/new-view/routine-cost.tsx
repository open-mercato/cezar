import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'

import { goalQueryKeys } from '@/api/goals'
import { ApiError, cancelProjectRun } from '@/api/client'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { PROVIDER_LABELS } from '@/lib/provider-auth-alert'
import { queueWaitLabel } from '@/lib/queue-wait-label'
import { cn } from '@/lib/utils'
import {
  AUTOMATION_CONVERSION_CHOICE_LABELS,
  AUTOMATION_CONVERTER_STEPS,
  jobConversionId,
  proposalInlineScriptIssue,
  routineIdOf,
  type AutomationConversionProposal,
  type AutomationConversionScriptFileStatus,
  type AutomationCostComparison,
  type AutomationCostSummary,
  type AutomationCostWindow,
  type AutomationProposalResponse,
  type AutomationTokenTrendPoint,
  type PrepareTryResponse,
  type QueueWaitReason,
  type RoutineConversionSummary,
  scheduleSentence,
} from '@open-mercato/cezar-api-client'

import { type TaskActivityStore, useActivityFeeds, useTasksActivityStore } from './goal/goal-working-line'
import { newViewTaskPath } from './paths'
import { shortenWorktreePaths } from '@/routes/task-thread/thread-paths'
import { ProposalScriptFiles, ProposalScriptLastRun, RunProposalScriptDialog, useProposalScript, useProposalScriptRuns } from './proposal-script'
import {
  applyAutomationProposal,
  discardAutomationProposal,
  dismissConversionSuggestion,
  fetchAutomationProposal,
  revertAutomationConversion,
  routineKeys,
  startAutomationConvert,
  startConverterNow,
  tryPrepareReplay,
  type Routine,
} from './routines-source'

export function formatTokensK(tokens: number): string {
  const kVal = tokens / 1000
  if (kVal >= 1000) {
    const m = kVal / 1000
    return `${m >= 10 ? Math.round(m) : m.toFixed(1).replace(/\.0$/, '')} M`
  }
  return `${Math.round(kVal)} k`
}

function capitalizeFirst(text: string): string {
  return text ? text[0]!.toUpperCase() + text.slice(1) : text
}

function shortDate(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10)
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
}

const ACTUAL_LABELS = { acted: 'changed something', nothing: 'nothing to do', failed: 'failed' } as const
const PRED_LABELS = { agent: 'agent starts', nothing: 'nothing to do', 'script-only': 'script only', failed: 'fails' } as const

// ---- One-line status hint on routine cards/rows ------------------------------------------------

export function RoutineConversionHint({
  routine,
  workspaceId,
  onStartConvert,
  onDismissSuggest,
}: {
  routine: Routine
  workspaceId: string
  onStartConvert?: () => void
  onDismissSuggest?: () => void
}) {
  const conv: RoutineConversionSummary | undefined = routine.conversion
  if (!conv) return null

  const dotClass = (tone: 'primary' | 'warn' | 'ok' | 'danger' | 'soft') =>
    cn(
      'inline-block size-1.5 shrink-0 rounded-full',
      tone === 'primary' && 'bg-primary',
      tone === 'warn' && 'bg-warning',
      tone === 'ok' && 'bg-success',
      tone === 'danger' && 'bg-danger',
      tone === 'soft' && 'bg-soft-foreground',
    )

  if (conv.status === 'analysing') {
    return (
      <p data-slot="routine-conversion-hint" className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden="true" className={dotClass('primary')} />
        Looking for optimizations…
      </p>
    )
  }
  if (conv.status === 'proposal') {
    if (conv.proposalChoice === 'keep') {
      return (
        <p data-slot="routine-conversion-hint" className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
          <span aria-hidden="true" className={dotClass('ok')} />
          Already cheap
        </p>
      )
    }
    return (
      <p data-slot="routine-conversion-hint" className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden="true" className={dotClass('primary')} />
        Optimization ready{conv.pctSaved ? ` · ~${conv.pctSaved} % fewer tokens` : ''}
      </p>
    )
  }
  if (conv.status === 'waitfile') {
    const file = conv.scriptFile?.split('/').pop() ?? 'script file'
    return (
      <p data-slot="routine-conversion-hint" className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden="true" className={dotClass('warn')} />
        Waiting for {file} to land on main
      </p>
    )
  }
  // Applied but not yet approved: the saved script is paused until the user approves it (prototype hint).
  if (conv.status === 'applied' && conv.appliedChoice && conv.appliedChoice !== 'trim' && !routine.on && !routine.canRunNow && !routine.pausedWithGoal) {
    return (
      <p data-slot="routine-conversion-hint" className="mt-1 flex items-center gap-1.5 text-xs text-warning">
        <span aria-hidden="true" className={dotClass('warn')} />
        Script waits for your approval
      </p>
    )
  }
  if (conv.status === 'applied' && (conv.consecutiveScriptFailures ?? 0) >= 3) {
    return (
      <p data-slot="routine-conversion-hint" className="mt-1 flex items-center gap-1.5 text-xs text-danger-strong">
        <span aria-hidden="true" className={dotClass('danger')} />
        Script failing{conv.failingSince ? ` since ${shortDate(conv.failingSince)}` : ''} · the agent took over {conv.consecutiveScriptFailures} times
      </p>
    )
  }
  if (conv.status === 'applied' && conv.appliedChoice) {
    return (
      <p data-slot="routine-conversion-hint" className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden="true" className={dotClass('ok')} />
        {AUTOMATION_CONVERSION_CHOICE_LABELS[conv.appliedChoice]} since {shortDate(conv.appliedAt)}
      </p>
    )
  }
  if (conv.status === 'reverted') {
    return (
      <p data-slot="routine-conversion-hint" className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden="true" className={dotClass('soft')} />
        Back on the agent version
      </p>
    )
  }
  if (conv.signal?.suggest) {
    return (
      <p data-slot="routine-conversion-hint" className="mt-1 flex items-baseline gap-1.5 text-xs text-muted-foreground">
        <span aria-hidden="true" className={dotClass('primary')} />
        <span>
          {conv.signal.suggest}{' '}
          {onStartConvert ? (
            <button
              type="button"
              data-slot="routine-suggest-convert"
              className="text-primary hover:underline"
              onClick={(e) => { e.stopPropagation(); onStartConvert() }}
            >
              Optimize automation
            </button>
          ) : null}
          {onDismissSuggest ? (
            <>
              {' · '}
              <button
                type="button"
                data-slot="routine-suggest-dismiss"
                className="text-soft-foreground hover:underline"
                onClick={(e) => { e.stopPropagation(); onDismissSuggest() }}
              >
                Not now
              </button>
            </>
          ) : null}
        </span>
      </p>
    )
  }
  void workspaceId
  return null
}

// ---- Token trend chart (before / after conversion) ---------------------------------------------

function TokenTrendChart({
  trend,
  appliedChoice,
  appliedAt,
}: {
  trend: AutomationCostSummary['trend']
  appliedChoice?: keyof typeof AUTOMATION_CONVERSION_CHOICE_LABELS
  appliedAt?: string
}) {
  const [unit, setUnit] = useState<'week' | 'run'>('week')
  const points: AutomationTokenTrendPoint[] = unit === 'week' ? trend.weeks : trend.runs
  const before = points.filter((p) => !p.postConversion)
  const after = points.filter((p) => p.postConversion)
  const max = Math.max(1, ...points.map((p) => p.tokens))

  return (
    <div data-slot="routine-cost-trend" className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-meta text-muted-foreground">Tokens {unit === 'week' ? 'per week' : 'per run'}</span>
        <div className="inline-flex overflow-hidden rounded-md border border-border text-xs">
          <button
            type="button"
            aria-pressed={unit === 'run'}
            onClick={() => setUnit('run')}
            className={cn('px-2 py-0.5', unit === 'run' ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground')}
          >
            Per run
          </button>
          <button
            type="button"
            aria-pressed={unit === 'week'}
            onClick={() => setUnit('week')}
            className={cn('border-l border-border px-2 py-0.5', unit === 'week' ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground')}
          >
            Per week
          </button>
        </div>
      </div>
      <div className="relative flex h-24 items-end gap-0.5 border-b border-border pt-4">
        <span className="pointer-events-none absolute top-0 left-0 text-micro text-soft-foreground tabular-nums">
          {formatTokensK(max)}
        </span>
        {before.map((pt, idx) => (
          <div
            key={`pre-${idx}`}
            title={`Agent version (${pt.label}): ${formatTokensK(pt.tokens)} tokens`}
            style={{ height: `${Math.max(3, Math.round((pt.tokens / max) * 100))}%` }}
            className="flex-1 rounded-t-sm bg-soft-foreground/50"
          />
        ))}
        <div
          aria-hidden="true"
          title={appliedAt ? `Converted ${shortDate(appliedAt)}` : 'Converted'}
          className="mx-1 self-stretch border-l border-dashed border-muted-foreground"
        />
        {after.length ? (
          after.map((pt, idx) => (
            <div
              key={`post-${idx}`}
              title={`${pt.failed ? 'Script failed, the agent took over' : 'New version'} (${pt.label}): ${formatTokensK(pt.tokens)} tokens`}
              style={{ height: `${Math.max(3, Math.round((pt.tokens / max) * 100))}%` }}
              className={cn('flex-1 rounded-t-sm', pt.failed ? 'bg-warning' : 'bg-primary')}
            />
          ))
        ) : (
          <span className="flex-1 self-center text-center text-xs text-muted-foreground">fills in as it runs</span>
        )}
      </div>
      <div className="flex items-center justify-between text-micro text-muted-foreground">
        <span>Agent version</span>
        <span>
          {appliedChoice ? AUTOMATION_CONVERSION_CHOICE_LABELS[appliedChoice] : 'Converted'}
          {appliedAt ? ` since ${shortDate(appliedAt)}` : ''}
        </span>
      </div>
    </div>
  )
}

// ---- Job versus the routine that replaced it ------------------------------------------------------

/** Two rows in the same units (tokens per run, tokens over a 7-day window), the viewed side first. */
export function CostComparison({ comparison, viewing, other }: { comparison: AutomationCostComparison; viewing: 'agent' | 'script'; other: ReactNode }) {
  const DAY = 24 * 60 * 60_000
  const window = (side: AutomationCostWindow, kind: 'agent' | 'script') =>
    kind === 'agent' ? `7 days to ${shortDate(side.to)}`
      : Date.parse(side.to) - Date.parse(side.from) < 7 * DAY - 60_000 ? `since ${shortDate(side.from)}` : 'last 7 days'
  const row = (kind: 'agent' | 'script') => {
    const side = comparison[kind]
    const about = side.estimated ? 'about ' : ''
    return (
      <tr key={kind} data-side={kind} className={kind === viewing ? 'text-foreground' : 'text-muted-foreground'}>
        <th scope="row" className="py-0.5 pr-4 text-left font-normal">
          {kind === 'agent' ? 'Agent job' : 'Script routine'}
          <span className="block text-micro text-soft-foreground">{window(side, kind)}</span>
        </th>
        {side.runs ? (
          <>
            <td className="py-0.5 pr-4 tabular-nums">{about}{formatTokensK(side.tokensPerRun)}</td>
            <td className="py-0.5 pr-4 tabular-nums">{about}{formatTokensK(side.tokens)}</td>
            <td className="py-0.5 tabular-nums">{side.runs}</td>
          </>
        ) : (
          <td colSpan={3} className="py-0.5">{kind === 'agent' ? 'No runs that week' : 'No runs yet'}</td>
        )}
      </tr>
    )
  }
  const order: Array<'agent' | 'script'> = viewing === 'agent' ? ['agent', 'script'] : ['script', 'agent']
  return (
    <div data-slot="routine-cost-compare" className="flex flex-col gap-1 text-xs">
      <table className="w-fit border-collapse">
        <thead>
          <tr className="text-micro text-soft-foreground">
            <th scope="col" className="pr-4 text-left font-normal">Tokens</th>
            <th scope="col" className="pr-4 text-left font-normal">Per run</th>
            <th scope="col" className="pr-4 text-left font-normal">7 days</th>
            <th scope="col" className="text-left font-normal">Runs</th>
          </tr>
        </thead>
        <tbody>{order.map(row)}</tbody>
      </table>
      <span className="text-muted-foreground">{other}</span>
    </div>
  )
}

// ---- Proposal review view ----------------------------------------------------------------------

function ProposalReview({
  projectId,
  automationId,
  currentPrompt,
  currentModel,
  currentTrigger,
  proposal,
  perWeek = 0,
  replacesJob = false,
  scriptFilesStatus,
  stale,
  canApply,
  canRunScript = false,
  onApplied,
  onDiscarded,
  onStartConvert,
  busy,
}: {
  projectId: string
  automationId: string
  currentPrompt: string
  currentModel?: string
  /** The routine's trigger as the sheet words it, shown beside a proposed schedule. */
  currentTrigger?: string
  proposal: AutomationConversionProposal
  /** Runs a week now, to say when the conversion pays for itself. */
  perWeek?: number
  /** A manager job: the script becomes a routine and the job pauses. */
  replacesJob?: boolean
  scriptFilesStatus: AutomationConversionScriptFileStatus[]
  stale: boolean
  canApply: boolean
  /** A local cockpit: the script's files are shown and it can be run once. */
  canRunScript?: boolean
  onApplied: (opts: { useGate?: boolean; applyModel?: boolean }) => void
  onDiscarded: () => void
  onStartConvert: (opts: { note?: string }) => void
  busy: boolean
}) {
  const [applyModel, setApplyModel] = useState(false)
  const [asking, setAsking] = useState(false)
  const [note, setNote] = useState('')
  const [confirmSideEffectsReplay, setConfirmSideEffectsReplay] = useState(false)
  const [replaying, setReplaying] = useState(false)
  const [replayResults, setReplayResults] = useState<Record<number, PrepareTryResponse | { error: string }>>({})
  const [runOpen, setRunOpen] = useState(false)
  const hasPrepare = Boolean(proposal.change?.prepare && proposal.choice !== 'trim' && proposal.choice !== 'keep')
  const script = useProposalScript(projectId, automationId, proposal.createdAt, hasPrepare && canRunScript)
  const scriptRuns = useProposalScriptRuns(projectId, automationId)

  if (proposal.choice === 'keep') {
    return (
      <div data-slot="routine-cost-keep" className="flex flex-col gap-2">
        <h4 className="text-sm font-semibold">Already cheap</h4>
        <p className="text-meta text-muted-foreground">{proposal.summary}</p>
        <div>
          <Button size="sm" variant="outline" disabled={busy} onClick={onDiscarded}>OK</Button>
        </div>
      </div>
    )
  }

  const afterMid = (proposal.estimate.tokensPerOccurrenceAfter[0] + proposal.estimate.tokensPerOccurrenceAfter[1]) / 2
  const pctSaved = proposal.estimate.tokensPerOccurrenceNow > 0
    ? Math.max(0, Math.round((1 - afterMid / proposal.estimate.tokensPerOccurrenceNow) * 100))
    : 0
  // Prototype: days until the per-run saving covers what the converter spent.
  const savedPerDay = (proposal.estimate.tokensPerOccurrenceNow - proposal.estimate.tokensPerOccurrenceAfter[1]) * perWeek / 7
  const repaidDays = proposal.converterTokensUsed && savedPerDay > 0 ? Math.max(1, Math.ceil(proposal.converterTokensUsed / savedPerDay)) : 0
  const unlandedFiles = scriptFilesStatus.filter((f) => !f.landed)
  const hasScript = Boolean(proposal.change?.prepare && proposal.choice !== 'trim')
  // Replay runs in a base-branch checkout, which lacks a script the store takes from the converter's copy.
  const replayWaits = unlandedFiles.length > 0 || scriptFilesStatus.some((f) => f.movesToStore)
  const canRunReplay = hasScript && !replayWaits && canApply
  const inlineIssue = proposalInlineScriptIssue(proposal)
  // A disabled Apply always says why (stale and unlanded have their own banners above).
  const applyBlocked = hasScript && !canApply
    ? 'Scripts run commands on the computer cezar runs on, so a script is run and applied from the cezar cockpit on that computer, not from a phone or a hosted page. Open this routine there to run or apply it.'
    : inlineIssue ? `${inlineIssue} Use Ask for changes to get it as a file.` : undefined
  const applyDisabled = busy || stale || unlandedFiles.length > 0 || !canApply || Boolean(inlineIssue)
  const matches = proposal.replay.filter((r) => {
    if (proposal.choice === 'trim') return true
    if (r.actual === 'nothing') return r.predicted === 'nothing'
    if (r.actual === 'acted') return r.predicted === 'agent' || r.predicted === 'script-only'
    return r.predicted === 'failed'
  }).length

  const runReplay = async () => {
    if (!proposal.change?.prepare) return
    setConfirmSideEffectsReplay(false)
    setReplaying(true)
    const next: Record<number, PrepareTryResponse | { error: string }> = {}
    for (let i = 0; i < proposal.replay.length; i++) {
      const row = proposal.replay[i]!
      try {
        next[i] = await tryPrepareReplay(projectId, {
          prepare: proposal.change.prepare,
          automationId,
          prompt: proposal.change.prompt ?? currentPrompt,
          occurrenceAt: row.occurrenceAt,
          replay: true,
        })
      } catch (err) {
        next[i] = { error: err instanceof Error ? err.message : 'Replay failed' }
      }
      setReplayResults({ ...next })
    }
    setReplaying(false)
  }

  return (
    <div data-slot="routine-cost-proposal" className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <p className="text-xs text-muted-foreground">
          {proposal.revised ? 'Revised after your note · ' : ''}
          Proposal from{' '}
          <Link to={newViewTaskPath(projectId, proposal.converterRunId)} className="text-primary hover:underline">
            the converter task
          </Link>
        </p>
        <h4 className="text-sm font-semibold">{AUTOMATION_CONVERSION_CHOICE_LABELS[proposal.choice]}</h4>
        <p className="text-meta text-foreground">{proposal.summary}</p>
      </div>

      {stale ? (
        <div role="alert" className="flex items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
          <span>The routine changed since this proposal was created.</span>
          <Button size="sm" variant="outline" disabled={busy} onClick={() => onStartConvert({})}>Refresh proposal</Button>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <div>
          <span className="block text-xs text-muted-foreground">Now, per run</span>
          <b className="text-base font-semibold tabular-nums">{formatTokensK(proposal.estimate.tokensPerOccurrenceNow)}</b>
        </div>
        <div>
          <span className="block text-xs text-muted-foreground">After, per run</span>
          <b className="text-base font-semibold tabular-nums">
            {formatTokensK(proposal.estimate.tokensPerOccurrenceAfter[0])}–{formatTokensK(proposal.estimate.tokensPerOccurrenceAfter[1])}
          </b>
        </div>
        <div>
          <span className="block text-xs text-muted-foreground">Fewer tokens</span>
          <b className="text-base font-semibold text-success tabular-nums">~{pctSaved} %</b>
        </div>
        <div>
          <span className="block text-xs text-muted-foreground">Confidence</span>
          <b className="text-sm font-semibold">{proposal.estimate.confidence}</b>
        </div>
      </div>

      <p className="text-xs text-muted-foreground">
        {proposal.estimate.dependsOn ? `Depends on ${proposal.estimate.dependsOn}. ` : ''}
        {proposal.converterTokensUsed !== undefined ? `The conversion itself cost ${formatTokensK(proposal.converterTokensUsed)} tokens${repaidDays ? `, repaid in about ${repaidDays} ${repaidDays === 1 ? 'day' : 'days'}` : ''}.` : ''}
      </p>

      {/* What changes — full script always appears ABOVE Replay */}
      <div className="flex flex-col gap-2">
        <h5 className="text-xs font-semibold text-foreground">What changes</h5>
        <div className="flex flex-col gap-2">
          {proposal.change?.schedules?.length ? (
            <div data-slot="proposal-trigger-change" className="grid grid-cols-[96px_1fr] gap-x-2 gap-y-0.5 text-xs">
              <span className="text-soft-foreground">Now runs</span>
              <span>{currentTrigger ?? 'on its current trigger'}</span>
              <span className="text-soft-foreground">Would run</span>
              <span>{capitalizeFirst(scheduleSentence({ schedules: proposal.change.schedules }))}{proposal.change.timeZone ? ` (${proposal.change.timeZone})` : ''}, and the script finds what to handle</span>
            </div>
          ) : null}
          <div>
            <span className="eyebrow block text-soft-foreground">Now · agent prompt</span>
            <pre className="mt-1 max-h-36 overflow-auto rounded-md border border-border bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap">{currentPrompt}</pre>
          </div>
          {proposal.change?.prepare ? (
            <div>
              <div className="flex items-center gap-2">
                <span className="eyebrow text-soft-foreground">Script</span>
                {proposal.sideEffects ? (
                  <span className="rounded-full bg-warning/15 px-2 py-0.5 text-micro text-warning">changes things · honours CEZ_REPLAY</span>
                ) : null}
                {canRunScript && script.data ? (
                  <Button size="sm" variant="outline" className="ml-auto h-7" data-slot="proposal-script-run-open" onClick={() => setRunOpen(true)}>
                    Run script…
                  </Button>
                ) : null}
              </div>
              <pre data-slot="proposal-script-full" className="mt-1 max-h-48 overflow-auto rounded-md border border-border bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap">
                {proposal.change.prepare.run}
              </pre>
              {canRunScript ? (
                <>
                  <ProposalScriptFiles script={script.data} loading={script.isPending} {...(script.error ? { error: script.error.message } : {})} />
                  <ProposalScriptLastRun run={scriptRuns.runs[0]} running={scriptRuns.running} onOpen={() => setRunOpen(true)} />
                  {script.data ? (
                    <RunProposalScriptDialog
                      open={runOpen}
                      onOpenChange={setRunOpen}
                      script={script.data}
                      sideEffects={proposal.sideEffects}
                      runs={scriptRuns.runs}
                      onRun={(replay) => scriptRuns.run({ replay, version: script.data!.version })}
                      running={scriptRuns.running}
                      onReload={() => void script.refetch()}
                      reloading={script.isFetching}
                    />
                  ) : null}
                </>
              ) : null}
              {scriptFilesStatus.map((file) => (
                <div key={file.path} className="mt-1.5">
                  <p className="text-xs text-muted-foreground">
                    <code>{file.path}</code>
                    {file.prNumber && file.prUrl ? (
                      <> · pull request <a href={file.prUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">#{file.prNumber}</a></>
                    ) : null}
                    {file.movesToStore
                      ? file.landed ? ' · moves into the scripts store on Apply' : ' · not in the converter’s worktree or branch'
                      : file.landed ? ' · on main' : ' · waiting to land on main'}
                  </p>
                  {file.content && !canRunScript ? (
                    <pre className="mt-1 max-h-40 overflow-auto rounded-md border border-border bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap">{file.content}</pre>
                  ) : null}
                </div>
              ))}
              <div className="mt-1.5 grid grid-cols-[96px_1fr] gap-x-2 gap-y-0.5 text-xs">
                <span className="text-soft-foreground">Output</span>
                <span>{proposal.change.prepare.output === 'json' ? 'JSON' : 'text'}</span>
                <span className="text-soft-foreground">Agent starts</span>
                <span>
                  {proposal.choice === 'script'
                    ? 'only if it fails (with the original job as its prompt)'
                    : 'when it prints something or fails (agent still decides; script only checks first)'}
                </span>
                {replacesJob ? (
                  <>
                    <span className="text-soft-foreground">Replaces</span>
                    <span>the manager job, paused on apply</span>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}
          {proposal.change?.prompt ? (
            <div>
              <span className="eyebrow block text-soft-foreground">
                {proposal.choice === 'script' ? 'Fallback prompt · on failure' : 'New prompt'}
              </span>
              <pre className="mt-1 max-h-36 overflow-auto rounded-md border border-border bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap">{proposal.change.prompt}</pre>
            </div>
          ) : null}
          {proposal.change?.model ? (
            <label className="flex items-start gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={applyModel}
                onChange={(e) => setApplyModel(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Also switch to a smaller model ({currentModel ? `${currentModel} → ` : ''}{proposal.change.model}).
              </span>
            </label>
          ) : null}
        </div>
      </div>

      {/* Replay on recent runs — sits BELOW the full script */}
      {proposal.replay.length > 0 ? (
        <div data-slot="proposal-replay" className="flex flex-col gap-1.5">
          <h5 className="text-xs font-semibold text-foreground">Replay on recent runs</h5>
          <p className="text-xs text-muted-foreground">
            {matches} of {proposal.replay.length} recent runs match.{' '}
            {Object.keys(replayResults).length > 0
              ? `Script replayed against today’s checkout with each run’s dates${proposal.sideEffects ? ' and CEZ_REPLAY=1 (the script promises to change nothing; cezar cannot check that)' : ''}.`
              : replayWaits
                ? 'Predictions only: replay runs in a checkout of main, which does not have the script file.'
                : 'Predictions from the converter.'}{' '}
            {canRunReplay && !replaying && Object.keys(replayResults).length === 0 ? (
              proposal.sideEffects ? (
                <>
                  Replay is off because this script changes things.{' '}
                  <button
                    type="button"
                    data-slot="proposal-replay-sideeffects-trigger"
                    className="text-primary hover:underline"
                    onClick={() => setConfirmSideEffectsReplay(true)}
                  >
                    Run replay anyway, with CEZ_REPLAY=1
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  data-slot="proposal-replay-run"
                  className="text-primary hover:underline"
                  onClick={() => void runReplay()}
                >
                  Run replay
                </button>
              )
            ) : null}
            {replaying ? 'Replaying…' : null}
          </p>

          {confirmSideEffectsReplay ? (
            <div data-slot="proposal-replay-confirm" role="alert" className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning/10 p-2.5 text-xs">
              <p>
                This script has side effects. Replay passes <code className="font-mono">CEZ_REPLAY=1</code>, which the script promises to honour, but cezar cannot enforce it.
                {proposal.risks.length ? ` Risks: ${proposal.risks[0]}` : ''}
              </p>
              <div className="flex items-center gap-2">
                <Button size="sm" variant="outline" data-slot="proposal-replay-confirm-run" onClick={() => void runReplay()}>
                  Confirm replay
                </Button>
                <button type="button" className="text-muted-foreground hover:underline" onClick={() => setConfirmSideEffectsReplay(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : null}

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-border text-left text-soft-foreground">
                  <th className="py-1 pr-2 font-medium">Run</th>
                  <th className="py-1 pr-2 font-medium">What happened</th>
                  <th className="py-1 pr-2 font-medium">New version</th>
                  <th className="py-1 text-right font-medium">Tokens</th>
                  <th className="py-1 pl-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {proposal.replay.map((row, idx) => {
                  const live = replayResults[idx]
                  const match = proposal.choice === 'trim'
                    || (row.actual === 'nothing' && row.predicted === 'nothing')
                    || (row.actual === 'acted' && (row.predicted === 'agent' || row.predicted === 'script-only'))
                    || (row.actual === 'failed' && row.predicted === 'failed')
                  return (
                    <tr key={`${row.occurrenceAt}-${idx}`} className={cn('border-b border-border/60 align-top', !match && 'bg-warning/5')}>
                      <td className="py-1.5 pr-2 whitespace-nowrap">{shortDate(row.occurrenceAt)}</td>
                      <td className="py-1.5 pr-2">
                        {ACTUAL_LABELS[row.actual]}
                        {row.summary ? <div className="text-soft-foreground">{row.summary}</div> : null}
                      </td>
                      <td className="py-1.5 pr-2">
                        {PRED_LABELS[row.predicted]}
                        {row.note ? <div className="text-soft-foreground">{row.note}</div> : null}
                        {live && 'verdict' in live ? (
                          <div className="text-soft-foreground">
                            replay: {live.verdict}{live.stdout.trim() ? ` · ${live.stdout.trim().slice(0, 80)}` : ''}
                          </div>
                        ) : live && 'error' in live ? (
                          <div className="text-danger-strong">replay error: {live.error}</div>
                        ) : null}
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{row.tokensUsed !== undefined ? formatTokensK(row.tokensUsed) : ''}</td>
                      <td className={cn('py-1.5 pl-2', match ? 'text-success' : 'text-warning')}>{match ? '✓' : '⚠'}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* Risks */}
      <div className="flex flex-col gap-1">
        <h5 className="text-xs font-semibold text-foreground">Risks</h5>
        {proposal.risks.length ? (
          <ul className="list-disc space-y-0.5 pl-4 text-xs text-muted-foreground">
            {proposal.risks.map((r, i) => <li key={i}>{r}</li>)}
          </ul>
        ) : (
          <p className="text-xs text-muted-foreground">None found.</p>
        )}
      </div>

      {/* Waiting for repo script file */}
      {unlandedFiles.length > 0 ? (
        <div className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
          {unlandedFiles[0]!.movesToStore
            ? <>Apply moves <code className="font-mono">{unlandedFiles[0]!.path}</code> into the scripts store from the converter’s worktree or branch, but neither has it now.{' '}</>
            : <>Waiting for <code className="font-mono">{unlandedFiles[0]!.path}</code> to land on main before Apply can pin it.{' '}</>}
          <Link to={newViewTaskPath(projectId, proposal.converterRunId)} className="text-primary hover:underline">
            Open converter branch
          </Link>
        </div>
      ) : null}

      {applyBlocked ? (
        <p role="note" data-slot="proposal-apply-blocked" className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs">
          {applyBlocked}
        </p>
      ) : null}

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {proposal.choice === 'script' && proposal.needsJudgementWarning ? (
          <>
            <Button
              size="sm"
              variant="primary"
              disabled={applyDisabled}
              onClick={() => onApplied({ useGate: true, applyModel })}
            >
              Use as gate instead
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={applyDisabled}
              onClick={() => onApplied({ useGate: false, applyModel })}
            >
              Apply script only
            </Button>
          </>
        ) : (
          <Button
            size="sm"
            variant="primary"
            data-slot="proposal-apply"
            disabled={applyDisabled}
            onClick={() => onApplied({ applyModel })}
          >
            {hasScript ? 'Apply…' : 'Apply'}
          </Button>
        )}
        <Button size="sm" variant="outline" disabled={busy} onClick={() => setAsking((v) => !v)}>
          Ask for changes
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onDiscarded}>
          Not now
        </Button>
      </div>

      {asking ? (
        <div className="flex flex-col gap-2 pt-1">
          <Textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="What should the converter change? For example: keep fixing moderate advisories too."
            rows={3}
            className="text-xs"
          />
          <div className="flex items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              disabled={busy || !note.trim()}
              onClick={() => {
                onStartConvert({ note: note.trim() })
                setAsking(false)
                setNote('')
              }}
            >
              Send to the converter
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>Cancel</Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

// ---- Main Cost section inside the Routine sheet ------------------------------------------------

/** Where a routine's conversion lives: an automation's own id, or a job's id in its host project. */
export function conversionTarget(routine: Routine): { projectId: string; automationId: string } | null {
  if (routine.source.kind === 'automation') return { projectId: routine.source.projectId, automationId: routine.source.automationId }
  const host = routine.conversion?.hostProjectId
  return host ? { projectId: host, automationId: jobConversionId(routine.source.managerId, routine.source.job.id) } : null
}

/** The same page with another routine's sheet open: Routines and the goal page both read `?routine=`. */
function sheetFor(location: { pathname: string; search: string }, routineId: string): string {
  const next = new URLSearchParams(location.search)
  next.set('routine', routineId)
  next.delete('action')
  return `${location.pathname}?${next.toString()}`
}

function CostStat({ label, value, tone }: { label: string; value: string; tone?: 'ok' }) {
  return (
    <div>
      <span className="block text-xs text-muted-foreground">{label}</span>
      <b className={cn('text-lg font-semibold tabular-nums', tone === 'ok' && 'text-success')}>{value}</b>
    </div>
  )
}

/** A step title (`Ran cd <worktree> && npm test`) with the worktree noise gone: `Ran npm test`. */
function shortActivity(text: string): string {
  const verb = /^(\S+\s+)(cd\s[\s\S]*)$/.exec(text)
  return verb ? verb[1] + shortenWorktreePaths(verb[2]!) : shortenWorktreePaths(text)
}

/** The highest step a converter announced with `automation progress <id> <n>` in a shell command it
 *  ran (`Ran …`), for this routine's id only; every call in a chained command counts. */
export function stepFromActivity(recent: readonly { text: string }[] | undefined, automationId: string): number {
  if (!automationId) return 0
  const id = automationId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const call = new RegExp(`\\bautomation progress\\s+(["']?)${id}\\1\\s+([1-6])(?![\\w.])`, 'g')
  let step = 0
  for (const { text } of recent ?? []) {
    if (!text.startsWith('Ran ')) continue
    for (const match of text.matchAll(call)) step = Math.max(step, Number(match[2]))
  }
  return step
}

/** The converter at work (prototype `analysing`): its reported step, highlighted in the list. */
function ConverterProgress({ title, automationId, hostProjectId, analysing, estimate, activity, onChanged }: {
  title: string
  /** Where the routine's Cost routes answer (a job's host project). */
  hostProjectId?: string
  onChanged?: () => void
  /** The id the converter reports progress under (`automation progress <id> <n>`). */
  automationId: string
  analysing: NonNullable<AutomationProposalResponse['analysing']>
  estimate: number
  activity?: TaskActivityStore
}) {
  // A queued converter (usage limit, full slots, an agent fallback) has no step under way.
  const queued = analysing.status === 'queued'
  // Its latest step, from the same `/workspace/activity` stream the goal chat's working strip reads;
  // none is opened while it waits in the queue.
  const ownActivity = useTasksActivityStore(activity || queued ? [] : [{ projectId: analysing.projectId, runId: analysing.runId }])
  const recent = useActivityFeeds(activity ?? ownActivity)[`${analysing.projectId}/${analysing.runId}`]?.recent
  const latest = recent?.at(-1)?.text
  // The reported step, or the converter's own `automation progress` call seen in its activity before
  // the report lands. Latched per run: the feed keeps only the last few steps, so a call it drops
  // must not move the list back.
  const [peak, setPeak] = useState({ runId: analysing.runId, step: 0 })
  const latched = peak.runId === analysing.runId ? peak.step : 0
  const reported = Math.max(latched, analysing.step ?? 0, stepFromActivity(recent, automationId))
  if (peak.runId !== analysing.runId || reported !== peak.step) setPeak({ runId: analysing.runId, step: reported })
  // One that has not reported is on its first step; a re-queued one keeps the steps it finished.
  const current = queued ? 0 : Math.max(1, reported)
  const doneBefore = queued ? reported : current
  const fraction = queued ? Math.max(0, reported - 1) / AUTOMATION_CONVERTER_STEPS.length : (current - 0.5) / AUTOMATION_CONVERTER_STEPS.length
  return (
    <div data-slot="routine-cost-analysing" data-state={queued ? 'queued' : 'running'} className="flex flex-col gap-2">
      <p className="text-sm font-semibold">Looking for a cheaper version</p>
      <p className="text-xs text-muted-foreground">
        A converter task is reading “{title}”. It changes nothing; you review what it proposes.
      </p>
      {queued ? (
        <p data-slot="routine-cost-queued" title={converterWaitLabel(analysing.queueWaitReason)} className="text-xs text-warning">
          {reported ? 'Waiting to continue' : 'Not started yet'} · {converterWaitLabel(analysing.queueWaitReason) ?? 'the queue has not reached it'}
        </p>
      ) : null}
      {queued && hostProjectId ? (
        <QueuedConverterActions projectId={hostProjectId} automationId={automationId} analysing={analysing} onChanged={onChanged} />
      ) : null}
      <div className="h-1 w-full overflow-hidden rounded-full bg-muted" role="progressbar" aria-label="Converter progress" aria-valuemin={0} aria-valuemax={AUTOMATION_CONVERTER_STEPS.length} aria-valuenow={Math.max(0, doneBefore - 1)}>
        {/* A light band sweeps the filled part while the converter works (none with reduced motion). */}
        <div data-slot="routine-cost-progress-fill" className={cn('h-full rounded-full bg-primary transition-[width] duration-500 motion-reduce:transition-none', !queued && 'progress-active')} style={{ width: `${Math.round(fraction * 100)}%` }} />
      </div>
      <ol data-slot="routine-cost-steps" className="flex flex-col gap-1 text-xs">
        {AUTOMATION_CONVERTER_STEPS.map((step, index) => {
          const state = index + 1 < doneBefore ? 'done' : index + 1 === current ? 'now' : 'todo'
          return (
            <li key={step} data-state={state} aria-current={state === 'now' ? 'step' : undefined} className={cn('flex min-w-0 items-start gap-2',
              state === 'done' && 'text-muted-foreground',
              state === 'now' && 'font-medium text-foreground',
              state === 'todo' && 'text-soft-foreground')}>
              <span aria-hidden="true" className={cn('mt-px inline-flex size-3.5 shrink-0 items-center justify-center rounded-full border text-[9px]',
                state === 'done' && 'border-success bg-success/15 text-success',
                state === 'now' && 'border-primary bg-primary/20',
                state === 'todo' && 'border-border')}>
                {state === 'done' ? '✓' : state === 'now' ? <span className="size-1.5 animate-pulse rounded-full bg-primary motion-reduce:animate-none" /> : null}
              </span>
              {/* The manager's "thinking" sweep; reduced motion keeps the plain foreground text. */}
              {state === 'now' ? (
                <span className="flex min-w-0 flex-col">
                  <span><span className="shimmer working-shimmer shimmer-emphasis">{step}</span></span>
                  {latest ? (
                    <span data-slot="routine-cost-step-activity" title={latest} className="min-w-0 truncate font-normal text-muted-foreground">
                      {shortActivity(latest)}
                    </span>
                  ) : null}
                </span>
              ) : step}
            </li>
          )
        })}
      </ol>
      <p className="text-xs text-muted-foreground">
        The converter runs as{' '}
        <Link to={newViewTaskPath(analysing.projectId, analysing.runId)} className="text-primary hover:underline">
          its branch in the goal panel
        </Link>
        {analysing.runner ? (
          <span data-slot="routine-cost-agent">
            {' '}on {PROVIDER_LABELS[analysing.runner as keyof typeof PROVIDER_LABELS] ?? analysing.runner}{analysing.model ? ` · ${analysing.model}` : ''}
          </span>
        ) : null}
        {' '}· one-time cost ≈ {formatTokensK(estimate)} tokens
      </p>
    </div>
  )
}

/** A queued converter is never a dead end: Start now moves it to a listed account with capacity (and past the
 *  parallel-task cap); stopping it and the account settings sit one step away. */
function QueuedConverterActions({ projectId, automationId, analysing, onChanged }: {
  projectId: string
  automationId: string
  analysing: NonNullable<AutomationProposalResponse['analysing']>
  onChanged?: () => void
}) {
  const startNow = useMutation({
    mutationFn: () => startConverterNow(projectId, automationId),
    onSuccess: () => onChanged?.(),
    // 409: it left the queue under the click (started or stopped) — refresh, don't report a crash.
    onError: (err) => {
      const raced = err instanceof ApiError && err.status === 409
      if (raced) onChanged?.()
      toast(err instanceof Error ? err.message : 'Could not start the converter', { tone: 'danger', ...(raced ? { expected: true } : {}) })
    },
  })
  const stop = useMutation({
    mutationFn: () => cancelProjectRun(analysing.projectId, analysing.runId),
    onSuccess: () => onChanged?.(),
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not stop the converter', { tone: 'danger' }),
  })
  return (
    <div data-slot="routine-cost-queued-actions" className="flex items-center gap-2">
      <Button
        size="sm"
        variant="outline"
        data-slot="routine-cost-start-now"
        title="Start now on an account with capacity, over the parallel-task limit"
        // Stays disabled after success until the run leaves `queued` (a re-click would 409).
        disabled={startNow.isPending || startNow.isSuccess || stop.isPending}
        onClick={() => startNow.mutate()}
      >
        Start now
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-slot="routine-cost-queued-more"
            aria-label="More converter actions"
            className="rounded-sm px-1.5 text-xs text-soft-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
          >
            More
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuItem asChild>
            <Link to="/settings/global/accounts" data-slot="routine-cost-accounts">Agent accounts</Link>
          </DropdownMenuItem>
          <DropdownMenuItem data-slot="routine-cost-stop" disabled={stop.isPending} onSelect={() => stop.mutate()}>
            Stop the converter
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

/** The converter runs on any account the workspace lists, so a limit wait names the first reset of
 *  them all, never one fixed account. */
function converterWaitLabel(reason: QueueWaitReason | undefined): string | undefined {
  if (reason?.kind !== 'usage-reset' || !reason.anyAccount) return queueWaitLabel(reason)
  const label = queueWaitLabel({ ...reason, anyAccount: undefined }) ?? ''
  return label.replace('Waiting for usage limit reset', 'Waiting for any account’s limit to reset')
}

export function RoutineCostSection({
  routine,
  workspaceId,
  canEditScripts,
  currentPrompt,
  currentModel,
  currentPrepareRun,
  approval,
  initialData,
  requestConfirm = 0,
  activity,
}: {
  routine: Routine
  workspaceId: string
  canEditScripts: boolean
  currentPrompt: string
  currentModel?: string
  currentPrepareRun?: string
  /** The sheet's script approval, shown here while a converted routine waits for it. */
  approval?: ReactNode
  /** Optional test/SSR override so unit tests can render directly without mocking fetch. */
  initialData?: AutomationProposalResponse
  /** Bumped by the routine's "Optimize usage" menu item, whatever the state (see the effect below). */
  requestConfirm?: number
  /** Optional test/scenario store for the converter's live activity; omitted, it opens its own. */
  activity?: TaskActivityStore
}) {
  const queryClient = useQueryClient()
  const location = useLocation()
  const [confirmStart, setConfirmStart] = useState(false)
  const sectionRef = useRef<HTMLElement>(null)
  const [handledRequest, setHandledRequest] = useState(0)
  // A state with no confirm to open (approval, replaced job) is highlighted instead, so the click shows.
  const [flash, setFlash] = useState<'approve' | 'applied' | 'waitfile' | null>(null)
  useEffect(() => {
    if (!flash) return
    const timer = setTimeout(() => setFlash(null), 2500)
    return () => clearTimeout(timer)
  }, [flash])

  const target = conversionTarget(routine)
  const isJob = routine.source.kind === 'job'
  const query = useQuery({
    queryKey: target ? routineKeys.proposal(target.projectId, target.automationId) : ['noop-proposal'],
    queryFn: ({ signal }) => fetchAutomationProposal(target!.projectId, target!.automationId, signal),
    enabled: Boolean(target) && !initialData,
    initialData,
    // The converter reports each step: poll while it works.
    refetchInterval: (q) => (q.state.data?.analysing ? 3000 : false),
  })

  // "Optimize usage" acts on what the section shows: running or proposed work is scrolled to, a waiting
  // script file, approval or replaced job is also highlighted; idle, reverted and applied routines open the confirm.
  const loaded = query.data
  useEffect(() => {
    if (requestConfirm <= handledRequest || !loaded && !approval) return
    setHandledRequest(requestConfirm)
    const applied = Boolean(loaded?.conversion && !loaded.conversion.revertedAt)
    const busyWith = !loaded ? 'approve'
      : loaded.analysing ? 'analysing'
      : loaded.proposal && loaded.scriptFilesStatus.some((f) => !f.landed) ? 'waitfile'
      : loaded.proposal ? 'proposal'
      : approval && applied ? 'approve'
      : loaded.job?.replacedBy && applied ? 'applied'
      : null
    if (!busyWith) setConfirmStart(true)
    if (busyWith === 'approve' || busyWith === 'applied' || busyWith === 'waitfile') setFlash(busyWith)
    const found = busyWith ? sectionRef.current?.querySelector(`[data-slot="routine-cost-${busyWith}"], [data-slot="routine-cost-keep"]`) : sectionRef.current
    found?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [requestConfirm, handledRequest, loaded, approval])

  const invalidate = () => {
    if (!target) return
    void queryClient.invalidateQueries({ queryKey: routineKeys.proposal(target.projectId, target.automationId) })
    if (!isJob) void queryClient.invalidateQueries({ queryKey: routineKeys.automation(target.projectId, target.automationId) })
    void queryClient.invalidateQueries({ queryKey: goalQueryKeys.routines(workspaceId).slice(0, 4) })
  }

  const startMutation = useMutation({
    mutationFn: (opts: { note?: string; fixFailures?: boolean }) =>
      startAutomationConvert(target!.projectId, target!.automationId, opts),
    onSuccess: () => {
      setConfirmStart(false)
      invalidate()
    },
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not start the converter', { tone: 'danger' }),
  })

  const applyMutation = useMutation({
    mutationFn: (opts: { useGate?: boolean; applyModel?: boolean }) =>
      applyAutomationProposal(target!.projectId, target!.automationId, opts),
    onSuccess: (res) => {
      toast(isJob && res.needsApproval
        ? `Saved “${res.automation.name}” as a paused routine under the same goal, and paused the job. Approve its script to turn it on.`
        : res.needsApproval ? 'Saved and paused. Approve the script to turn it on.' : 'Applied the optimization.')
      invalidate()
    },
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not apply the proposal', { tone: 'danger' }),
  })

  const discardMutation = useMutation({
    mutationFn: () => discardAutomationProposal(target!.projectId, target!.automationId),
    onSuccess: invalidate,
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not dismiss the proposal', { tone: 'danger' }),
  })

  const revertMutation = useMutation({
    mutationFn: () => revertAutomationConversion(target!.projectId, target!.automationId),
    onSuccess: () => {
      toast('Back on the agent version.')
      invalidate()
    },
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not revert', { tone: 'danger' }),
  })

  // The sheet hides its own approval when it passes one here, so Cost shows it in every state,
  // loading and failed reads included (review of #2982, item 6).
  const approvalBlock = approval ? (
    <div data-slot="routine-cost-approve" data-flash={flash === 'approve' || undefined} className={cn('flex flex-col gap-2 rounded-lg transition-shadow', flash === 'approve' && 'ring-2 ring-primary/60 ring-offset-2 ring-offset-background')}>
      <p className="text-sm font-semibold">Approve the script</p>
      <p className="text-xs text-muted-foreground">
        The routine is saved and paused. This is the existing script approval: the command, the files it runs and their contents as they are on main now.
      </p>
      {approval}
    </div>
  ) : null
  const frame = (content: ReactNode, attention: boolean) => (
    <section
      ref={sectionRef}
      data-slot="routine-cost"
      className={cn(
        'flex flex-col gap-3 rounded-xl border px-3.5 py-3',
        attention ? 'border-primary/60' : 'border-border',
      )}
    >
      <div className="flex items-center gap-2">
        <h3 className="text-meta font-semibold text-foreground">Cost</h3>
        <span className="rounded-full bg-muted px-1.5 text-micro leading-[18px] text-primary">new</span>
      </div>
      {content}
    </section>
  )

  const data = query.data
  if (!target || !data) return approvalBlock ? frame(approvalBlock, true) : null

  const { proposal, analysing, scriptFilesStatus, cost, conversion, stale } = data
  const isApplied = Boolean(conversion && !conversion.revertedAt)
  const isReverted = Boolean(conversion?.revertedAt)
  const isFailing = isApplied && cost.consecutiveScriptFailures >= 3
  const awaitingApproval = Boolean(approvalBlock)
  const unlanded = scriptFilesStatus.filter((f) => !f.landed)
  const needsAttention = Boolean((proposal && proposal.choice !== 'keep') || isFailing || awaitingApproval || unlanded.length)
  const isPoll = routine.source.kind === 'automation' && routine.source.automationKind !== 'schedule'
  // Mirrors the server: only a revert that touches a prepare script needs the local cockpit.
  const canRevert = canEditScripts || (conversion?.choice === 'trim' && !currentPrepareRun)
  const busy = startMutation.isPending || applyMutation.isPending || discardMutation.isPending || revertMutation.isPending
  const about = isJob && routine.conversion?.estimated ? 'about ' : ''
  const replacedBy = data.job?.replacedBy
  // The frozen figures carry their own flag, computed as of the conversion, not the live window's.
  const frozenAbout = data.job?.costEstimated ? 'about ' : ''
  const confirmBox = confirmStart ? (
    <div data-slot="routine-cost-confirm" className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-2.5 py-2 text-xs">
      <span className="flex-1 text-muted-foreground">
        {isPoll ? 'For an event or poll it may propose a schedule with a script that finds the work. ' : ''}
        {isJob ? 'A script result becomes a scheduled routine under the same goal, and the job pauses when you apply it. ' : ''}
        A converter task reads the last {cost.runsSampled || 10} runs and proposes a cheaper version. Nothing changes until you apply it.
        {isApplied ? ' The current version stays until you apply a new one.' : ''}
        {' '}About {formatTokensK(data.converterEstimate)} tokens, once.
      </span>
      <Button size="sm" variant="outline" data-slot="routine-cost-start" disabled={busy} onClick={() => startMutation.mutate({})}>
        Start
      </Button>
      <button type="button" className="text-muted-foreground hover:underline" onClick={() => setConfirmStart(false)}>
        Cancel
      </button>
    </div>
  ) : null
  const optimizeLink = (
    <button
      type="button"
      data-slot="routine-cost-optimize"
      className="text-primary hover:underline"
      onClick={() => setConfirmStart((v) => !v)}
    >
      Optimize automation…
    </button>
  )

  let body: ReactNode
  if (analysing) {
    body = <ConverterProgress title={routine.title} automationId={target?.automationId ?? ''} hostProjectId={target.projectId} analysing={analysing} estimate={data.converterEstimate} activity={activity} onChanged={invalidate} />
  } else if (proposal && unlanded.length) {
    const file = unlanded[0]!
    body = (
      <div data-slot="routine-cost-waitfile" data-flash={flash === 'waitfile' || undefined} className={cn('flex flex-col gap-2 rounded-lg transition-shadow', flash === 'waitfile' && 'ring-2 ring-primary/60 ring-offset-2 ring-offset-background')}>
        <p className="text-sm font-semibold">Waiting for the script file</p>
        <p className="text-xs text-muted-foreground">
          The script is a file in the repository. The converter{' '}
          {file.prNumber && file.prUrl ? <>opened pull request <a href={file.prUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">#{file.prNumber}</a></> : <Link to={newViewTaskPath(target.projectId, proposal.converterRunId)} className="text-primary hover:underline">wrote it on its branch</Link>}
          {' '}with <code className="font-mono">{file.path}</code>.{' '}
          {file.movesToStore
            ? 'Apply moves it into the scripts store from the converter’s worktree or branch, but neither has it now. Cancel and optimize again for a fresh copy.'
            : 'Apply continues once the file is on main with the same contents, because approval pins it there.'}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {file.prUrl ? <Button size="sm" variant="outline" asChild><a href={file.prUrl} target="_blank" rel="noreferrer">Open pull request</a></Button> : null}
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => discardMutation.mutate()}>Cancel</Button>
        </div>
      </div>
    )
  } else if (proposal) {
    body = (
      <ProposalReview
        projectId={target.projectId}
        automationId={target.automationId}
        currentPrompt={currentPrompt}
        currentModel={currentModel}
        currentTrigger={routine.when}
        proposal={proposal}
        perWeek={cost.perWeek}
        replacesJob={isJob}
        scriptFilesStatus={scriptFilesStatus}
        stale={stale}
        canApply={canEditScripts || proposal.choice === 'trim'}
        canRunScript={canEditScripts}
        onApplied={(opts) => applyMutation.mutate(opts)}
        onDiscarded={() => discardMutation.mutate()}
        onStartConvert={(opts) => startMutation.mutate(opts)}
        busy={busy}
      />
    )
  } else if (approvalBlock && isApplied) {
    body = approvalBlock
  } else if (isApplied && replacedBy) {
    body = (
      <div data-slot="routine-cost-applied" data-flash={flash === 'applied' || undefined} className={cn('flex flex-col gap-2 rounded-lg transition-shadow', flash === 'applied' && 'ring-2 ring-primary/60 ring-offset-2 ring-offset-background')}>
        {flash === 'applied' ? <p className="text-xs text-foreground">This job is already replaced: optimize the routine that does it now.</p> : null}
        <p className="text-xs text-muted-foreground">
          {conversion ? `${AUTOMATION_CONVERSION_CHOICE_LABELS[conversion.choice]} since ${shortDate(conversion.appliedAt)}. ` : ''}
          A scheduled routine under the same goal does this job now; the job stays paused.{' '}
          <Link to={sheetFor(location, routineIdOf({ kind: 'automation', projectId: replacedBy.projectId, automationId: replacedBy.automationId }))} className="text-primary hover:underline">
            Open the routine
          </Link>
        </p>
        {data.comparison?.agent.runs ? (
          <CostComparison comparison={data.comparison} viewing="agent" other="This job’s agent runs beside the routine that does the job now." />
        ) : (
        <div data-slot="routine-cost-before" className="flex flex-col gap-1.5">
          <span className="text-meta text-muted-foreground">
            Before the conversion, as an agent{data.job?.costAsOf ? ` (until ${shortDate(data.job.costAsOf)})` : ''}
          </span>
          <div className="flex flex-wrap gap-6">
            <CostStat label="Tokens its last week" value={`${frozenAbout}${formatTokensK(cost.tokensThisWeek)}`} />
            <CostStat label="Per run" value={`${frozenAbout}${formatTokensK(cost.tokensPerRun)}`} />
            {cost.nothingShare !== null && cost.nothingShare > 0 ? <CostStat label="Found nothing to do" value={`${cost.nothingShare} %`} /> : null}
          </div>
        </div>
        )}
        <div>
          <button type="button" data-slot="routine-cost-revert" disabled={busy} className="text-xs text-muted-foreground hover:text-foreground hover:underline" onClick={() => revertMutation.mutate()}>
            Revert to agent version
          </button>
        </div>
      </div>
    )
  } else if (isApplied) {
    body = (
      <div data-slot="routine-cost-applied" className="flex flex-col gap-3">
        {isFailing ? (
          <div data-slot="routine-cost-failing" className="flex flex-col gap-2 rounded-lg border border-danger/50 bg-danger/5 p-3 text-xs">
            <b className="text-danger-strong">The script failed {cost.consecutiveScriptFailures} rounds in a row.</b>
            <p className="text-muted-foreground">Each time the agent took over and did the job, so nothing was missed. Last error:</p>
            {cost.lastScriptError ? (
              <pre className="overflow-auto rounded-md border border-border bg-muted/50 p-2 font-mono text-xs">{cost.lastScriptError}</pre>
            ) : null}
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <Button size="sm" variant="primary" disabled={busy} onClick={() => startMutation.mutate({ fixFailures: true })}>
                Fix script
              </Button>
              <Button size="sm" variant="outline" disabled={busy || !canRevert} onClick={() => revertMutation.mutate()}>
                Revert to agent version
              </Button>
            </div>
          </div>
        ) : null}

        {confirmBox}

        <TokenTrendChart trend={cost.trend} appliedChoice={conversion?.choice} appliedAt={conversion?.appliedAt} />

        {/* Without the job's own figures there is nothing to compare against (and no "was" line either). */}
        {data.comparison?.agent.runs ? (
          <CostComparison
            comparison={data.comparison}
            viewing="script"
            other={<>Against the manager job it replaced. <Link to={sheetFor(location, routineIdOf({ kind: 'manager-job', jobId: data.comparison.job.jobId }))} className="text-primary hover:underline">Open the job</Link></>}
          />
        ) : data.replacedJob ? (
          <p data-slot="routine-cost-was" className="text-xs text-muted-foreground">
            As a manager job it used {data.replacedJob.estimated ? 'about ' : ''}{formatTokensK(data.replacedJob.tokensPerRun)} tokens a run
            {cost.perAgentRun && !cost.agentRunsSampled ? '' : `; now ${formatTokensK(cost.tokensPerRun)}${cost.perAgentRun ? ' per agent run' : ''}`}.{' '}
            <Link to={sheetFor(location, routineIdOf({ kind: 'manager-job', jobId: data.replacedJob.jobId }))} className="text-primary hover:underline">
              Open the job
            </Link>
          </p>
        ) : null}

        {!isFailing && canRevert ? (
          <div>
            <button
              type="button"
              data-slot="routine-cost-revert"
              disabled={busy}
              className="text-xs text-muted-foreground hover:text-foreground hover:underline"
              onClick={() => revertMutation.mutate()}
            >
              Revert to agent version
            </button>
          </div>
        ) : null}

        <details className="border-t border-border pt-2 text-xs">
          <summary className="cursor-pointer text-muted-foreground">What runs now</summary>
          <div className="mt-2 flex flex-col gap-2">
            {currentPrepareRun ? (
              <div>
                <span className="eyebrow block text-soft-foreground">Script</span>
                <pre className="mt-1 max-h-40 overflow-auto rounded-md border border-border bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap">{currentPrepareRun}</pre>
              </div>
            ) : null}
            <div>
              <span className="eyebrow block text-soft-foreground">Prompt</span>
              <pre className="mt-1 max-h-40 overflow-auto rounded-md border border-border bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap">{currentPrompt}</pre>
            </div>
          </div>
        </details>
      </div>
    )
  } else {
    body = (
      <div data-slot="routine-cost-idle" className="flex flex-col gap-2">
        {isReverted ? (
          <p className="rounded-lg border border-dashed border-border px-2.5 py-1.5 text-xs text-muted-foreground">
            Back on the agent version. The converted version is kept in the routine’s history.
          </p>
        ) : null}
        <div className="flex flex-wrap gap-6">
          <CostStat label="Tokens this week" value={`${about}${formatTokensK(cost.tokensThisWeek)}`} />
          {cost.perAgentRun && cost.agentRunsSampled === 0 ? (
            <CostStat label="Per agent run" value={cost.agentRunsBeforeScript ? 'No agent runs since the script was added' : 'No agent runs yet'} />
          ) : (
            <CostStat label={cost.perAgentRun ? 'Per agent run' : 'Per run'} value={`${about}${formatTokensK(cost.tokensPerRun)}`} />
          )}
          {cost.nothingShare !== null && cost.nothingShare > 0 ? <CostStat label="Found nothing to do" value={`${cost.nothingShare} %`} /> : null}
        </div>
        {cost.perAgentRun && !isApplied ? (
          <p data-slot="routine-cost-gate" className="text-xs text-muted-foreground">Its script checks first: quiet checks start no agent and cost nothing.</p>
        ) : null}
        {isJob ? (
          <p className="text-xs text-muted-foreground">
            The manager’s turns plus the tasks they started{routine.conversion?.estimated ? '; older turns recorded no token count' : ''}.
          </p>
        ) : null}
        {/* A gate's agent runs start only when its script found work: never "often idle" (#2990). */}
        {cost.signal && !(cost.perAgentRun && cost.signal.kind === 'often-idle') ? (
          <p data-slot="routine-cost-signal" className="text-xs text-muted-foreground">
            {cost.signal.reason} {optimizeLink}
          </p>
        ) : null}
        {confirmBox}
      </div>
    )
  }

  // Approval waits on top while a new converter runs or a new proposal waits.
  return frame(approvalBlock && body !== approvalBlock ? <>{approvalBlock}{body}</> : body, needsAttention)
}

/** Helper to dismiss a suggestion from a routine card. */
export async function dismissRoutineSuggestion(projectId: string, automationId: string): Promise<void> {
  await dismissConversionSuggestion(projectId, automationId)
}
