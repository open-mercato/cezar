import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'

import { goalQueryKeys, sendGoalMessage } from '@/api/goals'
import { sendManagerMessage } from '@/api/managers'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import {
  AUTOMATION_CONVERSION_CHOICE_LABELS,
  type AutomationConversionProposal,
  type AutomationConversionScriptFileStatus,
  type AutomationCostSummary,
  type AutomationProposalResponse,
  type AutomationTokenTrendPoint,
  type PrepareTryResponse,
  type RoutineConversionSummary,
  scheduleSentence,
} from '@open-mercato/cezar-api-client'

import { goalPath, newViewTaskPath, workspaceChatPath } from './paths'
import {
  applyAutomationProposal,
  discardAutomationProposal,
  dismissConversionSuggestion,
  fetchAutomationProposal,
  revertAutomationConversion,
  routineKeys,
  startAutomationConvert,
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

/** The confirm's open state, reopened whenever the menu bumps `request`. */
function useConfirmRequest(request: number): [boolean, (next: boolean | ((open: boolean) => boolean)) => void] {
  const [open, setOpen] = useState(request > 0)
  useEffect(() => {
    if (request > 0) setOpen(true)
  }, [request])
  return [open, setOpen]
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
  if (conv.signal?.suggest && routine.source.kind === 'automation') {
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

// ---- Proposal review view ----------------------------------------------------------------------

function ProposalReview({
  projectId,
  automationId,
  currentPrompt,
  currentModel,
  currentTrigger,
  proposal,
  scriptFilesStatus,
  stale,
  canApply,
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
  scriptFilesStatus: AutomationConversionScriptFileStatus[]
  stale: boolean
  canApply: boolean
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
  const unlandedFiles = scriptFilesStatus.filter((f) => !f.landed)
  const hasScript = Boolean(proposal.change?.prepare && proposal.choice !== 'trim')
  const canRunReplay = hasScript && unlandedFiles.length === 0 && canApply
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
        {proposal.converterTokensUsed !== undefined ? `The conversion itself cost ${formatTokensK(proposal.converterTokensUsed)} tokens.` : ''}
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
              </div>
              <pre data-slot="proposal-script-full" className="mt-1 max-h-48 overflow-auto rounded-md border border-border bg-muted/50 p-2 font-mono text-xs whitespace-pre-wrap">
                {proposal.change.prepare.run}
              </pre>
              {scriptFilesStatus.map((file) => (
                <div key={file.path} className="mt-1.5">
                  <p className="text-xs text-muted-foreground">
                    <code>{file.path}</code>
                    {file.prNumber && file.prUrl ? (
                      <> · pull request <a href={file.prUrl} target="_blank" rel="noreferrer" className="text-primary hover:underline">#{file.prNumber}</a></>
                    ) : null}
                    {file.landed ? ' · on main' : ' · waiting to land on main'}
                  </p>
                  {file.content ? (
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
              : unlandedFiles.length > 0
                ? 'Predictions only until the script file lands in the repository.'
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
          Waiting for <code className="font-mono">{unlandedFiles[0]!.path}</code> to land on main before Apply can pin it.{' '}
          <Link to={newViewTaskPath(projectId, proposal.converterRunId)} className="text-primary hover:underline">
            Open converter branch
          </Link>
        </div>
      ) : null}

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-2 pt-1">
        {proposal.choice === 'script' && proposal.needsJudgementWarning ? (
          <>
            <Button
              size="sm"
              variant="primary"
              disabled={busy || stale || unlandedFiles.length > 0 || !canApply}
              onClick={() => onApplied({ useGate: true, applyModel })}
            >
              Use as gate instead
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={busy || stale || unlandedFiles.length > 0 || !canApply}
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
            disabled={busy || stale || unlandedFiles.length > 0 || !canApply}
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

export function RoutineCostSection({
  routine,
  workspaceId,
  canEditScripts,
  currentPrompt,
  currentModel,
  currentPrepareRun,
  initialData,
  requestConfirm = 0,
}: {
  routine: Routine
  workspaceId: string
  canEditScripts: boolean
  currentPrompt: string
  currentModel?: string
  currentPrepareRun?: string
  /** Optional test/SSR override so unit tests can render directly without mocking fetch. */
  initialData?: AutomationProposalResponse
  /** Bumped by the routine's "Optimize usage" menu item, whatever the state (see the effect below). */
  requestConfirm?: number
}) {
  const queryClient = useQueryClient()
  const [confirmStart, setConfirmStart] = useState(false)
  const sectionRef = useRef<HTMLElement>(null)
  const [handledRequest, setHandledRequest] = useState(0)

  const source = routine.source.kind === 'automation' ? routine.source : null
  const query = useQuery({
    queryKey: source ? routineKeys.proposal(source.projectId, source.automationId) : ['noop-proposal'],
    queryFn: ({ signal }) => fetchAutomationProposal(source!.projectId, source!.automationId, signal),
    enabled: Boolean(source) && !initialData,
    initialData,
    refetchInterval: (q) => (q.state.data?.analysing ? 4000 : false),
  })

  // "Optimize usage" acts on what the section shows: running or proposed work is scrolled to; idle,
  // reverted and applied routines open the confirm (applied: optimize again). Waits for the data.
  const loaded = query.data
  useEffect(() => {
    if (requestConfirm <= handledRequest || !loaded) return
    setHandledRequest(requestConfirm)
    const busyWith = loaded.analysing ? 'analysing' : loaded.proposal ? 'proposal' : null
    if (!busyWith) setConfirmStart(true)
    const target = busyWith ? sectionRef.current?.querySelector(`[data-slot="routine-cost-${busyWith}"], [data-slot="routine-cost-keep"]`) : sectionRef.current
    target?.scrollIntoView?.({ block: 'nearest', behavior: 'smooth' })
  }, [requestConfirm, handledRequest, loaded])

  const invalidate = () => {
    if (!source) return
    void queryClient.invalidateQueries({ queryKey: routineKeys.proposal(source.projectId, source.automationId) })
    void queryClient.invalidateQueries({ queryKey: routineKeys.automation(source.projectId, source.automationId) })
    void queryClient.invalidateQueries({ queryKey: goalQueryKeys.routines(workspaceId).slice(0, 4) })
  }

  const startMutation = useMutation({
    mutationFn: (opts: { note?: string; fixFailures?: boolean }) =>
      startAutomationConvert(source!.projectId, source!.automationId, opts),
    onSuccess: () => {
      setConfirmStart(false)
      toast('Started an optimization task. Nothing changes until you apply its proposal.')
      invalidate()
    },
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not start converter', { tone: 'danger' }),
  })

  const applyMutation = useMutation({
    mutationFn: (opts: { useGate?: boolean; applyModel?: boolean }) =>
      applyAutomationProposal(source!.projectId, source!.automationId, opts),
    onSuccess: (res) => {
      toast(res.needsApproval ? 'Saved paused. Approve the script above to turn it back on.' : 'Applied the optimization.')
      invalidate()
    },
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not apply proposal', { tone: 'danger' }),
  })

  const discardMutation = useMutation({
    mutationFn: () => discardAutomationProposal(source!.projectId, source!.automationId),
    onSuccess: () => {
      toast('Proposal dismissed.')
      invalidate()
    },
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not dismiss proposal', { tone: 'danger' }),
  })

  const revertMutation = useMutation({
    mutationFn: () => revertAutomationConversion(source!.projectId, source!.automationId),
    onSuccess: () => {
      toast('Reverted to the agent version.')
      invalidate()
    },
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not revert', { tone: 'danger' }),
  })

  if (!source) return null
  const data = query.data
  if (!data) return null

  const { proposal, analysing, scriptFilesStatus, cost, conversion, stale } = data
  const isApplied = Boolean(conversion && !conversion.revertedAt)
  const isReverted = Boolean(conversion?.revertedAt)
  const isFailing = isApplied && cost.consecutiveScriptFailures >= 3
  const needsAttention = Boolean((proposal && proposal.choice !== 'keep') || isFailing || scriptFilesStatus.some((f) => !f.landed))
  const isPoll = source.automationKind !== 'schedule'
  // Mirrors the server: only a revert that touches a prepare script needs the local cockpit.
  const canRevert = canEditScripts || (conversion?.choice === 'trim' && !currentPrepareRun)
  const busy = startMutation.isPending || applyMutation.isPending || discardMutation.isPending || revertMutation.isPending
  const confirmBox = confirmStart ? (
    <div data-slot="routine-cost-confirm" className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-2.5 py-2 text-xs">
      <span className="flex-1 text-muted-foreground">
        A converter task reads the last {cost.runsSampled || 10} runs and proposes a cheaper version. Nothing changes until you apply it.
        {isApplied ? ' The current version stays until you apply a new one.' : ''}
        {isPoll ? ' For an event or poll trigger it may propose a schedule with a script that finds the work.' : ''}
      </span>
      <Button size="sm" variant="outline" data-slot="routine-cost-start" disabled={busy} onClick={() => startMutation.mutate({})}>
        Start
      </Button>
      <button type="button" className="text-muted-foreground hover:underline" onClick={() => setConfirmStart(false)}>
        Cancel
      </button>
    </div>
  ) : null

  return (
    <section
      ref={sectionRef}
      data-slot="routine-cost"
      className={cn(
        'flex flex-col gap-3 rounded-xl border px-3.5 py-3',
        needsAttention ? 'border-primary/60' : 'border-border',
      )}
    >
      <div className="flex items-center gap-2">
        <h3 className="text-meta font-semibold text-foreground">Cost</h3>
      </div>

      {analysing ? (
        <div data-slot="routine-cost-analysing" className="flex flex-col gap-2">
          <p className="text-sm font-medium">Looking for optimizations</p>
          <p className="text-xs text-muted-foreground">
            A converter task is reading “{routine.title}”. It changes nothing; you review what it proposes.
          </p>
          <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
            <div className="h-full w-1/2 animate-pulse rounded-full bg-primary" />
          </div>
          <p className="text-xs text-muted-foreground">
            The converter runs as{' '}
            <Link to={newViewTaskPath(analysing.projectId, analysing.runId)} className="text-primary hover:underline">
              its branch in the goal panel
            </Link>
            .
          </p>
        </div>
      ) : proposal ? (
        <ProposalReview
          projectId={source.projectId}
          automationId={source.automationId}
          currentPrompt={currentPrompt}
          currentModel={currentModel}
          currentTrigger={routine.when}
          proposal={proposal}
          scriptFilesStatus={scriptFilesStatus}
          stale={stale}
          canApply={canEditScripts || proposal.choice === 'trim'}
          onApplied={(opts) => applyMutation.mutate(opts)}
          onDiscarded={() => discardMutation.mutate()}
          onStartConvert={(opts) => startMutation.mutate(opts)}
          busy={busy}
        />
      ) : isApplied ? (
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

          <TokenTrendChart
            trend={cost.trend}
            appliedChoice={conversion?.choice}
            appliedAt={conversion?.appliedAt}
          />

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
      ) : (
        /* Idle / Reverted state */
        <div data-slot="routine-cost-idle" className="flex flex-col gap-2">
          {isReverted ? (
            <p className="rounded-lg border border-dashed border-border px-2.5 py-1.5 text-xs text-muted-foreground">
              Back on the agent version. The converted version is kept in the routine’s history.
            </p>
          ) : null}

          <div className="flex flex-wrap gap-6">
            <div>
              <span className="block text-xs text-muted-foreground">Tokens this week</span>
              <b className="text-lg font-semibold tabular-nums">{formatTokensK(cost.tokensThisWeek)}</b>
            </div>
            <div>
              <span className="block text-xs text-muted-foreground">Per run</span>
              <b className="text-lg font-semibold tabular-nums">{formatTokensK(cost.tokensPerRun)}</b>
            </div>
            {cost.nothingShare !== null && cost.nothingShare > 0 ? (
              <div>
                <span className="block text-xs text-muted-foreground">Found nothing to do</span>
                <b className="text-lg font-semibold tabular-nums">{cost.nothingShare} %</b>
              </div>
            ) : null}
          </div>

          {cost.signal ? (
            <p data-slot="routine-cost-signal" className="text-xs text-muted-foreground">
              {cost.signal.reason}{' '}
              <button
                type="button"
                data-slot="routine-cost-optimize"
                className="text-primary hover:underline"
                onClick={() => setConfirmStart((v) => !v)}
              >
                Optimize automation…
              </button>
            </p>
          ) : null}
          {confirmBox}
        </div>
      )}
    </section>
  )
}

/** The ask a job's Optimize automation sends to its manager. A job cannot run a script, so the
 *  preferred result is a project routine on a cron schedule whose script finds the work. */
export function managerJobOptimizeAsk(title: string): string {
  return [
    `Optimize the manager job “${title}”: keep what it does, spend fewer tokens.`,
    'Read its recent answers and the tasks it started.',
    'Prefer moving the work into a project routine on a cron schedule at a sensible time, with a script that finds the items to handle so the agent starts only when there is work: draft the schedule, the script and the prompt.',
    'If the work needs this chat or cannot be found by a script, suggest a slimmer prompt instead.',
    'Reply with the proposal and one line on what it saves. Do not create, change or remove anything yourself; I will review and apply it.',
  ].join(' ')
}

/** Cost for a manager job: the same numbers and signal, and an optimization asked in the job's chat. */
export function ManagerJobCostSection({ routine, workspaceId, requestConfirm = 0 }: {
  routine: Routine
  workspaceId: string
  requestConfirm?: number
}) {
  const [confirmStart, setConfirmStart] = useConfirmRequest(requestConfirm)
  const cost = routine.conversion
  const source = routine.source.kind === 'job' ? routine.source : null
  const ask = useMutation({
    mutationFn: async () => {
      const text = managerJobOptimizeAsk(routine.title)
      if (routine.goalId) await sendGoalMessage(source!.managerId, routine.goalId, { text })
      else await sendManagerMessage(source!.managerId, text)
    },
    onSuccess: () => {
      setConfirmStart(false)
      toast('Asked the manager how to optimize it. Its proposal arrives in the chat.')
    },
    onError: (err) => toast(err instanceof Error ? err.message : 'Could not ask the manager', { tone: 'danger' }),
  })
  if (!source || !cost) return null
  const about = cost.estimated ? 'about ' : ''
  const chatTo = routine.goalId ? goalPath(source.managerId ?? workspaceId, routine.goalId) : workspaceChatPath(source.managerId ?? workspaceId)
  return (
    <section data-slot="routine-cost" className="flex flex-col gap-3 rounded-xl border border-border px-3.5 py-3">
      <div className="flex items-center gap-2">
        <h3 className="text-meta font-semibold text-foreground">Cost</h3>
      </div>
      <div data-slot="routine-cost-idle" className="flex flex-col gap-2">
        <div className="flex flex-wrap gap-6">
          <div>
            <span className="block text-xs text-muted-foreground">Tokens this week</span>
            <b className="text-lg font-semibold tabular-nums">{about}{formatTokensK(cost.tokensThisWeek)}</b>
          </div>
          <div>
            <span className="block text-xs text-muted-foreground">Per run</span>
            <b className="text-lg font-semibold tabular-nums">{about}{formatTokensK(cost.tokensPerRun)}</b>
          </div>
          {cost.nothingShare !== null && cost.nothingShare > 0 ? (
            <div>
              <span className="block text-xs text-muted-foreground">Found nothing to do</span>
              <b className="text-lg font-semibold tabular-nums">{cost.nothingShare} %</b>
            </div>
          ) : null}
        </div>
        <p className="text-xs text-muted-foreground">
          The manager’s turns plus the tasks they started{cost.estimated ? '; older turns recorded no token count' : ''}.
        </p>
        {cost.signal ? (
          <p data-slot="routine-cost-signal" className="text-xs text-muted-foreground">
            {cost.signal.reason}{' '}
            <button type="button" data-slot="routine-cost-optimize" className="text-primary hover:underline" onClick={() => setConfirmStart((v) => !v)}>
              Optimize automation…
            </button>
          </p>
        ) : null}
        {confirmStart ? (
          <div data-slot="routine-cost-confirm" className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/40 px-2.5 py-2 text-xs">
            <span className="flex-1 text-muted-foreground">
              Asks the manager in <Link className="text-foreground underline underline-offset-2" to={chatTo}>its chat</Link> to read the last runs and propose a cheaper version: a project routine on a schedule with a script that finds the work, or a slimmer prompt. Nothing changes until you apply it.
              {' '}A manager job can’t run a script itself, so the scheduled routine is set up as a project routine.
            </span>
            <Button size="sm" variant="outline" data-slot="routine-cost-start" disabled={ask.isPending} onClick={() => ask.mutate()}>
              Ask
            </Button>
            <button type="button" className="text-muted-foreground hover:underline" onClick={() => setConfirmStart(false)}>
              Cancel
            </button>
          </div>
        ) : null}
      </div>
    </section>
  )
}

/** Helper to dismiss a suggestion from a routine card. */
export async function dismissRoutineSuggestion(projectId: string, automationId: string): Promise<void> {
  await dismissConversionSuggestion(projectId, automationId)
}
