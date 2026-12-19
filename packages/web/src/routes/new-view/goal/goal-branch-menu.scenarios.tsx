import type { GoalTaskEntry } from '@open-mercato/cezar-api-client'

import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

import { defineScenarios } from '../../../../design/types'
import { BranchMenuItems, type GitAgent } from './goal-branch-menu'

const at = (minute: number) => `2026-12-04T09:${String(minute).padStart(2, '0')}:00.000Z`
const task = (extra: Partial<GoalTaskEntry> = {}): GoalTaskEntry => ({
  projectId: 'widget', runId: 'a1', linkedAt: at(0), title: 'Speed up the widget parser', status: 'review', taskState: 'waiting_on_you',
  workflow: 'quick-task', lastActivityAt: at(1), createdAt: at(0), branch: 'cez/widget-parser', hasBranchChanges: true, fromMessageIds: ['m1'], ...extra,
})
const GIT: GitAgent = { pending: false, send: () => {}, baseBranch: 'main' }

function Menu({ entry, phone = false, git = GIT }: { entry: GoalTaskEntry; phone?: boolean; git?: GitAgent }) {
  const props = {
    task: entry, workspaceId: 'acme', goalId: 'goal-1', open: false, onClosed: () => {}, otherGoals: [{ id: 'goal-2', title: 'Gadget exporter' }],
    onMove: () => {}, onGoToMessage: () => {}, close: () => {}, onDelete: () => {}, git, phone,
  }
  if (phone) {
    return (
      <div className="mx-auto max-w-sm rounded-t-2xl border border-border bg-popover px-2 pt-2 pb-2">
        <p className="truncate px-3 pt-2 pb-1.5 text-meta font-semibold text-foreground">{entry.title}</p>
        <BranchMenuItems {...props} />
      </div>
    )
  }
  return (
    <div className="flex h-[420px] justify-end p-4">
      <DropdownMenu open modal={false}>
        <DropdownMenuTrigger asChild><span className="size-6" /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-72 max-w-[calc(100vw-2rem)]">
          <BranchMenuItems {...props} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}

export default defineScenarios({
  component: 'GoalBranchMenu',
  tags: ['menu', 'button'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    { id: 'pr-open', label: 'A branch with an open PR', group: 'Desktop', render: () => <Menu entry={task({ prNumber: 20101, prStatus: 'open' })} /> },
    { id: 'no-pr', label: 'Commits, no PR yet', group: 'Desktop', render: () => <Menu entry={task()} /> },
    { id: 'working', label: 'Still working: Stop, git steps wait', group: 'Desktop', render: () => <Menu entry={task({ status: 'running', taskState: 'in_progress' })} /> },
    { id: 'no-message', label: 'Not started from a message', group: 'Desktop', render: () => <Menu entry={task({ fromMessageIds: undefined })} /> },
    { id: 'phone', label: 'Bottom sheet', group: 'Phone', render: () => <Menu phone entry={task({ prNumber: 20101, prStatus: 'open' })} /> },
    { id: 'phone-working', label: 'Bottom sheet, still working', group: 'Phone', render: () => <Menu phone entry={task({ status: 'running', taskState: 'in_progress' })} /> },
  ],
})
