import type { GoalTaskEntry } from '@open-mercato/cezar-api-client'
import { useEffect, useRef, useState } from 'react'

import { defineScenarios } from '../../../../design/types'
import { RoutineMarksProvider } from './goal-routine-marks'
import { GoalWorkingLine, type TaskActivityFeed, type TaskActivityStore } from './goal-working-line'

// Synthetic goal tasks and activity only.
const PROJECT = 'widget'
const at = (minute: number) => `2026-12-04T09:${String(minute).padStart(2, '0')}:00.000Z`
const task = (runId: string, title: string, extra: Partial<GoalTaskEntry> = {}): GoalTaskEntry => ({
  projectId: PROJECT, runId, linkedAt: at(0), title, status: 'running', taskState: 'in_progress',
  workflow: 'quick-task', lastActivityAt: at(1), createdAt: at(0), branch: `cez/${runId}`, ...extra,
})

const PARSER = task('widget-parser', 'Speed up the widget parser')
const BENCH = task('tokenizer-bench', 'Add tokenizer benchmarks')
const DOCS = task('widget-docs', 'Document the widget API', {
  status: 'queued', taskState: 'queued', queueWaitReason: { kind: 'parallel-slot', running: 4, limit: 4, scope: 'workspace' },
})
const LIMITED = task('widget-lint', 'Lint the widget module', {
  status: 'queued', taskState: 'queued', queueWaitReason: { kind: 'usage-reset', until: '2026-12-14T15:40:00.000Z', timeZone: 'UTC', anyAccount: true },
})

/** Steps per task, newest last; the task was last heard `quietSeconds` before the cell mounts. */
type Steps = Record<string, { steps: string[]; quietSeconds: number }>
const STEPS: Steps = {
  'widget-parser': { steps: ['Read packages/widget/src/parser/tokenizer.ts', 'Thinking', 'Edit packages/widget/src/parser/tokenizer.ts', 'Run npm test -- packages/widget/src/parser'], quietSeconds: 4 },
  'tokenizer-bench': { steps: ['Read packages/widget/bench/README.md', 'Writing'], quietSeconds: 12 },
}

/** A fixed store, as the goal page's one `/workspace/activity` stream would fill it. */
function useStaticStore(steps: Steps): TaskActivityStore {
  const [store] = useState<TaskActivityStore>(() => {
    const now = Date.now()
    const feeds: Record<string, TaskActivityFeed> = {}
    for (const [runId, { steps: list, quietSeconds }] of Object.entries(steps)) {
      const heardAt = now - quietSeconds * 1000
      feeds[`${PROJECT}/${runId}`] = { recent: list.map((text, index) => ({ text, at: heardAt - (list.length - 1 - index) * 20_000 })), heardAt }
    }
    return { subscribe: () => () => {}, get: () => feeds }
  })
  return store
}

/** Synthetic routines that started the tasks above: names lead once the goal has several. */
const ROUTINES = [{ id: 'automation:widget:speed', title: 'Keep the widget parser fast' }, { id: 'automation:widget:bench', title: 'Refresh widget benchmarks' }, { id: 'automation:widget:docs', title: 'Keep widget docs current' }]
const TASK_ROUTINES = new Map([[`${PROJECT}/widget-parser`, ROUTINES[0]!], [`${PROJECT}/tokenizer-bench`, ROUTINES[1]!], [`${PROJECT}/widget-docs`, ROUTINES[2]!]])

function Line({
  active = [], queued = [], managerWorking = false, managerFollowUp = false, hasAssistantReply = true, steps = STEPS, expanded = false, routines = [],
}: {
  /** The goal's routines; with two or more the line names the running one. */
  routines?: Array<{ id: string; title: string }>
  active?: GoalTaskEntry[]
  queued?: GoalTaskEntry[]
  managerWorking?: boolean
  managerFollowUp?: boolean
  hasAssistantReply?: boolean
  steps?: Steps
  expanded?: boolean
}) {
  const feeds = useStaticStore(steps)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (expanded) ref.current?.querySelector<HTMLButtonElement>('[data-slot="goal-working-expand"]')?.click()
  }, [expanded])
  return (
    <RoutineMarksProvider routines={routines} goalId="goal-1">
    <div ref={ref} className="max-w-[860px] p-4">
      <GoalWorkingLine
        taskRoutines={TASK_ROUTINES}
        managerWorking={managerWorking}
        managerFollowUp={managerFollowUp}
        hasAssistantReply={hasAssistantReply}
        activeTasks={active}
        queuedTasks={queued}
        workspaceId="acme"
        goalId="goal-1"
        feeds={feeds}
      />
      <div className="h-12 rounded-xl border border-border bg-card" aria-hidden="true" />
    </div>
    </RoutineMarksProvider>
  )
}

const QUIET: Steps = { 'widget-parser': { steps: ['Run npm run build'], quietSeconds: 4 * 60 + 20 } }

export default defineScenarios({
  component: 'GoalWorkingLine',
  tags: ['status', 'list'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    { id: 'one-task', label: 'One task working', group: 'Tasks working', render: () => <Line active={[PARSER]} /> },
    { id: 'two-tasks', label: 'Two tasks, rotating', group: 'Tasks working', render: () => <Line active={[PARSER, BENCH]} queued={[DOCS]} /> },
    { id: 'expanded', label: 'Every running job, expanded', group: 'Tasks working', render: () => <Line active={[PARSER, BENCH]} queued={[DOCS]} expanded /> },
    { id: 'quiet', label: 'Quiet for minutes', group: 'Tasks working', render: () => <Line active={[PARSER]} steps={QUIET} /> },
    { id: 'starting', label: 'Started, no steps yet', group: 'Tasks working', render: () => <Line active={[PARSER]} steps={{}} expanded /> },
    { id: 'routine', label: 'Several routines, one running', group: 'Routines', render: () => <Line active={[PARSER]} routines={ROUTINES} /> },
    { id: 'routines-expanded', label: 'Several routines, expanded', group: 'Routines', render: () => <Line active={[PARSER, BENCH]} queued={[DOCS]} routines={ROUTINES} expanded /> },
    { id: 'one-routine', label: 'One routine: as before', group: 'Routines', render: () => <Line active={[PARSER]} routines={ROUTINES.slice(0, 1)} /> },
    { id: 'manager', label: 'Manager is working', group: 'Manager', render: () => <Line managerWorking active={[PARSER]} /> },
    { id: 'follow-up', label: 'Reading a finished task\'s update', group: 'Manager', render: () => <Line managerWorking managerFollowUp /> },
    { id: 'planning', label: 'Planning the first step', group: 'Manager', render: () => <Line managerWorking hasAssistantReply={false} /> },
    { id: 'queued', label: 'Only queued tasks', group: 'Queued', render: () => <Line queued={[DOCS]} /> },
    { id: 'queued-expanded', label: 'Queued, why and Start now', group: 'Queued', render: () => <Line queued={[DOCS]} expanded /> },
    { id: 'queued-limit', label: 'Queued on an account limit', group: 'Queued', render: () => <Line queued={[LIMITED]} expanded /> },
  ],
})
