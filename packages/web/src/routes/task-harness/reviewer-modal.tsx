import { ChevronDownIcon, RotateCcwIcon } from 'lucide-react'
import { useState } from 'react'

import { useCouncilDecision, useHarnessInvocation } from '@/api/harness'
import type {
  HarnessInvocationRecord,
  HarnessLedgerResponse,
} from '@open-mercato/cezar-api-client'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'

import { elapsed, SeverityTag, toneOf } from './harness-components'
import { displayedCouncil, shortModelName } from './harness-state'

/**
 * The reviewer drawer (review 2026-07-27, finding C7).
 *
 * Before this you could see that a reviewer completed and what it titled, but
 * never what it said, how long its transport took, whether it retried, or what
 * it cost — the review itself, the thing you paid for, had no surface at all.
 */
/**
 * The reviewer's actual conversation (user request 2026-07-27): what was sent,
 * and what came back — in prose, not as a raw artifact dump.
 *
 * A council reviewer is the expensive, judgement-carrying part of a run, and
 * until now the only trace of one was its verdict and a finding list. You could
 * not check whether it was asked the right question, whether it answered it, or
 * why two reviewers disagreed. One turn per attempt: the prompt, then the reply.
 */
function ReviewerConversation({
  runId,
  invocations,
  openId,
  onSelect,
}: {
  runId: string
  invocations: readonly HarnessInvocationRecord[]
  /** Selection lives on the modal: the FINDINGS section follows it too. */
  openId: string | null
  onSelect: (id: string) => void
}) {
  const ordered = [...invocations].reverse()
  const detail = useHarnessInvocation(runId, openId, invocations.find((entry) => entry.id === openId))

  if (ordered.length === 0) return null

  return (
    <section data-slot="reviewer-conversation" className="mb-5">
      <h3 className="text-micro font-semibold tracking-[0.06em] text-soft-foreground uppercase">
        Conversation
      </h3>
      {ordered.length > 1 ? (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {ordered.map((invocation, index) => (
            <button
              key={invocation.id}
              type="button"
              data-slot="reviewer-attempt"
              onClick={() => onSelect(invocation.id)}
              className={cn(
                'inline-flex h-6 items-center gap-1.5 rounded-full border px-2.5 text-meta font-medium',
                invocation.id === openId
                  ? 'border-primary/60 text-foreground'
                  : 'border-border text-muted-foreground hover:bg-muted hover:text-foreground',
              )}
            >
              <StatusDot tone={toneOf(invocation.status)} />
              attempt {ordered.length - index}
            </button>
          ))}
        </div>
      ) : null}

      {detail.isPending ? (
        <p className="mt-2 text-xs text-soft-foreground">Loading the conversation…</p>
      ) : detail.isError ? (
        <p className="mt-2 text-xs text-muted-foreground">
          This conversation was not recorded — the run predates prompt capture.
        </p>
      ) : (
        <div className="mt-2 flex flex-col gap-2">
          <Turn
            label="Sent to the reviewer"
            body={detail.data?.prompt ?? null}
            empty="No prompt was recorded for this attempt."
          />
          <Turn
            label="Reviewer's response"
            body={formatReviewResponse(detail.data?.result ?? null)}
            empty={detail.data?.error ?? 'This attempt produced no response.'}
            tone={detail.data?.status === 'failed' ? 'danger' : 'default'}
          />
        </div>
      )}
    </section>
  )
}

function Turn({
  label,
  body,
  empty,
  tone = 'default',
}: {
  label: string
  body: string | null
  empty: string
  tone?: 'default' | 'danger'
}) {
  const lines = body ? body.split('\n').length : 0
  return (
    <details className="overflow-hidden rounded-lg border border-border bg-card-2">
      <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs [&::-webkit-details-marker]:hidden">
        <span className={cn('font-semibold', tone === 'danger' ? 'text-danger' : 'text-foreground')}>
          {label}
        </span>
        {body ? (
          <span className="text-soft-foreground tabular-nums">
            {lines} {lines === 1 ? 'line' : 'lines'}
          </span>
        ) : null}
        <ChevronDownIcon aria-hidden="true" className="ml-auto size-3.5 text-soft-foreground" />
      </summary>
      <pre className="max-h-96 overflow-auto border-t border-border px-3 py-2 font-mono text-meta leading-relaxed whitespace-pre-wrap text-muted-foreground">
        {body ?? empty}
      </pre>
    </details>
  )
}

/**
 * Reviewers answer with a JSON result file. Rendered raw it is a wall of escaped
 * strings, so it becomes readable prose — and anything that is not the expected
 * shape falls through untouched rather than being hidden.
 */
/** The findings inside one attempt's result artifact, or null when the text is
 *  not a parseable review — the caller then falls back to the council row.
 *  Shared shape with the ledger's findings so the section renders identically
 *  whichever source fed it. */
export function parseReviewFindings(
  raw: string | null,
): Array<{ severity: string; title: string; location?: string; evidence?: string }> | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return null
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const findings = (parsed as { findings?: unknown }).findings
  if (!Array.isArray(findings)) return null
  return findings
    .filter((entry): entry is Record<string, unknown> => !!entry && typeof entry === 'object')
    .map((entry) => ({
      severity: typeof entry.severity === 'string' ? entry.severity : 'nit',
      title: String(entry.title ?? 'untitled'),
      ...(typeof entry.location === 'string' ? { location: entry.location } : {}),
      ...(typeof entry.evidence === 'string' ? { evidence: entry.evidence } : {}),
    }))
}

export function formatReviewResponse(raw: string | null): string | null {
  if (!raw) return null
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return raw
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return raw
  const result = parsed as {
    verdict?: unknown
    findings?: unknown
    notes?: unknown
  }
  if (typeof result.verdict !== 'string' && !Array.isArray(result.findings)) return raw

  const out: string[] = []
  if (typeof result.verdict === 'string') out.push(`Verdict: ${result.verdict.replace('_', ' ')}`)
  const findings = Array.isArray(result.findings) ? result.findings : []
  out.push(`${findings.length} ${findings.length === 1 ? 'finding' : 'findings'}`)
  findings.forEach((entry, index) => {
    const finding = (entry ?? {}) as Record<string, unknown>
    const severity = typeof finding.severity === 'string' ? finding.severity.toUpperCase() : '—'
    out.push('', `${index + 1}. [${severity}] ${String(finding.title ?? 'untitled')}`)
    if (typeof finding.location === 'string') out.push(`   at ${finding.location}`)
    if (typeof finding.evidence === 'string') out.push(`   ${finding.evidence}`)
  })
  const notes = Array.isArray(result.notes) ? result.notes.filter((n) => typeof n === 'string') : []
  if (notes.length > 0) out.push('', 'Notes:', ...notes.map((note) => `   ${String(note)}`))
  return out.join('\n')
}

export function ReviewerModal({
  runId,
  ledger,
  reviewerId,
  onClose,
}: {
  runId: string
  ledger: HarnessLedgerResponse
  reviewerId: string | null
  onClose: () => void
}) {
  const council = displayedCouncil(ledger)
  const reviewer = (council?.reviewers ?? []).find((entry) => entry.id === reviewerId)
  const model = ledger.models.find((entry) => entry.id === reviewerId)
  const invocations = ledger.invocations.filter(
    (invocation) => invocation.reviewerId === reviewerId || invocation.binding.model === reviewerId,
  )
  const open = reviewerId !== null && reviewer !== undefined

  // The selected attempt drives the conversation AND the findings: reading
  // attempt 1 while the findings silently showed attempt 2's list made the
  // two sections tell different stories about one reviewer (user feedback
  // 2026-07-29). Keyed by reviewer so switching reviewers resets to newest.
  const newestId = invocations[invocations.length - 1]?.id ?? null
  const [attemptByReviewer, setAttemptByReviewer] = useState<Record<string, string>>({})
  const openAttemptId = (reviewerId && attemptByReviewer[reviewerId]) || newestId
  const selectAttempt = (id: string) => {
    if (reviewerId) setAttemptByReviewer((current) => ({ ...current, [reviewerId]: id }))
  }
  const attemptDetail = useHarnessInvocation(
    runId, open ? openAttemptId : null,
    invocations.find((entry) => entry.id === openAttemptId),
  )
  const attemptFindings = parseReviewFindings(attemptDetail.data?.result ?? null)
  const attemptNumber =
    openAttemptId === null
      ? null
      : invocations.findIndex((invocation) => invocation.id === openAttemptId) + 1
  const showingAttempt = attemptFindings !== null && openAttemptId !== newestId
  const findings = attemptFindings ?? reviewer?.findings ?? []

  // A failed reviewer inside a paused council is actionable right here: the
  // same decision endpoint the rail's banner uses, one click from the failure.
  const pendingDecision = ledger.outcome.pendingDecision
  const decision = useCouncilDecision(runId)
  const retryable =
    reviewer?.status === 'failed' &&
    ledger.outcome.status === 'blocked' &&
    pendingDecision?.kind === 'council'
  const act = (action: 'retry' | 'proceed', done: string) => {
    decision.mutate(action, {
      onSuccess: () => {
        toast(done)
        onClose()
      },
      onError: (error) =>
        toast(error instanceof Error ? error.message : 'could not resume the run', { tone: 'danger' }),
    })
  }
  const retry = () => act('retry', 'Retrying the failed reviewer(s) — the run resumed')
  const proceed = () =>
    act('proceed', 'Proceeding with the completed reviewers — the run resumed')

  return (
    <Dialog open={open} onOpenChange={(next: boolean) => (next ? undefined : onClose())}>
      <DialogContent
        className="flex max-h-[85vh] w-[min(760px,94vw)] flex-col gap-0 overflow-hidden p-0 sm:max-w-[760px]"
        data-slot="harness-reviewer-modal"
      >
        <DialogHeader className="border-b border-border py-4 pr-12 pl-5">
          <DialogTitle className="flex flex-wrap items-center gap-2 text-sm wrap-anywhere">
            <StatusDot tone={toneOf(reviewer?.status)} />
            {model?.model || shortModelName(reviewerId ?? '')}
            <span className="inline-flex h-[19px] items-center rounded-full bg-muted px-2 text-micro font-semibold text-muted-foreground">
              {model?.family ?? 'unknown'}
            </span>
          </DialogTitle>
          <DialogDescription className="font-mono text-meta wrap-anywhere">
            {model?.binding ?? reviewer?.model ?? reviewerId}
          </DialogDescription>
        </DialogHeader>

        <div className="grid grid-cols-3 gap-px border-b border-border bg-border">
          {[
            ['Verdict', reviewer?.verdict?.replace('_', ' ') ?? reviewer?.status ?? '—'],
            ['Invocations', String(model?.invocations ?? invocations.length)],
            ['Duration', model && model.totalDurationMs > 0 ? elapsed(model.totalDurationMs) : '—'],
          ].map(([label, value]) => (
            <div key={label} className="bg-card px-2 py-2.5 wrap-anywhere sm:px-5">
              <span className="block text-micro tracking-[0.05em] text-soft-foreground uppercase">
                {label}
              </span>
              <b className="block text-ui font-semibold">{value}</b>
            </div>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {reviewer?.reason ? (
            <div className="mb-3 rounded-lg border border-danger/40 bg-danger/5 px-3 py-2.5">
              <p className="text-xs leading-relaxed text-danger">{reviewer.reason}</p>
              {retryable ? (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 gap-1.5 text-xs"
                    disabled={decision.isPending}
                    onClick={retry}
                    data-slot="reviewer-retry"
                  >
                    <RotateCcwIcon aria-hidden="true" className="size-3.5" />
                    {decision.isPending ? 'Resuming…' : 'Retry the failed reviewer(s)'}
                  </Button>
                  {pendingDecision?.canProceed ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-7 text-xs text-muted-foreground"
                      disabled={decision.isPending}
                      onClick={proceed}
                      data-slot="reviewer-proceed"
                    >
                      Continue without this reviewer
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          <ReviewerConversation
            runId={runId}
            invocations={invocations}
            openId={openAttemptId}
            onSelect={selectAttempt}
          />

          <h3 className="text-micro font-semibold tracking-[0.06em] text-soft-foreground uppercase">
            Findings
            {showingAttempt && attemptNumber ? (
              <span className="ml-1.5 font-medium normal-case tracking-normal text-muted-foreground">
                — attempt {attemptNumber}
              </span>
            ) : null}
          </h3>
          {findings.length === 0 ? (
            <p className="mt-2 text-xs text-soft-foreground">
              {showingAttempt && attemptNumber
                ? `Attempt ${attemptNumber} raised nothing.`
                : 'This reviewer raised nothing on the final diff.'}
            </p>
          ) : (
            <ul className="mt-2 flex flex-col gap-2.5">
              {findings.map((finding, index) => (
                <li key={`${finding.title}-${index}`} className="flex flex-col gap-1">
                  <span className="flex items-start gap-2">
                    <SeverityTag severity={finding.severity} />
                    <span className="text-ui leading-snug font-medium">{finding.title}</span>
                  </span>
                  {finding.location ? (
                    <span className="font-mono text-meta break-all text-soft-foreground">
                      {finding.location}
                    </span>
                  ) : null}
                  {finding.evidence ? (
                    <span className="text-label leading-relaxed text-muted-foreground">
                      {finding.evidence}
                    </span>
                  ) : null}
                </li>
              ))}
            </ul>
          )}

          {invocations.length > 0 ? (
            <>
              <h3 className="mt-5 text-micro font-semibold tracking-[0.06em] text-soft-foreground uppercase">
                Transport
              </h3>
              <ul className="mt-2 flex flex-col gap-1.5">
                {invocations.map((invocation) => (
                  <li
                    key={invocation.id}
                    className="flex items-center gap-2 rounded-lg border border-border bg-card-2 px-2.5 py-1.5 text-meta"
                  >
                    <StatusDot tone={toneOf(invocation.status)} />
                    <span className="min-w-0 flex-1 truncate font-mono text-micro text-muted-foreground">
                      {invocation.binding.runner} · {invocation.binding.model || 'auto'}
                    </span>
                    <span className="shrink-0 text-soft-foreground tabular-nums">
                      {invocation.durationMs ? elapsed(invocation.durationMs) : '—'}
                    </span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  )
}
