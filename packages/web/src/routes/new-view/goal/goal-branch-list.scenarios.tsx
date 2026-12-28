import type { GoalTaskEntry, ReferenceStatus } from '@open-mercato/cezar-api-client'

import { DESIGN_PROJECT, referenceStatusApi, seedReferenceStatuses } from '@/components/reference-chip.scenarios'
import { ReferenceStatusProvider } from '@/components/reference-status'

import { defineScenarios } from '../../../../design/types'
import { GoalBranchList } from './goal-branch-list'

const at = (minute: number) => `2026-12-04T09:${String(minute).padStart(2, '0')}:00.000Z`
const task = (runId: string, extra: Partial<GoalTaskEntry> = {}): GoalTaskEntry => ({
  projectId: DESIGN_PROJECT, runId, linkedAt: at(0), title: 'Speed up the widget parser', status: 'review', taskState: 'waiting_on_you',
  workflow: 'quick-task', lastActivityAt: at(1), createdAt: at(0), branch: `cez/${runId}`, hasBranchChanges: true, fromMessageIds: ['m1'], ...extra,
})
const PRS = [20101, 20103, 20105, 20107, 20109]
const STATUS: Record<number, ReferenceStatus> = { 20101: 'ready', 20103: 'checks-failing', 20105: 'merged', 20107: 'closed', 20109: 'review-required' }

const LIVE = [
  task('a1', { prNumber: 20101, branch: 'cez/widget-parser' }),
  task('b2', { title: 'Add tokenizer benchmarks', status: 'running', taskState: 'in_progress', branch: 'cez/tokenizer-bench' }),
  task('c3', { title: 'Fix the gadget export crash', prNumber: 20103, branch: 'cez/gadget-crash' }),
]
const CLOSED = [
  task('d4', { title: 'Document the widget API', status: 'done', taskState: 'done', prNumber: 20105, branch: 'cez/widget-docs' }),
  task('e5', { title: 'Try a tokenizer rewrite', status: 'done', taskState: 'done', prNumber: 20107, branch: 'cez/tokenizer-rewrite' }),
]

function List({ tasks, open }: { tasks: GoalTaskEntry[]; open?: string }) {
  const prStatuses = new Map(tasks.flatMap((entry) => entry.prNumber && STATUS[entry.prNumber] ? [[`${entry.projectId}#${entry.prNumber}`, STATUS[entry.prNumber]!] as const] : []))
  return (
    <ReferenceStatusProvider projectId={DESIGN_PROJECT} requests={PRS.map((number) => ({ projectId: DESIGN_PROJECT, kind: 'PR' as const, number }))}>
      <div className="max-w-sm p-2">
        <GoalBranchList
          tasks={tasks}
          workspaceId="acme"
          goalId="goal-1"
          prStatuses={prStatuses}
          open={open}
          otherGoals={[{ id: 'goal-2', title: 'Gadget exporter' }]}
          onMove={() => {}}
          onClosed={() => {}}
          onGoToMessage={() => {}}
        />
      </div>
    </ReferenceStatusProvider>
  )
}

const seed = (queryClient: Parameters<typeof seedReferenceStatuses>[0]) => seedReferenceStatuses(queryClient, DESIGN_PROJECT, PRS)

export default defineScenarios({
  component: 'GoalBranchList',
  tags: ['list', 'status', 'menu'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  api: referenceStatusApi,
  scenarios: [
    { id: 'branches', label: 'Open branches, Closed folded', group: 'Branches', seed, render: () => <List tasks={[...LIVE, ...CLOSED]} /> },
    { id: 'open-row', label: 'The open branch', group: 'Branches', seed, render: () => <List tasks={[...LIVE, ...CLOSED]} open={`${DESIGN_PROJECT}/a1`} /> },
    { id: 'no-pr', label: 'Branches without a PR', group: 'Branches', seed, render: () => <List tasks={[LIVE[1]!, task('f6', { title: 'Tidy the widget logs', branch: 'cez/widget-logs' })]} /> },
    {
      id: 'continued', label: 'Continued after its PR merged', group: 'Branches', seed,
      render: () => <List tasks={[
        task('g7', { title: 'Polish the widget cache', status: 'running', taskState: 'in_progress', prNumber: 20105, prStatus: 'merged', branch: 'fix/widget-cache', lastActivityAt: at(9) }),
        task('h8', { title: 'Harden the gadget import', prNumber: 20101, branch: 'fix/gadget-import', earlierPrs: [{ number: 20107, status: 'closed' }], lastActivityAt: at(8) }),
        ...CLOSED,
      ]} />,
    },
    { id: 'closed-open', label: 'A closed branch open beside the chat', group: 'Closed', seed, render: () => <List tasks={[...LIVE, ...CLOSED]} open={`${DESIGN_PROJECT}/d4`} /> },
    { id: 'all-closed', label: 'Only closed branches', group: 'Closed', seed, render: () => <List tasks={CLOSED} /> },
  ],
})
