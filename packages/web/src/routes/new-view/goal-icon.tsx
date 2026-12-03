import { CheckIcon, RepeatIcon, TargetIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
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

/** The top bar's goal icon: a click opens a small swatch popover to tint the goal (or not). */
export function GoalColorPicker({
  managerId,
  goalId,
  kind,
  color,
  className,
  tone,
}: {
  managerId: string
  goalId: string
  kind: GoalIconKind
  color: GoalColor | undefined
  className?: string | undefined
  tone?: string | undefined
}) {
  const [open, setOpen] = useState(false)
  const update = useUpdateGoal(managerId, goalId)
  const pick = (next: GoalColor | null) => {
    setOpen(false)
    if ((next ?? undefined) === color) return
    update.mutate({ color: next }, { onError: (error) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }) })
  }
  // Shown at once while the write is in flight.
  const shown = update.isPending ? (update.variables.color ?? undefined) : color
  const kindLabel = isRecurring(kind) ? 'Recurring goal' : 'One-off goal'
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        data-slot="goal-color-trigger"
        aria-label={`${kindLabel}${shown ? `, ${shown}` : ''}. Change color`}
        title="Goal color"
        className="-m-1 inline-flex items-center justify-center rounded-md p-1 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <GoalIcon kind={kind} color={shown} className={className} tone={tone} />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-2" data-slot="goal-color-picker">
        <div role="radiogroup" aria-label="Goal color" className="flex items-center gap-1">
          <Swatch label="Default" checked={!shown} onPick={() => pick(null)}>
            <span className="size-3.5 rounded-full border border-soft-foreground" />
          </Swatch>
          {GOAL_COLORS.map((preset) => (
            <Swatch key={preset} label={colorName(preset)} checked={shown === preset} onPick={() => pick(preset)} color={preset}>
              <span className={cn('size-3.5 rounded-full', FILL[preset])} />
            </Swatch>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function Swatch({ label, checked, onPick, color, children }: { label: string; checked: boolean; onPick: () => void; color?: GoalColor; children: ReactNode }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      aria-label={label}
      title={label}
      data-slot="goal-color-swatch"
      data-color={color ?? 'default'}
      onClick={onPick}
      className={cn(
        'relative inline-flex size-7 items-center justify-center rounded-md hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        checked && 'bg-muted',
      )}
    >
      {children}
      {checked ? <CheckIcon className={cn('absolute size-2.5', color ? 'text-background' : 'text-foreground')} strokeWidth={3} aria-hidden="true" /> : null}
    </button>
  )
}
