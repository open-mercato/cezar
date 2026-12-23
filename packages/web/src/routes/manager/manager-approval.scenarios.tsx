import type { GithubPrMergeStateResponse, ManagerMessage } from '@open-mercato/cezar-api-client'
import { type QueryClient, useQuery } from '@tanstack/react-query'
import { z } from 'zod'

import { decideManagerAction } from '@/api/managers'
import { queryKeys, workspaceQueryKeys } from '@/api/queries'

import { defineScenarios, type DesignApiContext, type DesignApiRequest } from '../../../design/types'
import { ActionCard } from './manager-approval'

// Synthetic fixtures only: a made-up repository, pull request and task.
const MANAGER_ID = 'design-manager'
const PROJECT_ID = 'acme-widget'
const ACTION_ID = 'merge-card-1'
const PINNED = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const LIVE = 'f0e1d2c3b4a5968778695a4b3c2d1e0f98765432'
const SHORT_TITLE = 'Add keyboard navigation to the command list'
const LONG_TITLE = 'Rework the command list so keyboard navigation, type-ahead search, grouped sections and the recently used shelf all share one focus model across desktop and phone layouts'

const dataSchema = z.object({
  state: z.enum(['pending', 'running', 'done', 'rejected', 'dismissed', 'failed']),
  number: z.number().int().positive(),
  titleLength: z.enum(['short', 'long', 'none']),
  method: z.enum(['squash', 'merge', 'rebase', 'repository-default']),
  /** Where the PR head is now, against the sha the card pinned. */
  head: z.enum(['as-proposed', 'new-commits', 'rewritten', 'latest-at-merge']),
  newCommits: z.number().int().nonnegative(),
  /** The manager's reason line. */
  reason: z.string(),
  /** The outcome sentence once the card left pending (the server's own wording). */
  result: z.string(),
  mergeOutcome: z.enum(['none', 'merged', 'already-merged', 'queued']),
  /** GitHub's refusal of the last merge attempt: the card stays pending with Retry merge. */
  mergeError: z.string(),
  /** The PR chip's status. */
  prStatus: z.enum(['ready', 'checks-failing', 'checks-pending', 'review-required', 'changes-requested', 'draft', 'merged', 'closed']),
  conflicts: z.boolean(),
  /** The card waits to re-arm once GitHub reports the PR mergeable again (`conflictRearm`). */
  rearmAfterConflicts: z.boolean(),
  /** A task that opened the PR, shown in the Tasks row. */
  withTask: z.boolean(),
  /** What Merge does in the preview: merge, merge past branch rules, or GitHub refuses. */
  approveOutcome: z.enum(['merged', 'bypassed', 'refused', 'queued']),
})
type Data = z.infer<typeof dataSchema>

const base: Data = {
  state: 'pending',
  number: 12841,
  titleLength: 'short',
  method: 'squash',
  head: 'as-proposed',
  newCommits: 2,
  reason: 'Checks are green and the review is approved; this closes the keyboard navigation goal.',
  result: '',
  mergeOutcome: 'none',
  mergeError: '',
  prStatus: 'ready',
  conflicts: false,
  rearmAfterConflicts: false,
  withTask: true,
  approveOutcome: 'merged',
}

const MESSAGE_KEY = ['design', 'merge-card', 'message'] as const
const DATA_KEY = ['design', 'merge-card', 'data'] as const
const prUrl = (n: number) => `https://github.com/acme/widget/pull/${n}`
const titleOf = (data: Data) => (data.titleLength === 'long' ? LONG_TITLE : data.titleLength === 'none' ? undefined : SHORT_TITLE)

type ActionMessage = Extract<ManagerMessage, { kind: 'action' }>

function messageOf(data: Data): ActionMessage {
  const title = titleOf(data)
  return {
    id: ACTION_ID,
    seq: 1,
    at: '2026-12-01T10:00:00Z',
    kind: 'action',
    action: {
      type: 'merge-pr',
      projectId: PROJECT_ID,
      number: data.number,
      ...(title ? { title } : {}),
      ...(data.method === 'repository-default' ? {} : { method: data.method }),
      ...(data.head === 'latest-at-merge' ? {} : { headSha: PINNED }),
      prUrl: prUrl(data.number),
    },
    proposedAt: '2026-12-01T10:00:00Z',
    ...(data.reason ? { reason: data.reason } : {}),
    status: data.state,
    ...(data.result ? { result: data.result } : {}),
    ...(data.mergeOutcome === 'none' ? {} : { mergeOutcome: data.mergeOutcome }),
    ...(data.mergeError ? { mergeError: { reason: data.mergeError, at: '2026-12-01T10:05:00Z' } } : {}),
    ...(data.rearmAfterConflicts ? { conflictRearm: { headSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678', retryMode: 'approved' as const } } : {}),
  } as ActionMessage
}

function headOf(data: Data): GithubPrMergeStateResponse {
  const moved = data.head === 'new-commits' || data.head === 'rewritten'
  return {
    available: true,
    mergeState: {
      number: data.number,
      title: titleOf(data) ?? 'Untitled',
      url: prUrl(data.number),
      state: data.prStatus === 'merged' ? 'merged' : data.prStatus === 'closed' ? 'closed' : 'open',
      isDraft: data.prStatus === 'draft',
      headRef: 'feat/command-list-keys',
      baseRef: 'main',
      headSha: moved ? LIVE : PINNED,
      mergeable: data.conflicts ? 'conflicting' : 'mergeable',
      reviewDecision: 'approved',
      checks: [],
      checksTier: 'detailed',
      methods: ['squash', 'merge', 'rebase'],
      defaultMethod: 'squash',
      eligibility: 'ready',
      blockers: [],
      canMerge: true,
      canOverride: false,
    },
    ...(data.head === 'new-commits' ? { newCommits: data.newCommits } : {}),
    ...(data.head === 'rewritten' ? { rewritten: true as const } : {}),
  }
}

function seedAll(queryClient: QueryClient, data: Data) {
  queryClient.setQueryData(DATA_KEY, data)
  queryClient.setQueryData(MESSAGE_KEY, messageOf(data))
  queryClient.setQueryData(workspaceQueryKeys.projects, { projects: [{ id: PROJECT_ID, name: 'widget', root: '/work/widget', repoUrl: 'https://github.com/acme/widget', status: 'ok' }] })
  queryClient.setQueryData(workspaceQueryKeys.uiState, {})
  queryClient.setQueryData(['workspace', 'managers', 'list'], { managers: [{ id: MANAGER_ID, name: 'Release desk' }] })
  queryClient.setQueryData(workspaceQueryKeys.runsIndex, runsIndexOf(data))
  queryClient.setQueryData(queryKeys.githubRefStatus(PROJECT_ID, [data.number], []), refStatusOf(data))
  if (data.head !== 'latest-at-merge') queryClient.setQueryData(['merge-card-head', PROJECT_ID, data.number, PINNED], headOf(data))
}

const refStatusOf = (data: Data) => ({ available: true, prs: { [data.number]: data.prStatus }, issues: {}, ...(data.conflicts ? { conflicts: [data.number] } : {}) })

const runsIndexOf = (data: Data) => ({
  runs: data.withTask
    ? [{ projectId: PROJECT_ID, id: 'run-design-1', title: 'Keyboard navigation for the command list', status: 'review', archived: false, createdAt: '2026-11-30T09:00:00Z', pullRequestUrl: prUrl(data.number), prNumber: data.number }]
    : [],
  referenceStatuses: {},
  perProjectLimit: 200,
  truncated: [],
})

/** What Merge, Don’t merge and Dismiss do in the preview: "Merging…" ~1.2 s, then the outcome the controls pick. */
async function mergeCardApi({ method, path, body }: DesignApiRequest, { queryClient, wait }: DesignApiContext): Promise<unknown> {
  const data = queryClient.getQueryData<Data>(DATA_KEY)
  const message = queryClient.getQueryData<ActionMessage>(MESSAGE_KEY)
  if (!data || !message || message.action.type !== 'merge-pr') return undefined
  const n = message.action.number
  if (method === 'GET') {
    await wait(250)
    if (path === '/projects') return queryClient.getQueryData(workspaceQueryKeys.projects)
    if (path === '/workspace/runs-index') return runsIndexOf(data)
    if (path === '/github/ref-status') return refStatusOf(data)
    if (path === `/github/prs/${n}/merge-state`) return headOf(data)
    return undefined
  }
  if (method !== 'POST' || !path.endsWith(`/actions/${ACTION_ID}/decision`)) return undefined
  const input = body as { decision: 'approve' | 'reject' | 'dismiss'; mergeMethod?: string; onlyIfStale?: boolean }
  // The card's own stale check: the PR is still open, so nothing changes.
  if (input.onlyIfStale) return { ok: true }
  const set = (next: Partial<ActionMessage>) => queryClient.setQueryData<ActionMessage>(MESSAGE_KEY, (prev) => (prev ? { ...prev, ...next } as ActionMessage : prev))
  if (input.decision === 'reject') {
    await wait(400)
    set({ status: 'rejected', result: `Not merged: you declined #${n}` })
    return { ok: true }
  }
  if (input.decision === 'dismiss') {
    await wait(400)
    set({ status: 'dismissed', result: 'Dismissed' })
    return { ok: true }
  }
  set({ status: 'running', mergeError: undefined })
  await wait(1200)
  if (data.approveOutcome === 'refused') {
    set({ status: 'pending', mergeError: { reason: 'Required status check “unit-tests” is failing.', at: '2026-12-01T10:06:00Z' } })
    return { ok: true }
  }
  if (data.approveOutcome === 'queued') {
    set({ status: 'done', mergeOutcome: 'queued', result: `#${n} is in GitHub’s merge queue` })
    return { ok: true }
  }
  const result = data.approveOutcome === 'bypassed'
    ? `Merged #${n} (bypassed branch rules: review required; required check “unit-tests” failing, merge commit 9c1d2e3)`
    : `Merged #${n} (merge commit 9c1d2e3)`
  set({ status: 'done', mergeOutcome: 'merged', result })
  return { ok: true }
}

/** The card as the manager chat renders it, reading its message from the cache the fake server updates. */
function MergeCardPreview() {
  const { data: message } = useQuery<ActionMessage>({ queryKey: MESSAGE_KEY, queryFn: () => new Promise(() => {}) })
  if (!message) return null
  return (
    <div className="max-w-2xl">
      <ActionCard
        origin={{ id: MANAGER_ID, name: 'Release desk' }}
        message={message}
        onDecide={(actionId, decision, opts) => decideManagerAction(MANAGER_ID, actionId, decision, opts)}
      />
    </div>
  )
}

export default defineScenarios<Data>({
  component: 'ManagerMergeCard',
  tags: ['card', 'chat', 'button', 'select'],
  widths: [375, 768, 1280],
  themes: ['dark', 'light'],
  api: mergeCardApi,
  controls: {
    schema: dataSchema,
    seed: seedAll,
    render: () => <MergeCardPreview />,
  },
  scenarios: [
    { id: 'pending', label: 'Waiting for approval', group: 'Waiting', data: base },
    { id: 'long-title', label: 'Long title, no method, no task', group: 'Waiting', data: { ...base, titleLength: 'long', method: 'repository-default', withTask: false, head: 'latest-at-merge' } },

    { id: 'head-moved', label: 'New commits since proposal', group: 'Needs a look', data: { ...base, head: 'new-commits', newCommits: 3 } },
    { id: 'head-rewritten', label: 'Branch rewritten since proposal', group: 'Needs a look', data: { ...base, head: 'rewritten' } },
    { id: 'conflicts', label: 'Conflicts with main', group: 'Needs a look', data: { ...base, conflicts: true, reason: 'Ready once the conflict in the command list is resolved.' } },
    { id: 'blocked-conflicts', label: 'Blocked: conflicts after a sibling merge', group: 'Needs a look', data: { ...base, conflicts: true, mergeError: 'Blocked: conflicts', reason: 'Another pull request merged into the same base first.' } },
    { id: 'draft', label: 'Draft pull request', group: 'Needs a look', data: { ...base, prStatus: 'draft', reason: 'Proposed early so you can merge as soon as it leaves draft.' } },
    { id: 'merging', label: 'Merging…', group: 'Merging', data: { ...base, state: 'running' } },
    { id: 'queued', label: 'Queued to merge', group: 'Merging', data: { ...base, state: 'done', mergeOutcome: 'queued', result: '#12841 is in GitHub’s merge queue' } },
    {
      id: 'merged',
      label: 'Merged as proposed',
      group: 'Merged',
      data: { ...base, state: 'done', mergeOutcome: 'merged', prStatus: 'merged', result: 'Merged #12841 (merge commit 9c1d2e3)' },
    },
    {
      id: 'merged-bypassed-rules',
      label: 'Merged past branch rules',
      group: 'Merged',
      data: {
        ...base,
        state: 'done',
        mergeOutcome: 'merged',
        prStatus: 'merged',
        reason: 'You allowed merging without a review for this goal; the flaky check is tracked separately.',
        result: 'Merged #12841 (bypassed branch rules: review required; required check “unit-tests” failing, merge commit 9c1d2e3)',
      },
    },
    {
      id: 'merged-automatically',
      label: 'Merged automatically',
      group: 'Merged',
      data: { ...base, state: 'done', mergeOutcome: 'merged', prStatus: 'merged', reason: 'Merges are automatic for this goal.', result: 'Merged #12841 automatically' },
    },
    {
      id: 'auto-merge-fell-back',
      label: 'Couldn’t merge automatically',
      group: 'Failed',
      data: {
        ...base,
        prStatus: 'checks-failing',
        reason: 'Couldn’t merge automatically: required check “unit-tests” is failing. It waits for your approval here.',
        approveOutcome: 'refused',
      },
    },
    {
      id: 'merge-refused',
      label: 'Merge refused by GitHub',
      group: 'Failed',
      data: { ...base, prStatus: 'checks-failing', mergeError: 'Required status check “unit-tests” is failing.', approveOutcome: 'refused' },
    },
    {
      id: 'merge-refused-conflicts',
      label: 'Approved merge refused for conflicts',
      group: 'Failed',
      data: { ...base, conflicts: true, mergeError: 'Merge conflict: resolve the conflicts before merging.', rearmAfterConflicts: true, approveOutcome: 'refused' },
    },
    {
      id: 'merge-failed',
      label: 'Merge failed',
      group: 'Failed',
      data: { ...base, state: 'failed', result: 'GitHub did not confirm the merge.' },
    },
    { id: 'declined', label: 'Declined', group: 'Closed', data: { ...base, state: 'rejected', result: 'Not merged: you declined #12841' } },
    { id: 'dismissed', label: 'Dismissed (merged elsewhere)', group: 'Closed', data: { ...base, state: 'dismissed', prStatus: 'merged', result: '#12841 was already merged' } },
  ],
})
