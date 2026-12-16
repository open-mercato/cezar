import { useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode } from 'react'

import { combineGoalRoutines, goalQueryKeys } from '@/api/goals'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import { SELF_REVIEW_PREPARE_COMMAND, type ManagerSummary } from '@open-mercato/cezar-api-client'

import type { Routine, RoutineActions } from '../routines-source'

const ROW = 'flex w-full items-start gap-2.5 rounded-lg border border-border px-3 py-2 text-left hover:bg-card'

function projectsOf(routine: Routine): string {
  return routine.what.kind === 'task' ? routine.what.project : 'Workspace'
}

/**
 * Attach (spec 2026-12-16-multi-project-automations § 3): file routines in no goal under this one.
 * `suggested` opens on the routines that look like this goal's work, the menu on every one.
 */
/** A routine in a project outside the workspace (spec § 3.5): shown, not pickable, until its project is connected. */
export type OutsideRoutine = { key: string; title: string; projectId: string; project: string }
/** A project outside the workspace with no routines to list: connecting it is the only step. */
export type OutsideProject = { projectId: string; project: string }

export function AttachRoutinesDialog({ open, onOpenChange, goalTitle, routines, suggested, actions, goalId, onDismiss, outside = [], outsideEmpty = [], outsideMore = 0, connecting = false, onConnect }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  goalId: string
  goalTitle: string
  routines: readonly Routine[]
  suggested: boolean
  actions: RoutineActions
  onDismiss?: (ids: readonly string[]) => void
  outside?: readonly OutsideRoutine[]
  outsideEmpty?: readonly OutsideProject[]
  /** Projects outside the workspace not read for this list. */
  outsideMore?: number
  connecting?: boolean
  onConnect?: (projectId: string) => void
}) {
  // A suggestion opens with every routine picked; the manual list starts empty (review of #2888).
  const [chosen, setChosen] = useState<ReadonlySet<string>>(() => new Set(suggested ? routines.map((routine) => routine.id) : []))
  const picked = routines.filter((routine) => chosen.has(routine.id))
  const hasOutside = outside.length > 0 || outsideEmpty.length > 0 || outsideMore > 0
  const toggle = (id: string) => setChosen((current) => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })
  // The loop has gaps between moves, so one flag holds every button until the whole attach settles.
  const [saving, setSaving] = useState(false)
  const attach = async () => {
    if (saving) return
    setSaving(true)
    try {
      for (const routine of picked) await actions.setGoal(routine, goalId)
      toast(picked.length === 1 ? `“${picked[0]!.title}” is in “${goalTitle}”.` : `${picked.length} routines are in “${goalTitle}”.`)
      onOpenChange(false)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not add the routines', { tone: 'danger' })
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="goal-routine-attach" className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>{suggested ? 'These look like this goal’s work' : 'Add an existing routine'}</DialogTitle>
          <DialogDescription>To “{goalTitle}”. The tasks it starts show in this goal.</DialogDescription>
        </DialogHeader>
        <div className="flex max-h-[50dvh] flex-col gap-1.5 overflow-y-auto">
          {routines.length === 0 ? (
            <p data-slot="goal-routine-attach-empty" className="text-meta text-muted-foreground">
              Every routine here is already in a goal.{hasOutside ? ' Connecting a project below lets you add its routines.' : ''}
            </p>
          ) : null}
          {routines.map((routine) => {
            const on = chosen.has(routine.id)
            return (
              <button key={routine.id} type="button" role="checkbox" aria-checked={on} data-slot="goal-routine-attach-row" onClick={() => toggle(routine.id)} className={cn(ROW, on && 'border-primary/50')}>
                <span aria-hidden="true" className="mt-0.5 text-sm">{on ? '☑' : '☐'}</span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-ui font-medium">{routine.title}</span>
                  <span className="block truncate text-meta text-muted-foreground">{routine.when} · {projectsOf(routine)} · {routine.runs7d} run{routine.runs7d === 1 ? '' : 's'} this week</span>
                </span>
              </button>
            )
          })}
          {outside.map((routine) => (
            <div key={routine.key} aria-disabled="true" data-slot="goal-routine-attach-outside" className={cn(ROW, 'cursor-default opacity-70 hover:bg-transparent')}>
              <span aria-hidden="true" className="mt-0.5 text-sm text-muted-foreground">☐</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui font-medium">{routine.title}</span>
                <span className="block text-meta text-muted-foreground">
                  {routine.project} is not in this workspace{onConnect ? <> · <button type="button" data-slot="goal-routine-attach-connect" disabled={actions.busy || saving || connecting} onClick={() => onConnect(routine.projectId)} className="font-medium text-primary hover:underline">Connect it</button></> : null}
                </span>
              </span>
            </div>
          ))}
          {outsideEmpty.map((project) => (
            <div key={project.projectId} aria-disabled="true" data-slot="goal-routine-attach-outside-project" className={cn(ROW, 'cursor-default opacity-70 hover:bg-transparent')}>
              <span aria-hidden="true" className="mt-0.5 text-sm text-muted-foreground">☐</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui font-medium">{project.project}</span>
                <span className="block text-meta text-muted-foreground">
                  Not in this workspace, no routines yet{onConnect ? <> · <button type="button" data-slot="goal-routine-attach-connect" disabled={actions.busy || saving || connecting} onClick={() => onConnect(project.projectId)} className="font-medium text-primary hover:underline">Connect it</button></> : null}
                </span>
              </span>
            </div>
          ))}
          {outsideMore > 0 ? (
            <p data-slot="goal-routine-attach-more" className="px-1 text-meta text-muted-foreground">
              {outsideMore === 1
                ? '1 more project outside this workspace is not listed. Connect it in the workspace’s settings to see its routines.'
                : `${outsideMore} more projects outside this workspace are not listed. Connect them in the workspace’s settings to see their routines.`}
            </p>
          ) : null}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          {suggested && onDismiss ? (
            <Button variant="ghost" size="sm" data-slot="goal-routine-attach-dismiss" onClick={() => { onDismiss(routines.map((routine) => routine.id)); onOpenChange(false) }}>Not this goal’s work</Button>
          ) : <span />}
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button size="sm" data-slot="goal-routine-attach-confirm" disabled={actions.busy || saving || picked.length === 0} onClick={() => void attach()}>Add to this goal</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Combine (spec § 6): routines doing the same work in different projects become one routine
 * across those projects, added switched off; the originals are paused and marked replaced.
 */
/** Why "Keep my script" cannot work for these routines (spec § 6.1), or undefined. The server also checks folder and environment. */
export function keepScriptBlocked(routines: readonly Routine[]): string | undefined {
  if (routines.some((routine) => !routine.prepareJson)) return 'Their script prints text, not JSON items, so only the template works.'
  const run = routines[0]?.prepareRun?.trim()
  if (routines.some((routine) => routine.prepareRun?.trim() !== run)) return 'Their scripts differ, so only the template works.'
  return undefined
}

export function CombineRoutinesDialog({ open, onOpenChange, manager, goalId, goalTitle, routines }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  manager: ManagerSummary
  goalId: string
  goalTitle: string
  routines: readonly Routine[]
}) {
  const client = useQueryClient()
  const [script, setScript] = useState<'template' | 'keep'>('template')
  const keepBlocked = keepScriptBlocked(routines)
  const [busy, setBusy] = useState(false)
  const first = routines[0]
  const projects = routines.map(projectsOf).join(' and ')
  const combine = async () => {
    setBusy(true)
    try {
      const done = await combineGoalRoutines(manager.id, goalId, { routineIds: routines.map((routine) => routine.id), script })
      toast(`One routine now covers ${projects}. Review its script to turn it on.${done.seen ? ` ${done.seen === 1 ? 'One PR that already had a task' : `${done.seen} PRs that already had a task`} won’t start another.` : ''}`)
      for (const warning of done.warnings ?? []) toast(warning, { tone: 'danger' })
      onOpenChange(false)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not combine them', { tone: 'danger' })
    } finally {
      setBusy(false)
      void client.invalidateQueries({ queryKey: goalQueryKeys.routines(manager.id).slice(0, 4) })
      void client.invalidateQueries({ queryKey: goalQueryKeys.list(manager.id) })
    }
  }
  const option = (value: 'template' | 'keep', title: string, detail: string, disabled = false) => (
    <button type="button" role="radio" aria-checked={script === value} disabled={disabled} data-slot={`goal-routine-combine-${value}`} onClick={() => setScript(value)} className={cn(ROW, script === value && 'border-primary/50 bg-card', disabled && 'cursor-not-allowed opacity-60 hover:bg-transparent')}>
      <span aria-hidden="true" className="mt-0.5 text-sm">{script === value ? '◉' : '○'}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-ui font-medium">{title}</span>
        <span className="block text-meta text-muted-foreground">{detail}</span>
      </span>
    </button>
  )
  const step = (n: number, title: string, body: ReactNode) => (
    <div className="flex gap-2.5">
      <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-xs tabular-nums">{n}</span>
      <div className="min-w-0 flex-1"><p className="text-ui font-medium">{title}</p><div className="text-meta text-muted-foreground">{body}</div></div>
    </div>
  )
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-slot="goal-routine-combine" className="sm:max-w-[520px]">
        <DialogHeader>
          <DialogTitle>Make them one routine</DialogTitle>
          <DialogDescription>“{first?.title}” in {projects}, in “{goalTitle}”.</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-3">
          {step(1, 'Script', (
            <div className="mt-1 flex flex-col gap-1.5">
              <span>One routine starts a task for every item its script prints, in the project it came from.</span>
              {option('template', 'Use the self-review template (recommended)', 'Prints every PR of yours that is open, not a draft and green, as an item. You review it before it runs.')}
              {option('keep', 'Keep my script', keepBlocked ?? 'Its JSON output is one item per run, as before.', Boolean(keepBlocked))}
              <pre className="max-h-24 overflow-auto rounded-md bg-muted px-2 py-1 text-xs whitespace-pre-wrap break-all">{script === 'template' ? SELF_REVIEW_PREPARE_COMMAND : (first?.prepareRun ?? '')}</pre>
            </div>
          ))}
          {step(2, 'Already handled', 'PRs these routines already started a task for are not started again.')}
          {step(3, 'Pace', `At most ${routines.length} tasks a round, as before.`)}
          {step(4, `The ${routines.length} routines`, 'Paused and marked replaced, not deleted. The goal shows one routine.')}
        </div>
        <DialogFooter className="gap-2 sm:justify-between">
          <span className="self-center text-meta text-muted-foreground">Added switched off until you review the script.</span>
          <div className="flex gap-2">
            <Button variant="ghost" size="sm" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button size="sm" data-slot="goal-routine-combine-confirm" disabled={busy || routines.length < 2} onClick={() => void combine()}>Combine</Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
