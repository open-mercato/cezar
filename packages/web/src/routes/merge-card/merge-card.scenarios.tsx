import type { QueryClient } from '@tanstack/react-query'
import { useState } from 'react'
import type { GithubPrPeople } from '@open-mercato/cezar-api-client'

import { DESIGN_PROJECT, referenceStatusApi, seedReferenceStatuses } from '@/components/reference-chip.scenarios'

import { defineScenarios } from '../../../design/types'
import { NewViewPhoneProvider } from '../new-view/new-view-shell'
import type { GoalTask } from '../new-view/goal/goal-data'
import { GoalScopeContext } from '../new-view/goal/goal-panel'
import type { Decision } from '../new-view/goal/goal-reply'
import { GoalReplyLine } from '../new-view/goal/goal-reply-line'
import type { StackEntry } from './merge-card-model'

// Synthetic pull requests, titles and reasons only.
const PR = 20101
const at = '2026-12-04T09:00:00.000Z'
const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const TITLES = ['Show widget runs as timed rows', 'Cache gadget thumbnails', 'Retry flaky sprocket uploads', 'Rename the doohickey setting', 'Trim the gizmo log', 'Bump the widget parser', 'Add a sprocket health check', 'Draft: gadget export']

const merge = (extra: Record<string, unknown> = {}, number = PR): Decision => ({
  id: `merge-${number}`, seq: 1, at, kind: 'action', status: 'pending',
  reason: 'Two reviews approved, every finding fixed, CI green at a1b2c3d.',
  action: { type: 'merge-pr', projectId: DESIGN_PROJECT, number, title: TITLES[(number - PR) % TITLES.length], method: 'squash', headSha: HEAD },
  ...extra,
}) as unknown as Decision
const task = {
  projectId: DESIGN_PROJECT, runId: 'a1', linkedAt: at, title: TITLES[0], status: 'review', taskState: 'waiting_on_you',
  workflow: 'quick-task', lastActivityAt: at, createdAt: at, prNumber: PR, prUrl: `https://example.test/acme/widget/pull/${PR}`,
} as GoalTask

type Check = { name: string; state: 'passing' | 'failing' | 'pending'; required: boolean }
const check = (name: string, state: Check['state']): Check => ({ name, state, required: true })
const GREEN = [check('build', 'passing'), check('unit', 'passing'), check('lint', 'passing'), check('e2e', 'passing')]

const by = (login: string, state: GithubPrPeople['reviewers'][number]['state']) => ({ login, state })
const label = (name: string, color: string) => ({ name, color })
const TEAM = { login: 'widget-team', team: true as const, state: 'waiting' as const }
const PEOPLE: GithubPrPeople = {
  author: { login: 'mira-dev' },
  reviewers: [by('ola-k', 'approved'), by('sam-w', 'approved')],
  labels: [label('feature', '4f9d69'), label('ui', '5b8def'), label('goal chat', 'c06bd6'), label('backport 1.4', '8a93a3')],
}
const MANY: Partial<GithubPrPeople> = {
  reviewers: [by('juno-r', 'waiting'), TEAM, by('teo-lin', 'commented'), by('ola-k', 'approved'), by('sam-w', 'approved'), by('ada-b', 'approved'), by('kit-m', 'approved')],
  labels: [...PEOPLE.labels, label('needs docs', 'd9a441'), label('priority: high', 'd65f5f'), label('size: L', '7f8ea3'), label('area: widgets', '3fa7a0'), label('area: gadgets', '3fa7a0'), label('a11y checked', '5b8def'), label('design approved', 'c06bd6'), label('needs a release note before the next cut', 'd9a441'), label('telemetry', '8a93a3'), label('phone', '4f9d69'), label('desktop', '4f9d69'), label('qa passed', '4f9d69')],
}

/** Seeds the card's GitHub reads: the merge state and, for a moved head, the comparison. */
const state = (patch: Record<string, unknown> = {}, head?: { headSha: string; newCommits?: number; rewritten?: true }, numbers: number[] = [PR], pr = PR, people: Partial<GithubPrPeople> = {}) => (client: QueryClient) => {
  seedReferenceStatuses(client, DESIGN_PROJECT, numbers)
  client.setQueryData(['merge-card-state', DESIGN_PROJECT, pr], {
    available: true,
    people: { ...PEOPLE, ...people },
    mergeState: {
      number: pr, title: TITLES[0], url: `https://example.test/acme/widget/pull/${pr}`, state: 'open', isDraft: false, mergeable: 'mergeable', baseRef: 'main', headRef: 'widget-rows', headSha: HEAD,
      reviewDecision: 'approved', checks: GREEN, checksTier: 'full', methods: ['squash', 'merge', 'rebase'], defaultMethod: 'squash', pushable: true, ...patch,
    },
  })
  client.setQueryData(['merge-card-head', DESIGN_PROJECT, pr, HEAD], {
    available: true,
    ...(head?.newCommits !== undefined ? { newCommits: head.newCommits } : {}),
    ...(head?.rewritten ? { rewritten: true } : {}),
    mergeState: { number: PR, title: TITLES[0], url: task.prUrl, state: 'open', headSha: head?.headSha ?? HEAD },
  })
}

const stack = (count: number): StackEntry[] => Array.from({ length: count }, (_, index) => ({
  id: `merge-${PR + index}`, kind: 'merge', projectId: DESIGN_PROJECT, number: PR + index, title: TITLES[index % TITLES.length], headSha: HEAD,
}))

/** A queue steps for real: ‹ ›, ←/→, the dots and the list; Skip drops a card and the next one takes its place. */
function Card({ decision: first, queue, chat = true }: { decision: Decision; queue?: { count: number; position: number }; chat?: boolean }) {
  const [cards, setCards] = useState(() => (queue ? stack(queue.count) : []))
  const [at, setAt] = useState((queue?.position ?? 1) - 1)
  const entry = cards[at]
  const decision = entry?.kind === 'merge' && entry.id !== first.id ? merge({}, entry.number) : first
  const step = (by: number) => setAt((now) => (now + by + cards.length) % cards.length)
  const skip = () => {
    if (!queue) return
    setCards((now) => now.filter((card) => card.id !== decision.id))
    setAt((now) => (now >= cards.length - 1 ? 0 : now))
  }
  return (
    <NewViewPhoneProvider value={false}>
      <GoalScopeContext.Provider value={{ workspaceId: 'acme', goalId: 'goal-1' }}>
        <div className="mx-auto w-full max-w-3xl p-2">
          <GoalReplyLine decision={decision} position={at + 1} total={queue ? cards.length : 1} tasks={[task]} ownerId="acme" draftKey="design:chat" replyDraftKey={`design:${decision.id}`}
            {...(queue ? { stack: cards, onPrev: () => step(-1), onNext: () => step(1), onJump: (id: string) => setAt(cards.findIndex((card) => card.id === id)) } : {})}
            {...(chat ? { onChat: async () => undefined } : {})}
            onDecide={() => new Promise(() => {})} onAnswerSplit={async () => undefined} onAnswerAsk={async () => undefined}
            onSkipAsk={skip} onSend={async () => undefined} />
        </div>
      </GoalScopeContext.Provider>
    </NewViewPhoneProvider>
  )
}

const folded = (id: string, seed: (client: QueryClient) => void) => (client: QueryClient) => {
  seed(client)
  localStorage.setItem(`cez-goal-question-folded:${id}`, '1')
}
// The PR whose chip fixture reads the same state as the card.
const live = (pr: number, patch: Record<string, unknown> = {}, people?: Partial<GithubPrPeople>) => state(patch, undefined, [pr], pr, people)
const peopled = (people: Partial<GithubPrPeople>, patch: Record<string, unknown> = {}) => state(patch, undefined, [PR], PR, people)
// The chip fixtures read this PR as conflicting, so the card's own read and the chip agree.
const CONFLICTED = 20109
const conflicted = (patch: Record<string, unknown> = {}) => state({ mergeable: 'conflicting', ...patch }, undefined, [CONFLICTED], CONFLICTED)
const resolving = { projectId: DESIGN_PROJECT, runId: 'resolve-1', startedAt: at, continued: true }

export default defineScenarios({
  component: 'MergeCard',
  tags: ['card', 'button', 'status', 'list'],
  widths: [375, 1280],
  themes: ['dark'],
  api: referenceStatusApi,
  scenarios: [
    { id: 'ready', label: 'Ready to merge', group: 'Ready', seed: state(), render: () => <Card decision={merge()} /> },
    { id: 'folded', label: 'Folded, composer free', group: 'Ready', seed: folded(`merge-${PR}`, state()), render: () => <Card decision={merge()} /> },
    { id: 'long', label: 'Long title', group: 'Ready', seed: state(), render: () => <Card decision={merge({
      reason: 'Two reviews approved and every finding was fixed; the widget rows now keep their order, their timings and their labels when the list refreshes.',
      action: { type: 'merge-pr', projectId: DESIGN_PROJECT, number: PR, title: 'Show widget runs as timed rows, keep their order when the list refreshes, and explain a missing timing instead of hiding the row', method: 'squash', headSha: HEAD },
    })} /> },
    { id: 'one-reviewer', label: 'One reviewer', group: 'People', seed: peopled({ reviewers: [by('ola-k', 'approved')], labels: [label('ui', '5b8def')] }), render: () => <Card decision={merge()} /> },
    { id: 'many-people', label: '7 reviewers, 16 labels', group: 'People', seed: peopled(MANY), render: () => <Card decision={merge()} /> },
    { id: 'no-people', label: 'No reviewers, no labels', group: 'People', seed: peopled({ reviewers: [], labels: [] }, { reviewDecision: 'not-required' }), render: () => <Card decision={merge()} /> },
    { id: 'long-names', label: 'Long nicknames', group: 'People', seed: peopled({ author: { login: 'the-widget-workshop-contributor' }, reviewers: [by('gadget-room-night-shift-reviewer', 'approved')] }), render: () => <Card decision={merge()} /> },
    { id: 'checks-running', label: 'Checks running', group: 'Waiting', seed: live(20102, { checks: [check('build', 'passing'), check('unit', 'pending'), check('e2e', 'pending')] }), render: () => <Card decision={merge({}, 20102)} /> },
    { id: 'review-required', label: 'Review required', group: 'Waiting', seed: live(20104, { reviewDecision: 'review-required' }, { reviewers: [TEAM, by('ola-k', 'commented')] }), render: () => <Card decision={merge({}, 20104)} /> },
    { id: 'checks-failing', label: 'A check failing', group: 'Blocked', seed: live(20103, { checks: [check('build', 'passing'), check('e2e', 'failing')] }), render: () => <Card decision={merge({}, 20103)} /> },
    { id: 'moved', label: 'New commits since', group: 'Blocked', seed: state({ headSha: 'f'.repeat(40) }, { headSha: 'f'.repeat(40), newCommits: 3 }), render: () => <Card decision={merge()} /> },
    { id: 'draft', label: 'Draft', group: 'Blocked', seed: live(20106, { isDraft: true }), render: () => <Card decision={merge({}, 20106)} /> },
    { id: 'changes-requested', label: 'Changes requested', group: 'Blocked', seed: live(20108, { reviewDecision: 'changes-requested' }, { reviewers: [by('sam-w', 'changes-requested'), by('ola-k', 'approved')] }), render: () => <Card decision={merge({}, 20108)} /> },
    { id: 'refused', label: 'GitHub refused', group: 'Blocked', seed: state(), render: () => <Card decision={merge({ mergeError: { reason: 'Blocked: a review is required.', at } })} /> },
    { id: 'conflict', label: 'Conflicts', group: 'Conflicts', seed: conflicted(), render: () => <Card decision={merge({}, CONFLICTED)} /> },
    { id: 'resolving', label: 'Resolving', group: 'Conflicts', seed: conflicted(), render: () => <Card decision={merge({ resolveConflicts: resolving }, CONFLICTED)} /> },
    { id: 'fork', label: 'Fork, author must fix', group: 'Conflicts', seed: conflicted({ pushable: false }), render: () => <Card decision={merge({}, CONFLICTED)} /> },
    { id: 'merging', label: 'Merging', group: 'Merging & results', seed: state(), render: () => <Card decision={merge({ status: 'running' })} /> },
    { id: 'folded-merged', label: 'Merged, folded', group: 'Merging & results', seed: folded('merge-20105', live(20105)), render: () => <Card decision={merge({ status: 'done', result: `Merged #20105 into main.` }, 20105)} /> },
    { id: 'merged', label: 'Merged', group: 'Merging & results', seed: live(20105), render: () => <Card decision={merge({ status: 'done', result: `Merged #20105 into main.` }, 20105)} /> },
    { id: 'queued', label: 'In the merge queue', group: 'Merging & results', seed: state(), render: () => <Card decision={merge({ status: 'done', mergeOutcome: 'queued', result: `#${PR} is in GitHub’s merge queue.` })} /> },
    { id: 'queue-3', label: 'Three in a row', group: 'Queue', seed: state({}, undefined, [PR, PR + 1, PR + 2]), render: () => <Card decision={merge()} queue={{ count: 3, position: 1 }} /> },
    { id: 'queue-50', label: 'Fifty in a row', group: 'Queue', seed: state({}, undefined, [PR, PR + 1, PR + 2, PR + 3, PR + 4, PR + 5, PR + 6, PR + 7]), render: () => <Card decision={merge()} queue={{ count: 50, position: 1 }} /> },
    { id: 'queue-folded', label: 'Queue folded', group: 'Queue', seed: folded(`merge-${PR}`, state({}, undefined, [PR, PR + 1, PR + 2])), render: () => <Card decision={merge()} queue={{ count: 3, position: 1 }} /> },
  ],
})
