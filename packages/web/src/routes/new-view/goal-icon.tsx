import { CheckIcon, RepeatIcon, TargetIcon } from 'lucide-react'
import { useState, type KeyboardEvent, type ReactNode } from 'react'

import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import { GOAL_COLORS, type GoalColor } from '@open-mercato/cezar-api-client'

import { useUpdateGoal } from './goal/goal-data'

/** A goal's kind as either the contract (`once`/`ongoing`) or the shell (`one-off`/`recurring`) spells it. */
export type GoalIconKind = 'once' | 'ongoing' | 'one-off' | 'recurring'

const isRecurring = (kind: GoalIconKind | undefined) => kind === 'ongoing' || kind === 'recurring'

// Literal class names, so Tailwind finds them; tokens carry a light and a dark variant (index.css).
const INK: Record<GoalColor, string> = {
  red: 'text-goal-red',
  orange: 'text-goal-orange',
  amber: 'text-goal-amber',
  green: 'text-goal-green',
  teal: 'text-goal-teal',
  blue: 'text-goal-blue',
  violet: 'text-goal-violet',
  pink: 'text-goal-pink',
}
const FILL: Record<GoalColor, string> = {
  red: 'bg-goal-red',
  orange: 'bg-goal-orange',
  amber: 'bg-goal-amber',
  green: 'bg-goal-green',
  teal: 'bg-goal-teal',
  blue: 'bg-goal-blue',
  violet: 'bg-goal-violet',
  pink: 'bg-goal-pink',
}

const OPTIONS: readonly (GoalColor | null)[] = [null, ...GOAL_COLORS]
const PHONE_COLUMNS = 5 // Matches the picker’s grid-cols-5 class.

const colorName = (color: GoalColor) => color[0]!.toUpperCase() + color.slice(1)

/**
 * The goal's icon: target for a one-off goal, repeat for a recurring one, tinted with the goal's
 * color when it has one. `tone` is the untinted color class each place already used.
 */
export function GoalIcon({
  kind,
  color,
  className,
  tone,
  label,
}: {
  kind: GoalIconKind | undefined
  color?: GoalColor | undefined
  className?: string | undefined
  tone?: string | undefined
  /** Accessible name; omitted, the icon is decorative. */
  label?: string | undefined
}) {
  const Icon = isRecurring(kind) ? RepeatIcon : TargetIcon
  return (
    <Icon
      data-slot="goal-icon"
      data-goal-color={color ?? 'default'}
      className={cn('shrink-0', className, color ? INK[color] : tone)}
      {...(label ? { 'aria-label': label, role: 'img' } : { 'aria-hidden': true })}
    />
  )
}

const ICON_BUTTON = '-m-1 inline-flex items-center justify-center rounded-md p-1 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/**
 * The top bar's goal icon: a click opens a small swatch popover to tint the goal (or not). A goal
 * with a routine jumps to its Routines section instead, and its color opens from the goal menu
 * (`open`/`onOpenChange`), still anchored here (design goal-routine-design.html, variant C).
 */
export function GoalColorPicker({
  managerId,
  goalId,
  kind,
  color,
  className,
  tone,
  routine,
  open: openProp,
  onOpenChange,
}: {
  managerId: string
  goalId: string
  kind: GoalIconKind
  color: GoalColor | undefined
  className?: string | undefined
  tone?: string | undefined
  routine?: { label: string; onJump: () => void } | undefined
  open?: boolean | undefined
  onOpenChange?: ((open: boolean) => void) | undefined
}) {
  const [ownOpen, setOwnOpen] = useState(false)
  const open = openProp ?? ownOpen
  const setOpen = (next: boolean) => {
    setOwnOpen(next)
    onOpenChange?.(next)
  }
  const update = useUpdateGoal(managerId, goalId)
  const pick = (next: GoalColor | null) => {
    setOpen(false)
    if ((next ?? undefined) === color) return
    update.mutate({ color: next }, { onError: (error) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }) })
  }
  // Shown at once while the write is in flight.
  const shown = update.isPending ? (update.variables.color ?? undefined) : color
  const kindLabel = isRecurring(kind) ? 'Recurring goal' : 'One-off goal'
  // One Tab stop: the checked swatch (WAI-ARIA radio group), always present since Default counts.
  const tabStop = Math.max(0, OPTIONS.indexOf(shown ?? null))
  return (
    <Popover open={open} onOpenChange={setOpen}>
      {routine ? (
        <PopoverAnchor asChild>
          <button
            type="button"
            data-slot="goal-routine-jump"
            aria-label={`${kindLabel}. ${routine.label}. Show its routine`}
            title={routine.label}
            onClick={routine.onJump}
            className={ICON_BUTTON}
          >
            <GoalIcon kind={kind} color={shown} className={className} tone={tone} />
          </button>
        </PopoverAnchor>
      ) : (
        <PopoverTrigger
          data-slot="goal-color-trigger"
          aria-label={`${kindLabel}${shown ? `, ${shown}` : ''}. Change color`}
          title="Goal color"
          className={ICON_BUTTON}
        >
          <GoalIcon kind={kind} color={shown} className={className} tone={tone} />
        </PopoverTrigger>
      )}
      <PopoverContent align="start" className="w-auto p-2" data-slot="goal-color-picker">
        <div role="radiogroup" aria-label="Goal color" onKeyDown={moveFocus} className="flex items-center gap-1 pointer-coarse:max-md:grid pointer-coarse:max-md:grid-cols-5">
          {OPTIONS.map((preset, index) => (
            <Swatch
              key={preset ?? 'default'}
              label={preset ? colorName(preset) : 'Default'}
              checked={(shown ?? null) === preset}
              tabbable={index === tabStop}
              onPick={() => pick(preset)}
              color={preset ?? undefined}
            >
              <span className={cn('size-3.5 rounded-full', preset ? FILL[preset] : 'border border-soft-foreground')} />
            </Swatch>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

/** Arrows (wrapping), Home and End move focus between swatches; Space/Enter pick, as buttons do. */
function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  const swatches = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"]'))
  const current = swatches.indexOf(document.activeElement as HTMLButtonElement)
  if (current < 0) return
  const last = swatches.length - 1
  let next = { ArrowRight: current + 1, ArrowDown: current + 1, ArrowLeft: current - 1, ArrowUp: current - 1, Home: 0, End: last }[event.key]
  if (next === undefined) return
  if ((event.key === 'ArrowUp' || event.key === 'ArrowDown') && getComputedStyle(event.currentTarget).display === 'grid') {
    // Wrap within the column, including when the final row has fewer swatches.
    const column = current % PHONE_COLUMNS
    const row = Math.floor(current / PHONE_COLUMNS)
    const rows = Math.floor((last - column) / PHONE_COLUMNS) + 1
    const step = event.key === 'ArrowDown' ? 1 : -1
    next = ((row + step + rows) % rows) * PHONE_COLUMNS + column
  }
  event.preventDefault()
  const target = swatches[(next + swatches.length) % swatches.length]!
  for (const swatch of swatches) swatch.tabIndex = swatch === target ? 0 : -1
  target.focus()
}

function Swatch({
  label,
  checked,
  tabbable,
  onPick,
  color,
  children,
}: {
  label: string
  checked: boolean
  tabbable: boolean
  onPick: () => void
  color?: GoalColor | undefined
  children: ReactNode
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-label={label}
      title={label}
      data-slot="goal-color-swatch"
      data-color={color ?? 'default'}
      tabIndex={tabbable ? 0 : -1}
      onClick={onPick}
      className={cn(
        'relative inline-flex size-7 shrink-0 items-center pointer-coarse:max-md:size-11 justify-center rounded-md hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        checked && 'bg-muted',
      )}
    >
      {children}
      {checked ? <CheckIcon className={cn('absolute size-2.5', color ? 'text-background' : 'text-foreground')} strokeWidth={3} aria-hidden="true" /> : null}
    </button>
  )
}
