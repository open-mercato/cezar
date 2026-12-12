import type { GithubPrMergeStateResponse, GithubReviewThreads, QuestionPreview } from '@open-mercato/cezar-api-client'
import type { QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, type ReactNode } from 'react'

import { queryKeys } from '@/api/queries'
import { Button } from '@/components/ui/button'

import { defineScenarios } from '../../../design/types'
import { AskForm } from './ask-card'

const PR_NUMBER = 104
const PR_URL = `https://github.com/acme/widgets/pull/${PR_NUMBER}`
const REPORT_KEY = 'widgets/run-demo-104'
const HEAD_SHA = '0a1b2c3d4e5f60718293a4b5c6d7e8f901234567'
const MOVED_SHA = '9f8e7d6c5b4a39281706f5e4d3c2b1a098765432'

const baseQuestion = [
  {
    id: 'publish-review',
    header: 'Publish',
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

export default defineScenarios({
  component: 'ReviewPublishCard',
  widths: [375, 768, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    {
      id: 'single-version-comment',
      label: 'Single version · 1 nit · Comment',
      seed: (qc) => {
        seedMergeHead(qc, HEAD_SHA)
        seedReviewThreads(qc, { available: true, prUrl: PR_URL, headSha: HEAD_SHA, threads: [] })
      },
      render: () => (
        <AskForm
          ownerId="design-review-single"
          asker="The agent is asking"
          delivery={noopDelivery}
          revise={noopRevise}
          extraActions={skipButton}
          ask={{
            id: 'ask-single',
            questions: baseQuestion,
            preview: {
              kind: 'review',
              summary: 'Looks clean; one small naming nit in parser.ts.',
              recommendation: { state: 'comment', reason: 'Only a minor naming nit.' },
              body: 'Clean change overall — left one small naming suggestion inline.',
              items: singleItem,
              prUrl: PR_URL,
              reviewHeadSha: HEAD_SHA,
              report: REPORT_KEY,
              links: defaultLinks,
            },
          }}
        />
      ),
    },
    {
      id: 'multi-version-mixed',
      label: 'Multi-version (v1–v3) · mixed severities · collapsed threads',
      seed: (qc) => {
        seedMergeHead(qc, HEAD_SHA)
        seedReviewThreads(qc, sampleThreads)
        seedVersions('design-review:multi-v3', [
          { ...multiVersionPreview, body: 'Initial draft review body (v1).', items: mixedItems.slice(0, 1) },
          { ...multiVersionPreview, body: 'Revised draft review body (v2).', items: mixedItems.slice(0, 2) },
          multiVersionPreview,
        ])
      },
      render: () => (
        <AskForm
          ownerId="design-review-multi"
          versionKey="design-review:multi-v3"
          asker="The agent is asking"
          delivery={noopDelivery}
          revise={noopRevise}
          extraActions={skipButton}
          ask={{
            id: 'ask-multi',
            questions: baseQuestion,
            preview: multiVersionPreview,
          }}
        />
      ),
    },
    {
      id: 'earlier-threads-expanded',
      label: 'Earlier review threads expanded',
      seed: (qc) => {
        seedMergeHead(qc, HEAD_SHA)
        seedReviewThreads(qc, sampleThreads)
      },
      wrap: (children) => <ExpandDetailsOnMount>{children}</ExpandDetailsOnMount>,
      render: () => (
        <AskForm
          ownerId="design-review-threads-open"
          asker="The agent is asking"
          delivery={noopDelivery}
          revise={noopRevise}
          ask={{
            id: 'ask-threads-open',
            questions: baseQuestion,
            preview: multiVersionPreview,
          }}
        />
      ),
    },
    {
      id: 'partial-selection-state-override',
      label: 'Partial selection (1 of 3) · user picked Approve over Comment',
      seed: (qc) => {
        seedMergeHead(qc, HEAD_SHA)
        seedReviewThreads(qc, { available: true, prUrl: PR_URL, headSha: HEAD_SHA, threads: [] })
      },
      render: () => (
        <AskForm
          ownerId="design-review-partial"
          asker="The agent is asking"
          delivery={noopDelivery}
          revise={noopRevise}
          initialReviewAnswer={'Post selected\nPost items: p1 · skip: p2, p3 · state: approve · body: keep'}
          ask={{
            id: 'ask-partial',
            questions: baseQuestion,
            preview: multiVersionPreview,
          }}
        />
      ),
    },
    {
      id: 'none-selected-approve',
      label: 'None selected · body skipped · bodyless Approve',
      seed: (qc) => {
        seedMergeHead(qc, HEAD_SHA)
        seedReviewThreads(qc, { available: true, prUrl: PR_URL, headSha: HEAD_SHA, threads: [] })
      },
      render: () => (
        <AskForm
          ownerId="design-review-none"
          asker="The agent is asking"
          delivery={noopDelivery}
          revise={noopRevise}
          initialReviewAnswer={'Post selected\nPost items: none · skip: p1, p2, p3 · state: approve · body: skip'}
          ask={{
            id: 'ask-none',
            questions: baseQuestion,
            preview: multiVersionPreview,
          }}
        />
      ),
    },
    {
      id: 'zero-items-approve',
      label: '0 inline items · Approve recommendation',
      seed: (qc) => {
        seedMergeHead(qc, HEAD_SHA)
        seedReviewThreads(qc, { available: true, prUrl: PR_URL, headSha: HEAD_SHA, threads: [] })
      },
      render: () => (
        <AskForm
          ownerId="design-review-zero"
          asker="The agent is asking"
          delivery={noopDelivery}
          revise={noopRevise}
          ask={{
            id: 'ask-zero',
            questions: baseQuestion,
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
          }}
        />
      ),
    },
    {
      id: 'empty-body-request-changes-long-paths',
      label: 'Empty body · Request changes · long truncating paths',
      seed: (qc) => {
        seedMergeHead(qc, HEAD_SHA)
        seedReviewThreads(qc, { available: true, prUrl: PR_URL, headSha: HEAD_SHA, threads: [] })
      },
      render: () => (
        <AskForm
          ownerId="design-review-empty-body"
          asker="The agent is asking"
          delivery={noopDelivery}
          revise={noopRevise}
          ask={{
            id: 'ask-empty-body',
            questions: baseQuestion,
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
          }}
        />
      ),
    },
    {
      id: 'head-moved-stale',
      label: 'Head commit moved (stale review warning)',
      seed: (qc) => {
        seedMergeHead(qc, MOVED_SHA)
        seedReviewThreads(qc, { available: true, prUrl: PR_URL, headSha: MOVED_SHA, threads: [] })
      },
      render: () => (
        <AskForm
          ownerId="design-review-stale-head"
          asker="The agent is asking"
          delivery={noopDelivery}
          revise={noopRevise}
          ask={{
            id: 'ask-stale-head',
            questions: baseQuestion,
            preview: multiVersionPreview,
          }}
        />
      ),
    },
    {
      id: 'posting-pending',
      label: 'Posting / pending state',
      seed: (qc) => {
        seedMergeHead(qc, HEAD_SHA)
        seedReviewThreads(qc, { available: true, prUrl: PR_URL, headSha: HEAD_SHA, threads: [] })
      },
      render: () => (
        <AskForm
          ownerId="design-review-pending"
          asker="The agent is asking"
          delivery={{ ...noopDelivery, isPending: true }}
          revise={noopRevise}
          ask={{
            id: 'ask-pending',
            questions: baseQuestion,
            preview: {
              kind: 'review',
              summary: '1 inline nit in parser.ts.',
              recommendation: { state: 'comment', reason: 'One minor naming suggestion.' },
              body: 'Clean change overall — left one small naming suggestion inline.',
              items: singleItem,
              prUrl: PR_URL,
              reviewHeadSha: HEAD_SHA,
              report: REPORT_KEY,
              links: defaultLinks,
            },
          }}
        />
      ),
    },
    {
      id: 'publish-error',
      label: 'Publish error / refusal',
      seed: (qc) => {
        seedMergeHead(qc, HEAD_SHA)
        seedReviewThreads(qc, { available: true, prUrl: PR_URL, headSha: HEAD_SHA, threads: [] })
      },
      render: () => (
        <AskForm
          ownerId="design-review-error"
          asker="The agent is asking"
          delivery={{
            ...noopDelivery,
            error: 'GitHub rejected the review: line 84 is no longer part of the pull request diff.',
          }}
          revise={noopRevise}
          ask={{
            id: 'ask-error',
            questions: baseQuestion,
            preview: {
              kind: 'review',
              summary: '1 inline nit in parser.ts.',
              recommendation: { state: 'comment', reason: 'One minor naming suggestion.' },
              body: 'Clean change overall — left one small naming suggestion inline.',
              items: singleItem,
              prUrl: PR_URL,
              reviewHeadSha: HEAD_SHA,
              report: REPORT_KEY,
              links: defaultLinks,
            },
          }}
        />
      ),
    },
  ],
})
