import { useQueryClient } from '@tanstack/react-query'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { GitMergeIcon, MoreHorizontalIcon, SettingsIcon } from 'lucide-react'
import { useState } from 'react'
import { useNavigate } from 'react-router'

import { goalQueryKeys, useGoals, useWorkspaceRoutines, type GoalSummary, type GoalTaskEntry } from '@/api/goals'
import { managerKeys, mergeWorkspace, undoMergeWorkspace } from '@/api/managers'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { toast } from '@/components/ui/toaster'

import { workspacePath, workspaceSettingsPath } from './paths'

const UNDO_TOAST_MS = 10_000

/** True when a workspace only grants read-only access to its projects. */
export function isWorkspaceReadOnly(workspace: Pick<ManagerSummary, 'access' | 'projects' | 'projectAccess'>): boolean {
  if (workspace.access === 'read') {
    const overrides = Object.values(workspace.projectAccess ?? {})
    return !overrides.some((level) => level === 'write')
  }
  if (Array.isArray(workspace.projects) && workspace.projects.length > 0) {
    return workspace.projects.every((id) => workspace.projectAccess?.[id] === 'read')
  }
  return false
}

/** Projects required by a goal that the target workspace does not see yet. */
export function missingProjectsForGoal(
  goal: Pick<GoalSummary, 'projects'>,
  tasks: readonly Pick<GoalTaskEntry, 'projectId'>[],
  target: Pick<ManagerSummary, 'projects' | 'connectedProjectIds'>,
): string[] {
  if (target.projects === 'all') return []
  const have = new Set([...target.projects, ...(target.connectedProjectIds ?? [])])
  const needed = new Set<string>([...(goal.projects ?? []), ...tasks.map((task) => task.projectId)])
  return [...needed].filter((projectId) => !have.has(projectId))
}

export function formatWorkspaceMergeSummary(opts: {
  sourceName: string
  targetName: string
  totalGoals: number
  activeGoals: number
  routines: number
}): string {
  const { sourceName, targetName, totalGoals, activeGoals, routines } = opts
  const doneGoals = totalGoals - activeGoals
  const goalDetail =
    activeGoals > 0 && doneGoals > 0
      ? ` (${activeGoals} active, ${doneGoals} done)`
      : activeGoals === 0 && totalGoals > 0
        ? ' (all done)'
        : ''
  const parts: string[] = []
  if (totalGoals > 0) parts.push(`${totalGoals} ${totalGoals === 1 ? 'goal' : 'goals'}${goalDetail}`)
  if (routines > 0) parts.push(`${routines} ${routines === 1 ? 'routine' : 'routines'}`)
  parts.push('chat', 'rules', 'memory and projects')
  return `Its ${parts.join(', ')} move to ${targetName}, and ${sourceName} goes away; ${targetName}’s agent, accounts, autonomy and notifications stay as they are.`
}

/**
 * Workspace page header `⋯` menu (`#uc=ws-merge`, `#uc=ws-merge-closed`):
 * merges this workspace (active or closed) into another workspace, with a ~10s Undo toast.
 */
export function WorkspaceMoreMenu({
  workspace,
  workspaces,
}: {
  workspace: ManagerSummary
  workspaces: readonly ManagerSummary[]
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [mergeOpen, setMergeOpen] = useState(false)
  const [targetId, setTargetId] = useState('')
  const [merging, setMerging] = useState(false)
  const goalsQuery = useGoals(workspace.id)

  const others = workspaces.filter((candidate) => candidate.id !== workspace.id)
  const target = others.find((candidate) => candidate.id === targetId)
  const allGoals = goalsQuery.data?.goals ?? []
  const activeGoals = allGoals.filter((goal) => goal.status !== 'done').length
  // Jobs and the automations reporting here both move; read them only while the dialog is open.
  const routinesQuery = useWorkspaceRoutines(mergeOpen ? workspace.id : undefined)
  const routineCount = routinesQuery.data?.routines.length ?? workspace.jobs.length

  const invalidateBoth = (sourceId: string, destinationId: string) =>
    Promise.allSettled([
      queryClient.invalidateQueries({ queryKey: managerKeys.list }),
      queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(sourceId) }),
      queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(destinationId) }),
      queryClient.invalidateQueries({ queryKey: managerKeys.messages(sourceId) }),
      queryClient.invalidateQueries({ queryKey: managerKeys.messages(destinationId) }),
      queryClient.invalidateQueries({ queryKey: managerKeys.memory(sourceId) }),
      queryClient.invalidateQueries({ queryKey: managerKeys.memory(destinationId) }),
    ])

  const doMerge = async () => {
    if (!target || merging) return
    setMerging(true)
    const sourceId = workspace.id
    const sourceName = workspace.name
    const targetName = target.name
    const destinationId = target.id
    try {
      const res = await mergeWorkspace(sourceId, destinationId)
      setMergeOpen(false)
      setTargetId('')
      await invalidateBoth(sourceId, destinationId)
      void navigate(workspacePath(destinationId), { replace: true })
      toast(`Merged ${sourceName} into ${targetName}.`, {
        durationMs: UNDO_TOAST_MS,
        action: {
          label: 'Undo',
          onClick: () => {
            void undoMergeWorkspace(res.undoToken)
              .then(async () => {
                await invalidateBoth(sourceId, destinationId)
                void navigate(workspacePath(sourceId), { replace: true })
                toast('Undone.')
              })
              .catch((error: unknown) => {
                toast(error instanceof Error ? error.message : 'Could not undo workspace merge.', { tone: 'danger' })
              })
          },
        },
      })
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Could not merge workspace.', { tone: 'danger' })
    } finally {
      setMerging(false)
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`More for ${workspace.name}`}
            title="More for this workspace"
            data-slot="workspace-more-menu"
          >
            <MoreHorizontalIcon aria-hidden="true" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60" data-slot="workspace-more-content">
          <DropdownMenuLabel className="truncate">{workspace.name}</DropdownMenuLabel>
          {others.length > 0 ? (
            <DropdownMenuItem
              data-slot="workspace-merge-open"
              onSelect={() => {
                setTargetId('')
                setMergeOpen(true)
              }}
            >
              <GitMergeIcon aria-hidden="true" />
              Merge into another workspace…
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem
            data-slot="workspace-menu-settings"
            onSelect={() => void navigate(workspaceSettingsPath(workspace.id))}
          >
            <SettingsIcon aria-hidden="true" />
            Workspace settings
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={mergeOpen} onOpenChange={(next) => { if (!next && !merging) setMergeOpen(false) }}>
        <DialogContent data-slot="workspace-merge-dialog" className="max-w-md">
          <DialogHeader>
            <DialogTitle>Merge {workspace.name} into</DialogTitle>
            <DialogDescription>
              Pick the workspace that will take over everything here.
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-3">
            <Select value={targetId} onValueChange={setTargetId}>
              <SelectTrigger aria-label="Target workspace" data-slot="workspace-merge-target" className="w-full">
                <SelectValue placeholder="Another workspace…" />
              </SelectTrigger>
              <SelectContent>
                {others.map((candidate) => (
                  <SelectItem key={candidate.id} value={candidate.id}>
                    {candidate.name}{candidate.closed || candidate.inactive ? ' (closed)' : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {target ? (
              <p className="text-ui leading-relaxed text-muted-foreground" data-slot="workspace-merge-summary">
                {formatWorkspaceMergeSummary({
                  sourceName: workspace.name,
                  targetName: target.name,
                  totalGoals: allGoals.length,
                  activeGoals,
                  routines: routineCount,
                })}
              </p>
            ) : (
              <p className="text-meta text-soft-foreground">Pick where it goes.</p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={merging} onClick={() => setMergeOpen(false)}>
              Cancel
            </Button>
            <Button
              type="button"
              disabled={!target || merging}
              onClick={() => void doMerge()}
              data-slot="workspace-merge-confirm"
            >
              {merging ? 'Merging…' : 'Merge'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
