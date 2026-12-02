import { useQueryClient } from '@tanstack/react-query'
import { XIcon, ZapIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'

import { createGoal, deleteGoal, goalQueryKeys, linkTaskToGoal } from '@/api/goals'
import { useUpdateManager } from '@/api/managers'
import { useProjects, useRunsIndex } from '@/api/queries'
import { TaskStateDot } from '@/components/task-state-dot'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { taskReference } from '@/lib/tasks-table'
import { taskState } from '@/lib/task-state'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { goalPath, newViewTaskPath } from './paths'
import { placeOf, placeTasks, useWorkspaceIndex } from './workspace-index'
import { clearLegacyDismissed, findHints, hasLegacyDismissed, isDismissed, mergeDismissed, readLegacyDismissed, type Hint, type HintItem } from './workspace-hints'

/** The workspace's hints, minus the dismissed ones and the ones acted on in this visit. */
export function useWorkspaceHints(workspace: ManagerSummary): { hints: Hint[]; dismiss: (hint: Hint) => void; settle: (hint: Hint) => void } {
  const index = useWorkspaceIndex()
  const runs = useRunsIndex().data?.runs
  const projects = useProjects().data?.projects
  const update = useUpdateManager(workspace.id)
  // Dismissed here and not yet on the record: hidden at once, and folded into the next write.
  const [pending, setPending] = useState<string[][]>([])
  const [settled, setSettled] = useState<ReadonlySet<string>>(new Set())
  const stored = workspace.hints?.dismissed
  const dismissed = useMemo(() => mergeDismissed(stored ?? [], pending), [stored, pending])
  // A promise, not `mutate`'s own callbacks: those are dropped when the hook remounts mid-save.
  const save = (next: string[][], after?: () => void) =>
    void update.mutateAsync({ hints: { dismissed: next } }).then(
      () => after?.(),
      () => toast('Could not save the dismissal: the hint may come back next visit.', { tone: 'danger' }),
    )

  useEffect(() => setPending([]), [workspace.id])
  // An earlier build kept dismissals in this browser: move them to the record once, then drop them.
  const migrated = useRef<string | null>(null)
  useEffect(() => {
    if (migrated.current === workspace.id || !hasLegacyDismissed(workspace.id)) return
    migrated.current = workspace.id
    const legacy = readLegacyDismissed(workspace.id)
    if (!legacy.length) return clearLegacyDismissed(workspace.id)
    setPending((was) => mergeDismissed(was, legacy))
    save(mergeDismissed(stored ?? [], legacy), () => clearLegacyDismissed(workspace.id))
  }, [workspace.id])

  const all = useMemo(() => {
    if (!runs || index.loading) return []
    const names = new Map((projects ?? []).map((project) => [project.id, project.name]))
    const places = placeTasks(runs, index)
    const goals = (index.goals.get(workspace.id) ?? []).filter((goal) => goal.status !== 'done')
    const loose: HintItem[] = []
    const byGoal = new Map<string, HintItem[]>()
    for (const run of runs) {
      // A routine's runs belong to the routine, and a dispatched child to its parent task.
      if (run.archived || run.automationId || run.dispatch?.parentRunId) continue
      const place = placeOf(places, run.projectId, run.id)
      if (place.workspace?.id !== workspace.id) continue
      const ref = taskReference(run)
      const item: HintItem = {
        key: `${run.projectId}/${run.id}`,
        projectId: run.projectId,
        runId: run.id,
        title: run.title,
        projectName: names.get(run.projectId) ?? run.projectId,
        createdAt: run.createdAt,
        state: taskState(run),
        ...(place.goal ? { goalId: place.goal.id } : {}),
        ...(ref?.kind === 'PR' ? { prNumber: ref.number } : {}),
      }
      if (!place.goal) loose.push(item)
      else byGoal.set(place.goal.id, [...(byGoal.get(place.goal.id) ?? []), item])
    }
    return findHints(loose, goals.map((goal) => ({ goal: { id: goal.id, title: goal.title }, items: byGoal.get(goal.id) ?? [] })))
  }, [runs, index, projects, workspace.id])

  const hints = useMemo(() => all.filter((hint) => !settled.has(hint.id) && !isDismissed(hint, dismissed)), [all, settled, dismissed])
  return {
    hints,
    dismiss: (hint) => {
      const set = [hint.items.map((item) => item.key)]
      setPending((was) => mergeDismissed(was, set))
      save(mergeDismissed(dismissed, set))
    },
    settle: (hint) => setSettled((was) => new Set(was).add(hint.id)),
  }
}

const actionLabel = (hint: Hint) => (hint.kind === 'loose' ? `Make “${hint.title}” a goal` : `Move them to “${hint.title}”`)

/**
 * One hint at a time under the say line ("1 of N", prototype `hint-say`): one action, a Why? that
 * shows its reasons and tasks, and a dismiss that never brings the same tasks back.
 */
export function WorkspaceHint({ workspace }: { workspace: ManagerSummary }) {
  const { hints, dismiss, settle } = useWorkspaceHints(workspace)
  const queryClient = useQueryClient()
  const [at, setAt] = useState(0)
  const [why, setWhy] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!hints.length) return null
  const position = Math.min(at, hints.length - 1)
  const hint = hints[position]!

  const act = async () => {
    setBusy(true)
    try {
      const purpose = hint.kind === 'loose'
        ? hint.from ? `Made from tasks in ${hint.from.title} with one topic.` : 'Made from tasks without a goal that share one topic.'
        : `Split out of “${hint.from?.title ?? ''}”.`
      const { goal } = await createGoal(workspace.id, { title: hint.title, kind: 'once', purpose, projects: [...new Set(hint.items.map((item) => item.projectId))] })
      // Linking moves a task: a task sits in one goal per workspace. A failure part way removes the new
      // goal and moves the tasks it took back, so a retry does not leave a second, partial goal.
      const moved: typeof hint.items = []
      try {
        for (const item of hint.items) {
          await linkTaskToGoal(workspace.id, goal.id, { projectId: item.projectId, runId: item.runId })
          moved.push(item)
        }
      } catch (error) {
        await deleteGoal(workspace.id, goal.id).catch(() => undefined)
        for (const item of moved) {
          if (item.goalId) await linkTaskToGoal(workspace.id, item.goalId, { projectId: item.projectId, runId: item.runId }).catch(() => undefined)
        }
        void queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(workspace.id) })
        throw error
      }
      settle(hint)
      setWhy(false)
      setAt(0)
      await queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(workspace.id) })
      if (hint.from) void queryClient.invalidateQueries({ queryKey: goalQueryKeys.detail(workspace.id, hint.from.id) })
      toast(`Made “${goal.title}” a goal with ${hint.items.length} tasks.`)
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not make the goal.', { tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }
  const onDismiss = () => {
    dismiss(hint)
    setWhy(false)
    setAt(0)
  }

  return (
    <div data-slot="ws-hint" className="mt-2">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 rounded-[10px] border border-dashed border-violet/45 px-2.5 py-1.5 text-meta">
        <ZapIcon className="size-3 shrink-0 text-violet" aria-hidden="true" />
        <span className="min-w-0 flex-1 basis-48 text-foreground">{hint.text}</span>
        <span className="flex items-center gap-1.5">
          <Button size="sm" variant="ghost" className="h-7 border border-border" disabled={busy} title={actionLabel(hint)} onClick={() => void act()} data-slot="ws-hint-do">
            {hint.kind === 'loose' ? 'Make it a goal' : 'Split it out'}
          </Button>
          <button type="button" className="px-1 text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline" aria-expanded={why} onClick={() => setWhy((open) => !open)} data-slot="ws-hint-why">
            Why?
          </button>
          <button type="button" className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Dismiss this hint" title="Dismiss" onClick={onDismiss} data-slot="ws-hint-dismiss">
            <XIcon className="size-3" aria-hidden="true" />
          </button>
          {hints.length > 1 ? (
            <button type="button" className="rounded-md px-1.5 py-0.5 text-xs text-muted-foreground tabular-nums hover:bg-muted hover:text-foreground" aria-label={`Hint ${position + 1} of ${hints.length}: show the next one`} onClick={() => { setAt((position + 1) % hints.length); setWhy(false) }} data-slot="ws-hint-next">
              {position + 1} of {hints.length}
            </button>
          ) : null}
        </span>
      </div>
      {why ? (
        <div data-slot="ws-hint-reasons" className="mt-1.5 rounded-xl border border-border bg-card px-3 py-2.5 text-meta">
          <p className="mb-1 text-muted-foreground">{actionLabel(hint)}: a new goal with these {hint.items.length} tasks moved into it.</p>
          <p className="mt-2 mb-1 text-xs text-soft-foreground">What it is based on</p>
          <ul className="ml-4 list-disc space-y-0.5">
            {hint.why.map((reason) => <li key={reason}>{reason}</li>)}
          </ul>
          <p className="mt-2.5 mb-1 text-xs text-soft-foreground">The tasks</p>
          <ul className="flex flex-col">
            {hint.items.map((item) => (
              <li key={item.key}>
                <Link to={newViewTaskPath(item.projectId, item.runId)} className="flex items-center gap-2 rounded-md px-1 py-1 hover:bg-muted">
                  <TaskStateDot state={item.state} />
                  <span className="min-w-0 flex-1 truncate">{item.title}</span>
                  <span className="shrink-0 text-xs text-soft-foreground">{item.projectName}</span>
                </Link>
              </li>
            ))}
          </ul>
          {hint.from ? <p className="mt-1.5 text-xs text-soft-foreground">Now in <Link to={goalPath(workspace.id, hint.from.id)} className="underline underline-offset-2">{hint.from.title}</Link>.</p> : null}
          <div className="mt-2.5 flex flex-wrap gap-2">
            <Button size="sm" disabled={busy} onClick={() => void act()}>{actionLabel(hint)}</Button>
            <Button size="sm" variant="ghost" onClick={onDismiss}>Dismiss</Button>
          </div>
          <p className="mt-2 text-xs text-soft-foreground">Found by matching task titles and projects, without AI. A dismissed hint does not come back for the same tasks.</p>
        </div>
      ) : null}
    </div>
  )
}
