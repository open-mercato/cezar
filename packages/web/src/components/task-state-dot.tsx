import { InfoIcon } from 'lucide-react'
import * as React from 'react'

import { IconTooltip } from '@/components/ui/icon-tooltip'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { watchOffscreen } from '@/lib/offscreen'
import {
  TASK_STATES,
  TASK_STATE_META,
  taskState,
  type TaskState,
  type TaskStateInput,
  type TaskStateOptions,
} from '@/lib/task-state'
import { cn } from '@/lib/utils'

/**
 * The visual rule for every task status dot (prototype `#uc=task-states`, `goals.css`):
 *  - queued: hollow ring
 *  - running (in progress, including waiting on CI / another task): pulsing violet
 *  - you (waiting on you): amber
 *  - done: green
 *  - failed: red
 *  - cancelled: muted solid
 *  - closed (closed after inactivity): dashed ring, never a failure
 * Sized like `StatusDot`: the design system's one 7px status dot. Done and cancelled differ by
 * colour only (this prototype supersedes the 2026-11-12 StatusMark shapes), so a bare dot always
 * carries the state word as its accessible name and tooltip (WCAG 1.4.1).
 */
const DOT_CLASS: Record<TaskState, string> = {
  queued: 'bg-transparent shadow-[inset_0_0_0_1.5px_var(--soft-foreground)]',
  in_progress: 'bg-violet animate-pulse motion-reduce:animate-none data-offscreen:[animation-play-state:paused]',
  waiting_on_you: 'bg-pending',
  done: 'bg-success-strong',
  failed: 'bg-danger-strong',
  cancelled: 'bg-soft-foreground opacity-50',
  closed_after_inactivity: 'box-border border-[1.5px] border-dashed border-soft-foreground bg-transparent',
}

export interface TaskStateDotProps {
  /** Pass either a precomputed `state` or a `run` record to derive it through `taskState()`. */
  state?: TaskState
  run?: TaskStateInput | null
  options?: TaskStateOptions
  /** Print the state name beside the dot (e.g. Archived views where outcomes mix). */
  showLabel?: boolean
  /** Hide the dot from assistive tech, and drop its tooltip, when the word sits beside it (a pill, the legend). */
  decorative?: boolean
  /** Override the accessible/hover label while keeping the canonical dot shape. */
  label?: string
  id?: string
  className?: string
}

/**
 * One shared task-status dot for every task list in both the new view and Classic.
 * Hovering shows the state name; off-screen pulsing dots pause automatically.
 */
export function TaskStateDot({
  state: explicitState,
  run,
  options,
  showLabel = false,
  decorative = false,
  label: explicitLabel,
  id,
  className,
}: TaskStateDotProps) {
  const resolved = explicitState ?? taskState(run, options)
  const meta = TASK_STATE_META[resolved]
  const label = explicitLabel ?? meta.label
  const dotRef = React.useRef<HTMLSpanElement>(null)

  React.useEffect(() => {
    if (resolved !== 'in_progress' || !dotRef.current) return
    return watchOffscreen(dotRef.current)
  }, [resolved])

  const dot = (
    <span
      ref={dotRef}
      id={id}
      data-slot="task-state-dot"
      data-task-state={resolved}
      {...(decorative ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
      className={cn('inline-block size-[7px] shrink-0 rounded-full', DOT_CLASS[resolved], !showLabel && className)}
    />
  )

  if (showLabel) {
    return (
      <span data-slot="task-state-dot-labeled" className={cn('inline-flex items-center gap-1.5', className)}>
        {dot}
        <span data-slot="task-state-dot-label" aria-hidden="true" className="text-label text-muted-foreground">
          {label}
        </span>
      </span>
    )
  }

  // A bare dot is never colour alone: the word is its name and its tooltip.
  if (decorative) return dot

  return (
    <IconTooltip label={label} side="top">
      <span className="inline-flex shrink-0 items-center">{dot}</span>
    </IconTooltip>
  )
}

/**
 * Hidden accessible description paired with a row link (`aria-describedby={id}`), so keyboard and
 * screen-reader users hear the canonical task state without adding a tab stop to the dot.
 */
export function TaskStateDescription({ id, state, run, options }: { id: string; state?: TaskState; run?: TaskStateInput | null; options?: TaskStateOptions }) {
  const resolved = state ?? taskState(run, options)
  return (
    <span id={id} hidden data-slot="task-state-description">
      {TASK_STATE_META[resolved].label}
    </span>
  )
}

/** The full 7-state legend body (prototype `legendBody()`). Embeddable in a popover, drawer or sheet. */
export function TaskStateLegend({ className }: { className?: string }) {
  return (
    <div data-slot="task-state-legend" className={cn('flex flex-col', className)}>
      <p className="eyebrow text-soft-foreground">What the dots mean</p>
      <h3 className="mt-0.5 text-ui font-semibold text-foreground">Task states</h3>
      <ul className="mt-2.5 flex flex-col gap-2">
        {TASK_STATES.map((state) => {
          const meta = TASK_STATE_META[state]
          return (
            <li key={state} data-slot="task-state-legend-row" data-task-state={state} className="flex items-start gap-2.5 text-label">
              <TaskStateDot state={state} decorative className="mt-[5px]" />
              <span className="min-w-0 flex-1 leading-snug">
                <strong className="font-semibold text-foreground">{meta.label}</strong>{' '}
                <span className="text-muted-foreground">{meta.description}</span>
              </span>
            </li>
          )
        })}
      </ul>
      <div className="my-2.5 border-t border-border" />
      <div className="flex items-start gap-2.5 text-meta text-muted-foreground">
        <span aria-hidden="true" className="mt-[3px] inline-flex w-2 shrink-0 justify-center">
          <span className="inline-block h-2 w-[3px] rounded-xs bg-soft-foreground/45" />
        </span>
        <span className="min-w-0 flex-1 leading-snug">
          In a routine&rsquo;s runs, a short gray mark means it ran and had nothing to do.
        </span>
      </div>
    </div>
  )
}

/**
 * The calm `ⓘ` button placed beside "Tasks" headers in both the new view and Classic.
 * One click opens the task-state legend in a popover.
 */
export function TaskStateLegendButton({
  align = 'start',
  side = 'bottom',
  className,
}: {
  align?: 'start' | 'center' | 'end'
  side?: 'top' | 'bottom' | 'left' | 'right'
  className?: string
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-slot="task-state-legend-button"
          aria-label="What the dots mean"
          title="What the dots mean"
          className={cn(
            'inline-flex size-6 shrink-0 items-center justify-center rounded-md text-soft-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50',
            className,
          )}
        >
          <InfoIcon className="size-3.5" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent align={align} side={side} className="w-80 p-3.5">
        <TaskStateLegend />
      </PopoverContent>
    </Popover>
  )
}
