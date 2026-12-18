import type { RunStatus } from '@open-mercato/cezar-api-client'

import {
  commitAction,
  commitAndPushAction,
  createPrAction,
  type GitAction,
  type GitActionState,
} from '@/lib/git-actions'

/** What the new view's header button shows (spec 2026-12-11-chat-first-task-view § 1). */
export interface HeaderGitStep {
  /** The button, with "More ways to…" as its alternatives. Null: no button. */
  action: GitAction | null
  /** The button reads "Create PR" but pushes first, then opens the PR. Its id stays
   *  `create-pr`, so the toolbar's button and pending labels apply unchanged. */
  combined: boolean
}

const NONE: HeaderGitStep = { action: null, combined: false }

/**
 * A projection of `gitActionPolicy`'s answer, never a second policy: before a PR exists the policy
 * says Create PR (which commits and pushes on its own); the header spells that same step in the
 * order the work moves — Commit and push, then Create PR (pushing first when needed) — and puts the
 * toolbar's other ways under ▾. With a PR, or any other step, the policy's step shows as it is.
 */
export function headerGitStep(status: RunStatus, policy: GitAction | null, state: GitActionState | null): HeaderGitStep {
  if (status === 'running' || status === 'queued') return NONE
  if (!policy) return NONE
  if (!state || state.prUrl || policy.id !== 'create-pr' || !policy.enabled) {
    if (policy.id !== 'commit-push' || !state) return { action: policy, combined: false }
    // With a PR: Commit and push, and plain Commit beside it.
    return { action: { ...policy, alternatives: [commitAction(state), ...(policy.alternatives ?? [])] }, combined: false }
  }
  const commitPush = commitAndPushAction(state)
  const create = createPrAction(state)
  const draft = create.alternatives?.find((alternative) => alternative.id === 'create-draft-pr')
  // The policy's own extras under its chevron (Update branch while behind), after the git steps.
  const extras = (policy.alternatives ?? []).filter((alternative) => alternative.id !== 'create-draft-pr')
  const ways = (primary: GitAction, combined: boolean): HeaderGitStep => {
    const all = [commitAction(state), commitPush, ...(draft ? [draft] : []), { ...create, alternatives: undefined }]
    return {
      action: { ...primary, alternatives: [...all.filter((way) => way.id !== primary.id), ...extras] },
      combined,
    }
  }
  if ((state.uncommitted ?? 0) > 0 && commitPush.id === 'commit-push' && commitPush.enabled) return ways(commitPush, false)
  // Committed but not (all) pushed — `null` is a branch that was never pushed.
  if (state.uncommitted !== undefined && state.unpushed !== 0 && state.unpushed !== undefined) {
    // Labelled plain "Create PR": the push it does first is implied.
    return ways({ id: 'create-pr', label: 'Create PR', enabled: true }, true)
  }
  return ways({ id: 'create-pr', label: 'Create PR', enabled: true }, false)
}
