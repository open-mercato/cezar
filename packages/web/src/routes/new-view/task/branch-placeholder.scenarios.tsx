import type { GoalTaskEntry } from '@open-mercato/cezar-api-client'
import { MoreHorizontalIcon } from 'lucide-react'

import { DESIGN_PROJECT, referenceStatusApi, seedReferenceStatuses } from '@/components/reference-chip.scenarios'
import { Button } from '@/components/ui/button'

import { defineScenarios } from '../../../../design/types'
import { BranchPlaceholder } from './branch-placeholder'

// Synthetic goal task summaries only.
const at = (minute: number) => `2026-12-04T09:${String(minute).padStart(2, '0')}:00.000Z`
const task = (extra: Partial<GoalTaskEntry> = {}): GoalTaskEntry => ({
  projectId: DESIGN_PROJECT, runId: 'a1', linkedAt: at(0), title: 'Speed up the widget parser', status: 'review', taskState: 'waiting_on_you',
  workflow: 'quick-task', lastActivityAt: at(1), createdAt: at(0), branch: 'cez/widget-parser', hasBranchChanges: true, ...extra,
})

const menu = (
  <Button type="button" variant="ghost" size="icon-sm" aria-label="Branch menu">
    <MoreHorizontalIcon aria-hidden="true" />
  </Button>
)

function Pane({ summary, notice }: { summary: GoalTaskEntry; notice?: string }) {
  return (
    <div className="flex h-64 border border-border">
      <BranchPlaceholder
        branch={{ onClose: () => {}, menu, summary }}
        {...(notice ? { notice: <p className="px-4 py-3 text-meta text-danger md:px-6">{notice}</p> } : {})}
      />
    </div>
  )
}

const seed = (queryClient: Parameters<typeof seedReferenceStatuses>[0]) => seedReferenceStatuses(queryClient, DESIGN_PROJECT, [20101])

export default defineScenarios({
  component: 'BranchPlaceholder',
  tags: ['header', 'status', 'badge'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api: referenceStatusApi,
  scenarios: [
    { id: 'with-pr', label: 'Opening a branch with a PR', group: 'Opening', seed, render: () => <Pane summary={task({ prNumber: 20101 })} /> },
    { id: 'branch-only', label: 'Opening a branch, no PR yet', group: 'Opening', render: () => <Pane summary={task()} /> },
    { id: 'running', label: 'Opening a running task', group: 'Opening', render: () => <Pane summary={task({ status: 'running', taskState: 'in_progress', title: 'Add tokenizer benchmarks', branch: 'cez/tokenizer-bench' })} /> },
    { id: 'untitled', label: 'No title: the branch names it', group: 'Opening', render: () => <Pane summary={task({ title: '' })} /> },
    { id: 'notice', label: 'The record failed to load', group: 'Notice', render: () => <Pane summary={task()} notice="Could not open this task. The server did not answer." /> },
  ],
})
