import type { GoalTaskEntry } from '@open-mercato/cezar-api-client'

import { DESIGN_PROJECT, referenceStatusApi, seedReferenceStatuses } from '@/components/reference-chip.scenarios'
import { ReferenceStatusProvider } from '@/components/reference-status'

import { defineScenarios } from '../../../design/types'
import { BranchChipsContext, branchChipIndex, ChatBranchChips } from './chat-branch-chips'

const at = (minute: number) => `2026-12-04T09:${String(minute).padStart(2, '0')}:00.000Z`
const task = (runId: string, extra: Partial<GoalTaskEntry> = {}): GoalTaskEntry => ({
  projectId: DESIGN_PROJECT, runId, linkedAt: at(0), title: 'Speed up the widget parser', status: 'running', taskState: 'in_progress',
  workflow: 'quick-task', lastActivityAt: at(1), createdAt: at(0), fromMessageIds: ['m1'], branch: `cez/${runId}`, ...extra,
})
const PRS = [20101, 20102, 20103, 20105, 20109]

/** One user message and its branch chips, inside the goal chat's providers. */
function Message({ tasks, text, open, moved = [] }: { tasks: GoalTaskEntry[]; text: string; open?: string; moved?: GoalTaskEntry[] }) {
  const index = branchChipIndex(tasks, {
    workspaceId: 'acme',
    goalId: 'goal-1',
    otherGoals: [{ id: 'goal-2', title: 'Gadget exporter', tasks: moved }],
    messages: [{ id: 'm1', kind: 'user' }, { id: 'r1', kind: 'assistant', startedTasks: moved }],
  })
  return (
    <ReferenceStatusProvider projectId={DESIGN_PROJECT} requests={PRS.map((number) => ({ projectId: DESIGN_PROJECT, kind: 'PR' as const, number }))}>
      <BranchChipsContext.Provider value={{ index, open }}>
        <div className="max-w-xl p-4">
          <div className="ml-auto w-fit max-w-[85%] rounded-2xl bg-muted px-3 py-2 text-body">
            {text}
            <ChatBranchChips messageId="m1" />
          </div>
        </div>
      </BranchChipsContext.Provider>
    </ReferenceStatusProvider>
  )
}

const ASK = 'Make the widget parser faster and add benchmarks for the tokenizer.'

export default defineScenarios({
  component: 'ChatBranchChips',
  tags: ['chat', 'badge', 'status'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api: referenceStatusApi,
  scenarios: [
    {
      id: 'two-branches',
      label: 'A PR open and a branch still working',
      group: 'Branches',
      seed: (queryClient) => seedReferenceStatuses(queryClient, DESIGN_PROJECT, PRS),
      render: () => <Message text={ASK} tasks={[
        task('a1', { status: 'review', taskState: 'waiting_on_you', hasBranchChanges: true, prNumber: 20101, branch: 'cez/widget-parser' }),
        task('b2', { title: 'Add tokenizer benchmarks', hasBranchChanges: true, branch: 'cez/tokenizer-bench' }),
      ]} />,
    },
    { id: 'working', label: 'Working… before the first commit', group: 'Branches', render: () => <Message text={ASK} tasks={[task('a1')]} /> },
    {
      id: 'open',
      label: 'The open branch',
      group: 'Branches',
      seed: (queryClient) => seedReferenceStatuses(queryClient, DESIGN_PROJECT, PRS),
      render: () => <Message text={ASK} open={`${DESIGN_PROJECT}/a1`} tasks={[task('a1', { status: 'review', taskState: 'waiting_on_you', hasBranchChanges: true, prNumber: 20101, branch: 'cez/widget-parser' })]} />,
    },
    {
      id: 'pr-states',
      label: 'Merged, checks failing, conflicts',
      group: 'PR states',
      seed: (queryClient) => seedReferenceStatuses(queryClient, DESIGN_PROJECT, PRS),
      render: () => <Message text={ASK} tasks={[
        task('a1', { status: 'done', taskState: 'done', hasBranchChanges: true, prNumber: 20105, branch: 'cez/widget-parser' }),
        task('b2', { status: 'review', taskState: 'waiting_on_you', hasBranchChanges: true, prNumber: 20103, branch: 'cez/tokenizer-bench' }),
      ]} />,
    },
    {
      id: 'review',
      label: 'A review of a PR',
      group: 'PR states',
      render: () => <Message text="Review PR #20102 before I merge it." tasks={[task('rv', { workflow: 'review-pr', title: 'Review PR #20102', status: 'review', taskState: 'waiting_on_you', prNumber: 20102, hasBranchChanges: false })]} />,
    },
    {
      id: 'folded',
      label: 'Three or more fold behind +N',
      group: 'Many branches',
      seed: (queryClient) => seedReferenceStatuses(queryClient, DESIGN_PROJECT, PRS),
      render: () => <Message text={ASK} tasks={[
        task('a1', { status: 'review', taskState: 'waiting_on_you', hasBranchChanges: true, prNumber: 20101, branch: 'cez/widget-parser' }),
        task('b2', { title: 'Add tokenizer benchmarks', hasBranchChanges: true, branch: 'cez/tokenizer-bench', createdAt: at(2) }),
        task('c3', { title: 'Document the widget API', status: 'review', taskState: 'waiting_on_you', hasBranchChanges: true, branch: 'cez/widget-docs', createdAt: at(3) }),
      ]} />,
    },
    {
      id: 'gone',
      label: 'Archived and moved',
      group: 'Left the goal',
      render: () => <Message
        text={ASK}
        tasks={[task('a1', { archived: true, status: 'cancelled', taskState: 'cancelled' })]}
        moved={[task('moved', { title: 'Prototype the gadget exporter', fromMessageIds: undefined })]}
      />,
    },
  ],
})
