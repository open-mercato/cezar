import { parseQuestionKey, reviewAskIsSuccessor, type ManagerAsk, type ManagerMessage, type QuestionItem, type QuestionPreview, type RunStatus } from '@open-mercato/cezar-api-client'
import { FileSearchIcon, Loader2Icon } from 'lucide-react'
import { useState, useSyncExternalStore } from 'react'

import { useRunReference } from '@/api/new-view-runs'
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
<<<<<<< HEAD
  for (const question of ask.questions) {
    const match = TASK_MARKER.exec(question.question) ?? TASK_MARKER.exec(question.header)
    if (match?.[1] && match[2]) return { projectId: match[1], runId: match[2] }
  }
  return undefined
=======
  return previewTask(ask.preview)
}

/**
 * The fallback card asks about the PR, once, not about the task: its only picks publish nothing.
 * A bare `#N` would paint as an issue, so the PR is a `[[pr:…]]` chip when its project is known
 * (the drafting task's, else a same-number PR chip's, for display only) and plain words otherwise.
 */
export function prFramedQuestions<Q extends ManagerAsk['questions'][number]>(questions: readonly Q[], ask: Pick<ManagerAsk, 'about'> & { questions?: ManagerAsk['questions'] }, projectId: string | undefined): Q[] {
  const prs = [...new Set((ask.about ?? []).flatMap((ref) => 'pr' in ref ? [ref.pr] : []))]
  if (prs.length !== 1) return [...questions]
  const number = prs[0]!
  const chipProject = (ask.questions ?? []).flatMap((question) => [...question.question.matchAll(/\[\[pr:([^/\]\s]+)\/(\d+)\]\]/g)])
    .find((match) => Number(match[2]) === number)?.[1]
  const project = projectId ?? chipProject
  const pr = project ? `[[pr:${project}/${number}]]` : `pull request ${number}`
  // Only the first question carries the PR sentence; the others keep their own words. Every header
  // stays the card's own: the answer reads back as `Header: pick`, and it must match the card.
  return questions.map((question, index) => index === 0
    ? { ...question, question: `No review drafts are attached for ${pr}. What should happen with its review?` }
    : question)
>>>>>>> dec9949 (fix(managers): match a PR-only card's drafts by repository, and say when the lookup gave up (#3073))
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
type DraftsSource = { kind: 'task'; card: QuestionItem } | { kind: 'manager'; messageId: string }
export type DraftsCandidate = Pick<ManagerAsk, 'questions' | 'about' | 'preview'> & {
  cardId?: string | undefined
  source?: DraftsSource
  task?: TaskRef | undefined
  open?: boolean | undefined
}

function previewTask(preview: QuestionPreview | undefined): TaskRef | undefined {
  const match = preview?.report?.match(/^([^/]+)\/([^/]+)$/)
  return match ? { projectId: match[1]!, runId: match[2]! } : undefined
}

const sameTask = (a: TaskRef | undefined, b: TaskRef | undefined) => Boolean(a && b && a.projectId === b.projectId && a.runId === b.runId)

/**
 * The newest open preview from the drafting task, preferring the matching card id (#2616).
 * A reusable card id alone does not identify a task.
 */
export function knownDrafts(ask: Pick<ManagerAsk, 'id' | 'questions' | 'about'>, candidates: readonly DraftsCandidate[]): QuestionPreview | undefined {
  return knownDraftsCard(ask, candidates)?.preview
}

/** The same, with who drafted them and on which card: a revise goes back to that task, on that card. */
export function knownDraftsCard(ask: Pick<ManagerAsk, 'id' | 'questions' | 'about'>, candidates: readonly DraftsCandidate[], linkedAt?: string): { preview: QuestionPreview; task: TaskRef | undefined; cardId: string | undefined; source: DraftsSource | undefined } | undefined {
  const task = draftingTask(ask)
  const linked = (ask.about ?? []).flatMap((ref) => 'task' in ref && ref.ask ? [{ task: ref.task, ask: ref.ask }] : [])
  if (new Set(linked.map((ref) => JSON.stringify(ref))).size > 1) return undefined

  const link = linked[0]
  if (link && (!task || link.task !== `${task.projectId}/${task.runId}`)) return undefined
  const lineage = link ? candidates.flatMap((candidate) => {
    const source = candidate.source
    if (source?.kind !== 'task' || !sameTask(task, candidate.task)) return []
    const { card } = source
    const key = parseQuestionKey(card.key)
    return key?.kind === 'task' ? [{ requestId: key.requestId, askedAt: card.askedAt, cardId: card.cardId, closed: card.closed }] : []
  }).sort((a, b) => Date.parse(a.askedAt) - Date.parse(b.askedAt)) : []

  let best: { candidate: DraftsCandidate & { preview: QuestionPreview }; task: TaskRef | undefined; rank: number } | undefined
  candidates.forEach((candidate) => {
    if (!candidate.preview || candidate.open !== true) return
    const source = candidate.task ?? draftingTask(candidate) ?? previewTask(candidate.preview)
    if (!sameTask(task, source)) return
    if (link) {
      const key = candidate.source?.kind === 'task' ? parseQuestionKey(candidate.source.card.key) : undefined
      if (key?.kind !== 'task' || !reviewAskIsSuccessor(lineage, link.ask, key.requestId, linkedAt ?? '')) return
    }
    const rank = ask.id && candidate.cardId === ask.id ? 3 : 2
    // Ties go to the later candidate: lists are oldest first.
    if (!best || rank >= best.rank) best = { candidate: { ...candidate, preview: candidate.preview }, task: source, rank }
  })
  if (!best) return undefined
  const { candidate } = best
  return { preview: candidate.preview, task: best.task, cardId: candidate.cardId, source: candidate.source }
}

/** Every candidate cezar has in memory: the Questions list (open and closed) and the workspace chat. */
export function draftsCandidates(items: readonly QuestionItem[], messages: readonly ManagerMessage[], ownerId?: string): DraftsCandidate[] {
  return [
    ...items.flatMap<DraftsCandidate>((item) => {
      const key = parseQuestionKey(item.key)
      const common = { questions: item.questions, about: item.about, preview: item.preview, cardId: item.cardId, open: !item.closed }
      if (item.source.kind === 'task') {
        const { projectId, runId } = item.source
        return [{ ...common, task: { projectId, runId },
          ...(key?.kind === 'task' && key.projectId === projectId && key.runId === runId ? { source: { kind: 'task' as const, card: item } } : {}) }]
      }
      if (key?.kind !== 'manager' || key.managerId !== item.source.managerId || (ownerId && key.managerId !== ownerId)) return []
      return [{ ...common, source: { kind: 'manager' as const, messageId: key.messageId } }]
    }),
    ...messages.flatMap((message) => (message.kind === 'assistant' && message.ask?.preview
      ? [{ ...message.ask, cardId: message.ask.id, open: message.askAnswer === undefined && message.askClosed === undefined,
          source: { kind: 'manager' as const, messageId: message.id } }]
      : [])),
  ]
}

// One short turn (#2616): the drafts exist already, so the task only re-asks with them attached.
export const RESEND_DRAFTS_REQUEST = [
  'This turn has one job: the user cannot answer your publishing question without seeing what would be posted.',
  'Do not review again, run checks or change code: reuse the drafts you already wrote.',
  'Reuse the original card id if it had one, and keep the original question headers.',
  'Ask it again with CEZ:ASK and include a "preview" object with the exact content:',
  'items, one per draft comment, each with "file", "line", "body" (the exact comment text), "hunk" (the diff hunk it sits on) and "severity" if you have one;',
  'a one-line "summary" of what the review found, a "recommendation" with the review state and the reason, "prUrl", and "report" (<projectId>/<runId> of this task).',
  'Do not post anything to GitHub before the user answers.',
].join(' ')

// ---- the persisted "asked" mark ------------------------------------------------------------

const ASKED_PREFIX = 'cez:drafts-asked:'
const unsavedMarks = new Map<string, string | undefined>()

/** When the user asked the task to resend, persisted across visits to the card. */
export function readDraftsAsked(askId: string): string | undefined {
  if (unsavedMarks.has(askId)) return unsavedMarks.get(askId)
  try {
    return globalThis.localStorage?.getItem(`${ASKED_PREFIX}${askId}`) ?? undefined
  } catch {
    return undefined
  }
}

const askedListeners = new Set<() => void>()
let askedVersion = 0

function subscribeDraftsAsked(listener: () => void): () => void {
  askedListeners.add(listener)
  return () => { askedListeners.delete(listener) }
}

function writeDraftsAsked(askId: string, at: string | undefined): void {
  try {
    if (at) localStorage.setItem(`${ASKED_PREFIX}${askId}`, at)
    else localStorage.removeItem(`${ASKED_PREFIX}${askId}`)
    unsavedMarks.delete(askId)
  } catch {
    unsavedMarks.set(askId, at)
  }
  askedVersion++
  for (const listener of [...askedListeners]) listener()
}

/** Changes whenever a mark is written or forgotten: the decisions stack re-reads its held cards. */
export function useDraftsAskedVersion(): number {
  return useSyncExternalStore(
    subscribeDraftsAsked,
    () => askedVersion,
    () => askedVersion,
  )
}

/** Skew between the browser's mark and the server's close stamp. */
const CLOSE_SKEW_MS = 60_000

/**
 * A blind card closed after the user requested a resend. The task replaced its original ask or
 * finished its turn, so keep the relayed card available until the user answers it.
 */
export function heldForDrafts(message: ManagerMessage): boolean {
  if (message.kind !== 'assistant' || !message.ask || message.askAnswer !== undefined || !message.askClosed) return false
  if (message.askClosed.reason !== 'replaced' && message.askClosed.reason !== 'expired') return false
  if (!publishesBlind(message.ask)) return false
  const asked = readDraftsAsked(message.id)
  return asked !== undefined && Date.parse(message.askClosed.at) >= Date.parse(asked) - CLOSE_SKEW_MS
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
  if (!input.askedAt) return 'idle'
  const asked = Date.parse(input.askedAt)
  const since = input.now - asked
  if (!input.run) return since < STALL_MS ? 'pending' : 'stalled'
  if (ACTIVE.has(input.run.status)) return 'pending'
  const moved = input.run.lastActivityAt ? Date.parse(input.run.lastActivityAt) > asked : false
  return moved || since >= START_GRACE_MS ? 'ended' : 'pending'
}

/** The drafting task's own open card that carries the drafts: the round trip's answer. */
export function arrivedCard(items: readonly QuestionItem[] | undefined, task: { projectId: string; runId: string } | undefined, askedSince?: string, askId?: string): QuestionItem | undefined {
  if (!task || !items) return undefined
  return items.find((item) => item.source.kind === 'task' && item.source.projectId === task.projectId && item.source.runId === task.runId
    && item.preview !== undefined && !item.closed && (askedSince === undefined || item.askedAt >= askedSince)
    && (askId === undefined || item.cardId === askId || item.key.endsWith(`:${askId}`)))
}

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

type TaskRef = { projectId: string; runId: string }

/**
 * The drafts round trip for one card, from persisted data (#2616): the "asked" mark in the browser,
 * the drafting task's scoped status and its re-asked card from the live Questions list.
 */
export function useDraftsRequest({ decisionId, askedSince, ask }: {
  decisionId: string
  askedSince: string
  ask: Pick<ManagerAsk, 'id' | 'questions' | 'about'>
}): {
  phase: DraftsState
  task: TaskRef | undefined
  error: string | undefined
  reasked: QuestionItem | undefined
  request: () => Promise<void>
  forget: () => void
} {
  const task = draftingTask(ask)
  const askedAt = useSyncExternalStore(subscribeDraftsAsked, () => readDraftsAsked(decisionId), () => undefined)
  const [error, setError] = useState<string | undefined>(undefined)
  const requested = askedAt ? task : undefined
  const run = useRunReference(requested?.projectId, requested?.runId).data?.runs[0]
  const questions = useQuestions(Boolean(requested))
  const now = useNow(15_000, askedAt !== undefined)
  const linked = ask.about?.some((ref) => 'task' in ref && ref.ask)
  const known = askedAt && linked ? knownDraftsCard(ask, draftsCandidates([
    ...(questions.data?.closed ?? []), ...(questions.data?.open ?? []),
  ], []), askedSince) : undefined
  const matched = known?.source?.kind === 'task' ? known.source.card : undefined
  const reasked = !askedAt ? undefined : linked
    ? matched && matched.askedAt >= askedSince ? matched : undefined
    : arrivedCard(questions.data?.open, task, askedSince)
  const phase = error !== undefined && !reasked ? 'idle' : draftsState({ askedAt, run, arrived: reasked !== undefined, now: Math.max(now, Date.now()) })
  const request = async () => {
    if (!task) return
    setError(undefined)
    // The relay can close via a live update before the message request returns.
    const at = new Date().toISOString()
    writeDraftsAsked(decisionId, at)
    try {
      // A live task hears it at once; a finished one resumes its own session for one turn (no queue).
      await continueExistingPrRun(task.projectId, task.runId, RESEND_DRAFTS_REQUEST)
    } catch (failure) {
      if (readDraftsAsked(decisionId) === at) writeDraftsAsked(decisionId, askedAt)
      setError(errorText(failure))
    }
  }
  const forget = () => writeDraftsAsked(decisionId, undefined)
  return { phase, task, error, reasked, request, forget }
}

/**
 * Show stored drafts or offer an explicit resend and report its progress.
 */
<<<<<<< HEAD
export function DraftsMissing({ phase, task, error, onRequest, onShow }: {
=======
export function DraftsMissing({ phase, task, error, ambiguous = false, onRequest }: {
>>>>>>> dec9949 (fix(managers): match a PR-only card's drafts by repository, and say when the lookup gave up (#3073))
  phase: DraftsState
  task: TaskRef | undefined
  error?: string | undefined
  /** The server's lookup gave up (the PR number matches several repositories, or too many reviews). */
  ambiguous?: boolean
  onRequest: () => unknown
  onShow?: (() => void) | undefined
}) {
  const [busy, setBusy] = useState(false)
  const chip = task ? <ManagerReferenceText text={`[[task:${task.projectId}/${task.runId}]]`} /> : 'the manager'
  const pending = !onShow && phase === 'pending' && error === undefined
  const text = onShow ? 'The drafts are available.' : error !== undefined
    ? <>Couldn’t ask {chip} for them: {error}</>
    : pending
      ? <>Waiting for drafts from {chip}. This card updates here when they arrive.</>
      : phase === 'ended'
        ? <>{chip} stopped without sending them.</>
        : phase === 'stalled'
          ? <>No drafts came back yet.</>
<<<<<<< HEAD
          : <>This can’t be answered blindly: see the exact drafts first.</>
=======
          : task
            ? <>This card doesn’t carry {chip}’s drafts, so nothing can be posted yet.</>
            : ambiguous
              ? <>cezar can’t tell which review’s drafts this card means: its PR number matches several repositories or reviews.</>
              : <>No review drafts exist for this card’s PR yet, so nothing can be posted.</>
>>>>>>> dec9949 (fix(managers): match a PR-only card's drafts by repository, and say when the lookup gave up (#3073))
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
          data-slot={onShow ? 'drafts-show' : 'drafts-resend'}
          disabled={busy}
          onClick={onShow ?? (() => {
            setBusy(true)
            void Promise.resolve(onRequest()).finally(() => setBusy(false))
          })}
        >
<<<<<<< HEAD
          {onShow ? 'Show drafts' : busy ? 'Asking…' : 'Ask the task to resend'}
=======
          {busy ? 'Asking…' : task ? 'Ask the task to resend' : ambiguous ? 'Ask which review' : 'Ask for a review'}
>>>>>>> dec9949 (fix(managers): match a PR-only card's drafts by repository, and say when the lookup gave up (#3073))
        </Button>
      )}
    </div>
  )
}
