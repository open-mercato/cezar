import { taskStateSchema } from '@open-mercato/cezar-api-client'
import { z } from 'zod'

import { defineScenarios } from '../../../design/types'
import { TaskUpdateChips, type TaskUpdateChip } from './chat-task-chips'

const chipSchema = z.object({
  title: z.string(),
  state: taskStateSchema,
  status: z.string(),
  item: z.string().optional(),
})
const dataSchema = z.object({ chips: z.array(chipSchema) })
type Data = z.infer<typeof dataSchema>
type ChipInput = z.infer<typeof chipSchema>

const LONG_TITLE =
  'Refactor the recursive-descent widget expression parser so nested groups stop overflowing the call stack on malformed input'

const toChip = (chip: ChipInput, index: number): TaskUpdateChip => ({
  messageId: `msg-${index}`,
  projectId: 'widget',
  runId: `run-${index}`,
  href: `/w/acme/goals/goal-1/tasks/widget/run-${index}`,
  ...chip,
})

const one = (chip: ChipInput): Data => ({ chips: [chip] })

export default defineScenarios<Data>({
  component: 'TaskUpdateChips',
  tags: ['chat', 'badge', 'status'],
  widths: [375, 1280],
  themes: ['dark', 'light'],
  controls: {
    schema: dataSchema,
    render: (data) => (
      <div className="p-4">
        <TaskUpdateChips chips={data.chips.map(toChip)} />
      </div>
    ),
  },
  scenarios: [
    {
      id: 'mixed',
      label: 'Two task updates',
      group: 'States',
      data: {
        chips: [
          { title: 'Speed up the widget parser', state: 'done', status: 'Done — parser 3× faster, PR #20101 open.' },
          { title: 'Add tokenizer benchmarks', state: 'in_progress', status: 'Running' },
        ],
      },
    },
    { id: 'running', label: 'Running', group: 'States', data: one({ title: 'Add tokenizer benchmarks', state: 'in_progress', status: 'Running' }) },
    { id: 'waiting', label: 'Waiting on you', group: 'States', data: one({ title: 'Pick a cache eviction policy', state: 'waiting_on_you', status: 'Needs you — which eviction policy?' }) },
    { id: 'done', label: 'Done', group: 'States', data: one({ title: 'Speed up the widget parser', state: 'done', status: 'Done' }) },
    { id: 'failed', label: 'Failed', group: 'States', data: one({ title: 'Upgrade the widget renderer', state: 'failed', status: 'Failed — type check broke in renderer.ts' }) },
    { id: 'cancelled', label: 'Cancelled', group: 'States', data: one({ title: 'Prototype the gadget exporter', state: 'cancelled', status: 'Cancelled' }) },
    { id: 'queued', label: 'Queued', group: 'States', data: one({ title: 'Document the widget API', state: 'queued', status: 'Queued' }) },
    {
      id: 'long-title-checklist',
      label: 'Long title with checklist item',
      group: 'Long text',
      data: one({ title: LONG_TITLE, state: 'in_progress', status: 'Running', item: 'Guard the parser against deeply nested groups in widget expressions' }),
    },
    {
      id: 'overflow',
      label: 'Three or more collapse behind +N',
      group: 'Long text',
      data: {
        chips: [
          { title: 'Speed up the widget parser', state: 'done', status: 'Done' },
          { title: 'Add tokenizer benchmarks', state: 'in_progress', status: 'Running' },
          { title: 'Upgrade the widget renderer', state: 'failed', status: 'Failed' },
          { title: 'Pick a cache eviction policy', state: 'waiting_on_you', status: 'Needs you' },
        ],
      },
    },
  ],
})
