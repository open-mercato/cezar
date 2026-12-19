import { useEffect, useRef } from 'react'

import { defineScenarios } from '../../../../design/types'
import type { Routine, RoutineRun } from '../routines-source'
import { DayDivider, GoalRoutineRunRows, type RunRowsContext } from './goal-routine-run-rows'
import { threadPlan, type ThreadRun } from './goal-routine-runs'

// Synthetic routines, runs and messages only.
const today = new Date()
const at = (hhmm: string, daysAgo = 0, seconds = 0) => new Date(today.getFullYear(), today.getMonth(), today.getDate() - daysAgo, Number(hhmm.slice(0, 2)), Number(hhmm.slice(3, 5)), seconds).toISOString()
const routine = (jobId: string, title: string): Routine => ({
  id: `job:${jobId}`, title, source: { kind: 'job', managerId: 'ws', job: { id: jobId, name: title, prompt: 'Sample', everyMinutes: 15, enabled: true } },
  goalId: 'goal', on: true, pausedWithGoal: false, pending: false, when: 'Every 15 minutes', what: { kind: 'ask', prompt: 'Sample' }, report: 'every',
  whenValue: { k: 'every', minutes: 15 }, raw: 'every 15m', triggerKind: 'interval', runs7d: 0, runs: [], canRunNow: true,
})
const REVIEW = routine('review', 'Self-review PRs')
const MERGE = routine('merge', 'Merge when green')
const context: RunRowsContext = { workspaceId: 'ws', routines: new Map([[REVIEW.id, REVIEW], [MERGE.id, MERGE]]), actions: { runNow: async () => undefined } }

const pr = (number: number): Pick<RoutineRun, 'dest'> => ({ dest: { label: 'Task', to: '/task/sample', openLabel: 'Open its task', extra: [{ label: `#${number}`, reference: { kind: 'PR', number, url: `https://example.test/pull/${number}` } }] } })
const run = (routine: Routine, id: string, when: string, over: Partial<RoutineRun>): ThreadRun => ({ routine, run: { id, at: when, state: 'done', text: '', dest: { label: 'Task' }, ...over } })
const nothing = (id: string, when: string) => run(REVIEW, id, when, { state: 'nothing', text: 'Nothing to do: no new ready PRs' })

const THREAD: Array<{ at: string; mine: boolean; text: string }> = [
  { at: at('18:31', 1), mine: true, text: 'Please keep reviewing new PRs every 15 minutes and queue the ones that pass.' },
  { at: at('18:33', 1), mine: false, text: 'Done. Self-review PRs now runs every 15 minutes, and Merge when green merges a queued PR once CI passes.' },
  { at: at('12:40'), mine: true, text: 'Why did #4131 fail?' },
  { at: at('12:41'), mine: false, text: 'The integration job hung on a flaky upload test. I re-ran CI; the next review run picks it up once it is green.' },
]

const RUNS: ThreadRun[] = [
  nothing('n1', at('09:00')), nothing('n2', at('09:15')), nothing('n3', at('09:30')),
  run(REVIEW, 'r1', at('10:05'), { text: 'Reviewed: approved, merge-queue label added', finishedAt: at('10:11'), ...pr(4127) }),
  run(REVIEW, 'r2', at('10:05', 0, 20), { text: 'Reviewed: 2 findings fixed, waiting for CI', finishedAt: at('10:16'), ...pr(4129) }),
  run(MERGE, 'm1', at('11:20'), { text: 'Merged (squash, a41c9e0)', finishedAt: at('11:20', 0, 40), ...pr(4127) }),
  run(REVIEW, 'f1', at('12:00'), { state: 'failed', text: 'Review failed: CI timed out after 30m', finishedAt: at('12:31'), ...pr(4131) }),
  nothing('n4', at('13:00')), nothing('n5', at('13:15')),
  run(REVIEW, 'l1', at('13:20'), { state: 'running', text: 'Reviewing', said: 'Reviewing', ...pr(4135) }),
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
    { id: 'failed', label: 'Failed, Run again', group: 'Live', render: () => <Thread runs={RUNS.slice(6, 7)} open="goal-run-row" /> },
  ],
})
