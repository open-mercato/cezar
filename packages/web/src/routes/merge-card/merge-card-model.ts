import type { GithubMergeMethod, GithubPrCheck, GithubPrMergeState, GithubPrPeople, ManagerMessage, ReferenceStatus } from '@open-mercato/cezar-api-client'

import type { ConflictPhase } from '../new-view/goal/goal-merge-conflicts'

type ActionMessage = Extract<ManagerMessage, { kind: 'action' }>
export type MergeCardMessage = ActionMessage & { action: Extract<ActionMessage['action'], { type: 'merge-pr' }> }

/** The card's conflict phase, plus the resolved card that merges by itself once its checks pass. */
export type MergePhase = ConflictPhase | 'resolved-auto'

/** The tones the card paints with; each maps to one of the design tokens. */
export type MergeTone = 'success' | 'danger' | 'pending' | 'conflict' | 'info' | 'neutral' | 'merged' | 'violet'

export type CheckCounts = { passing: number; failing: number; pending: number; total: number }

// A merge state cached by an older server may carry no checks at all.
export function checkCounts(checks: readonly GithubPrCheck[] = []): CheckCounts {
  const counts = { passing: 0, failing: 0, pending: 0, total: checks.length }
  for (const check of checks) {
    if (check.state === 'passing') counts.passing += 1
    else if (check.state === 'failing') counts.failing += 1
    else if (check.state === 'pending') counts.pending += 1
  }
  return counts
}

/** What GitHub says since the card pinned its head (#2769). */
export type HeadMove = { moved: false } | { moved: true; newCommits?: number | undefined; rewritten?: boolean | undefined }

export type StatusRowKey = 'checks' | 'review' | 'base' | 'since'
export type StatusRow = { key: StatusRowKey; label: string; value: string; tone: MergeTone; running?: boolean }

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

/**
 * The card's four quiet lines (design v-b): checks, review, base and what changed since the proposal.
 * Fine rows stay neutral; only a problem takes colour. Unknown reads say so instead of guessing.
 */
export function statusRows({ live, phase, head, pinned }: { live: GithubPrMergeState | undefined; phase: MergePhase; head: HeadMove | undefined; pinned: boolean }): StatusRow[] {
  const counts = live ? checkCounts(live.checks) : undefined
  const checks: StatusRow = !live || !counts ? { key: 'checks', label: 'Checks', value: 'Checking…', tone: 'neutral' }
    : counts.failing > 0 ? { key: 'checks', label: 'Checks', value: `${counts.failing} failing`, tone: 'danger' }
      : counts.pending > 0 ? { key: 'checks', label: 'Checks', value: `${counts.pending} running`, tone: 'pending', running: true }
        // A check GitHub reports no result for is not a pass.
        : counts.passing < counts.total ? { key: 'checks', label: 'Checks', value: `${counts.passing} of ${counts.total} passed`, tone: 'neutral' }
        : counts.total > 0 ? { key: 'checks', label: 'Checks', value: `${counts.passing} passed`, tone: 'success' }
          : live.checksTier === 'none' ? { key: 'checks', label: 'Checks', value: 'Not readable', tone: 'neutral' }
            : { key: 'checks', label: 'Checks', value: 'No checks', tone: 'success' }
  const decision = live?.reviewDecision
  const review: StatusRow = !live ? { key: 'review', label: 'Review', value: 'Checking…', tone: 'neutral' }
    : decision === 'approved' ? { key: 'review', label: 'Review', value: 'Approved', tone: 'success' }
      : decision === 'changes-requested' ? { key: 'review', label: 'Review', value: 'Changes requested', tone: 'danger' }
        : decision === 'review-required' ? { key: 'review', label: 'Review', value: 'Required', tone: 'pending' }
          : decision === 'not-required' ? { key: 'review', label: 'Review', value: 'Not required', tone: 'success' }
            : { key: 'review', label: 'Review', value: 'Unknown', tone: 'neutral' }
  const baseLabel = live?.baseRef ? `Base · ${live.baseRef}` : 'Base'
  const base: StatusRow = phase === 'resolving' ? { key: 'base', label: baseLabel, value: 'Resolving…', tone: 'pending', running: true }
    : phase === 'conflict' || phase === 'failed' ? { key: 'base', label: baseLabel, value: 'Conflicts', tone: 'conflict' }
      : phase === 'fork' ? { key: 'base', label: baseLabel, value: 'Conflicts · author must fix', tone: 'conflict' }
        : !live ? { key: 'base', label: baseLabel, value: 'Checking…', tone: 'neutral' }
          : live.mergeable === 'mergeable' ? { key: 'base', label: baseLabel, value: 'Merges cleanly', tone: 'success' }
            // A stale "conflicting" the fresher chip read already cleared: the re-read settles it.
            : { key: 'base', label: baseLabel, value: 'Checking…', tone: 'neutral' }
  // A draft is why it cannot merge: it takes the last line unless new commits need it.
  const since: StatusRow = live?.isDraft && !head?.moved ? { key: 'since', label: 'Pull request', value: 'Draft', tone: 'neutral' }
    : !pinned ? { key: 'since', label: 'Since proposal', value: 'Latest at merge', tone: 'neutral' }
    : !head ? { key: 'since', label: 'Since proposal', value: 'Checking…', tone: 'neutral' }
      : !head.moved ? { key: 'since', label: 'Since proposal', value: 'No changes', tone: 'success' }
        : head.rewritten ? { key: 'since', label: 'Since proposal', value: 'Branch rewritten', tone: 'conflict' }
          : head.newCommits ? { key: 'since', label: 'Since proposal', value: plural(head.newCommits, 'new commit'), tone: 'conflict' }
            : { key: 'since', label: 'Since proposal', value: 'Branch changed', tone: 'conflict' }
  return [checks, review, base, since]
}

/** A nickname longer than this would push its own verdict off the author line. */
const REVIEWER_NAME_MAX = 16

/** Where the review stands, in a few words; the nickname when it is about one reviewer. */
export function reviewWords(reviewers: GithubPrPeople['reviewers']): string {
  const total = reviewers.length
  const of = (state: GithubPrPeople['reviewers'][number]['state']) => reviewers.filter((reviewer) => reviewer.state === state)
  const name = (reviewer: { login: string }, other: string) => (reviewer.login.length <= REVIEWER_NAME_MAX ? reviewer.login : other)
  const changes = of('changes-requested')
  const approved = of('approved').length
  const waiting = of('waiting')
  if (total === 0) return 'no reviewers'
  if (changes.length > 0) return changes.length > 1 ? `${changes.length} ask for changes` : `${total === 1 ? name(changes[0]!, '1') : '1'} asks for changes`
  if (approved > 0) return total === 1 ? `${name(reviewers[0]!, '1')} approved` : approved === total ? `${total} approved` : `${approved} of ${total} approved`
  if (waiting.length > 0) return `waiting for ${waiting.length === 1 ? name(waiting[0]!, '1 review') : `${waiting.length} reviews`}`
  return `${total === 1 ? name(reviewers[0]!, '1') : total} commented`
}

export const labelWords = (count: number) => plural(count, 'label')

/** What the card says at a glance, in the header pill. */
export function verdictOf({ message, phase, live, chip, head }: { message: MergeCardMessage; phase: MergePhase; live: GithubPrMergeState | undefined; chip: ReferenceStatus | undefined; head?: HeadMove | undefined }): { tone: MergeTone; label: string; busy?: boolean } {
  if (message.mergeOutcome === 'queued') return { tone: 'pending', label: 'Queued to merge' }
  if (message.status === 'done') return message.mergeOutcome === 'already-merged' ? { tone: 'merged', label: 'Already merged' } : { tone: 'merged', label: 'Merged' }
  if (message.status === 'running') return { tone: 'violet', label: 'Merging', busy: true }
  if (message.status === 'rejected') return { tone: 'neutral', label: 'Not merged' }
  if (message.status === 'dismissed') return { tone: 'neutral', label: 'Dismissed' }
  if (message.status === 'failed') return { tone: 'danger', label: 'Failed' }
  if (phase === 'resolving') return { tone: 'pending', label: 'Resolving', busy: true }
  if (phase === 'resolved-auto') return { tone: 'success', label: 'Merges when ready' }
  if (phase === 'fork') return { tone: 'conflict', label: 'Author must fix' }
  if (phase === 'conflict' || phase === 'failed') return { tone: 'conflict', label: 'Conflicts' }
  if (message.mergeError) {
    const blocked = message.conflictRearm !== undefined || /^blocked:\s*conflicts\b/i.test(message.mergeError.reason)
    return { tone: blocked ? 'conflict' : 'danger', label: blocked ? 'Blocked: conflicts' : 'Not merged' }
  }
  if (!live) return chipVerdict(chip)
  const counts = checkCounts(live.checks)
  if (counts.failing > 0) return { tone: 'danger', label: counts.failing === 1 ? '1 check failing' : `${counts.failing} checks failing` }
  if (live.isDraft) return { tone: 'neutral', label: 'Draft' }
  if (counts.pending > 0) return { tone: 'pending', label: 'CI running' }
  if (live.reviewDecision === 'changes-requested') return { tone: 'danger', label: 'Changes requested' }
  if (live.reviewDecision === 'review-required') return { tone: 'pending', label: 'Review required' }
  // GitHub has not said it merges cleanly: never call it ready before that.
  if (live.mergeable !== 'mergeable') return { tone: 'neutral', label: 'Checking…' }
  if (head?.moved) return { tone: 'conflict', label: head.rewritten ? 'Branch rewritten' : head.newCommits ? plural(head.newCommits, 'new commit') : 'Branch changed' }
  return { tone: 'success', label: 'Ready to merge' }
}

/** Before the merge state lands, the PR chip's own polled status speaks for the card. */
function chipVerdict(chip: ReferenceStatus | undefined): { tone: MergeTone; label: string } {
  switch (chip) {
    case 'ready': return { tone: 'success', label: 'Ready to merge' }
    case 'checks-failing': return { tone: 'danger', label: 'Checks failing' }
    case 'checks-pending': return { tone: 'pending', label: 'CI running' }
    case 'review-required': return { tone: 'pending', label: 'Review required' }
    case 'changes-requested': return { tone: 'danger', label: 'Changes requested' }
    case 'draft': return { tone: 'neutral', label: 'Draft' }
    case 'merged': return { tone: 'merged', label: 'Merged' }
    case 'closed': return { tone: 'neutral', label: 'Closed' }
    default: return { tone: 'neutral', label: 'Checking…' }
  }
}

const VERB: Record<GithubMergeMethod, string> = { squash: 'Squash', rebase: 'Rebase', merge: 'Merge' }

/** The merge button names the picked method (design v-b): "Squash and merge", "Rebase and merge", "Merge". */
export function mergeLabel(method: GithubMergeMethod | undefined): { verb: string; label: string } {
  if (!method) return { verb: 'Merge', label: 'Merge' }
  const verb = VERB[method]
  return { verb, label: method === 'merge' ? verb : `${verb} and merge` }
}

/**
 * The primary slot, always in the same place (design v-b). `merge` merges at once; `merge-now` asks
 * first because checks or a review are still pending; `resolve` is the orange Resolve conflicts.
 */
export type PrimaryKind = 'merge' | 'merge-now' | 'merge-anyway' | 'resolve' | 'retry-resolve' | 'cancel-auto' | 'github' | 'busy' | 'result'
export type Primary = { kind: PrimaryKind; label: string; /** For the folded bar on a phone. */ short?: string; tone: 'primary' | 'warn' | 'pending' | 'conflict' | 'outline' | 'merged' | 'muted'; methodable: boolean }

export function primaryOf({ message, phase, live, chip, method, deciding }: { message: MergeCardMessage; phase: MergePhase; live: GithubPrMergeState | undefined; chip?: ReferenceStatus | undefined; method: GithubMergeMethod | undefined; deciding: boolean }): Primary {
  const { verb, label } = mergeLabel(method)
  if (message.mergeOutcome === 'queued') return { kind: 'result', label: 'In the merge queue', tone: 'muted', methodable: false }
  if (message.status === 'done') return { kind: 'result', label: message.mergeOutcome === 'already-merged' ? 'Already merged' : 'Merged', tone: 'merged', methodable: false }
  if (message.status === 'running' || deciding) return { kind: 'busy', label: 'Merging…', tone: 'primary', methodable: false }
  if (message.status === 'rejected') return { kind: 'result', label: 'Not merged', tone: 'muted', methodable: false }
  if (message.status === 'dismissed') return { kind: 'result', label: 'Dismissed', tone: 'muted', methodable: false }
  if (message.status === 'failed') return { kind: 'result', label: 'Merge failed', tone: 'muted', methodable: false }
  // Methodable so "Merge when resolved" stays in reach while a task resolves.
  if (phase === 'resolving') return { kind: 'busy', label: 'Resolving…', tone: 'outline', methodable: true }
  if (phase === 'resolved-auto') return { kind: 'cancel-auto', label: 'Cancel auto-merge', short: 'Cancel', tone: 'outline', methodable: true }
  if (phase === 'fork') return { kind: 'github', label: 'Open on GitHub', short: 'GitHub', tone: 'outline', methodable: false }
  // Orange, not violet: resolving is not merging, and must not look like it.
  if (phase === 'conflict') return { kind: 'resolve', label: 'Resolve conflicts', short: 'Resolve', tone: 'conflict', methodable: true }
  if (phase === 'failed') return { kind: 'retry-resolve', label: 'Try again', tone: 'conflict', methodable: true }
  // GitHub never merges a draft: the way on is marking it ready there.
  if (live ? live.isDraft : chip === 'draft') return { kind: 'github', label: 'Open on GitHub', short: 'GitHub', tone: 'outline', methodable: false }
  // GitHub refused it once: the same merge again, said as a retry (#2760).
  if (message.mergeError) return { kind: 'merge', label: 'Retry merge', short: 'Retry', tone: 'primary', methodable: true }
  const counts = live ? checkCounts(live.checks) : undefined
  // Until the merge state lands the PR chip decides, so an early click never skips the question.
  const failing = live ? (counts?.failing ?? 0) > 0 || live.reviewDecision === 'changes-requested' : chip === 'checks-failing' || chip === 'changes-requested'
  const waiting = live ? (counts?.pending ?? 0) > 0 || live.reviewDecision === 'review-required' : chip === 'checks-pending' || chip === 'review-required'
  if (failing) return { kind: 'merge-anyway', label: `${verb} anyway`, tone: 'warn', methodable: true }
  if (waiting) return { kind: 'merge-now', label: `${verb} now`, tone: 'pending', methodable: true }
  return { kind: 'merge', label, short: verb, tone: 'primary', methodable: true }
}

/** Why "merge now" is early, in a few words: what is still pending. */
export function waitingReason(live: GithubPrMergeState | undefined): string | undefined {
  if (!live) return undefined
  const counts = checkCounts(live.checks)
  const parts = [
    counts.pending > 0 ? `${plural(counts.pending, 'check')} still running` : '',
    live.reviewDecision === 'review-required' ? 'a review is still required' : '',
  ].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : undefined
}

/** One entry of the stack the card steps through. */
export type StackEntry =
  | { id: string; kind: 'merge'; projectId: string; number: number; title?: string | undefined; headSha?: string | undefined }
  | { id: string; kind: 'review'; label: string; number?: number | undefined; status: string }
  | { id: string; kind: 'other'; label: string }

/** The immediate next (`1`) or previous (`-1`) stack entry when it is a distinct merge card. */
export function mergeNeighbour(
  stack: readonly StackEntry[] | undefined,
  currentId: string,
  step: 1 | -1,
): Extract<StackEntry, { kind: 'merge' }> | undefined {
  if (!stack || stack.length < 2) return undefined
  const at = stack.findIndex((entry) => entry.id === currentId)
  if (at < 0) return undefined
  const candidate = stack[(at + step + stack.length) % stack.length]
  return candidate && candidate.id !== currentId && candidate.kind === 'merge' ? candidate : undefined
}

/** Past this many cards dots stop being readable. */
export const QUEUE_DOTS = 7

export type QueueGroup = 'ready' | 'needs-you' | 'waiting' | 'review' | 'other'

/** Which group of the queue list a PR's chip status files it under. */
export function queueGroupOf(status: ReferenceStatus | undefined, conflicting: boolean): QueueGroup {
  if (conflicting) return 'needs-you'
  if (status === 'ready') return 'ready'
  if (status === 'checks-failing' || status === 'changes-requested') return 'needs-you'
  return 'waiting'
}
