import { PlayIcon, RotateCwIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { ApiError, RunNowUnavailableError } from '@/api/client'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { hasLiveRun, runNowView, startedRunShown, STARTED_MS, type RunNowPhase } from './routines-model'
import type { Routine, RoutineActions } from './routines-source'

/** "Started" stays this long even when the new run is already listed. */
const STARTED_SHOWN_MS = 1500

const ROW_BUTTON = 'inline-flex items-center gap-1 rounded-full border border-border bg-transparent px-2.5 py-0.5 text-xs text-foreground hover:bg-card disabled:opacity-50'

/** The phase a failed Run now lands in: a job's 409 is a turn already in progress. */
export function phaseOfError(routine: Pick<Routine, 'source'>, error: unknown): RunNowPhase {
  if (error instanceof RunNowUnavailableError) return { k: 'unavailable' }
  const reason = error instanceof Error && error.message ? error.message : 'Could not start a run'
  if (error instanceof ApiError && error.status === 409 && routine.source.kind === 'job') return { k: 'busy', reason }
  return { k: 'failed', reason }
}

/**
 * Run now, the same in the routine sheet, a Routines row and the goal rail: a click starts the
 * routine as its schedule would; its progress and any trouble show inline, never as a toast.
 */
export function RunNowButton({ routine, actions, variant = 'row', className }: {
  routine: Routine
  actions: Pick<RoutineActions, 'runNow'>
  variant?: 'row' | 'sheet'
  className?: string
}) {
  const [phase, setPhase] = useState<RunNowPhase>({ k: 'idle' })
  const live = hasLiveRun(routine)
  // "Started" stays until the new run shows up, or a few seconds at most.
  const startedAt = phase.k === 'started' ? phase.at : null
  const shown = startedAt !== null && startedRunShown(routine, startedAt)
  useEffect(() => {
    if (startedAt === null) return
    const timer = window.setTimeout(() => setPhase({ k: 'idle' }), shown ? STARTED_SHOWN_MS : STARTED_MS)
    return () => window.clearTimeout(timer)
  }, [startedAt, shown])
  // An "already running" note lasts as long as that run; with none visible, a few seconds.
  useEffect(() => {
    if (phase.k !== 'busy' || live) return
    const timer = window.setTimeout(() => setPhase({ k: 'idle' }), STARTED_MS)
    return () => window.clearTimeout(timer)
  }, [phase.k, live])
  if (routine.pending) return null
  const view = runNowView(phase, live)
  const start = async () => {
    setPhase({ k: 'starting' })
    try {
      await actions.runNow(routine)
      setPhase({ k: 'started', at: Date.now() })
    } catch (error) {
      setPhase(phaseOfError(routine, error))
    }
  }
  const Icon = phase.k === 'failed' ? RotateCwIcon : PlayIcon
  const note = view.note ? (
    <span role="status" data-slot="run-now-note" className={cn('text-xs', view.note.tone === 'bad' ? 'text-danger-strong' : 'text-muted-foreground')}>{view.note.text}</span>
  ) : null
  return (
    <span data-slot="run-now" data-phase={live && phase.k === 'idle' ? 'live' : phase.k} className={cn('inline-flex flex-wrap items-center gap-x-2 gap-y-0.5', className)}>
      {variant === 'sheet' ? (
        <Button size="sm" variant="ghost" disabled={view.disabled} onClick={() => void start()} data-slot="run-now-button">
          <Icon aria-hidden="true" />{view.label}
        </Button>
      ) : (
        <button type="button" className={ROW_BUTTON} disabled={view.disabled} onClick={() => void start()} data-slot="run-now-button">
          <Icon className="size-3" aria-hidden="true" />{view.label}
        </button>
      )}
      {note}
    </span>
  )
}
