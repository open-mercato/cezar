import { useEffect, useRef } from 'react'

import { defineScenarios } from '../../../../design/types'
import type { Routine, RoutineRun } from '../routines-source'
import { DayDivider, GoalRoutineRunRows, useOpenRuns, type RunRowsContext } from './goal-routine-run-rows'
import { threadPlan, type ThreadRun } from './goal-routine-runs'
import type { TaskActivityStore } from './goal-working-line'

// Synthetic routines, runs and messages only.
const today = new Date()
const at = (hhmm: string, daysAgo = 0, seconds = 0) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3, 5)), seconds).toISOString()
const routine = (automationId: string, title: string): Routine => ({
  id: `automation:sample:${automationId}`, title, source: { kind: 'automation', projectId: 'sample', projectName: 'sample', automationId, automationKind: 'schedule' },
  goalId: 'goal', on: true, pausedWithGoal: false, pending: false, when: 'Every 15 minutes', what: { kind: 'task', workflow: 'quick-task', project: 'sample', prompt: 'Sample' }, report: 'silent',
  whenValue: { k: 'every', minutes: 15 }, raw: 'every 15m', triggerKind: 'interval', runs7d: 0, runs: [], canRunNow: true,
})
const REVIEW = routine('review', 'Self-review PRs')
const MERGE = routine('merge', 'Merge when green')
const ROUTINES = new Map([[REVIEW.id, REVIEW], [MERGE.id, MERGE]])
const activity: TaskActivityStore = { subscribe: () => () => {}, get: () => ({ 'sample/t4135': { recent: [{ text: 'Run npm test -- packages/sample/review.test.ts', at: Date.now() }] } }) }

/** A task run on a PR, as the read model sends it: its text is the task's title, its line the result. */
const pr = (number: number, title: string): Pick<RoutineRun, 'dest' | 'text'> => ({
  text: `Review PR #${number}: ${title}`,
  dest: { label: 'Task', to: '/task/sample', openLabel: 'Open its task', task: { projectId: 'sample', runId: `t${number}` }, extra: [{ label: `#${number}`, reference: { kind: 'PR', number, url: `https://example.test/pull/${number}` } }] },
})
const run = (routine: Routine, id: string, when: string, over: Partial<RoutineRun>): ThreadRun => ({ routine, run: { id, at: when, state: 'done', text: '', dest: { label: 'Task' }, ...over } })
const nothing = (id: string, when: string) => run(REVIEW, id, when, { state: 'nothing', text: 'Nothing to do: no new ready PRs' })

const THREAD: Array<{ at: string; mine: boolean; text: string }> = [
  { at: at('18:31', 1), mine: true, text: 'Please keep reviewing new PRs every 15 minutes and queue the ones that pass.' },
  { at: at('18:33', 1), mine: false, text: 'Done. Self-review PRs now runs every 15 minutes, and Merge when green merges a queued PR once CI passes.' },
  { at: at('12:40'), mine: true, text: 'Why did PR 4131 fail?' },
  { at: at('12:41'), mine: false, text: 'The integration job hung on a flaky upload test. I re-ran CI; the next review run picks it up once it is green.' },
]

const RUNS: ThreadRun[] = [
  nothing('n1', at('09:00')), nothing('n2', at('09:15')), nothing('n3', at('09:30')),
  run(REVIEW, 'r1', at('10:05'), { result: 'Reviewed: approved, merge-queue label added', finishedAt: at('10:11'), fire: 'schedule:10:05', ...pr(4127, 'Cache avatar thumbnails') }),
  run(REVIEW, 'r2', at('10:05', 0, 20), { result: 'Reviewed: 2 findings fixed, waiting for CI', finishedAt: at('10:16'), fire: 'schedule:10:05', ...pr(4129, 'Retry webhook deliveries') }),
  run(MERGE, 'm1', at('11:20'), { result: 'PR merged', finishedAt: at('11:20', 0, 40), ...pr(4127, 'Cache avatar thumbnails') }),
  run(REVIEW, 'f1', at('12:00'), { state: 'failed', result: 'Review failed: CI timed out after 30m', finishedAt: at('12:31'), ...pr(4131, 'Split settings form') }),
  nothing('n4', at('13:00')), nothing('n5', at('13:15')),
  run(REVIEW, 'l1', at('13:20'), { state: 'running', ...pr(4135, 'Paginate audit log') }),
]

function Thread({ runs = RUNS, open }: { runs?: ThreadRun[]; open?: string }) {
  const box = useRef<HTMLDivElement>(null)
  const opened = useRef(false)
  useEffect(() => {
    // Once: StrictMode runs the effect twice, and a second click would close it again.
    if (!open || opened.current) return
    opened.current = true
    box.current?.querySelector<HTMLElement>(`[data-slot="${open}"]`)?.click()
  }, [open])
  const plan = threadPlan(THREAD.map((message) => message.at), runs)
  const context: RunRowsContext = { workspaceId: 'ws', routines: ROUTINES, actions: { runNow: async () => undefined }, activity, ...useOpenRuns() }
  return (
    <>
      <div ref={box} className="mx-auto flex w-full max-w-[860px] flex-col gap-5 p-4 text-sm">
        {plan.map((step) => {
          if (step.kind === 'divider') return <DayDivider key={step.key} label={step.label} />
          if (step.kind === 'runs') return <GoalRoutineRunRows key={step.key} entries={step.entries} context={context} />
          const message = THREAD[step.index]!
          return message.mine
            ? <p key={step.index} className="ml-auto max-w-[75%] rounded-2xl bg-muted px-3.5 py-2">{message.text}</p>
            : <p key={step.index} className="text-foreground/90">{message.text}</p>
        })}
      </div>
    </>
  )
}

export default defineScenarios({
  component: 'GoalRoutineRunRows',
  tags: ['chat', 'status', 'list'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    { id: 'thread', label: 'Runs between messages', group: 'Thread', render: () => <Thread /> },
    { id: 'idle-open', label: 'Nothing-to-do runs, opened', group: 'Thread', render: () => <Thread open="goal-run-idle" /> },
    { id: 'details', label: 'Run details', group: 'Thread', render: () => <Thread runs={RUNS.slice(3, 4)} open="goal-run-row" /> },
    { id: 'live', label: 'Working, pulsing', group: 'Live', render: () => <Thread runs={RUNS.slice(-1)} /> },
    { id: 'live-open', label: 'Working, details', group: 'Live', render: () => <Thread runs={RUNS.slice(-1)} open="goal-run-row" /> },
    { id: 'failed', label: 'Failed, Run routine again', group: 'Live', render: () => <Thread runs={RUNS.slice(6, 7)} open="goal-run-row" /> },
  ],
})
