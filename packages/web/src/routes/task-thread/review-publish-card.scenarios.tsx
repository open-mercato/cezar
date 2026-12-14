import {
  questionPreviewSchema,
  type GithubPrMergeStateResponse,
  type GithubReviewThreads,
  type QuestionPreview,
  staleCommentsMessage,
  type ReviewPublishReceipt,
} from '@open-mercato/cezar-api-client'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { z } from 'zod'

import { queryKeys } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { GoalScopeContext } from '@/routes/new-view/goal/goal-panel'
import type { Decision } from '@/routes/new-view/goal/goal-reply'
import { GoalReplyLine } from '@/routes/new-view/goal/goal-reply-line'
import { continueExistingPrRun } from '@/routes/new-view/pr-task-reuse'

import { defineScenarios, type DesignApiContext, type DesignApiRequest } from '../../../design/types'
import { AskForm } from './ask-card'
import { staleDraftsOf } from './ask-preview'

const PR_NUMBER = 104
const PR_URL = `https://github.com/acme/widgets/pull/${PR_NUMBER}`
const REPORT_KEY = 'widgets/run-demo-104'
const HEAD_SHA = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567'
const MOVED_SHA = '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432'

const baseQuestion = [
  {
    id: 'publish-review',
    header: `#${PR_NUMBER} review`,
    question: `Post the review of acme/widgets#${PR_NUMBER} to GitHub?`,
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

const noopDelivery = {
  mode: 'live' as const,
  isPending: false,
  send: async () => undefined,
}

const noopRevise = {
  askId: 'review-pr-104',
  send: async () => undefined,
}

/** The task thread's Revise: the review task's continue, answered by the fake server. */
const taskRevise = {
  askId: 'review-pr-104',
  send: (text: string) => continueExistingPrRun(DESIGN_PROJECT, DESIGN_RUN, text),
}

const skipButton = (
  <Button type="button" variant="ghost" size="sm">
    Skip
  </Button>
)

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

/** What a scenario controls: the preview plus the card's surroundings (threads, head, delivery). */
const reviewCardDataSchema = z.object({
  preview: questionPreviewSchema,
  /** Earlier review threads on the PR: none, or two synthetic ones. */
  threads: z.enum(['none', 'sample']),
  /** The PR head moved after the review was drafted (stale-review warning). */
  headMoved: z.boolean(),
  delivery: z.object({ isPending: z.boolean(), error: z.string().optional() }),
  /** A previous answer to restore, e.g. a partial selection. */
  initialReviewAnswer: z.string().optional(),
  /** Versions key; the scenario seeds the versions it shows. */
  versionKey: z.string().optional(),
  /** Open every `<details>` (earlier threads, diff hunks) on mount. */
  expandDetails: z.boolean(),
  skipAction: z.boolean(),
  /** Where the card sits: the goal view's whole reply box, or the task thread's card. */
  surface: z.enum(['goal', 'task']),
  /**
   * The publish receipt on the card (PR #2818): selected comments that no longer match the diff, the
   * same after GitHub's 422 "Line could not be resolved", or the re-review restarted on the same card.
   */
  receipt: z.object({
    state: z.enum(['stale', 'github-422', 'revising']),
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
  delivery: { isPending: false },
  expandDetails: false,
  skipAction: false,
  surface: 'goal',
}

const RECEIPT_KEY = ['design-review-receipt'] as const
const DESIGN_PROJECT = 'widgets'
const DESIGN_RUN = 'run-demo-104'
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
  // GitHub's 422 names no comment, so every selected one is a suspect.
  const stale = receipt.state === 'github-422' ? staleLabels(data.preview, items.length) : staleLabels(data.preview, receipt.staleCount)
  const moved = data.headMoved ? ' The pull request changed since this review.' : ''
  return {
    // The pre-post check always refuses; only GitHub's 422 on a moved head is classed 'moved'.
    ...base, status: 'failed', failure: receipt.state === 'github-422' && data.headMoved ? 'moved' : 'refused', retryable: true,
    redoHeadSha: data.headMoved ? MOVED_SHA : HEAD_SHA, staleComments: stale, ...(data.headMoved ? { headMoved: true as const } : {}),
    error: receipt.state === 'github-422'
      ? `GitHub could not resolve the line of a selected comment (one of ${stale.join(', ')}).${moved} Nothing was posted.`
      : staleCommentsMessage(stale, data.headMoved),
  }
}

const ANSWER = 'Post selected\nPost items: p1, p2, p3 · state: comment · body: keep'
const noop = async () => undefined

/** The goal view's reply box, whole: label and pager, the question, the drafts, the actions and the composer. */
function GoalBox({ data, receipt, id }: { data: ReviewCardData; receipt?: ReviewPublishReceipt | undefined; id: string }) {
  const decision = {
    id, seq: 1, at: '2026-11-20T09:00:00.000Z', kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [],
    ask: { id: `ask-${id}`, questions: baseQuestion, preview: data.preview },
    ...(receipt ? { reviewPublishReceipt: receipt, askAnswer: ANSWER } : {}),
  } as unknown as Decision
  return (
    <GoalScopeContext.Provider value={{ workspaceId: 'design-manager', goalId: 'design-goal' }}>
      <GoalReplyLine decision={decision} position={1} total={2} movable onPrev={() => undefined} onNext={() => undefined} tasks={[]} ownerId="design-manager"
        onDecide={noop} onAnswerSplit={noop} onAnswerAsk={noop} onSkipAsk={data.skipAction ? noop : undefined} onSend={noop} />
    </GoalScopeContext.Provider>
  )
}

/** The card once a publish left a receipt: stale comments show in the card itself (#2818). */
function ReceiptCard({ data, receipt, scenarioId }: { data: ReviewCardData; receipt: ReceiptData; scenarioId: string }) {
  const initial = designReceipt(data, receipt)
  const id = `card-${scenarioId}`
  // The fake server's redo answer lands here, as the goal's refetch would land it.
  // Keyed by the receipt itself, so a control edit shows the edited receipt.
  const shown = useQuery({ queryKey: [...RECEIPT_KEY, id, JSON.stringify(initial)], queryFn: () => initial, initialData: initial, staleTime: Infinity }).data
  if (data.surface === 'goal') return <GoalBox data={data} receipt={shown} id={id} />
  return (
    <AskForm ownerId={`design-review-${scenarioId}`} asker="The agent is asking" delivery={noopDelivery} revise={taskRevise}
      initialReviewAnswer={ANSWER} rereviewAskId="review-pr-104"
      staleDrafts={shown.status === 'failed' ? staleDraftsOf(shown) : undefined}
      ask={{ id: `ask-${scenarioId}`, questions: baseQuestion, preview: data.preview }} />
  )
}

/** Revise answers here: the task's continue is accepted, and the goal's redo restarts the review. */
async function reviewCardApi({ method, path }: DesignApiRequest, { queryClient, wait }: DesignApiContext): Promise<unknown> {
  if (method === 'POST' && path === `/runs/${DESIGN_RUN}/messages`) {
    await wait(500)
    return { delivered: true }
  }
  const redo = /^(?:\/workspace)?\/managers\/design-manager\/goals\/design-goal\/review-receipts\/([^/]+)$/.exec(path)
  if (method !== 'POST' || !redo) return undefined
  // Only the clicked card's receipt: every other cell keeps its own state.
  const messageId = decodeURIComponent(redo[1]!)
  const clicked = queryClient.getQueriesData<ReviewPublishReceipt>({ queryKey: [...RECEIPT_KEY, messageId] })
    .find(([, receipt]) => receipt?.status === 'failed')
  if (!clicked || clicked[1]?.status !== 'failed') return undefined
  await wait(600)
  const { error: _e, retryable: _r, failure: _f, redoHeadSha, staleComments: _s, headMoved: _h, ...base } = clicked[1]
  const redone: ReviewPublishReceipt = { ...base, status: 'redone', newHeadSha: redoHeadSha ?? HEAD_SHA }
  queryClient.setQueryData(clicked[0], redone)
  return { message: { id: messageId, kind: 'assistant', reviewPublishReceipt: redone } }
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
      if (data.receipt) return <ReceiptCard data={data} receipt={data.receipt} scenarioId={scenarioId} />
      const form = data.surface === 'goal' ? <GoalBox data={data} id={`card-${scenarioId}`} /> : (
        <AskForm
          ownerId={`design-review-${scenarioId}`}
          {...(data.versionKey ? { versionKey: data.versionKey } : {})}
          asker="The agent is asking"
          delivery={{ ...noopDelivery, isPending: data.delivery.isPending, ...(data.delivery.error ? { error: data.delivery.error } : {}) }}
          revise={noopRevise}
          {...(data.skipAction ? { extraActions: skipButton } : {})}
          {...(data.initialReviewAnswer ? { initialReviewAnswer: data.initialReviewAnswer } : {})}
          ask={{ id: `ask-${scenarioId}`, questions: baseQuestion, preview: data.preview }}
        />
      )
      return data.expandDetails ? <ExpandDetailsOnMount>{form}</ExpandDetailsOnMount> : form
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
        seedVersions('design-review:multi-v3', [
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
      data: { ...baseCard, preview: singlePreview, delivery: { isPending: true } },
    },
    {
      id: 'publish-error',
      label: 'Publish error / refusal',
      group: 'Warnings & errors',
      data: {
        ...baseCard,
        preview: singlePreview,
        delivery: { isPending: false, error: 'GitHub rejected the review: line 84 is no longer part of the pull request diff.' },
      },
    },
    {
      id: 'goal-stale-comments',
      label: 'Goal view · nothing posted · 2 comments no longer match the diff · Revise',
      group: 'Stale comments',
      data: { ...baseCard, headMoved: true, skipAction: true, receipt: { state: 'stale', staleCount: 2 } },
    },
    {
      id: 'stale-comments-revise',
      label: 'Task thread · nothing posted · 2 comments no longer match the diff · Revise',
      group: 'Stale comments',
      data: { ...baseCard, headMoved: true, surface: 'task', receipt: { state: 'stale', staleCount: 2 } },
    },
    {
      id: 'stale-comments-github-422',
      label: 'Goal view · GitHub could not resolve a line (422) · Revise',
      group: 'Stale comments',
      data: { ...baseCard, receipt: { state: 'github-422', staleCount: 3 } },
    },
    {
      id: 'task-stale-one',
      label: 'Task thread · 1 comment no longer matches · Revise',
      group: 'Stale comments',
      data: { ...baseCard, headMoved: true, surface: 'task', receipt: { state: 'stale', staleCount: 1 } },
    },
    {
      id: 'stale-comments-revising',
      label: 'Goal view · review restarted at the new head',
      group: 'Stale comments',
      data: { ...baseCard, headMoved: true, receipt: { state: 'revising', staleCount: 2 } },
    },
  ],
})
