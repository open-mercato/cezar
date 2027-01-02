import { PlayIcon, RotateCwIcon } from 'lucide-react'
import { useEffect, useState } from 'react'

import { ApiError } from '@/api/client'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

import { hasLiveRun, jobRefusalText, QUEUED_MS, runNowView, startedRunShown, STARTED_MS, type RunNowPhase } from './routines-model'
import type { Routine, RoutineActions } from './routines-source'

/** "Started" stays this long even when the new run is already listed. */
const STARTED_SHOWN_MS = 1500

const ROW_BUTTON = 'inline-flex items-center gap-1 rounded-full border border-border bg-transparent px-2.5 py-0.5 text-xs text-foreground hover:bg-card disabled:opacity-50'

/** The phase a failed Run now lands in: a job's 409 (running, a watch check, inactive) is a calm note, not a failure. */
export function phaseOfError(routine: Pick<Routine, 'source'>, error: unknown): RunNowPhase {
  const reason = error instanceof Error && error.message ? error.message : 'Could not start a run'
  if (error instanceof ApiError && error.status === 409 && routine.source.kind === 'job') return { k: 'busy', reason: jobRefusalText(reason) }
  return { k: 'failed', reason }
}

/**
 * Run now, the same in the routine sheet, a Routines row and the goal rail: a click starts the
 * routine as its schedule would; its progress and any trouble show inline, never as a toast.
 */
export function RunNowButton({ routine, actions, variant = 'row', className, idleLabel, onStarted }: {
  routine: Routine
  actions: Pick<RoutineActions, 'runNow'>
  variant?: 'row' | 'sheet'
  className?: string
  /** The resting label instead of Run now (the goal panel's Run again after a failure). */
  idleLabel?: string
  /** A run started or queued: the routine sheet drops its failure banner. */
  onStarted?: () => void
}) {
  const [phase, setPhase] = useState<RunNowPhase>({ k: 'idle' })
  const live = hasLiveRun(routine)
  // "Started" stays until the new run shows up, or a few seconds at most; "Queued" until it shows up.
  const startedAt = phase.k === 'started' || phase.k === 'queued' ? phase.at : null
  const shown = startedAt !== null && startedRunShown(routine, startedAt)
  const queued = phase.k === 'queued'
  useEffect(() => {
    if (startedAt === null) return
    const timer = window.setTimeout(() => setPhase({ k: 'idle' }), shown ? (queued ? 0 : STARTED_SHOWN_MS) : queued ? QUEUED_MS : STARTED_MS)
    return () => window.clearTimeout(timer)
  }, [startedAt, shown, queued])
  // A refusal note lasts as long as that run; with none visible, a few seconds.
  useEffect(() => {
    if (phase.k !== 'busy' || live) return
    const timer = window.setTimeout(() => setPhase({ k: 'idle' }), STARTED_MS)
    return () => window.clearTimeout(timer)
  }, [phase.k, live])
  if (routine.pending) return null
  const shownView = runNowView(phase, live)
  const view = idleLabel && shownView.label === 'Run now' ? { ...shownView, label: idleLabel } : shownView
  const start = async () => {
    setPhase({ k: 'starting' })
    try {
      const result = await actions.runNow(routine)
      setPhase({ k: result?.queued ? 'queued' : 'started', at: Date.now() })
      onStarted?.()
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
