import { ReferenceChip } from '@/components/reference-chip'
import { runTitle } from '@/lib/task-groups'
import { ownedTaskPr } from '@/lib/tasks-table'
import type { HeaderGitSlot } from '@/routes/task-git/header-git-slot'
import { GitActions } from '@/routes/task-git/git-toolbar'

import { headerGitStep } from './header-git-step'

/**
 * The new view's header git button (spec 2026-12-11-chat-first-task-view § 1): the next git step
 * as a split button, and the task's PR chip once it has one. Rendered by the run header through
 * `HeaderGitSlotContext`, from the header's own `useRunGitStep`.
 */
export const HeaderGitButton: HeaderGitSlot = ({ run, git }) => {
  const step = headerGitStep(run.status, git.action, git.state)
  const pr = ownedTaskPr(run)
  const running = run.status === 'running' || run.status === 'queued'
  if (running || (!step.action && !pr)) return null
  return (
    <span data-slot="header-git" className="inline-flex items-center gap-2">
      {pr ? (
        <ReferenceChip reference={{ kind: 'PR', ...pr }} taskTitle={runTitle(run)} className="h-6" />
      ) : null}
      <GitActions
        action={step.action}
        pending={git.pending}
        variant={pr ? 'outline' : 'primary'}
        onAction={(id) => {
          if (step.combined && id === 'create-pr') git.pushThenCreatePr(false)
          else git.onAction(id)
        }}
      />
    </span>
  )
}
