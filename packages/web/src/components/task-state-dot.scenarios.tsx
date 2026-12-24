import { TASK_STATES } from '@/lib/task-state'

import { defineScenarios } from '../../design/types'
import { TaskStateDot, TaskStateLegend, TaskStateLegendButton } from './task-state-dot'

/** Every state with its word beside the dot (Archived views, pills). */
function Labeled() {
  return (
    <ul className="flex flex-col gap-2">
      {TASK_STATES.map((state) => <li key={state}><TaskStateDot state={state} showLabel /></li>)}
    </ul>
  )
}

const ROWS = [
  { state: 'in_progress', title: 'Add keyboard shortcuts to the widget picker' },
  { state: 'waiting_on_you', title: 'Choose a retry policy for gadget sync' },
  { state: 'queued', title: 'Rename the legacy sprocket flags' },
  { state: 'done', title: 'Fix the date parser for ISO week numbers' },
  { state: 'failed', title: 'Upgrade the gizmo build to the new bundler, including the plugin rewrite and every config file' },
  { state: 'cancelled', title: 'Spike: render the dashboard on the server' },
  { state: 'closed_after_inactivity', title: 'Investigate flaky widget snapshot test' },
] as const

/** Bare dots leading task rows, as the sidebar and the goal's task list draw them. */
function InRows() {
  return (
    <ul className="flex max-w-md flex-col">
      {ROWS.map(({ state, title }) => (
        <li key={state} className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-ui hover:bg-muted">
          <TaskStateDot state={state} />
          <span className="truncate">{title}</span>
        </li>
      ))}
    </ul>
  )
}

export default defineScenarios({
  component: 'TaskStateDot',
  tags: ['status', 'list', 'popover'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  scenarios: [
    { id: 'in-rows', label: 'Leading task rows', group: 'In context', render: () => <InRows /> },
    { id: 'labeled', label: 'Every state, labeled', group: 'States', render: () => <Labeled /> },
    { id: 'legend', label: 'Legend body', group: 'Legend', render: () => <div className="max-w-80"><TaskStateLegend /></div> },
    {
      id: 'legend-button',
      label: 'Legend button beside a Tasks header',
      group: 'Legend',
      render: () => <h3 className="flex items-center gap-1 text-ui font-semibold">Tasks<TaskStateLegendButton /></h3>,
    },
  ],
})
