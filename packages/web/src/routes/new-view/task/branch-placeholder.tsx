import { GitBranchIcon, XIcon } from 'lucide-react'
import type { ReactNode } from 'react'

import { ReferenceChip } from '@/components/reference-chip'
import { Button } from '@/components/ui/button'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { TASK_STATE_META } from '@/lib/task-state'
import { cn } from '@/lib/utils'

import { TOOL_BAND } from '../layout-bands'
import type { BranchMode } from './branch-mode'

/**
 * An opening branch, drawn at once from the goal's own task summary (title, state, PR, branch)
 * while the task record and its tools load: the pane never waits on the server to show what the
 * row already said. The real strip replaces it in place, at the same height.
 */
export function BranchPlaceholder({ branch, notice }: { branch: BranchMode; notice?: ReactNode }) {
  const task = branch.summary
  if (!task) return null
  const title = task.title?.trim() || task.branch || 'Branch'
  return (
    <section data-slot="branch-placeholder" aria-busy="true" aria-label={`Opening ${title}`} className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div data-slot="branch-placeholder-strip" className={cn('flex shrink-0 items-center gap-2 border-b border-border bg-background px-3', TOOL_BAND)}>
        <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
          <span data-slot="branch-placeholder-title" className="min-w-0 truncate text-label font-medium text-foreground">{title}</span>
          <span data-slot="branch-placeholder-state" className="shrink-0 text-meta text-muted-foreground">{TASK_STATE_META[task.taskState].label}</span>
          {task.prNumber ? (
            <ReferenceChip
              reference={{ kind: 'PR', number: task.prNumber, ...(task.prUrl ? { url: task.prUrl } : {}) }}
              projectId={task.projectId}
              taskTitle={task.prTitle ?? task.title}
              {...(task.prStatus ? { status: task.prStatus } : {})}
              compact
              className="shrink-0 text-label"
            />
          ) : task.branch ? (
            <span data-slot="branch-placeholder-ref" className="inline-flex min-w-0 items-center gap-1 rounded-md border border-border px-1.5 py-0.5 font-mono text-meta text-foreground">
              <GitBranchIcon aria-hidden="true" className="size-3 shrink-0 opacity-75" />
              <span className="truncate">{task.branch}</span>
            </span>
          ) : null}
        </span>
        <span className="flex shrink-0 items-center gap-1">
          {branch.menu}
          <IconTooltip label="Close the branch (Esc)">
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Close the branch" data-action="close-pane" onClick={branch.onClose}>
              <XIcon aria-hidden="true" />
            </Button>
          </IconTooltip>
        </span>
      </div>
      <div className="min-h-0 flex-1">
        {notice ?? <p data-slot="branch-placeholder-loading" className="px-4 py-3 text-meta text-muted-foreground md:px-6"><span className="shimmer working-shimmer">Opening the branch…</span></p>}
      </div>
    </section>
  )
}
