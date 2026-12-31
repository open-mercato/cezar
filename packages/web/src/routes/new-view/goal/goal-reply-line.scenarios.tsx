import type { ManagerAsk, QuestionItem } from '@open-mercato/cezar-api-client'
import { useState } from 'react'

import { questionKeys } from '@/api/questions'
import { DESIGN_PROJECT, referenceStatusApi, seedReferenceStatuses } from '@/components/reference-chip.scenarios'
import { PHONE_QUERY, useMediaQuery } from '@/lib/use-media-query'

import { defineScenarios } from '../../../../design/types'
import { NewViewPhoneProvider } from '../new-view-shell'
import type { GoalTask } from './goal-data'
import { stackEntries } from './goal-page'
import { GoalScopeContext } from './goal-panel'
import type { Decision } from './goal-reply'
import { GoalReplyLine } from './goal-reply-line'
import { reviewPeopleFixture } from './review-people.fixture'

// Synthetic pull request, task and reason only.
const PR = 20101
const PR_URL = `https://example.test/acme/widget/pull/${PR}`
const at = '2026-12-04T09:00:00.000Z'
const merge = (extra: Record<string, unknown> = {}): Decision => ({
  id: 'merge-card', seq: 1, at, kind: 'action', status: 'pending',
  reason: 'Two reviews approved, every finding fixed, CI green at a1b2c3d.',
  action: { type: 'merge-pr', projectId: DESIGN_PROJECT, number: PR, title: 'Show widget runs as timed rows in the gadget list', method: 'squash', headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678' },
  ...extra,
}) as unknown as Decision
const task = {
  projectId: DESIGN_PROJECT, runId: 'a1', linkedAt: at, title: 'Show widget runs as timed rows', status: 'review', taskState: 'waiting_on_you',
  workflow: 'quick-task', lastActivityAt: at, createdAt: at, prNumber: PR, prUrl: PR_URL,
} as GoalTask

function Card({ decision }: { decision: Decision }) {
  const phone = useMediaQuery(PHONE_QUERY)
  return (
    <NewViewPhoneProvider value={phone}>
      <GoalScopeContext.Provider value={{ workspaceId: 'acme', goalId: 'goal-1' }}>
        <div className="mx-auto w-full max-w-3xl p-2">
          <GoalReplyLine decision={decision} position={1} total={1} tasks={[task]} ownerId="acme" draftKey="design:merge-card"
            onDecide={() => new Promise(() => {})} onAnswerSplit={async () => undefined} onAnswerAsk={async () => undefined}
            onSkipAsk={() => undefined} onSend={async () => undefined} />
        </div>
      </GoalScopeContext.Provider>
    </NewViewPhoneProvider>
  )
}

const seed = (queryClient: Parameters<typeof seedReferenceStatuses>[0]) => seedReferenceStatuses(queryClient, DESIGN_PROJECT, [PR])

// A manager card relaying a review task's publishing question without the drafts attached.
const REVIEW_TASK = `${DESIGN_PROJECT}/review-1`
const relayed = (): Decision => ({
  id: 'review-card', seq: 2, at, kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [],
  ask: {
    about: [{ pr: PR }, { task: REVIEW_TASK }],
    questions: [{
      header: `PR ${PR}`,
      question: `What should happen with [[pr:${DESIGN_PROJECT}/${PR}]] and its review [[task:${REVIEW_TASK}]]?`,
      options: [{ label: 'Post the review' }, { label: 'Leave it', description: 'You handle it from the task directly.' }],
    }],
  },
}) as unknown as Decision
// The same question with the PR in `about` only and the review task named in the text.
const prOnly = (extra: Pick<ManagerAsk, 'draftsLookup' | 'preview'> = {}): Decision => ({
  id: 'review-card-pr', seq: 3, at, kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [],
  ask: {
    about: [{ pr: PR }],
    questions: [{
      header: String(PR),
      question: `What should happen with [[pr:${DESIGN_PROJECT}/${PR}]] and its review [[task:${REVIEW_TASK}]]?`,
      options: [{ label: 'Show the drafts' }, { label: 'Leave it', description: 'You handle it from the task directly.' }],
    }],
    ...extra,
  },
}) as unknown as Decision
const storedDrafts: QuestionItem = {
  key: `r:${DESIGN_PROJECT}:review-1:ask-1`, cardId: 'ask-1', askedAt: at, older: false,
  source: { kind: 'task', projectId: DESIGN_PROJECT, runId: 'review-1', title: 'Review the widget timer', status: 'waiting' },
  questions: [{ header: 'Publish', question: 'Post the review?', options: [{ label: 'Post' }, { label: 'Discard' }] }],
  preview: {
    kind: 'review', report: REVIEW_TASK, prUrl: PR_URL,
    summary: 'Two small findings, none blocking.',
    recommendation: { state: 'approve', reason: 'The timer change is covered by tests.' },
    items: [
      { id: 'first', file: 'src/widget-timer.ts', line: 18, severity: 'nit', body: 'Name the interval constant.' },
      { id: 'second', file: 'src/widget-timer.test.ts', line: 40, severity: 'nit', body: 'Also cover a zero interval.' },
    ],
  },
} as QuestionItem
const withQuestions = (open: QuestionItem[]) => (queryClient: Parameters<typeof seedReferenceStatuses>[0]) => {
  seed(queryClient)
  queryClient.setQueryData(questionKeys.all, { open, closed: [] })
}
const withPeople = (queryClient: Parameters<typeof seed>[0]) => {
  seed(queryClient)
  queryClient.setQueryData(['merge-card-state', DESIGN_PROJECT, PR], reviewPeopleFixture(PR, PR_URL))
}

const reviewQueue = ['Cache widget thumbnails', 'Update the widget guide', 'Handle an empty widget list', 'Add timer tests', 'Polish the widget toolbar'].map((title, index): Decision => ({
  id: `widget-review-${index}`, seq: index + 1, at, kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [],
  ask: {
    questions: [{ header: 'Publish', question: title, options: [{ label: 'Post selected' }] }],
    preview: {
      kind: 'review', prUrl: `https://github.com/example/widgets/pull/${PR + index}`,
      recommendation: { state: 'approve', reason: 'The widget examples cover the change.' }, items: [],
    },
  },
}))

function ReviewQueue() {
  const phone = useMediaQuery(PHONE_QUERY)
  const [index, setIndex] = useState(1)
  const decision = reviewQueue[index]!
  const step = (direction: 1 | -1) => setIndex((current) => (current + direction + reviewQueue.length) % reviewQueue.length)
  return (
    <NewViewPhoneProvider value={phone}>
      <GoalScopeContext.Provider value={{ workspaceId: 'acme', goalId: 'goal-1' }}>
        <div className="mx-auto w-full max-w-3xl p-2">
          <GoalReplyLine key={decision.id} decision={decision} position={index + 1} total={reviewQueue.length}
            stack={stackEntries(reviewQueue)} onPrev={() => step(-1)} onNext={() => step(1)}
            onJump={(id) => setIndex(reviewQueue.findIndex((entry) => entry.id === id))}
            tasks={[]} ownerId="acme" onDecide={async () => undefined} onAnswerSplit={async () => undefined}
            onAnswerAsk={async () => undefined} onSend={async () => undefined} />
        </div>
      </GoalScopeContext.Provider>
    </NewViewPhoneProvider>
  )
}

// One full review: a body, a finding with its hunk, an earlier thread and every receipt state.
const BOX_TITLES = ['widget parser split', 'cached widget thumbnails', 'empty widget list', 'streaming widget labels', 'widget timer tests']
const boxUrl = (index: number) => `https://github.com/example/widgets/pull/${4101 + index}`
const boxReview = (index: number): Extract<Decision, { kind: 'assistant' }> => ({
  id: `box-${index}`, seq: index + 1, at, kind: 'assistant', text: '', turn: 'chat', streaming: false, commands: [],
  ask: {
    about: [{ pr: 4101 + index }, { task: `${DESIGN_PROJECT}/box-${index}` }],
    questions: [{ header: 'Publish', question: `Post the review on the ${BOX_TITLES[index]}?`, options: [{ label: 'Post selected' }] }],
    preview: {
      kind: 'review', prUrl: boxUrl(index), report: `${DESIGN_PROJECT}/box-${index}`, reviewHeadSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      summary: '1 important issue, 1 suggestion and 1 nit in the parser.',
      recommendation: { state: 'request-changes', reason: 'Unclosed brackets can crash the parser.' },
      body: 'The parser split reads well and `parseToken()` stays small. Two things need a change before merging: nested groups have no depth limit, and `scanLine()` drops the last bytes of a file.',
      items: [
        { id: 'p1', file: 'src/widgets/parser.ts', line: 42, severity: 'important', body: 'Guard `parseToken()` against nested groups deeper than `maxDepth`; an unclosed bracket currently recurses until the call stack overflows.',
          hunk: "@@ -40,4 +40,5 @@ parseToken(input, depth = 0)\n   if (start < 0) return undefined\n-  return parseGroup(input.slice(start))\n+  const group = parseGroup(input.slice(start), depth + 1)\n+  return { start, group }\n }" },
        { id: 'p2', file: 'src/widgets/tokenizer.ts', line: 118, severity: 'suggestion', body: 'Reuse the scratch slice inside `scanLine()` to avoid an allocation per character on large files.' },
        { id: 'p3', file: 'src/widgets/format.ts', line: 19, severity: 'nit', body: 'Drop the unused `indent` default: every caller passes an explicit width.' },
      ],
    },
  },
})
const boxReceipt = (receipt: Record<string, unknown>): Decision => ({
  ...boxReview(0),
  askAnswer: 'Publish: Post selected\nPost items: p1, p2, p3 · state: request-changes · body: keep',
  reviewPublishReceipt: { action: 'request-changes', prNumber: 4101, prUrl: boxUrl(0), commentCount: 3, includesBody: true, startedAt: at, attemptId: '00000000-0000-4000-8000-000000004101', ...receipt },
}) as unknown as Decision
const failed = (receipt: Record<string, unknown>) => boxReceipt({ status: 'failed', retryable: true, ...receipt })
const boxSeed = (queryClient: Parameters<typeof seed>[0]) => {
  BOX_TITLES.forEach((_, index) => {
    const people = reviewPeopleFixture(4101 + index, boxUrl(index))
    if (people.available && people.people) people.people = { ...people.people, author: { login: 'ada-widget' }, labels: people.people.labels.slice(0, 3) }
    queryClient.setQueryData(['merge-card-state', DESIGN_PROJECT, 4101 + index], people)
    queryClient.setQueryData(['review-threads', `${DESIGN_PROJECT}/box-${index}`, boxUrl(index)], {
      available: true, prUrl: boxUrl(index), headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
      threads: [{ id: 't1', path: 'src/widgets/parser.ts', line: 12, originalLine: 12, resolved: false, outdated: false, canResolve: true, moreReplies: false,
        comments: [{ author: 'teo-lin', body: 'Name the depth limit.', fromPrAuthor: false }, { author: 'ada-widget', body: 'Done, it is `maxDepth` now.', fromPrAuthor: true }] }],
    })
  })
}

function ReviewBox({ first }: { first?: Decision }) {
  const phone = useMediaQuery(PHONE_QUERY)
  const [index, setIndex] = useState(0)
  const queue: Decision[] = BOX_TITLES.map((_, at) => (at === 0 && first ? first : boxReview(at)))
  const decision = queue[index]!
  const step = (direction: 1 | -1) => setIndex((current) => (current + direction + queue.length) % queue.length)
  return (
    <NewViewPhoneProvider value={phone}>
      <GoalScopeContext.Provider value={{ workspaceId: 'acme', goalId: 'goal-1' }}>
        <div className="mx-auto w-full max-w-[43.25rem] p-3 md:p-6">
          <GoalReplyLine key={decision.id} decision={decision} position={index + 1} total={queue.length} stack={stackEntries(queue)}
            onPrev={() => step(-1)} onNext={() => step(1)} onJump={(id) => setIndex(queue.findIndex((entry) => entry.id === id))}
            tasks={[]} ownerId="acme" dismissKey="r:sample:box:ask" onDecide={async () => undefined} onAnswerSplit={async () => undefined}
            onAnswerAsk={async () => undefined} onSkipAsk={() => undefined} onSend={async () => undefined} onChat={async () => undefined} />
        </div>
      </GoalScopeContext.Provider>
    </NewViewPhoneProvider>
  )
}

export default defineScenarios({
  component: 'GoalReplyLine',
  tags: ['card', 'button', 'form'],
  widths: [375, 1280],
  themes: ['dark'],
  api: referenceStatusApi,
  scenarios: [
    { id: 'merge', label: 'Merge proposed', group: 'Propose merge', seed, render: () => <Card decision={merge()} /> },
    { id: 'merging', label: 'Merging', group: 'Propose merge', seed, render: () => <Card decision={merge({ status: 'running' })} /> },
    { id: 'refused', label: 'GitHub refused', group: 'Propose merge', seed, render: () => <Card decision={merge({ mergeError: { reason: 'Blocked: a review is required.', at } })} /> },
    { id: 'review-known-drafts', label: 'Drafts cezar holds', group: 'Review card', seed: withQuestions([storedDrafts]), render: () => <Card decision={relayed()} /> },
    { id: 'review-pr-only-drafts', label: 'PR only, drafts found', group: 'Review card', seed, render: () => <Card decision={prOnly({ preview: storedDrafts.preview })} /> },
    { id: 'review-people', label: 'Long nickname, 7 reviewers and 16 labels', group: 'Review card', seed: withPeople, render: () => <Card decision={prOnly({ preview: storedDrafts.preview })} /> },
    { id: 'review-queue', label: 'Five reviews in the queue', group: 'Review card', render: () => <ReviewQueue /> },
    { id: 'box-ready', label: 'Ready to post', group: 'Review box', seed: boxSeed, render: () => <ReviewBox /> },
    { id: 'box-posting', label: 'Posting', group: 'Review box', seed: boxSeed, render: () => <ReviewBox first={boxReceipt({ status: 'posting' })} /> },
    { id: 'box-posted', label: 'Posted', group: 'Review box', seed: boxSeed, render: () => <ReviewBox first={boxReceipt({ status: 'posted', reviewUrl: `${boxUrl(0)}#pullrequestreview-1` })} /> },
    { id: 'box-refused', label: 'GitHub refused it', group: 'Review box', seed: boxSeed, render: () => <ReviewBox first={failed({ failure: 'transient', error: 'GitHub refused it: a review from this account is already pending.' })} /> },
    { id: 'box-moved', label: 'Head moved', group: 'Review box', seed: boxSeed, render: () => <ReviewBox first={failed({ failure: 'moved', redoHeadSha: 'b'.repeat(40), error: 'It has new commits since this review. Nothing was posted.' })} /> },
    { id: 'box-unsure', label: 'Not sure it was posted', group: 'Review box', seed: boxSeed, render: () => <ReviewBox first={failed({ retryable: false, error: 'This card could not confirm the post.' })} /> },
    { id: 'box-stale', label: 'A comment lost its line', group: 'Review box', seed: boxSeed, render: () => <ReviewBox first={failed({ headMoved: true, staleComments: ['src/widgets/parser.ts:42'], error: 'Line gone.' })} /> },
    { id: 'review-pr-only-no-drafts', label: 'PR only, no drafts', group: 'Review card', seed: withQuestions([]), render: () => <Card decision={prOnly()} /> },
    { id: 'review-pr-only-ambiguous', label: 'PR only, lookup gave up', group: 'Review card', seed: withQuestions([]), render: () => <Card decision={prOnly({ draftsLookup: 'ambiguous' })} /> },
    { id: 'review-no-drafts', label: 'No drafts yet', group: 'Review card', seed: withQuestions([]), render: () => <Card decision={relayed()} /> },
  ],
})
