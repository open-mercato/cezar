import {
  CheckIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RepeatIcon,
  SettingsIcon,
  TargetIcon,
  Trash2Icon,
} from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'

import {
  deleteGoal,
  deleteGoalMemory,
  goalQueryKeys,
  markGoalDone,
  pauseGoal,
  resumeGoal,
  setGoalMemory,
  updateGoal,
  useGoalDetail,
  useGoalMemory,
  type UpdateGoalInput,
} from '@/api/goals'
import { useProjects } from '@/api/queries'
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
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import type {
  GoalAutonomySetting,
  GoalKind,
  GoalMergeProposalsSetting,
  GoalNotifyModeSetting,
  ManagerSummary,
} from '@open-mercato/cezar-api-client'

import { useNewViewPhone } from './new-view-shell'
import { workspacePath, workspaceSettingsPath } from './paths'
import { resolveWorkspaceProjects } from './use-workspace-workflows'
import {
  AUTONOMY_OPTIONS,
  MERGE_PROPOSAL_OPTIONS,
  NOTIFY_OPTIONS,
  SegmentedControl,
} from './workspace-settings-page'

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

function slugifyMemoryKey(text: string): string {
  const base = text
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
  const suffix = Math.random().toString(36).slice(2, 6)
  return base ? `${base}-${suffix}` : `note-${suffix}`
}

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
 * `#memory`, `#projects`, `#rules`, `#notify`).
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
        <span onClick={() => onOpenChange(!open)}>{trigger}</span>
        <Sheet open={open} onOpenChange={onOpenChange}>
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
  const { hash } = useLocation()
  const queryClient = useQueryClient()
  const detailQuery = useGoalDetail(workspace.id, open ? goalId : undefined)
  const memoryQuery = useGoalMemory(workspace.id, open ? goalId : undefined)
  const projectsQuery = useProjects()
  const allProjects = useMemo(
    () => (projectsQuery.data?.projects ?? []).filter((project) => project.status !== 'missing'),
    [projectsQuery.data?.projects],
  )
  const workspaceProjects = useMemo(
    () => resolveWorkspaceProjects(workspace, allProjects),
    [workspace, allProjects],
  )

  const goal = detailQuery.data?.goal
  const [title, setTitle] = useState('')
  const [purpose, setPurpose] = useState('')
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [highlightedSection, setHighlightedSection] = useState<string | null>(null)
  const [memoryText, setMemoryText] = useState('')
  const [resumeRoutines, setResumeRoutines] = useState(false)

  useEffect(() => {
    if (!goal) return
    setTitle(goal.title)
    setPurpose(goal.purpose ?? '')
  }, [goal?.id, goal?.title, goal?.purpose])

  useEffect(() => {
    if (!open || !goal) {
      setHighlightedSection(null)
      return
    }
    const targetId = hash.replace(/^#/, '').trim()
    if (!targetId) {
      setHighlightedSection(null)
      return
    }
    let clearTimer: number | undefined
    const frame = window.requestAnimationFrame(() => {
      const element = document.getElementById(targetId)
      if (!element) return
      element.scrollIntoView({ behavior: 'smooth', block: 'center' })
      setHighlightedSection(targetId)
      clearTimer = window.setTimeout(() => {
        setHighlightedSection((current) => (current === targetId ? null : current))
      }, 2200)
    })
    return () => {
      window.cancelAnimationFrame(frame)
      if (clearTimer !== undefined) window.clearTimeout(clearTimer)
    }
  }, [hash, open, goal])

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(workspace.id) })
    void queryClient.invalidateQueries({ queryKey: goalQueryKeys.detail(workspace.id, goalId) })
    void queryClient.invalidateQueries({ queryKey: goalQueryKeys.memory(workspace.id, goalId) })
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

  const addMemoryMutation = useMutation({
    mutationFn: (text: string) =>
      setGoalMemory(workspace.id, goalId, slugifyMemoryKey(text), {
        kind: 'preference',
        text: text.trim(),
        source: 'user',
      }),
    onSuccess: () => {
      setMemoryText('')
      invalidate()
      toast('Saved to goal memory.')
    },
    onError: (error) => toast(errorMessage(error), { tone: 'danger' }),
  })

  const forgetMemoryMutation = useMutation({
    mutationFn: (key: string) => deleteGoalMemory(workspace.id, goalId, key),
    onSuccess: () => {
      invalidate()
      toast('Forgot.')
    },
    onError: (error) => toast(errorMessage(error), { tone: 'danger' }),
  })

  const deleteMutation = useMutation({
    mutationFn: () => deleteGoal(workspace.id, goalId),
    onSuccess: () => {
      invalidate()
      setDeleteOpen(false)
      onClose()
      void navigate(workspacePath(workspace.id), { replace: true })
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
  const mergeSetting: GoalMergeProposalsSetting = goal.settings?.mergeProposals ?? 'inherit'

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
    MERGE_PROPOSAL_OPTIONS.find((option) => option.value === workspaceMerges)?.label ?? workspaceMerges

  const Icon = goal.kind === 'ongoing' ? RepeatIcon : TargetIcon
  const memoryEntries = memoryQuery.data?.entries ?? []
  const pausedWithGoalCount = goal.routineRefs.filter((ref) => ref.pausedWithGoal).length

  return (
    <div className="flex flex-col" data-slot="goal-settings-body">
      {/* Goal identity & kind */}
      <PopoverSection title="Goal">
        <div className="flex items-center gap-2">
          <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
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
        <select
          aria-label="Goal autonomy"
          value={autonomySetting}
          disabled={updateMutation.isPending}
          onChange={(event) => patchSettings({ autonomy: event.target.value as GoalAutonomySetting })}
          className="h-8 w-full rounded-md border border-border bg-card px-2.5 text-ui text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <option value="inherit">Follow {workspace.name} ({workspaceAutonomyLabel})</option>
          {AUTONOMY_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </PopoverSection>

      {/* Merge proposals override */}
      <PopoverSection
        id="merges"
        highlighted={highlightedSection === 'merges'}
        title="Merges"
        description="A chip is one line in the reply box; Off leaves merging to you on GitHub."
      >
        <SegmentedControl<GoalMergeProposalsSetting>
          label="Goal merge proposals"
          value={mergeSetting}
          options={[
            { value: 'inherit', label: `Follow (${workspaceMergeLabel})` },
            ...MERGE_PROPOSAL_OPTIONS,
          ]}
          disabled={updateMutation.isPending}
          onChange={(mergeProposals) => patchSettings({ mergeProposals })}
        />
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

      {/* Goal memory */}
      <PopoverSection
        id="memory"
        highlighted={highlightedSection === 'memory'}
        title={`Goal memory${memoryEntries.length ? ` · ${memoryEntries.length}` : ''}`}
      >
        {memoryEntries.length > 0 ? (
          <div className="flex flex-col divide-y divide-border rounded-md border border-border">
            {memoryEntries.map((entry) => (
              <div key={entry.key} className="flex items-start gap-2 px-2.5 py-2 text-meta">
                <span className="min-w-0 flex-1 text-foreground">{entry.text}</span>
                <button
                  type="button"
                  disabled={forgetMemoryMutation.isPending}
                  onClick={() => forgetMemoryMutation.mutate(entry.key)}
                  className="shrink-0 text-micro text-muted-foreground hover:text-foreground disabled:opacity-50"
                >
                  Forget
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-meta text-muted-foreground">Nothing remembered for this goal yet.</p>
        )}
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault()
            if (!memoryText.trim()) return
            addMemoryMutation.mutate(memoryText)
          }}
        >
          <Input
            aria-label="Add a fact to goal memory"
            value={memoryText}
            maxLength={280}
            disabled={addMemoryMutation.isPending}
            onChange={(event) => setMemoryText(event.target.value)}
            placeholder="Remember something for this goal…"
            className="h-8 text-meta"
          />
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={!memoryText.trim() || addMemoryMutation.isPending}
          >
            <PlusIcon className="size-3.5" aria-hidden="true" />
            Add
          </Button>
        </form>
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
