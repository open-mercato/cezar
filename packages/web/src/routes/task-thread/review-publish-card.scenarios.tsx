import {
  hasReviewDraftBody,
  parsePreviewKept,
  previewItemIds,
  questionPreviewSchema,
  type GithubPrMergeStateResponse,
  type GithubReviewThreads,
  type ApiRun,
  type QuestionPreview,
  staleCommentsMessage,
  type ReviewPublishReceipt,
  type TaskReviewPublication,
} from '@open-mercato/cezar-api-client'
import { useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { z } from 'zod'

import { ProjectScopeContext } from '@/api/project-scope-context'
import { queryKeys } from '@/api/queries'
import { PHONE_QUERY, useMediaQuery } from '@/lib/use-media-query'
import { GoalScopeContext } from '@/routes/new-view/goal/goal-panel'
import type { Decision } from '@/routes/new-view/goal/goal-reply'
import { GoalReplyLine } from '@/routes/new-view/goal/goal-reply-line'
import { NewViewPhoneProvider } from '@/routes/new-view/new-view-shell'

import { defineScenarios, type DesignApiContext, type DesignApiRequest } from '../../../design/types'
import { AskCard } from './ask-card'
import { writeAskSkipped, writeAskState } from './ask-selections'
import { normalizeReviewPreview } from './draft-selection'
import { previewFingerprint, REVIEW_BODY_DRAFT } from './publish-revise'

const PR_NUMBER = 104
const PR_URL = `https://github.com/acme/widget/pull/${PR_NUMBER}`
const REPORT_KEY = 'widget/run-demo-104'
const HEAD_SHA = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567'
const MOVED_SHA = '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432'

const baseQuestion = [
  {
    id: 'publish-review',
    header: `#${PR_NUMBER} review`,
    question: `Post the review of acme/widget#${PR_NUMBER} to GitHub?`,
    multiSelect: false,
    options: [
      { label: 'Post selected', description: 'Submit the chosen review state and checked comments.' },
      { label: 'Discard review (post nothing)', description: 'Keep drafts local without posting.' },
    ],
  },
]

const defaultLinks = [
  { label: 'Review on diff', url: `${PR_URL}/files` },
]

const singleItem = [
  {
    id: 'p1',
    file: 'src/widgets/parser.ts',
    line: 84,
    side: 'RIGHT' as const,
    severity: 'nit',
    body: 'Rename `tmpBuf` to `tokenBuffer` so the accumulator matches the surrounding parser helpers.',
    why: 'Minor naming clarity nit.',
  },
]

const mixedItems = [
  {
    id: 'p1',
    file: 'src/widgets/parser.ts',
    line: 42,
    side: 'RIGHT' as const,
    severity: 'important',
    body: 'Guard `parseToken()` against nested groups deeper than `maxDepth`; an unclosed bracket currently recurses until the call stack overflows.',
    hunk: '@@ -38,6 +38,11 @@ export function parseToken(input: string, depth = 0) {',
    why: 'Prevents stack overflow on malformed input.',
  },
  {
    id: 'p2',
    file: 'src/widgets/tokenizer.ts',
    line: 118,
    side: 'RIGHT' as const,
    severity: 'suggestion',
    body: 'Pre-allocate the `tokens` array or reuse the scratch slice inside `scanLine()` to avoid per-character allocations on large files.',
    why: 'Reduces GC pressure on large payloads.',
  },
  {
    id: 'p3',
    file: 'src/widgets/format.ts',
    line: 19,
    side: 'RIGHT' as const,
    severity: 'nit',
    body: 'Drop the unused `indent` default parameter — all callers pass an explicit width.',
    why: 'Dead default argument.',
  },
]

const longPathItems = [
  {
    id: 'lp1',
    file: 'packages/widgets/src/internal/expressions/recursive-descent/stream-tokenizer-adapter.ts',
    line: 214,
    side: 'RIGHT' as const,
    severity: 'important',
    body: 'Flush the trailing chunk when `end()` is called with a partial UTF-8 sequence instead of silently dropping the final token.',
    why: 'Truncated output on chunk boundaries.',
  },
  {
    id: 'lp2',
    file: 'packages/widgets/src/internal/expressions/recursive-descent/tests/stream-tokenizer-adapter.integration.test.ts',
    line: 97,
    side: 'RIGHT' as const,
    severity: 'important',
    body: 'Add an assertion on the decoded token list after a split multi-byte boundary so this regression cannot return.',
    why: 'Covers the chunk-boundary fix.',
  },
]

const longBody = [
  'The parser refactor cleanly separates tokenization from AST construction and keeps `parseToken()` readable.',
  'Two follow-ups before merging: enforce `maxDepth` on nested expressions in `src/widgets/parser.ts` so malformed input fails gracefully, and flush trailing bytes in `scanLine()`. The remaining notes are small cleanup nits.',
].join('\n\n')

const sampleThreads: GithubReviewThreads = {
  available: true,
  prUrl: PR_URL,
  headSha: HEAD_SHA,
  threads: [
    {
      id: 'PRRT_demo_thread_1',
      path: 'src/widgets/parser.ts',
      line: 28,
      originalLine: 28,
      side: 'RIGHT',
      outdated: false,
      resolved: false,
      canResolve: true,
      comments: [
        {
          author: 'alex',
          fromPrAuthor: false,
          body: 'Should `parseToken` return a typed error result instead of throwing on unexpected EOF?',
        },
        {
          author: 'sam',
          fromPrAuthor: true,
          body: 'Updated to return `{ ok: false, reason }` and added a unit test for truncated inputs.',
        },
      ],
      moreReplies: false,
    },
    {
      id: 'PRRT_demo_thread_2',
      path: 'src/widgets/tokenizer.ts',
      line: 74,
      originalLine: 70,
      side: 'RIGHT',
      outdated: true,
      resolved: false,
      canResolve: true,
      comments: [
        {
          author: 'jordan',
          fromPrAuthor: false,
          body: 'Handle CRLF line endings here so Windows fixtures parse identically.',
        },
      ],
      moreReplies: false,
    },
  ],
}

function seedMergeHead(queryClient: QueryClient, headSha: string) {
  const response: GithubPrMergeStateResponse = {
    available: true,
    mergeState: {
      number: PR_NUMBER,
      title: 'Refactor widget expression parser',
      url: PR_URL,
      state: 'open',
      isDraft: false,
      headRef: 'feat/parser-cleanup',
      baseRef: 'main',
      headSha,
      mergeable: 'mergeable',
      reviewDecision: 'review-required',
      checks: [{ name: 'unit-tests', state: 'passing', required: true }],
      checksTier: 'detailed',
      methods: ['squash', 'merge'],
      defaultMethod: 'squash',
      eligibility: 'ready',
      blockers: [],
      canMerge: true,
      canOverride: false,
    },
  }
  queryClient.setQueryData(queryKeys.githubMergeState(PR_NUMBER), response)
}

function seedReviewThreads(queryClient: QueryClient, threads: GithubReviewThreads) {
  queryClient.setQueryData(['review-threads', REPORT_KEY, PR_URL.toLowerCase()], threads)
}

function seedVersions(versionKey: string, versions: readonly QuestionPreview[]) {
  try {
    globalThis.localStorage?.setItem(`cez:publish-versions:${versionKey}`, JSON.stringify(versions))
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

function ExpandDetailsOnMount({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    for (const details of el.querySelectorAll('details')) {
      details.open = true
    }
  }, [])
  return <div ref={ref}>{children}</div>
}

const multiVersionPreview: QuestionPreview = {
  kind: 'review',
  summary: '1 important issue, 1 suggestion, and 1 nit across 3 parser files.',
  recommendation: {
    state: 'comment',
    reason: 'Good structure overall; one recursion guard should be checked before approval.',
  },
  body: longBody,
  items: mixedItems,
  prUrl: PR_URL,
  reviewHeadSha: HEAD_SHA,
  report: REPORT_KEY,
  links: defaultLinks,
}

/** What a scenario controls: the preview plus the card's surroundings (threads, head, a publish receipt). */
const reviewCardDataSchema = z.object({
  preview: questionPreviewSchema,
  /** Earlier review threads on the PR: none, or two synthetic ones. */
  threads: z.enum(['none', 'sample']),
  /** The PR head moved after the review was drafted (stale-review warning). */
  headMoved: z.boolean(),
  /** Picks the user already made on the card, as an answer line (a partial selection, a state). */
  initialReviewAnswer: z.string().optional(),
  /** Versions key; the scenario seeds the versions it shows. */
  versionKey: z.string().optional(),
  /** Open every `<details>` (earlier threads, diff hunks) on mount. */
  expandDetails: z.boolean(),
  skipAction: z.boolean(),
  /** Where the card sits: a goal's reply box, or a task's thread. */
  surface: z.enum(['goal', 'task']).optional(),
  /**
   * What a publish left on the card: still posting, a refusal, selected comments that no longer match
   * the diff (PR #2818), the same after GitHub's 422, or the re-review restarted on the same card.
   */
  receipt: z.object({
    /**
     * `unsure`: a card that could not confirm its post (an earlier try's claim on the commit, item-99a08a);
     * `not-posted` and `moved`: what Check status turns it into when GitHub has no such review.
     */
    state: z.enum(['posting', 'refused', 'stale', 'github-422', 'revising', 'unsure', 'not-posted', 'moved']),
    /** What the fake server's Check status finds: the review on GitHub, nothing yet, or never answers. */
    check: z.enum(['posted', 'unchanged', 'pending']).optional(),
    /** Press Check status on mount, as the user would. */
    autoCheck: z.boolean().optional(),
    /** The refusal's text, for `refused`. */
    error: z.string().optional(),
    /** How many of the selected comments no longer match (the first N drafts). */
    staleCount: z.number().int().min(1).max(3),
  }).optional(),
})
type ReviewCardData = z.infer<typeof reviewCardDataSchema>
type ReceiptData = NonNullable<ReviewCardData['receipt']>

const singlePreview: QuestionPreview = {
  kind: 'review',
  summary: '1 inline nit in parser.ts.',
  recommendation: { state: 'comment', reason: 'One minor naming suggestion.' },
  body: 'Clean change overall — left one small naming suggestion inline.',
  items: singleItem,
  prUrl: PR_URL,
  reviewHeadSha: HEAD_SHA,
  report: REPORT_KEY,
  links: defaultLinks,
}

const baseCard: ReviewCardData = {
  preview: multiVersionPreview,
  threads: 'none',
  headMoved: false,
  expandDetails: false,
  skipAction: false,
}

const RECEIPT_KEY = ['design-review-receipt'] as const
const ATTEMPT_ID = '0b5e6f2a-3c4d-4e5f-8a6b-7c8d9e0f1a2b'

function staleLabels(preview: QuestionPreview, count: number) {
  return (preview.items ?? []).slice(0, count).flatMap((item) => item.file && item.line ? [`${item.file}:${item.line}`] : [])
}

/** The receipt a publish leaves on the card, built the way the server builds it. */
function designReceipt(data: ReviewCardData, receipt: ReceiptData): ReviewPublishReceipt {
  const items = data.preview.items ?? []
  const base = {
    action: 'comment' as const, prNumber: PR_NUMBER, prUrl: PR_URL, commentCount: items.length, includesBody: Boolean(data.preview.body),
    headSha: HEAD_SHA, attemptId: ATTEMPT_ID, startedAt: '2026-11-20T10:00:00.000Z', report: REPORT_KEY,
  }
  if (receipt.state === 'revising') return { ...base, status: 'redone', newHeadSha: data.headMoved ? MOVED_SHA : HEAD_SHA }
  if (receipt.state === 'posting') return { ...base, status: 'posting' }
  if (receipt.state === 'unsure') {
    return { ...base, status: 'failed', failure: 'ambiguous', retryable: false, error: 'This card could not confirm its post. Check status to look for it on GitHub.' }
  }
  if (receipt.state === 'not-posted') {
    return { ...base, status: 'failed', failure: 'transient', retryable: true, error: 'Nothing was posted: an earlier try on this commit never reached GitHub.' }
  }
  if (receipt.state === 'moved') {
    return {
      ...base, status: 'failed', failure: 'moved', retryable: true, redoHeadSha: MOVED_SHA,
      error: 'The pull request has new commits since this review. Nothing was posted. Re-review the new changes, or post this review on the commit it was written for.',
    }
  }
  if (receipt.state === 'refused') {
    return { ...base, status: 'failed', failure: 'refused', retryable: true, error: receipt.error ?? 'GitHub refused the review.' }
  }
  // GitHub's 422 names no comment, so every selected one is a suspect.
  const stale = receipt.state === 'github-422' ? staleLabels(data.preview, items.length) : staleLabels(data.preview, receipt.staleCount)
  const moved = data.headMoved ? ' The pull request changed since this review.' : ''
  return {
    // The pre-post check always refuses; only GitHub's 422 on a moved head is classed 'moved'.
    ...base, status: 'failed', failure: receipt.state === 'github-422' && data.headMoved ? 'moved' : 'refused', retryable: true,
    redoHeadSha: data.headMoved ? MOVED_SHA : HEAD_SHA, staleComments: stale, ...(data.headMoved ? { headMoved: true as const } : {}),
    ...(receipt.state === 'github-422' ? { staleUnsure: true as const } : {}),
    error: receipt.state === 'github-422'
      ? `GitHub could not resolve the line of a selected comment (one of ${stale.join(', ')}).${moved} Nothing was posted.`
      : staleCommentsMessage(stale, data.headMoved),
  }
}

const ANSWER = 'Post selected\nPost items: p1, p2, p3 · state: comment · body: keep'
const noop = async () => undefined

const OWNER = 'design-manager'

/** The picks an answer line names, written where the card reads them, as if the user had made them. */
function seedPicks(decisionId: string, askId: string, preview: QuestionPreview, answer: string | undefined) {
  const picks = answer ? parsePreviewKept(answer) : undefined
  if (!picks) return
  const shown = normalizeReviewPreview(preview) ?? preview
  const ask = { id: decisionId, questions: baseQuestion }
  const versionKey = `${OWNER}:${askId}`
  const skipped = [...previewItemIds(shown).filter((item) => !picks.kept.includes(item)), ...(picks.body === 'skip' ? [REVIEW_BODY_DRAFT] : [])]
  writeAskSkipped(OWNER, ask, skipped, shown, versionKey)
  if (picks.state) {
    const stateKey = previewFingerprint(hasReviewDraftBody(shown) ? { ...preview, body: undefined } : preview)
    writeAskState(OWNER, ask, picks.state, stateKey, shown, versionKey)
  }
}

/**
 * The box is the phone's (its swipe and phone layout) by the app's own `PHONE_QUERY`, the signal its drafts read too.
 * An inline `--html` cell answers that query by its own width (`MediaWidthContext`), so a 375px cell
 * is a phone on any page width; a frame in the live server is that width already.
 */
function PhoneByViewport({ children }: { children: ReactNode }) {
  return <NewViewPhoneProvider value={useMediaQuery(PHONE_QUERY)}>{children}</NewViewPhoneProvider>
}

const POST_MS = 3000

/** What the goal's refetch would land on a card: its receipt, the answer that made it, and whether Next moved past it. */
type CardState = {
  receipt?: ReviewPublishReceipt | undefined
  answer?: string | undefined
  advanced?: boolean
  /** The fake server's own posting: it lands "posted" after `POST_MS` (a posting scenario stays posting). */
  settles?: true
  /** What Check status finds. */
  check?: ReceiptData['check']
}

/** The second card in the stack, so the pager and Next have somewhere to go. */
const followUp = (id: string) => ({
  id: `${id}-next`, seq: 2, at: '2026-11-20T09:05:00.000Z', kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [],
  ask: {
    id: `ask-${id}-next`,
    questions: [{
      header: 'Retry policy', question: 'Which retry policy should widget sync use?', multiSelect: false,
      options: [
        { label: 'Exponential backoff', description: 'Up to 5 tries, doubling the wait each time.' },
        { label: 'Fixed interval', description: 'Every 30 seconds until it succeeds.' },
      ],
    }],
  },
}) as unknown as Decision

/**
 * The goal view's reply box, whole, as the app shows it: label and pager, the question, the drafts, the
 * actions and the composer. A stack of two cards, keyed per card as the goal page keys them.
 */
function GoalBox({ data, receipt, check, id }: { data: ReviewCardData; receipt?: ReviewPublishReceipt | undefined; check?: ReceiptData['check']; id: string }) {
  const askId = data.versionKey ?? `ask-${id}`
  useState(() => seedPicks(id, askId, data.preview, receipt ? undefined : data.initialReviewAnswer))
  const initial: CardState = receipt ? { receipt, answer: data.initialReviewAnswer ?? ANSWER, ...(check ? { check } : {}) } : {}
  // The fake server's answers land here, as the goal's refetch would land them; keyed by the scenario's own state.
  const queryKey = [...RECEIPT_KEY, id, JSON.stringify(initial)]
  const state = useQuery({ queryKey, queryFn: () => initial, initialData: initial, staleTime: Infinity }).data
  const queryClient = useQueryClient()
  // Posted 3s after Post, as GitHub would answer; the timer dies with the cell or scenario.
  const settling = state.settles && state.receipt?.status === 'posting' ? state.receipt : undefined
  const stateKey = JSON.stringify(queryKey)
  useEffect(() => {
    if (!settling) return
    const timer = setTimeout(() => {
      const key = JSON.parse(stateKey) as unknown[]
      const current = queryClient.getQueryData<CardState>(key)
      if (!current?.settles || current.receipt?.status !== 'posting') return
      queryClient.setQueryData<CardState>(key, {
        ...current, settles: undefined,
        receipt: { ...current.receipt, status: 'posted', reviewUrl: `${PR_URL}#pullrequestreview-1`, submittedAt: '2026-11-20T10:00:03.000Z' },
      })
    }, POST_MS)
    return () => clearTimeout(timer)
  }, [settling, stateKey, queryClient])
  const [index, setIndex] = useState(0)
  useEffect(() => { if (state.advanced) setIndex(1) }, [state.advanced])
  const card = {
    id, seq: 1, at: '2026-11-20T09:00:00.000Z', kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [],
    ask: { id: askId, questions: baseQuestion, preview: data.preview },
    ...(state.receipt ? { reviewPublishReceipt: state.receipt, askAnswer: state.answer ?? ANSWER } : {}),
    ...(state.advanced ? { reviewPublishAdvanced: true } : {}),
  } as unknown as Decision
  const stack = [card, followUp(id)]
  const decision = stack[index]!
  const move = (step: number) => setIndex((at) => (at + step + stack.length) % stack.length)
  return (
    <PhoneByViewport><GoalScopeContext.Provider value={{ workspaceId: OWNER, goalId: 'design-goal' }}>
      <GoalReplyLine key={decision.id} decision={decision} position={index + 1} total={stack.length} movable onPrev={() => move(-1)} onNext={() => move(1)} tasks={[]} ownerId={OWNER}
        onDecide={noop} onAnswerSplit={noop} onAnswerAsk={noop} onSkipAsk={data.skipAction ? noop : undefined} onSend={noop} />
    </GoalScopeContext.Provider></PhoneByViewport>
  )
}

/** The box once a publish left a receipt; stale comments show in the card itself (#2818). */
function ReceiptBox({ data, receipt, id }: { data: ReviewCardData; receipt: ReceiptData; id: string }) {
  const box = <GoalBox data={data} receipt={designReceipt(data, receipt)} check={receipt.check} id={id} />
  return receipt.autoCheck ? <CheckOnMount>{box}</CheckOnMount> : box
}

/** Presses the card's Check status once, as the user would. */
function CheckOnMount({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const timer = setTimeout(() => ref.current?.querySelector<HTMLButtonElement>('[data-slot="receipt-check"]')?.click(), 50)
    return () => clearTimeout(timer)
  }, [])
  return <div ref={ref}>{children}</div>
}


/** The goal's receipt route: Post answers at once with "posting" (the card lands "posted"); Next and redo as the server does. */
async function goalReceiptApi(messageId: string, body: unknown, { queryClient, wait }: DesignApiContext): Promise<unknown> {
  const cards = queryClient.getQueriesData<CardState>({ queryKey: [...RECEIPT_KEY, messageId] })
  const [key, state] = cards[0] ?? []
  if (!key || !state) return undefined
  const set = (next: CardState) => queryClient.setQueryData<CardState>(key, next)
  const message = (next: CardState) => ({ message: { id: messageId, kind: 'assistant', ...(next.receipt ? { reviewPublishReceipt: next.receipt } : {}) } })
  const input = body as { operation?: string; answer?: string; preview?: QuestionPreview }
  if (input.operation === 'submit' && input.answer) {
    const picks = parsePreviewKept(input.answer)
    const preview = input.preview
    const posting: ReviewPublishReceipt = {
      status: 'posting', action: picks?.state ?? preview?.recommendation?.state ?? 'comment', prNumber: PR_NUMBER, prUrl: PR_URL,
      commentCount: picks?.kept.filter((item) => item !== REVIEW_BODY_DRAFT).length ?? 0, includesBody: picks?.body !== 'skip' && Boolean(preview?.body),
      headSha: HEAD_SHA, attemptId: ATTEMPT_ID, startedAt: '2026-11-20T10:00:00.000Z', report: REPORT_KEY,
    }
    const next: CardState = { receipt: posting, answer: input.answer, settles: true }
    await wait(300)
    set(next)
    return message(next)
  }
  if (input.operation === 'check' && state.receipt?.status === 'failed') {
    if (state.check === 'pending') return undefined
    await wait(1200)
    const next: CardState = state.check === 'posted'
      ? { ...state, receipt: { ...state.receipt, status: 'posted', reviewUrl: `${PR_URL}#pullrequestreview-3`, submittedAt: '2026-11-20T10:00:02.000Z' } as ReviewPublishReceipt }
      : { ...state }
    set(next)
    return message(next)
  }
  if (input.operation === 'retry' && state.receipt?.status === 'failed') {
    const { error: _e, retryable: _r, failure: _f, redoHeadSha: _h, ...base } = state.receipt
    const next: CardState = { ...state, settles: true, receipt: { ...base, status: 'posting', startedAt: '2026-11-20T10:01:00.000Z' } as ReviewPublishReceipt }
    await wait(300)
    set(next)
    return message(next)
  }
  if (input.operation === 'next') {
    const next = { ...state, advanced: true }
    set(next)
    return message(next)
  }
  if (input.operation === 'redo' && state.receipt?.status === 'failed') {
    await wait(600)
    // Strips what the server's `attemptBase` strips.
    const { error: _e, retryable: _r, failure: _f, redoHeadSha, staleComments: _s, headMoved: _h, staleUnsure: _u, ...base } = state.receipt
    const next = { ...state, receipt: { ...base, status: 'redone', newHeadSha: redoHeadSha ?? HEAD_SHA } as ReviewPublishReceipt }
    set(next)
    return message(next)
  }
  return undefined
}

/** The task card's last Post, for its status poll. */
let taskPost: (TaskReviewPublication & { receipt: Extract<ReviewPublishReceipt, { status: 'posting' }> }) | undefined

const TASK_PROJECT = 'widget'
const TASK_RUN = 'run-demo-104'

/** The same card in a task's thread, its publish stored on the run (#2818). */
function TaskBox({ data, receipt, id }: { data: ReviewCardData; receipt: ReceiptData; id: string }) {
  const requestId = `ask-${id}`
  const answer = data.initialReviewAnswer ?? ANSWER
  const publication: TaskReviewPublication = { answer, preview: data.preview, receipt: designReceipt(data, receipt) }
  const run = {
    id: TASK_RUN, title: 'Review acme/widget#104', workflow: 'quick-task', task: 'Review acme/widget#104', status: 'waiting',
    createdAt: '2026-11-20T08:00:00.000Z', tokensUsed: 0, archived: false, runner: 'claude', steps: [],
    asks: [{ requestId, askedAt: '2026-11-20T09:00:00.000Z', cardId: 'publish-review', questions: baseQuestion, preview: data.preview, reviewPublication: publication }],
  } as unknown as ApiRun
  return (
    <ProjectScopeContext.Provider value={{ projectId: TASK_PROJECT, apiBase: `/api/v1/p/${TASK_PROJECT}` }}>
      <div className="p-3">
        <AskCard ask={{ kind: 'ask', id: requestId, questions: baseQuestion, resolved: false, preview: data.preview }} run={run} />
      </div>
    </ProjectScopeContext.Provider>
  )
}

/** Revise answers here: the goal's redo restarts the review; a task's Revise continues its run, its Post starts posting. */
async function reviewCardApi({ method, path, body }: DesignApiRequest, context: DesignApiContext): Promise<unknown> {
  const { wait } = context
  const task = new RegExp(`^/runs/${TASK_RUN}/(messages|review-receipts/[^/]+)$`).exec(path)
  if (method === 'POST' && task) {
    await wait(300)
    if (task[1] === 'messages') return { ok: true }
    const input = body as { operation: string; answer?: string; preview?: QuestionPreview }
    // The card polls `check` every 3s while posting: the first poll finds it posted.
    if (input.operation === 'check' && taskPost) {
      const posted: ReviewPublishReceipt = { ...taskPost.receipt, status: 'posted', reviewUrl: `${PR_URL}#pullrequestreview-2`, submittedAt: '2026-11-20T10:05:03.000Z' }
      return { publication: { ...taskPost, receipt: posted } }
    }
    if (input.operation !== 'submit' || !input.answer) return undefined
    const posting: Extract<ReviewPublishReceipt, { status: 'posting' }> = {
      status: 'posting', action: parsePreviewKept(input.answer)?.state ?? 'comment', prNumber: PR_NUMBER, prUrl: PR_URL,
      commentCount: parsePreviewKept(input.answer)?.kept.filter((item) => item !== REVIEW_BODY_DRAFT).length ?? 0,
      headSha: HEAD_SHA, attemptId: ATTEMPT_ID, startedAt: '2026-11-20T10:05:00.000Z', report: REPORT_KEY,
    }
    taskPost = { answer: input.answer, ...(input.preview ? { preview: input.preview } : {}), receipt: posting }
    return { publication: taskPost }
  }
  const goal = /^(?:\/workspace)?\/managers\/design-manager\/goals\/design-goal\/review-receipts\/([^/]+)$/.exec(path)
  if (method === 'POST' && goal) return goalReceiptApi(decodeURIComponent(goal[1]!), body, context)
  return undefined
}

export default defineScenarios<ReviewCardData>({
  component: 'ReviewPublishCard',
  tags: ['card', 'diff', 'button'],
  widths: [375, 768, 1280],
  themes: ['dark', 'light'],
  controls: {
    schema: reviewCardDataSchema,
    seed: (qc, data) => {
      const head = data.headMoved ? MOVED_SHA : HEAD_SHA
      seedMergeHead(qc, head)
      seedReviewThreads(qc, data.threads === 'sample' ? sampleThreads : { available: true, prUrl: PR_URL, headSha: head, threads: [] })
    },
    render: (data, { scenarioId }) => {
      const id = `card-${scenarioId}`
      const box = data.surface === 'task' && data.receipt ? <TaskBox data={data} receipt={data.receipt} id={id} />
        : data.receipt ? <ReceiptBox data={data} receipt={data.receipt} id={id} /> : <GoalBox data={data} id={id} />
      return data.expandDetails ? <ExpandDetailsOnMount>{box}</ExpandDetailsOnMount> : box
    },
  },
  api: reviewCardApi,
  scenarios: [
    {
      id: 'single-version-comment',
      label: 'Single version · 1 nit · Comment',
      group: 'Picking items',
      data: {
        ...baseCard,
        skipAction: true,
        preview: {
          ...singlePreview,
          summary: 'Looks clean; one small naming nit in parser.ts.',
          recommendation: { state: 'comment', reason: 'Only a minor naming nit.' },
        },
      },
    },
    {
      id: 'multi-version-mixed',
      label: 'Multi-version (v1–v3) · mixed severities · collapsed threads',
      group: 'Picking items',
      seed: () =>
        seedVersions(`${OWNER}:design-review:multi-v3`, [
          { ...multiVersionPreview, body: 'Initial draft review body (v1).', items: mixedItems.slice(0, 1) },
          { ...multiVersionPreview, body: 'Revised draft review body (v2).', items: mixedItems.slice(0, 2) },
          multiVersionPreview,
        ]),
      data: { ...baseCard, threads: 'sample', versionKey: 'design-review:multi-v3', skipAction: true },
    },
    {
      id: 'earlier-threads-expanded',
      label: 'Earlier review threads expanded',
      group: 'Picking items',
      data: { ...baseCard, threads: 'sample', expandDetails: true },
    },
    {
      id: 'partial-selection-state-override',
      label: 'Partial selection (1 of 3) · user picked Approve over Comment',
      group: 'Picking items',
      data: { ...baseCard, initialReviewAnswer: 'Post selected\nPost items: p1 · skip: p2, p3 · state: approve · body: keep' },
    },
    {
      id: 'none-selected-approve',
      label: 'None selected · body skipped · bodyless Approve',
      group: 'Picking items',
      data: { ...baseCard, initialReviewAnswer: 'Post selected\nPost items: none · skip: p1, p2, p3 · state: approve · body: skip' },
    },
    {
      id: 'zero-items-approve',
      label: '0 inline items · Approve recommendation',
      group: 'Edge content',
      data: {
        ...baseCard,
        preview: {
          kind: 'review',
          summary: 'No issues found; parser tests cover edge cases.',
          recommendation: { state: 'approve', reason: 'All edge cases and tests look solid.' },
          body: 'Reviewed the parser changes and unit tests — everything looks clean and ready to merge.',
          items: [],
          prUrl: PR_URL,
          reviewHeadSha: HEAD_SHA,
          report: REPORT_KEY,
          links: defaultLinks,
        },
      },
    },
    {
      id: 'empty-body-request-changes-long-paths',
      label: 'Empty body · Request changes · long truncating paths',
      group: 'Edge content',
      data: {
        ...baseCard,
        preview: {
          kind: 'review',
          summary: 'Two blocking issues in the streaming tokenizer adapter.',
          recommendation: {
            state: 'request-changes',
            reason: 'Partial UTF-8 bytes are dropped at stream end and lack a regression test.',
          },
          items: longPathItems,
          prUrl: PR_URL,
          reviewHeadSha: HEAD_SHA,
          report: REPORT_KEY,
          links: defaultLinks,
        },
      },
    },
    {
      id: 'head-moved-stale',
      label: 'Head commit moved (stale review warning)',
      group: 'Warnings & errors',
      data: { ...baseCard, headMoved: true },
    },
    {
      id: 'posting-pending',
      label: 'Posting / pending state',
      group: 'Posting',
      data: { ...baseCard, preview: singlePreview, receipt: { state: 'posting', staleCount: 1 } },
    },
    {
      id: 'publish-error',
      label: 'Publish error / refusal',
      group: 'Warnings & errors',
      data: {
        ...baseCard,
        preview: singlePreview,
        receipt: { state: 'refused', staleCount: 1, error: 'GitHub refused the review: the token cannot review this repository.' },
      },
    },
    {
      id: 'goal-stale-comments',
      label: 'Nothing posted · 2 comments no longer match the diff · Revise',
      group: 'Stale comments',
      data: { ...baseCard, headMoved: true, skipAction: true, receipt: { state: 'stale', staleCount: 2 } },
    },
    {
      id: 'stale-comments-github-422',
      label: 'Nothing posted · GitHub could not resolve a line (422) · Revise',
      group: 'Stale comments',
      data: { ...baseCard, receipt: { state: 'github-422', staleCount: 3 } },
    },
    {
      id: 'stale-one-same-head',
      label: 'Nothing posted · 1 comment no longer matches · same head · Revise',
      group: 'Stale comments',
      data: { ...baseCard, receipt: { state: 'stale', staleCount: 1 } },
    },
    {
      id: 'task-stale-comments',
      label: 'Task thread · nothing posted · 2 comments no longer match · Revise',
      group: 'Stale comments',
      data: { ...baseCard, headMoved: true, surface: 'task', receipt: { state: 'stale', staleCount: 2 } },
    },
    {
      id: 'already-recorded-on-github',
      label: 'Already recorded: review is on GitHub',
      group: 'Already recorded',
      data: { ...baseCard, preview: singlePreview, receipt: { state: 'unsure', staleCount: 1, check: 'posted', autoCheck: true } },
    },
    {
      id: 'already-recorded-not-on-github',
      label: 'Already recorded: no review on GitHub',
      group: 'Already recorded',
      data: { ...baseCard, preview: singlePreview, receipt: { state: 'not-posted', staleCount: 1 } },
    },
    {
      id: 'already-recorded-head-moved',
      label: 'Already recorded: PR head moved',
      group: 'Already recorded',
      data: { ...baseCard, preview: singlePreview, headMoved: true, receipt: { state: 'moved', staleCount: 1 } },
    },
    {
      id: 'check-status-in-progress',
      label: 'Check status in progress',
      group: 'Already recorded',
      data: { ...baseCard, preview: singlePreview, receipt: { state: 'unsure', staleCount: 1, check: 'pending', autoCheck: true } },
    },
    {
      id: 'check-status-result',
      label: 'Check status result',
      group: 'Already recorded',
      data: { ...baseCard, preview: singlePreview, receipt: { state: 'unsure', staleCount: 1, check: 'unchanged', autoCheck: true } },
    },
    {
      id: 'stale-comments-revising',
      label: 'Review restarted at the new head',
      group: 'Stale comments',
      data: { ...baseCard, headMoved: true, receipt: { state: 'revising', staleCount: 2 } },
    },
  ],
})
