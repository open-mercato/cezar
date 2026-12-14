import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  CheckIcon,
  CopyIcon,
  CornerUpLeftIcon,
  ExternalLinkIcon,
  EyeIcon,
  GitMergeIcon,
  GitPullRequestIcon,
  LoaderCircleIcon,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { ApiError, continueRun, createRunPr, mergeRunLocally } from '@/api/client'
import { queryKeys } from '@/api/queries'
import type { ApiRun, RunStatus } from '@open-mercato/cezar-api-client'
import { TwinkleBackdrop } from '@/components/centered-state'
import { RunDiff } from '@/components/run-diff'
import { StatusDot } from '@/components/status-dot'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { deriveAttention } from '@/lib/attention'
import { Link } from '@/lib/project-router'
import { isSubmitShortcut } from '@/lib/use-submit-shortcut'
import { isHttpUrl } from '@/lib/utils'

import { GIT_ACTION_PENDING_LABELS } from '../task-git/git-toolbar'
import { useRunGitStep } from '../task-git/run-git-step'
import { finishTitle } from './run-actions'
import { useContinuationProvider } from './continuation-provider'
import { useDeliverPrompt } from './deliver-prompt'
import { MESSAGE_TEXT_MAX, messageWithReview, type DiffComments } from './diff-comments'
import { useDraft } from './thread-draft'
import { useFinishRun } from './use-finish-run'
import { writeClipboard } from '@/lib/clipboard'

/**
 * The review gate (spec 009, §"Task thread" review bullet) on the new surface — cezar's core
 * promise that nothing auto-merges. The flow is UNCHANGED from web/app.js `renderReviewPanel`;
 * only the surface is redesigned: a violet review banner, the diff as collapsible per-file
 * sections (`RunDiff` in components/run-diff.tsx — shared with the variants compare view),
 * a notes box with ↩ Send back (`POST /continue` with the `Review feedback:` prefix
 * — legacy semantics verbatim), Draft PR (`POST /pr`; 409 → the copyable `git merge` manual
 * fallback), and ✓ Accept (the shared finish action from use-finish-run.ts).
 *
 * `diffComments`, when given, is the thread's comments: the line comments left on the Changes tab
 * ride Send back — the review gate is the self-review moment, and notes sent without them would
 * leave them pending for some later message.
 */
/** The review gate's attention, from the one canonical function — blue, pulsing: waiting on you. */
const REVIEW_GATE = deriveAttention({ status: 'review' })

export function ReviewPanel({ run, diffComments }: { run: ApiRun; diffComments?: DiffComments }) {
  return (
    <section data-slot="review-panel" aria-label="Review the changes" className="flex flex-col gap-3">
      {/* The review gate waits on a person: the banner wears `deriveAttention`'s tone for `review`
          (blue), not the accent — violet means cezar is working (redesign 2026-11). */}
      <div
        data-slot="review-banner"
        data-tone={REVIEW_GATE.tone}
        className="flex items-center gap-2.5 rounded-md border border-info/30 bg-info/5 px-3.5 py-2.5"
      >
        <StatusDot tone={REVIEW_GATE.tone} pulse={REVIEW_GATE.pulse} />
        <EyeIcon className="size-4 shrink-0 text-info" aria-hidden="true" />
        <p className="min-w-0 text-ui">
          <span className="font-semibold">Review the changes before anything lands.</span>{' '}
          <span className="text-muted-foreground">
            Read the diff, send notes back, draft a PR — or accept. Nothing merges on its own.
          </span>
        </p>
      </div>

      <RunDiff runId={run.id} />
      <ReviewActions run={run} diffComments={diffComments} />
    </section>
  )
}

// ---- notes + exits --------------------------------------------------------------------------

function ReviewActions({ run, diffComments }: { run: ApiRun; diffComments?: DiffComments }) {
  const queryClient = useQueryClient()
  const notesRef = useRef<HTMLTextAreaElement>(null)
  // Review notes are the second-longest thing anyone types into a task, and they are typed while
  // reading a diff — the exact moment a user opens another task to compare (#939). Kept in the
  // draft store like the composer: restored on return, cleared only when the notes go back.
  const draft = useDraft(run.id, 'review-notes')
  const notes = draft.text
  const setNotes = draft.setText
  const [manual, setManual] = useState<string | null>(null)
  const finish = useFinishRun(run.id)
  const continuation = useContinuationProvider(run)
  // The review notes ride the SAME delivery seam as the composer's (deliver-prompt): a record
  // still claiming `review` over a run that has been reopened (an auto-resume, a restart
  // recovery) sends the notes to a dead session, and only the recovery — refetch, then deliver on
  // the live path — keeps them from bouncing back as a `run is still active` toast (77117b95).
  const continueWith = useCallback(
    (text: string, _images: unknown, idempotencyKey?: string) =>
      continueRun(run.id, { text, runner: continuation.runnerOverride, idempotencyKey }),
    [run.id, continuation.runnerOverride],
  )
  const deliverPrompt = useDeliverPrompt(run, continueWith, { surface: 'review' })
  const invalidate = () => queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })

  // Legacy send-back semantics verbatim (web/app.js `data-action="send-back"`): the notes go
  // back into the SAME session via continue, prefixed `Review feedback:` — the run leaves
  // `review`, works, and gates again. On success the status flip unmounts this panel.
  const sendBack = useMutation({
    mutationFn: async (text: string) => {
      if (!continuation.canContinue) return null
      // Through the draft's submit seam: the notes are dropped once they have really gone back,
      // and a rejected send-back leaves them in the box AND in the store.
      // The line comments go with the notes, and are dropped on the same terms: only once the
      // send-back has landed.
      const deliver = async (held: Parameters<typeof messageWithReview>[1]) => {
        // Checked against the cap with the prefix it actually goes out with.
        const message = `Review feedback:\n${messageWithReview(text, held)}`
        if (message.length > MESSAGE_TEXT_MAX) {
          throw new Error('Too long with the diff comments attached — shorten the notes or remove some comments.')
        }
        return deliverPrompt(message, [])
      }
      return draft.submit(() => (diffComments ? diffComments.submit(deliver) : deliver([])))
    },
    onSuccess: (result) => {
      if (result === null) return
      invalidate()
    },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })

  // Draft PR is the header's Create draft PR, by the same path: the agent opens it (exact target,
  // adopted after its turn) — the server only when no agent can be reached.
  const git = useRunGitStep(run)
  const draftPr = useMutation({
    mutationFn: () => createRunPr(run.id),
    onSuccess: (result) => {
      toast(result.updated ? `PR updated — ${result.url}` : `Draft PR created — ${result.url}`)
      invalidate() // the run completed as done with `pullRequestUrl` — refetch shows PR ↗
    },
    onError: (error: Error) => {
      if (error instanceof ApiError && error.manual !== undefined) setManual(error.manual)
      toast(error.message, { tone: 'danger' })
    },
  })

  const draftPrBusy = draftPr.isPending || git.pending !== null
  const openDraftPr = () => (git.byAgent ? git.onAction('create-draft-pr') : draftPr.mutate())

  const commentCount = diffComments?.all.length ?? 0
  const submitNotes = () => {
    const text = notes.trim()
    // Drafted line comments are feedback on their own.
    if (text.length === 0 && commentCount === 0) {
      // Legacy `alertBar('Write what to change first.')` + focus.
      toast('Write what to change first.')
      notesRef.current?.focus()
      return
    }
    sendBack.mutate(text)
  }

  return (
    <div data-slot="review-actions" className="flex flex-col gap-2">
      <Textarea
        ref={notesRef}
        data-slot="review-notes"
        aria-label="Notes for the agent"
        placeholder="Notes for the agent — what should change?"
        rows={2}
        value={notes}
        onChange={(event) => setNotes(event.target.value)}
        onKeyDown={(event) => {
          // The spec's cross-surface chord: ⌘↵ / Ctrl+↵ submit review notes. Unlike the
          // composer, plain Enter stays a newline — notes are multi-line prose, and this box
          // has no legacy Enter-sends muscle memory to keep.
          const submits = isSubmitShortcut({
            key: event.key,
            shiftKey: event.shiftKey,
            metaKey: event.metaKey,
            ctrlKey: event.ctrlKey,
            altKey: event.altKey,
            repeat: event.repeat,
            isComposing: event.nativeEvent.isComposing,
          })
          if (submits && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            submitNotes()
          }
        }}
        className="min-h-[52px] text-ui"
      />
      {commentCount > 0 ? (
        <p data-slot="review-diff-comments" className="text-xs text-muted-foreground">
          + {commentCount} {commentCount === 1 ? 'comment' : 'comments'} on the diff — sent back with these notes.
        </p>
      ) : null}
      {!continuation.canContinue ? (
        <p
          id="review-provider-guidance"
          className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
        >
          <span>{continuation.reason}</span>
          {!continuation.providerPending ? (
            <Link
              to="/settings/agents#providers"
              className="font-medium text-foreground underline underline-offset-4"
            >
              Configure providers
            </Link>
          ) : null}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <IconTooltip label={continuation.reason ?? "Send the notes back into the agent's session"}>
          <Button
            data-slot="review-send-back"
            variant="outline"
            size="sm"
            aria-describedby={!continuation.canContinue ? 'review-provider-guidance' : undefined}
            disabled={sendBack.isPending || !continuation.canContinue}
            onClick={submitNotes}
          >
            <CornerUpLeftIcon aria-hidden="true" />
            Send back
          </Button>
        </IconTooltip>
        {isHttpUrl(run.pullRequestUrl) ? (
          // A PR already exists (agent-opened, spotted in the transcript) — a second Draft PR
          // click would open a duplicate. Legacy parity: the link replaces the button.
          // href protocol guard (#431): the URL is scraped from the agent transcript, so link
          // only for http(s) — a non-http value falls through to the Draft PR button.
          <Button asChild variant="outline" size="sm">
            <a
              data-slot="pr-link"
              href={run.pullRequestUrl}
              target="_blank"
              rel="noopener noreferrer"
              // An external link keeps its native title (design rule); no tooltip machinery.
              title="The PR for this task is already open"
            >
              <ExternalLinkIcon aria-hidden="true" />
              PR ↗
            </a>
          </Button>
        ) : run.subject ? null : (
          // An impact run's report is what is reviewed; it proposes no PR (the server 409s, Q11).
          <IconTooltip label={git.byAgent ? 'Ask the agent to push the branch and open a draft PR' : 'Push the branch and open a draft PR'}>
            <Button
              data-slot="review-draft-pr"
              data-by-agent={git.byAgent ? 'true' : undefined}
              variant="outline"
              size="sm"
              disabled={draftPrBusy}
              aria-busy={draftPrBusy || undefined}
              onClick={openDraftPr}
            >
              {draftPrBusy ? (
                <LoaderCircleIcon aria-hidden="true" className="motion-safe:animate-spin" />
              ) : (
                <GitPullRequestIcon aria-hidden="true" />
              )}
              {draftPrBusy ? GIT_ACTION_PENDING_LABELS['create-draft-pr'] : 'Draft PR'}
            </Button>
          </IconTooltip>
        )}
        <MergeLocallyButton run={run} />
        <IconTooltip label={finishTitle('review')}>
          <Button
            data-slot="review-accept"
            variant="contrast"
            size="sm"
            className="ml-auto"
            disabled={finish.isPending}
            onClick={() => finish.mutate()}
          >
            <CheckIcon aria-hidden="true" />
            Accept
          </Button>
        </IconTooltip>
      </div>
      {manual !== null ? <ManualMergeLine command={manual} /> : null}
    </div>
  )
}

/** "Merge into <base>" (#2807): local, on confirmation only. Absent where the server would refuse
 *  on the record alone; a dirty or diverged checkout answers with its 409 reason. */
function MergeLocallyButton({ run }: { run: ApiRun }) {
  const queryClient = useQueryClient()
  const base = run.baseBranch?.replace(/^origin\//, '')
  const merge = useMutation({
    mutationFn: () => mergeRunLocally(run.id),
    onSuccess: (result) => {
      toast(`Merged into ${result.base} at ${result.sha.slice(0, 8)} — not pushed`)
      void queryClient.invalidateQueries({ queryKey: queryKeys.runs.all })
    },
    onError: (error: Error) => toast(error.message, { tone: 'danger' }),
  })
  // A recorded `HEAD` or commit sha names no branch to merge into.
  if (!base || /^(HEAD|[0-9a-f]{40})$/.test(base) || !run.branch || !run.worktreePath || run.readOnly || run.dispatch?.parentRunId) {
    return null
  }
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button data-slot="review-merge-local" variant="outline" size="sm" disabled={merge.isPending}>
          <GitMergeIcon aria-hidden="true" />
          Merge into {base}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Merge into {base}?</AlertDialogTitle>
          <AlertDialogDescription>
            Merges {run.branch} into your local {base} in the project folder, which must have {base} checked out with no
            uncommitted changes. Nothing is pushed.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction data-slot="review-merge-local-confirm" onClick={() => merge.mutate()}>
            Merge
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}

/** The 409 fallback: the PR could not be opened, but the branch is real — show the merge
 *  command copyable, like the header's resume hint. */
function ManualMergeLine({ command }: { command: string }) {
  return (
    <button
      type="button"
      data-slot="review-manual"
      aria-label={`Copy the command: ${command}`}
      onClick={() => {
        void writeClipboard(command)
          .then(() => toast('Command copied to clipboard.'))
          .catch(() => toast(`Run manually: ${command}`))
      }}
      className="flex w-full min-w-0 items-center gap-1.5 rounded-sm px-1 py-0.5 text-left font-mono text-meta text-soft-foreground hover:bg-muted hover:text-foreground"
    >
      <CopyIcon className="size-3 shrink-0" aria-hidden="true" />
      <span className="truncate">manual path: {command}</span>
    </button>
  )
}

// ---- the accept celebration -----------------------------------------------------------------

/** True when the OS asks for reduced motion — the celebration renders nothing at all then
 *  (spec: "reduced-motion-safe"). False where `matchMedia` is missing (old jsdom, SSR). */
export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

const CELEBRATION_MS = 1500

/**
 * The brief twinkle moment when a review is accepted (spec §"Design system": lifecycle
 * surfaces may twinkle): watches the run's status and, on the review → done transition —
 * however it was triggered: the panel's ✓ Accept, the header's Finish, a Draft PR — shows a
 * one-shot ~1.5s overlay of the brand scatter. Purely decorative (`aria-hidden`,
 * pointer-transparent); the status pill is the accessible record of what happened.
 */
export function AcceptCelebration({ status }: { status: RunStatus }) {
  const previous = useRef(status)
  const [celebrating, setCelebrating] = useState(false)

  useEffect(() => {
    const before = previous.current
    previous.current = status
    if (before !== 'review' || status !== 'done') return
    if (prefersReducedMotion()) return
    setCelebrating(true)
    const timer = setTimeout(() => setCelebrating(false), CELEBRATION_MS)
    return () => clearTimeout(timer)
  }, [status])

  if (!celebrating) return null
  return (
    <div
      data-slot="accept-celebration"
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 isolate z-40"
    >
      <TwinkleBackdrop />
      <div className="flex justify-center pt-24">
        <span className="rounded-full border border-violet/30 bg-violet/15 px-4 py-1.5 text-ui font-medium text-violet shadow-modal">
          ✓ Changes accepted
        </span>
      </div>
    </div>
  )
}
