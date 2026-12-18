import { useQueryClient } from '@tanstack/react-query'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { CheckIcon, CircleDotIcon, GitMergeIcon, RepeatIcon, SettingsIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'

import { goalQueryKeys, useGoals, useWorkspaceRoutines, type GoalSummary, type GoalTaskEntry } from '@/api/goals'
import { managerKeys, mergeWorkspace, undoMergeWorkspace } from '@/api/managers'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/toaster'

import { doneGoalsPath, NEW_VIEW_NOW, routinesPath, workspaceChatPath, workspaceSettingsPath } from './paths'
import { RowMenu, type RowMenuItem } from './row-menu'
import { useNewViewPhone } from './new-view-shell'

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
  const [open, setOpen] = useState(false)
  const phone = useNewViewPhone()
  const navigate = useNavigate()
  const { items, dialog } = useWorkspaceMenu(workspace, workspaces)
  const shortcuts: RowMenuItem[] = phone ? [
    { key: 'routines', label: 'Routines', icon: RepeatIcon, onSelect: () => void navigate(routinesPath(workspace.id)) },
    { key: 'done', label: 'Done', icon: CheckIcon, onSelect: () => void navigate(doneGoalsPath(workspace.id)) },
  ] : [
    { key: 'today', label: 'Today', icon: CircleDotIcon, onSelect: () => void navigate(`${NEW_VIEW_NOW}?ws=${encodeURIComponent(workspace.id)}`) },
  ]
  return (
    <>
      <RowMenu
        label={`More for ${workspace.name}`}
        title={workspace.name}
        triggerTitle="More for this workspace"
        items={[...shortcuts, ...items]}
        open={open}
        onOpenChange={setOpen}
        reveal={null}
        triggerSlot="workspace-more-menu"
        contentSlot="workspace-more-content"
      />
      {dialog}
    </>
  )
}

/** The workspace menu's items and the merge dialog they open: the header's ⋯ and every workspace row share them. */
export function useWorkspaceMenu(workspace: ManagerSummary, workspaces: readonly ManagerSummary[]): { items: RowMenuItem[]; dialog: ReactNode } {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [mergeOpen, setMergeOpen] = useState(false)
  const [targetId, setTargetId] = useState('')
  const [merging, setMerging] = useState(false)
  // Read only while the dialog is open: every sidebar row carries this menu.
  const goalsQuery = useGoals(mergeOpen ? workspace.id : undefined)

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
      void navigate(workspaceChatPath(destinationId), { replace: true })
      toast(`Merged ${sourceName} into ${targetName}.`, {
        durationMs: UNDO_TOAST_MS,
        action: {
          label: 'Undo',
          onClick: () => {
            void undoMergeWorkspace(res.undoToken)
              .then(async () => {
                await invalidateBoth(sourceId, destinationId)
                void navigate(workspaceChatPath(sourceId), { replace: true })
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

  const items: RowMenuItem[] = [
    ...(others.length > 0
      ? [{
          key: 'merge',
          label: 'Merge into another workspace…',
          icon: GitMergeIcon,
          slot: 'workspace-merge-open',
          onSelect: () => {
            setTargetId('')
            setMergeOpen(true)
          },
        }]
      : []),
    { key: 'settings', label: 'Workspace settings', icon: SettingsIcon, slot: 'workspace-menu-settings', onSelect: () => void navigate(workspaceSettingsPath(workspace.id)) },
  ]

  const dialog = (
    <>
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
  return { items, dialog }
}
