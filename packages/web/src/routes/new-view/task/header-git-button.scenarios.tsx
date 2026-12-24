import type { ApiRun } from '@open-mercato/cezar-api-client'

import { DESIGN_PROJECT, DESIGN_REPO, referenceStatusApi, seedReferenceStatuses } from '@/components/reference-chip.scenarios'
import { gitActionPolicy, type GitActionId, type GitActionState } from '@/lib/git-actions'
import type { RunGitStep } from '@/routes/task-git/run-git-step'

import { defineScenarios } from '../../../../design/types'
import { HeaderGitButton } from './header-git-button'

// Synthetic run and git state only.
const PR = 20101
const PR_URL = `${DESIGN_REPO}/pull/${PR}`
const at = '2026-12-04T09:00:00.000Z'

const runOf = (extra: Record<string, unknown> = {}): ApiRun =>
  ({
    id: 'run-design-git', title: 'Speed up the widget parser', task: 'Speed up the widget parser', workflow: 'quick-task',
    status: 'review', createdAt: at, lastActivityAt: at, tokensUsed: 0, archived: false, steps: [],
    branch: 'cez/widget-parser', worktreePath: '/tmp/design/widget-parser', ...extra,
  }) as unknown as ApiRun

const stateOf = (extra: Partial<GitActionState> = {}): GitActionState => ({
  status: 'review', hasWorktree: true, branch: 'cez/widget-parser', uncommitted: 3, unpushed: null, behind: 0, ahead: 2,
  remote: 'origin', forge: { kind: 'github', available: true }, ...extra,
})

const gitOf = (state: GitActionState, pending: GitActionId | null = null): RunGitStep => ({
  action: gitActionPolicy(state), pending, byAgent: true, onAction: () => {}, dialogs: null, commitOpen: false, state,
  pushThenCreatePr: () => {},
})

function Header({ run, state, pending }: { run: ApiRun; state: GitActionState; pending?: GitActionId }) {
  return (
    <div className="flex items-center justify-end gap-2 border-b border-border px-4 py-2">
      <span className="mr-auto truncate text-label font-medium text-foreground">Speed up the widget parser</span>
      <HeaderGitButton run={run} git={gitOf(state, pending ?? null)} />
    </div>
  )
}

const withPr = { pullRequestUrl: PR_URL }
const prState = (extra: Partial<GitActionState> = {}) => stateOf({ prUrl: PR_URL, uncommitted: 0, unpushed: 0, ...extra })
const seed = (queryClient: Parameters<typeof seedReferenceStatuses>[0]) => seedReferenceStatuses(queryClient, DESIGN_PROJECT, [PR])

export default defineScenarios({
  component: 'HeaderGitButton',
  tags: ['button', 'header', 'badge'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api: referenceStatusApi,
  scenarios: [
    { id: 'commit-push', label: 'Uncommitted work: Commit and push', group: 'No PR yet', render: () => <Header run={runOf()} state={stateOf()} /> },
    { id: 'create-pr', label: 'Committed, not pushed: Create PR', group: 'No PR yet', render: () => <Header run={runOf()} state={stateOf({ uncommitted: 0, unpushed: 2 })} /> },
    { id: 'pending', label: 'Create PR in flight', group: 'No PR yet', render: () => <Header run={runOf()} state={stateOf({ uncommitted: 0, unpushed: 2 })} pending="create-pr" /> },
    { id: 'pr-commit-push', label: 'PR open, new edits: Commit and push', group: 'With a PR', seed, render: () => <Header run={runOf(withPr)} state={prState({ uncommitted: 1 })} /> },
    { id: 'pr-fix', label: 'PR checks failing: Fix errors', group: 'With a PR', seed, render: () => <Header run={runOf(withPr)} state={prState({ prStatus: 'checks-failing' })} /> },
    { id: 'pr-only', label: 'PR open, nothing to do: chip alone', group: 'With a PR', seed, render: () => <Header run={runOf(withPr)} state={prState()} /> },
  ],
})
