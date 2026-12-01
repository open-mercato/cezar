import { InfoIcon } from 'lucide-react'

import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { cn } from '@/lib/utils'

import { TASK_STATE_META, TASK_STATES, type TaskState } from './goal-data'

/** One dot per task state (prototype `TSTATES`); cancelled is hollow, closed is faint: neither is a failure. */
export function TaskStateDot({ state, className }: { state: TaskState; className?: string }) {
  const { label } = TASK_STATE_META[state]
  const look: Record<TaskState, { tone: 'neutral' | 'violet' | 'info' | 'success' | 'danger'; pulse?: boolean; extra?: string }> = {
    queued: { tone: 'neutral' },
    in_progress: { tone: 'violet', pulse: true },
    waiting_on_you: { tone: 'info' },
    done: { tone: 'success' },
    failed: { tone: 'danger' },
    cancelled: { tone: 'neutral', extra: 'bg-transparent ring-1 ring-soft-foreground ring-inset' },
    closed_after_inactivity: { tone: 'neutral', extra: 'opacity-40' },
  }
  const { tone, pulse = false, extra } = look[state]
  return (
    <span title={label} aria-label={label} role="img" data-task-state={state} className={cn('flex size-3.5 shrink-0 items-center justify-center', className)}>
      <StatusDot tone={tone} pulse={pulse} className={extra} />
    </span>
  )
}

/** The ⓘ beside Tasks and All tasks: what the dots mean, one click away (scenario `task-states`). */
export function TaskStateLegend() {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="size-6" aria-label="What the dots mean" title="What the dots mean" data-slot="task-state-legend">
          <InfoIcon aria-hidden="true" className="size-3.5" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80">
        <p className="eyebrow text-soft-foreground">What the dots mean</p>
        <p className="mt-0.5 mb-2 text-ui font-semibold">Task states</p>
        <ul className="flex flex-col gap-2">
          {TASK_STATES.map((state) => (
            <li key={state} className="flex items-start gap-2 text-meta">
              <TaskStateDot state={state} className="mt-0.5" />
              <span>
                <b className="font-semibold">{TASK_STATE_META[state].label}</b>{' '}
                <span className="text-muted-foreground">{TASK_STATE_META[state].description}</span>
              </span>
            </li>
          ))}
        </ul>
      </PopoverContent>
    </Popover>
  )
}
