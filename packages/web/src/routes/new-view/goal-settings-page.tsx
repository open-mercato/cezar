import {
  CheckIcon,
  PauseIcon,
  PlayIcon,
  SettingsIcon,
  Trash2Icon,
} from 'lucide-react'
import { GoalIcon } from './goal-icon'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'

import {
  deleteGoal,
  goalQueryKeys,
  markGoalDone,
  pauseGoal,
  resumeGoal,
  updateGoal,
  useGoalDetail,
  type UpdateGoalInput,
} from '@/api/goals'
import { useProjects } from '@/api/queries'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import {
  isQuickTasksGoal,
  type GoalAutonomySetting,
  type GoalKind,
  type GoalMergeProposalsSetting,
  type GoalMergeWaitForChecksSetting,
  type GoalNotifyModeSetting,
  type ManagerSummary,
} from '@open-mercato/cezar-api-client'

import { anchorTarget, useAnchorSeek } from './anchor-seek'
import { useNewViewPhone } from './new-view-shell'
import { goalMemoryPath, goalPath, workspaceHomePath, workspaceSettingsPath } from './paths'
import { resolveWorkspaceProjects } from './use-workspace-workflows'
import {
  AUTONOMY_OPTIONS,
  MERGE_PROPOSAL_OPTIONS,
  mergeModeOf,
  NOTIFY_OPTIONS,
  SegmentedControl,
} from './workspace-settings-page'

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Compact section wrapper inside the goal settings popover / phone sheet. */
function PopoverSection({
  id,
  highlighted,
  title,
  description,
  children,
}: {
  id?: string
  highlighted?: boolean
  title: string
  description?: string
  children: ReactNode
}) {
  return (
    <section
      id={id}
      data-slot="goal-settings-section"
      data-highlighted={highlighted ? 'true' : undefined}
      className={cn(
        'flex scroll-mt-4 flex-col gap-2 border-t border-border py-3 transition-colors duration-500 first:border-t-0 first:pt-0',
        highlighted && '-mx-2 rounded-lg bg-violet/10 px-2 ring-1 ring-violet/35',
      )}
    >
      <div>
        <h3 className="text-ui font-semibold text-foreground">{title}</h3>
        {description ? <p className="mt-0.5 text-meta text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </section>
  )
}

/**
 * Goal settings (prototype `goalMenu`): a popover anchored to the goal header's ⚙ button on
 * desktop, and a bottom sheet on phone. Supports deep-link anchors (`#status`, `#merges`,
 * `#memory-section`, `#projects`, `#rules`, `#notify`). Use `?memory=edit` to open the memory
 * editor directly. The goal route also accepts the legacy `#memory` editor link.
 */
export function GoalSettingsPopover({
  workspace,
  goalId,
  open,
  onOpenChange,
  trigger,
}: {
  workspace: ManagerSummary
  goalId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  trigger: ReactNode
}) {
  const phone = useNewViewPhone()

  if (phone) {
    return (
      <>
        <Sheet open={open} onOpenChange={onOpenChange}>
          <SheetTrigger asChild>{trigger}</SheetTrigger>
          <SheetContent
            side="bottom"
            data-slot="goal-settings-sheet"
            className="max-h-[90dvh] gap-0 overflow-y-auto rounded-t-2xl p-0"
          >
            <SheetHeader className="px-4 pt-4 pb-2">
              <SheetTitle className="text-ui font-semibold">Goal settings</SheetTitle>
              <SheetDescription className="sr-only">
                Overrides for this goal in {workspace.name}
              </SheetDescription>
            </SheetHeader>
            <div className="px-4 pb-5">
              <GoalSettingsBody
                workspace={workspace}
                goalId={goalId}
                open={open}
                onClose={() => onOpenChange(false)}
              />
            </div>
          </SheetContent>
        </Sheet>
      </>
    )
  }

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={6}
        data-slot="goal-settings-popover"
        className="max-h-[82dvh] w-[420px] max-w-[calc(100vw-2rem)] overflow-y-auto p-4"
      >
        <p className="eyebrow mb-2 text-soft-foreground">This goal</p>
        <GoalSettingsBody
          workspace={workspace}
          goalId={goalId}
          open={open}
          onClose={() => onOpenChange(false)}
        />
      </PopoverContent>
    </Popover>
  )
}

function GoalSettingsBody({
  workspace,
  goalId,
  open,
  onClose,
}: {
  workspace: ManagerSummary
  goalId: string
  open: boolean
  onClose: () => void
}) {
  const navigate = useNavigate()
  const phone = useNewViewPhone()
  const { hash, state } = useLocation()
  const queryClient = useQueryClient()
  const detailQuery = useGoalDetail(workspace.id, open ? goalId : undefined)
  const goal = detailQuery.data?.goal
  const projectsQuery = useProjects()
  const allProjects = useMemo(
    () => (projectsQuery.data?.projects ?? []).filter((project) => project.status !== 'missing'),
    [projectsQuery.data?.projects],
  )
  const workspaceProjects = useMemo(
    () => resolveWorkspaceProjects(workspace, allProjects),
    [workspace, allProjects],
  )

  const [title, setTitle] = useState('')
  const [purpose, setPurpose] = useState('')
  const [deleteOpen, setDeleteOpen] = useState(false)
  // A boolean, not the goal: each refetch after a change must not seek and flash again.
  const highlightedSection = useAnchorSeek(open ? anchorTarget(hash, { 'memory-section': 'memory' }) : null, goal !== undefined)
  const [resumeRoutines, setResumeRoutines] = useState(false)

  useEffect(() => {
    if (!goal) return
    setTitle(goal.title)
    setPurpose(goal.purpose ?? '')
  }, [goal?.id, goal?.title, goal?.purpose])

  const invalidate = () => {
    // The list key also covers the goal detail and its memory.
    void queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(workspace.id) })
  }

  const updateMutation = useMutation({
    mutationFn: (patch: UpdateGoalInput) => updateGoal(workspace.id, goalId, patch),
    onSuccess: () => invalidate(),
    onError: (error) => toast(errorMessage(error), { tone: 'danger' }),
  })

  const lifecycleMutation = useMutation({
    mutationFn: async (action: 'pause' | 'resume' | 'done') => {
      if (action === 'pause') return pauseGoal(workspace.id, goalId)
      if (action === 'done') return markGoalDone(workspace.id, goalId)
      return resumeGoal(workspace.id, goalId, { resumeRoutines })
    },
    onSuccess: (_data, action) => {
      invalidate()
      toast(action === 'done' ? 'Marked goal as done.' : action === 'pause' ? 'Goal paused.' : 'Goal reopened.')
    },
    onError: (error) => toast(errorMessage(error), { tone: 'danger' }),
  })

  const deleteMutation = useMutation({
    mutationFn: () => deleteGoal(workspace.id, goalId),
    onSuccess: () => {
      invalidate()
      setDeleteOpen(false)
      onClose()
      void navigate(workspaceHomePath(workspace.id, phone), { replace: true })
    },
    onError: (error) => toast(errorMessage(error), { tone: 'danger' }),
  })

  if (detailQuery.isPending) {
    return <p className="py-4 text-meta text-muted-foreground">Loading goal settings…</p>
  }

  if (!goal) {
    return (
      <p className="py-4 text-meta text-muted-foreground">
        This goal is gone. It may have been deleted or belongs to another computer.
      </p>
    )
  }

  const workspaceAutonomy = workspace.autonomy ?? 'routine'
  const workspaceNotify = workspace.notifyMode ?? (workspace.notify === false ? 'off' : 'decisions')
  const workspaceMerges = workspace.mergeProposals ?? 'card'

  const autonomySetting: GoalAutonomySetting = goal.settings?.autonomy ?? 'inherit'
  const notifySetting: GoalNotifyModeSetting = goal.settings?.notifyMode ?? 'inherit'
  // On/off only (F5 #2608): an older `chip` override reads as on.
  const storedMerge = goal.settings?.mergeProposals ?? 'inherit'
  const mergeSetting: GoalMergeProposalsSetting = storedMerge === 'chip' ? 'card' : storedMerge
  const waitSetting: GoalMergeWaitForChecksSetting = goal.settings?.mergeWaitForChecks ?? 'inherit'
  const goalMergesOff = mergeSetting === 'off' || (mergeSetting === 'inherit' && mergeModeOf(workspaceMerges) === 'off')

  const dirtyIdentity = title.trim() !== goal.title || purpose.trim() !== (goal.purpose ?? '').trim()

  const saveIdentity = () => {
    const trimmed = title.trim()
    if (!trimmed) {
      toast('Goal title cannot be empty.', { tone: 'danger' })
      return
    }
    updateMutation.mutate(
      { title: trimmed, purpose: purpose.trim() || null },
      { onSuccess: () => toast('Saved.') },
    )
  }

  const patchSettings = (next: Partial<NonNullable<UpdateGoalInput['settings']>>, msg?: string) => {
    updateMutation.mutate(
      { settings: { ...goal.settings, ...next } },
      {
        onSuccess: () => {
          if (msg) toast(msg)
        },
      },
    )
  }

  const inheritsAllProjects = !goal.projects || goal.projects.length === 0
  const selectedProjects = new Set(goal.projects ?? [])

  const toggleProjectScope = (projectId: string, included: boolean) => {
    const base = inheritsAllProjects
      ? workspaceProjects.map((project) => project.id)
      : [...(goal.projects ?? [])]
    const next = included
      ? Array.from(new Set([...base, projectId]))
      : base.filter((id) => id !== projectId)
    if (next.length === 0) {
      toast('Keep at least one project, or inherit all workspace projects.', { tone: 'danger' })
      return
    }
    const matchesAll =
      workspaceProjects.length > 0 &&
      workspaceProjects.every((project) => next.includes(project.id)) &&
      next.length === workspaceProjects.length
    updateMutation.mutate({ projects: matchesAll ? null : next })
  }

  const workspaceAutonomyLabel =
    AUTONOMY_OPTIONS.find((option) => option.value === workspaceAutonomy)?.label ?? workspaceAutonomy
  const workspaceNotifyLabel =
    NOTIFY_OPTIONS.find((option) => option.value === workspaceNotify)?.label ?? workspaceNotify
  const workspaceMergeLabel =
    MERGE_PROPOSAL_OPTIONS.find((option) => option.value === mergeModeOf(workspaceMerges))?.label ?? workspaceMerges

  const pausedWithGoalCount = goal.routineRefs.filter((ref) => ref.pausedWithGoal).length

  return (
    <div className="flex flex-col" data-slot="goal-settings-body">
      {/* Goal identity & kind */}
      <PopoverSection title="Goal">
        <div className="flex items-center gap-2">
          <GoalIcon kind={goal.kind} color={goal.color} className="size-3.5" tone="text-muted-foreground" />
          <Input
            aria-label="Goal title"
            value={title}
            maxLength={160}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Goal title"
            className="h-8 text-ui"
          />
        </div>
        <Textarea
          aria-label="Goal purpose"
          rows={2}
          value={purpose}
          maxLength={2000}
          onChange={(event) => setPurpose(event.target.value)}
          placeholder="Notes or scope for this goal…"
          className="text-meta"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <SegmentedControl<GoalKind>
            label="Goal kind"
            value={goal.kind}
            options={[
              { value: 'once', label: 'One-off' },
              { value: 'ongoing', label: 'Recurring' },
            ]}
            disabled={updateMutation.isPending}
            onChange={(kind) => updateMutation.mutate({ kind })}
          />
          {dirtyIdentity ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={updateMutation.isPending}
              onClick={saveIdentity}
            >
              Save
            </Button>
          ) : null}
        </div>
      </PopoverSection>

      {/* Projects */}
      <PopoverSection
        id="projects"
        highlighted={highlightedSection === 'projects'}
        title="Projects"
      >
        <label className="flex items-center justify-between gap-2 rounded-md border border-border bg-card/50 px-2.5 py-1.5 text-meta">
          <span>
            Follow {workspace.name} ({workspaceProjects.length})
          </span>
          <Switch
            aria-label="Inherit workspace projects"
            checked={inheritsAllProjects}
            disabled={updateMutation.isPending || workspaceProjects.length === 0}
            onCheckedChange={(checked) => {
              if (checked) {
                updateMutation.mutate({ projects: null })
              } else if (workspaceProjects.length > 0) {
                updateMutation.mutate({ projects: workspaceProjects.map((project) => project.id) })
              }
            }}
          />
        </label>
        {!inheritsAllProjects ? (
          <div className="flex flex-col divide-y divide-border rounded-md border border-border">
            {workspaceProjects.map((project) => (
              <label key={project.id} className="flex items-center justify-between gap-2 px-2.5 py-1.5 text-meta">
                <span className="truncate font-mono">{project.name}</span>
                <Switch
                  aria-label={`Include ${project.name}`}
                  checked={selectedProjects.has(project.id)}
                  disabled={updateMutation.isPending}
                  onCheckedChange={(checked) => toggleProjectScope(project.id, checked)}
                />
              </label>
            ))}
          </div>
        ) : null}
      </PopoverSection>

      {/* Autonomy override */}
      <PopoverSection
        id="rules"
        highlighted={highlightedSection === 'rules'}
        title="Does alone"
      >
        <Select
          value={autonomySetting}
          disabled={updateMutation.isPending}
          onValueChange={(value) => patchSettings({ autonomy: value as GoalAutonomySetting })}
        >
          <SelectTrigger aria-label="Goal autonomy" size="sm" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="inherit">Follow {workspace.name} ({workspaceAutonomyLabel})</SelectItem>
            {AUTONOMY_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PopoverSection>

      {/* Merge proposals override */}
      <PopoverSection
        id="merges"
        highlighted={highlightedSection === 'merges'}
        title="Merges"
        description="Ask first: the goal asks in its chat before a ready pull request merges. Automatic: it merges as you, or asks when GitHub blocks it. Off: the pull request just shows as ready."
      >
        <SegmentedControl<GoalMergeProposalsSetting>
          label="Goal merges"
          value={mergeSetting}
          options={[
            { value: 'inherit', label: `Follow (${workspaceMergeLabel})` },
            ...MERGE_PROPOSAL_OPTIONS,
          ]}
          disabled={updateMutation.isPending}
          onChange={(mergeProposals) => patchSettings({ mergeProposals })}
        />
        {!goalMergesOff && (
          <div className="mt-3" data-slot="goal-merge-wait-for-checks">
            <div className="mb-1.5 text-meta text-muted-foreground">Wait for checks to finish</div>
            <SegmentedControl<GoalMergeWaitForChecksSetting>
              label="Goal wait for checks"
              value={waitSetting}
              options={[
                { value: 'inherit', label: `Follow (${workspace.mergeWaitForChecks === true ? 'On' : 'Off'})` },
                { value: 'on', label: 'On' },
                { value: 'off', label: 'Off' },
              ]}
              disabled={updateMutation.isPending}
              onChange={(mergeWaitForChecks) => patchSettings({ mergeWaitForChecks })}
            />
          </div>
        )}
      </PopoverSection>

      {/* Notifications override */}
      <PopoverSection
        id="notify"
        highlighted={highlightedSection === 'notify'}
        title="Notify me"
      >
        <SegmentedControl<GoalNotifyModeSetting>
          label="Goal notifications"
          value={notifySetting}
          options={[
            { value: 'inherit', label: `Follow (${workspaceNotifyLabel})` },
            ...NOTIFY_OPTIONS,
          ]}
          disabled={updateMutation.isPending}
          onChange={(notifyMode) => patchSettings({ notifyMode })}
        />
      </PopoverSection>

      <PopoverSection id="memory" highlighted={highlightedSection === 'memory'} title="Memory" description="Rules for this goal and its workspace.">
        <Button asChild variant="outline" size="sm" className="self-start">
          <Link to={goalMemoryPath(workspace.id, goalId)} replace state={state}>Open goal memory</Link>
        </Button>
      </PopoverSection>

      {/* Status & lifecycle */}
      <PopoverSection
        id="status"
        highlighted={highlightedSection === 'status'}
        title="Status"
      >
        {goal.status !== 'active' && pausedWithGoalCount > 0 ? (
          <label className="flex items-center justify-between gap-2 rounded-md border border-border bg-card/50 px-2.5 py-1.5 text-meta">
            <span>
              Turn its {pausedWithGoalCount} paused {pausedWithGoalCount === 1 ? 'routine' : 'routines'} back on
            </span>
            <Switch
              aria-label="Resume paused routines on reopen"
              checked={resumeRoutines}
              onCheckedChange={setResumeRoutines}
            />
          </label>
        ) : null}
        <div className="flex flex-wrap items-center gap-1.5">
          {goal.status === 'active' ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={lifecycleMutation.isPending}
                onClick={() => lifecycleMutation.mutate('pause')}
              >
                <PauseIcon className="size-3.5" aria-hidden="true" />
                Pause
              </Button>
              {isQuickTasksGoal(goal) ? null : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={lifecycleMutation.isPending}
                  onClick={() => lifecycleMutation.mutate('done')}
                >
                  <CheckIcon className="size-3.5" aria-hidden="true" />
                  Mark done
                </Button>
              )}
            </>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={lifecycleMutation.isPending}
              onClick={() => lifecycleMutation.mutate('resume')}
            >
              <PlayIcon className="size-3.5" aria-hidden="true" />
              Reopen this goal
            </Button>
          )}
          {isQuickTasksGoal(goal) ? null : (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ml-auto text-danger hover:text-danger"
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2Icon className="size-3.5" aria-hidden="true" />
              Delete…
            </Button>
          )}
        </div>
      </PopoverSection>

      {/* Link to workspace settings */}
      <div className="border-t border-border pt-2.5">
        <Link
          to={workspaceSettingsPath(workspace.id)}
          onClick={onClose}
          className="inline-flex items-center gap-1.5 text-meta font-medium text-muted-foreground hover:text-foreground"
        >
          <SettingsIcon className="size-3.5" aria-hidden="true" />
          Workspace settings for {workspace.name}
        </Link>
      </div>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{goal.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Its chat history and memory are removed. Tasks and routines stay where they are.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-danger text-danger-foreground hover:brightness-[0.96]"
              onClick={() => deleteMutation.mutate()}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
