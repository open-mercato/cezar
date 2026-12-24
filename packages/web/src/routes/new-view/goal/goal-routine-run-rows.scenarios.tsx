import { useEffect, useRef } from 'react'

import { defineScenarios } from '../../../../design/types'
import type { Routine, RoutineRun } from '../routines-source'
import { RoutineFocusBar, RoutineMarker, RoutineMarksProvider, useHoverLink, useRoutineHover, useRoutineMarks } from './goal-routine-marks'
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
/** Its task parked mid-run: its manager has it until a card asks the user. */
const WITH_MANAGER = [run(REVIEW, 'w1', at('13:40'), { state: 'waiting', waitingOn: 'manager', ...pr(4137, 'Trim export columns') })]
const NEEDS_YOU = [run(REVIEW, 'w2', at('13:45'), { state: 'waiting', waitingOn: 'you', ...pr(4138, 'Sort audit filters') })]

// Three routines, two with near-identical names: the case markers are for.
const API = routine('sec-api', 'Fix security alerts in api service')
const WEB = routine('sec-web', 'Fix security alerts in web app')
const DEPS = routine('deps', 'Patch dependency alerts')
const SEVERAL = [API, WEB, DEPS]
const task = (n: number, title: string): Pick<RoutineRun, 'dest' | 'text'> => ({ text: title, dest: { label: 'Task', to: '/task/sample', openLabel: 'Open its task', task: { projectId: 'sample', runId: `t${n}` } } })
const SEVERAL_RUNS: ThreadRun[] = [
  run(API, 's1', at('00:00', 1), { finishedAt: at('00:12', 1), ...task(1, 'Escape input in report export') }),
  run(WEB, 's2', at('00:00', 1, 30), { finishedAt: at('00:20', 1), ...task(2, 'Sanitize redirect parameter') }),
  run(API, 's3', at('03:00', 1), { finishedAt: at('03:09', 1), ...task(3, 'Tighten token comparison') }),
  run(WEB, 's4', at('06:00', 1), { finishedAt: at('06:30', 1), ...pr(4201, 'Validate upload names') }),
  run(DEPS, 's5', at('07:00', 1), { finishedAt: at('07:05', 1), result: 'PR merged', ...pr(4202, 'Bump image parser') }),
  run(API, 's6', at('09:00', 1), { state: 'failed', result: 'stopped by the memory limit (12210 MiB > 12000 MiB) — continue to resume it', ...task(6, 'Patch path traversal') }),
  run(WEB, 's7', at('12:00', 1), { finishedAt: at('12:10', 1), ...task(7, 'Encode error page output') }),
  run(API, 's8', at('00:00'), { state: 'cancelled', ...task(8, 'Rotate sample secret') }),
  run(WEB, 's9', at('00:00', 0, 30), { finishedAt: at('00:15'), ...pr(4203, 'Harden cookie flags') }),
  run(API, 's10', at('06:00'), { state: 'running', ...task(10, 'Patch path traversal in upload handler') }),
  run(DEPS, 's11', at('07:00'), { finishedAt: at('07:04'), ...task(11, 'Update XML dependency') }),
  run(API, 's12', at('09:00'), { state: 'nothing', text: 'Skipped the 09:00 run: the 06:00 run was still running.' }),
]
// An hourly routine whose plain reports folded into its rows (`foldedReports`): the report is in the details.
const SORT = routine('sort', 'Sort incoming PRs')
const REPORT_TEXT = (n: number) => `**${SORT.title}**\nSorted **${n} PRs** and labelled each with its area. No PR is left unsorted.\n\n- Raised two \`api\` changes to high risk.\n- Skipped 3 drafts.\n\n[[task:sample/t90${n}]]`
const REPORTED = [3, 5, 2].map((n, index) => run(SORT, `h${index}`, at(`${String(14 + index).padStart(2, '0')}:00`), {
  finishedAt: at(`${String(14 + index).padStart(2, '0')}:07`), result: `Sorted ${n} PRs and labelled each with its area.`,
  ...task(900 + n, 'Sort incoming PRs'), dest: { label: 'Task', to: '/task/sample', openLabel: 'Open its task', task: { projectId: 'sample', runId: `t90${n}` }, messageId: `report-${index}` },
}))
const REPORTS = new Map(REPORTED.map((entry, index) => [`report-${index}`, { name: SORT.title, text: REPORT_TEXT([3, 5, 2][index]!) }]))
const ONE_RUNS: ThreadRun[] = SEVERAL_RUNS.filter((entry) => entry.routine.id === API.id)
const SEVERAL_THREAD = THREAD.slice(0, 2)

/** A stand-in for the goal panel's routine cards: the same marker, hover link and click-to-focus. */
function Card({ routine }: { routine: Routine }) {
  const { marks, focus, setFocus } = useRoutineMarks()
  const lit = useRoutineHover(routine.id) === 'lit'
  return (
    <div
      {...useHoverLink(routine.id, 'card')}
      onClick={marks.size ? () => setFocus(focus === routine.id ? null : routine.id) : undefined}
      className={`flex min-w-0 cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 text-ui ${lit ? 'border-foreground/25' : 'border-border'} ${focus && focus !== routine.id ? 'opacity-50' : ''} ${focus === routine.id ? 'bg-card' : ''}`}
    >
      <RoutineMarker routineId={routine.id} interactive />
      <span className="min-w-0 truncate font-medium">{routine.title}</span>
    </div>
  )
}

function Thread(props: { runs?: ThreadRun[]; open?: string; thread?: typeof THREAD; routines?: Routine[]; cards?: boolean; focus?: string; reports?: RunRowsContext['reports'] }) {
  const routines = props.routines ?? [REVIEW, MERGE]
  return (
    <RoutineMarksProvider routines={routines} goalId="goal">
      <div className={props.cards ? 'flex min-w-0 gap-4 max-md:flex-col-reverse' : undefined}>
        <ThreadRows {...props} routines={routines} />
        {props.cards ? <div className="flex w-72 shrink-0 flex-col gap-2 p-4 max-md:w-full max-md:pb-0">{routines.map((item) => <Card key={item.id} routine={item} />)}</div> : null}
      </div>
    </RoutineMarksProvider>
  )
}

function ThreadRows({ runs = RUNS, open, thread = THREAD, routines, focus, reports }: { runs?: ThreadRun[]; open?: string; thread?: typeof THREAD; routines: Routine[]; focus?: string; reports?: RunRowsContext['reports'] }) {
  const marks = useRoutineMarks()
  const focused = useRef(false)
  useEffect(() => {
    if (!focus || focused.current) return
    focused.current = true
    marks.setFocus(focus)
  }, [focus, marks])
  if (marks.focus) runs = runs.filter((entry) => entry.routine.id === marks.focus)
  const box = useRef<HTMLDivElement>(null)
  const opened = useRef(false)
  useEffect(() => {
    // Once: StrictMode runs the effect twice, and a second click would close it again.
    if (!open || opened.current) return
    opened.current = true
    box.current?.querySelector<HTMLElement>(`[data-slot="${open}"]`)?.click()
  }, [open])
  const plan = threadPlan(thread.map((message) => message.at), runs)
  const context: RunRowsContext = { workspaceId: 'ws', routines: new Map(routines.map((item) => [item.id, item])), actions: { runNow: async () => undefined }, activity, ...(reports ? { reports } : {}), ...useOpenRuns() }
  return (
    <>
      <div ref={box} className="mx-auto flex w-full min-w-0 max-w-[860px] flex-col gap-5 p-4 text-sm">
        <RoutineFocusBar runCount={runs.length} />
        {plan.map((step) => {
          if (step.kind === 'divider') return <DayDivider key={step.key} label={step.label} />
          if (step.kind === 'runs') return <GoalRoutineRunRows key={step.key} entries={step.entries} context={context} />
          const message = thread[step.index]!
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
    { id: 'report', label: 'Hourly reports, one opened', group: 'Thread', render: () => <Thread runs={REPORTED} thread={SEVERAL_THREAD} routines={[SORT]} reports={REPORTS} open="goal-run-row" /> },
    { id: 'live', label: 'Working, pulsing', group: 'Live', render: () => <Thread runs={RUNS.slice(-1)} /> },
    { id: 'live-open', label: 'Working, details', group: 'Live', render: () => <Thread runs={RUNS.slice(-1)} open="goal-run-row" /> },
    { id: 'with-manager', label: 'With manager, details', group: 'Live', render: () => <Thread runs={WITH_MANAGER} open="goal-run-row" /> },
    { id: 'needs-you', label: 'Needs you, details', group: 'Live', render: () => <Thread runs={NEEDS_YOU} open="goal-run-row" /> },
    { id: 'several', label: 'Three routines', group: 'Several routines', render: () => <Thread runs={SEVERAL_RUNS} thread={SEVERAL_THREAD} routines={SEVERAL} cards /> },
    { id: 'focused', label: 'One routine focused', group: 'Several routines', render: () => <Thread runs={SEVERAL_RUNS} thread={SEVERAL_THREAD} routines={SEVERAL} cards focus={WEB.id} /> },
    { id: 'one', label: 'One routine: as before', group: 'Several routines', render: () => <Thread runs={ONE_RUNS} thread={SEVERAL_THREAD} routines={[API]} /> },
    { id: 'failed', label: 'Failed, Run routine again', group: 'Live', render: () => <Thread runs={RUNS.slice(6, 7)} open="goal-run-row" /> },
  ],
})
