import type { ManagerAsk, ManagerMessage, QuestionItem, QuestionPreview, RunStatus } from '@open-mercato/cezar-api-client'
import { FileSearchIcon, Loader2Icon } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'

import { useRunsIndex } from '@/api/queries'
import { useNow } from '@/lib/use-now'
import { useQuestions } from '@/api/questions'
import { Button } from '@/components/ui/button'
import { ManagerReferenceText } from '@/routes/manager/manager-reference'

import { continueExistingPrRun } from '../pr-task-reuse'

const PUBLISH_WORDS = /\b(post|posted|posting|publish|submit|approve|request changes|review state|inline comments?|drafts?|pr body|release note)\b/i
const TASK_MARKER = /\[\[task:([^/\]\s]+)\/([^\]\s]+)\]\]/

const PR_MARKER = /\[\[pr:[^\]\s]+\]\]/
/** An option that publishes nothing ("Don't post", "Keep the drafts", "Not yet", "Skip"): never blind. */
const SAFE_OPTION = /^\s*(don[’']?t|do not|no\b|not\b|keep|skip|hold|wait|cancel|nothing|leave|later)/i

/**
 * A card that asks to publish a task's drafts to a pull request (it names both the drafting task and
 * the PR) but carries no preview of them. Without both there is nothing blind to post, so "Approve
 * the plan this task proposed?" stays answerable.
 */
export function publishesBlind(ask: Pick<ManagerAsk, 'questions' | 'preview' | 'about'>): boolean {
  if (ask.preview || !draftingTask(ask)) return false
  const toPr = (ask.about ?? []).some((ref) => 'pr' in ref) || ask.questions.some((question) => PR_MARKER.test(`${question.header} ${question.question}`))
  if (!toPr) return false
  return ask.questions.some((question) => PUBLISH_WORDS.test([question.header, question.question, ...question.options.flatMap((option) => [option.label, option.description ?? ''])].join(' ')))
}

/** The task that drafted it: an `about` task ref first, else the first `[[task:…]]` in the question. */
export function draftingTask(ask: Pick<ManagerAsk, 'questions' | 'about'>): { projectId: string; runId: string } | undefined {
  for (const ref of ask.about ?? []) {
    if ('task' in ref) {
      const [projectId, runId] = ref.task.split('/')
      if (projectId && runId) return { projectId, runId }
    }
  }
  for (const question of ask.questions) {
    const match = TASK_MARKER.exec(question.question) ?? TASK_MARKER.exec(question.header)
    if (match?.[1] && match[2]) return { projectId: match[1], runId: match[2] }
  }
  return undefined
}

/** Each question cut to its picks that publish nothing ("Don't post", "Keep the drafts", "Not yet"). */
export function safeQuestions<Q extends ManagerAsk['questions'][number]>(questions: readonly Q[]): Q[] {
  return questions.flatMap((question) => {
    const options = question.options.filter((option) => SAFE_OPTION.test(option.label))
    return options.length > 0 ? [{ ...question, options }] : []
  })
}

// ---- drafts cezar already has ---------------------------------------------------------------

/** A card that may carry the drafts: an earlier ask in the chat, or a task's stored ask. */
export type DraftsCandidate = Pick<ManagerAsk, 'questions' | 'about' | 'preview'> & { cardId?: string | undefined; task?: TaskRef | undefined; open?: boolean | undefined }

const sameTask = (a: TaskRef | undefined, b: TaskRef | undefined) => Boolean(a && b && a.projectId === b.projectId && a.runId === b.runId)

/**
 * The drafts of a blind card when cezar already holds them (#2616): the newest OPEN candidate with a
 * preview on the same card id or from the same drafting task. Show drafts then needs no round trip.
 * A card that only names the same PR, or one already answered or closed, may hold other drafts than
 * the ones the manager would post, so it is never borrowed.
 */
export function knownDrafts(ask: Pick<ManagerAsk, 'id' | 'questions' | 'about'>, candidates: readonly DraftsCandidate[]): QuestionPreview | undefined {
  return knownDraftsCard(ask, candidates)?.preview
}

/** The same, with who drafted them and on which card: a revise goes back to that task, on that card. */
export function knownDraftsCard(ask: Pick<ManagerAsk, 'id' | 'questions' | 'about'>, candidates: readonly DraftsCandidate[]): { preview: QuestionPreview; task: TaskRef | undefined; cardId: string | undefined } | undefined {
  const task = draftingTask(ask)
  let best: { candidate: DraftsCandidate & { preview: QuestionPreview }; rank: number } | undefined
  candidates.forEach((candidate) => {
    if (!candidate.preview || candidate.open !== true) return
    const rank = ask.id && candidate.cardId === ask.id ? 3
      : sameTask(task, candidate.task ?? draftingTask(candidate)) ? 2 : 0
    // Ties go to the later candidate: lists are oldest first.
    if (rank >= 2 && (!best || rank >= best.rank)) best = { candidate: { ...candidate, preview: candidate.preview }, rank }
  })
  if (!best) return undefined
  const { candidate } = best
  return { preview: candidate.preview, task: candidate.task ?? draftingTask(candidate) ?? task, cardId: candidate.cardId }
}

/** Every candidate cezar has in memory: the Questions list (open and closed) and the workspace chat. */
export function draftsCandidates(items: readonly QuestionItem[], messages: readonly ManagerMessage[]): DraftsCandidate[] {
  return [
    ...items.map((item) => ({
      questions: item.questions, about: item.about, preview: item.preview, cardId: item.cardId,
      task: item.source.kind === 'task' ? { projectId: item.source.projectId, runId: item.source.runId } : undefined,
      open: !item.closed,
    })),
    ...messages.flatMap((message) => (message.kind === 'assistant' && message.ask?.preview
      ? [{ ...message.ask, cardId: message.ask.id, open: message.askAnswer === undefined && message.askClosed === undefined }]
      : [])),
  ]
}

// One short turn (#2616): the drafts exist already, so the task only re-asks with them attached.
export const SHOW_DRAFTS_REQUEST = [
  'This turn has one job: the user cannot answer your publishing question without seeing what would be posted.',
  'Do not review again, run checks or change code: reuse the drafts you already wrote.',
  'Ask it again with CEZ:ASK and include a "preview" object with the exact content:',
  'items, one per draft comment, each with "file", "line", "body" (the exact comment text), "hunk" (the diff hunk it sits on) and "severity" if you have one;',
  'a one-line "summary" of what the review found, a "recommendation" with the review state and the reason, "prUrl", and "report" (<projectId>/<runId> of this task).',
  'Do not post anything to GitHub before the user answers.',
].join(' ')

// ---- the persisted "asked" mark ------------------------------------------------------------

const ASKED_PREFIX = 'cez:drafts-asked:'

/** When Show drafts was pressed for this card: kept in the browser so leaving and coming back keeps it. */
export function readDraftsAsked(askId: string): string | undefined {
  try {
    return globalThis.localStorage?.getItem(`${ASKED_PREFIX}${askId}`) ?? undefined
  } catch {
    return undefined
  }
}

const askedListeners = new Set<() => void>()
let askedVersion = 0

function writeDraftsAsked(askId: string, at: string | undefined): void {
  try {
    if (at) globalThis.localStorage?.setItem(`${ASKED_PREFIX}${askId}`, at)
    else globalThis.localStorage?.removeItem(`${ASKED_PREFIX}${askId}`)
  } catch {
    // A private window keeps it for this visit only.
  }
  askedVersion++
  for (const listener of [...askedListeners]) listener()
}

/** Changes whenever a mark is written or forgotten: the decisions stack re-reads its held cards. */
export function useDraftsAskedVersion(): number {
  return useSyncExternalStore(
    (listener) => { askedListeners.add(listener); return () => { askedListeners.delete(listener) } },
    () => askedVersion,
    () => askedVersion,
  )
}

/** Skew between the browser's mark and the server's close stamp. */
const CLOSE_SKEW_MS = 60_000

/**
 * A blind card the user pressed Show drafts on, closed since by the round trip itself: the task's
 * re-ask replaced the ask it relays, or the task's turn ended (#2616). It stays the current card
 * until the drafts are answered or the user skips it, instead of the stack moving on.
 */
export function heldForDrafts(message: ManagerMessage): boolean {
  if (message.kind !== 'assistant' || !message.ask || message.askAnswer !== undefined || !message.askClosed) return false
  if (message.askClosed.reason !== 'replaced' && message.askClosed.reason !== 'expired') return false
  if (!publishesBlind(message.ask)) return false
  const asked = readDraftsAsked(message.id)
  return asked !== undefined && Date.parse(message.askClosed.at) >= Date.parse(asked) - CLOSE_SKEW_MS
}

/** Forget the mark of a held card (Skip on a card the server already closed). */
export function forgetDraftsAsked(askId: string): void {
  writeDraftsAsked(askId, undefined)
}

export type DraftsState = 'idle' | 'pending' | 'arrived' | 'ended' | 'stalled'

const ACTIVE: ReadonlySet<RunStatus> = new Set(['queued', 'running'])
/** A Continue takes a moment to flip the run to running: a stopped task inside it is still starting. */
const START_GRACE_MS = 30_000
/** No run to watch (the manager was asked): past this, offer to ask again. */
const STALL_MS = 15 * 60_000

/**
 * Where the drafts are, from persisted data only: the mark of when they were asked for, the drafting
 * task's run, and whether that task's own re-asked card (with its preview) is open.
 */
export function draftsState(input: { askedAt: string | undefined; run: { status: RunStatus; lastActivityAt?: string | undefined } | undefined; arrived: boolean; now: number }): DraftsState {
  if (input.arrived) return 'arrived'
  if (!input.askedAt) return input.run && ACTIVE.has(input.run.status) ? 'pending' : 'idle'
  const asked = Date.parse(input.askedAt)
  const since = input.now - asked
  if (!input.run) return since < STALL_MS ? 'pending' : 'stalled'
  if (ACTIVE.has(input.run.status)) return 'pending'
  const moved = input.run.lastActivityAt ? Date.parse(input.run.lastActivityAt) > asked : false
  return moved || since >= START_GRACE_MS ? 'ended' : 'pending'
}

/** The drafting task's own open card that carries the drafts: the round trip's answer. */
export function arrivedCard(items: readonly QuestionItem[] | undefined, task: { projectId: string; runId: string } | undefined, askedSince?: string): QuestionItem | undefined {
  if (!task || !items) return undefined
  return items.find((item) => item.source.kind === 'task' && item.source.projectId === task.projectId && item.source.runId === task.runId
    && item.preview !== undefined && !item.closed && (askedSince === undefined || item.askedAt >= askedSince))
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

type TaskRef = { projectId: string; runId: string }

/**
 * The drafts round trip for one card, from persisted data (#2616): the "asked" mark in the browser,
 * the drafting task's run from the runs index, and its re-asked card from the live Questions list.
 */
export function useDraftsRequest({ decisionId, askedSince, ask, onAskManager }: {
  decisionId: string
  askedSince: string
  ask: Pick<ManagerAsk, 'questions' | 'about'>
  tasks?: readonly unknown[]
  onAskManager: (text: string) => Promise<unknown>
}): {
  phase: DraftsState
  task: TaskRef | undefined
  error: string | undefined
  reasked: QuestionItem | undefined
  request: () => Promise<void>
  forget: () => void
} {
  const task = draftingTask(ask)
  const [askedAt, setAskedAt] = useState(() => readDraftsAsked(decisionId))
  const [error, setError] = useState<string | undefined>(undefined)
  const runs = useRunsIndex()
  const questions = useQuestions(Boolean(task))
  const now = useNow(15_000, askedAt !== undefined)
  const run = task ? runs.data?.runs.find((entry) => entry.projectId === task.projectId && entry.id === task.runId) : undefined
  const reasked = arrivedCard(questions.data?.open, task, askedSince)
  const phase = error !== undefined && !reasked ? 'idle' : draftsState({ askedAt, run, arrived: reasked !== undefined, now: Math.max(now, Date.now()) })
  const request = async () => {
    setError(undefined)
    try {
      // A live task hears it at once; a finished one resumes its own session for one turn (no queue).
      if (task) await continueExistingPrRun(task.projectId, task.runId, SHOW_DRAFTS_REQUEST)
      else await onAskManager(`Get the exact drafts for this question from the task that wrote them and ask again with them attached. ${SHOW_DRAFTS_REQUEST}`)
      const at = new Date().toISOString()
      writeDraftsAsked(decisionId, at)
      setAskedAt(at)
    } catch (failure) {
      setError(errorText(failure))
    }
  }
  const forget = () => {
    writeDraftsAsked(decisionId, undefined)
    setAskedAt(undefined)
  }
  return { phase, task, error, reasked, request, forget }
}

/**
 * The quiet line of a card asked without its drafts: what is missing, where the request stands
 * (with the task's chip), and Show drafts or Ask again. It never locks anything around it.
 */
export function DraftsMissing({ phase, task, error, onRequest }: {
  phase: DraftsState
  task: TaskRef | undefined
  error?: string | undefined
  onRequest: () => unknown
}) {
  const [busy, setBusy] = useState(false)
  const chip = task ? <ManagerReferenceText text={`[[task:${task.projectId}/${task.runId}]]`} /> : 'the manager'
  const pending = phase === 'pending' && error === undefined
  const retry = error !== undefined || phase === 'ended' || phase === 'stalled'
  const text = error !== undefined
    ? <>Couldn’t ask {chip} for them: {error}</>
    : pending
      ? <>Asked {chip} for the exact drafts; this card updates here when they arrive. Everything else stays usable.</>
      : phase === 'ended'
        ? <>{chip} stopped without sending them.</>
        : phase === 'stalled'
          ? <>No drafts came back yet.</>
          : <>This can’t be answered blindly: see the exact drafts first.</>
  return (
    <div data-slot="drafts-missing" data-state={error !== undefined ? 'failed' : phase} className="mb-2.5 flex flex-wrap items-start gap-x-2 gap-y-1.5 text-ui text-muted-foreground" aria-live="polite">
      {pending
        ? <Loader2Icon className="mt-[3px] size-3.5 shrink-0 animate-spin" aria-hidden="true" />
        : <FileSearchIcon className="mt-[3px] size-3.5 shrink-0 text-pending-strong" aria-hidden="true" />}
      {/* One sentence that wraps as text: a flex row split it into two columns on a phone. */}
      <p className="min-w-0 flex-1 basis-56"><b className="font-semibold text-foreground">Drafts not attached.</b> {text}</p>
      {pending ? null : (
        <Button
          size="sm"
          variant="outline"
          data-slot="drafts-show"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            void Promise.resolve(onRequest()).finally(() => setBusy(false))
          }}
        >
          {busy ? 'Asking…' : retry ? 'Ask again' : 'Show drafts'}
        </Button>
      )}
    </div>
  )
}
