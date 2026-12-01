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
import { useEffect, useMemo, useState } from 'react'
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
import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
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

import { NewViewPage, useWorkspaceCrumb } from './new-view-shell'
import { goalPath, workspacePath, workspaceSettingsPath } from './paths'
import { resolveWorkspaceProjects } from './use-workspace-workflows'
import {
  AUTONOMY_OPTIONS,
  MERGE_PROPOSAL_OPTIONS,
  NOTIFY_OPTIONS,
  SegmentedControl,
  SettingsBlock,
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

export function GoalSettingsPage({
  workspace,
  goalId,
}: {
  workspace: ManagerSummary
  goalId: string
}) {
  const navigate = useNavigate()
  const { hash } = useLocation()
  const queryClient = useQueryClient()
  const detailQuery = useGoalDetail(workspace.id, goalId)
  const memoryQuery = useGoalMemory(workspace.id, goalId)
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
  const crumb = useWorkspaceCrumb(workspace.id, goal ? `${goal.title} · Settings` : 'Goal settings')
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
    const targetId = hash.replace(/^#/, '').trim()
    if (!targetId || !goal) {
      setHighlightedSection(null)
      return
    }
    const element = document.getElementById(targetId)
    if (!element) return
    element.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setHighlightedSection(targetId)
    const timer = window.setTimeout(() => {
      setHighlightedSection((current) => (current === targetId ? null : current))
    }, 2200)
    return () => window.clearTimeout(timer)
  }, [hash, goal])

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
      void navigate(workspacePath(workspace.id), { replace: true })
    },
    onError: (error) => toast(errorMessage(error), { tone: 'danger' }),
  })

  if (detailQuery.isPending) {
    return <ScreenLoading label="Loading goal settings…" />
  }

  if (!goal) {
    return (
      <NewViewPage
        {...crumb}
        back={{ to: workspacePath(workspace.id), label: workspace.name }}
        slot="new-view-goal-settings-page"
      >
        <CenteredState
          icon={<TargetIcon />}
          title="This goal is gone"
          subtitle="It was deleted, or the link is from another computer."
          action={
            <Button asChild variant="outline">
              <Link to={workspacePath(workspace.id)}>Back to {workspace.name}</Link>
            </Button>
          }
        />
      </NewViewPage>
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
    <NewViewPage
      {...crumb}
      back={{ to: goalPath(workspace.id, goal.id), label: goal.title }}
      slot="new-view-goal-settings-page"
    >
      <div className="flex flex-col">
        <div data-slot="nv-goal-settings-title" className="pb-4">
          <h2 className="flex items-center gap-2 text-xl font-semibold tracking-tight text-foreground">
            <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="truncate">{goal.title}</span>
          </h2>
          <p className="mt-0.5 text-ui text-muted-foreground">Goal settings</p>
        </div>

        {/* Goal identity & kind */}
        <SettingsBlock title="Goal" description="What this goal is about and whether it finishes or keeps running.">
          <Input
            aria-label="Goal title"
            value={title}
            maxLength={160}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="Goal title"
          />
          <Textarea
            aria-label="Goal purpose"
            rows={3}
            value={purpose}
            maxLength={2000}
            onChange={(event) => setPurpose(event.target.value)}
            placeholder="Notes or scope for this goal…"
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
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!dirtyIdentity || updateMutation.isPending}
              onClick={saveIdentity}
            >
              Save
            </Button>
          </div>
        </SettingsBlock>

        {/* Projects */}
        <SettingsBlock
          id="projects"
          highlighted={highlightedSection === 'projects'}
          title="Projects"
          description={`By default, this goal uses every project in ${workspace.name}. Narrow it here if it only touches a subset.`}
        >
          <label className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card/50 px-3 py-2 text-ui">
            <span>Follow {workspace.name} ({workspaceProjects.length} {workspaceProjects.length === 1 ? 'project' : 'projects'})</span>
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
            <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {workspaceProjects.map((project) => (
                <label key={project.id} className="flex items-center justify-between gap-3 px-3 py-2 text-ui">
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
        </SettingsBlock>

        {/* Autonomy override */}
        <SettingsBlock
          id="rules"
          highlighted={highlightedSection === 'rules'}
          title="How much it does alone"
          description={`Overrides ${workspace.name}’s setting for this goal only.`}
        >
          <div role="radiogroup" aria-label="Goal autonomy" className="flex flex-col gap-1.5">
            <button
              type="button"
              role="radio"
              aria-checked={autonomySetting === 'inherit'}
              disabled={updateMutation.isPending}
              onClick={() => patchSettings({ autonomy: 'inherit' })}
              className={cn(
                'flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors',
                autonomySetting === 'inherit'
                  ? 'border-foreground/30 bg-muted/60 text-foreground'
                  : 'border-border bg-card/40 text-muted-foreground hover:bg-muted/30 hover:text-foreground',
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
                  autonomySetting === 'inherit' ? 'border-foreground' : 'border-muted-foreground/50',
                )}
              >
                {autonomySetting === 'inherit' ? <span className="size-2 rounded-full bg-foreground" /> : null}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-ui font-medium text-foreground">
                  Follow {workspace.name}
                </span>
                <span className="block text-meta text-muted-foreground">
                  Currently: {workspaceAutonomyLabel}
                </span>
              </span>
            </button>
            {AUTONOMY_OPTIONS.map((option) => {
              const checked = autonomySetting === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  disabled={updateMutation.isPending}
                  onClick={() => patchSettings({ autonomy: option.value })}
                  className={cn(
                    'flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors',
                    checked
                      ? 'border-foreground/30 bg-muted/60 text-foreground'
                      : 'border-border bg-card/40 text-muted-foreground hover:bg-muted/30 hover:text-foreground',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className={cn(
                      'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
                      checked ? 'border-foreground' : 'border-muted-foreground/50',
                    )}
                  >
                    {checked ? <span className="size-2 rounded-full bg-foreground" /> : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-ui font-medium text-foreground">{option.label}</span>
                    <span className="block text-meta text-muted-foreground">{option.description}</span>
                  </span>
                </button>
              )
            })}
          </div>
        </SettingsBlock>

        {/* Notifications override */}
        <SettingsBlock
          id="notify"
          highlighted={highlightedSection === 'notify'}
          title="Notifications"
          description={`Follows ${workspace.name} (${workspaceNotifyLabel}) unless overridden here.`}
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
        </SettingsBlock>

        {/* Merge proposals override */}
        <SettingsBlock
          id="merges"
          highlighted={highlightedSection === 'merges'}
          title="Merge proposals"
          description={`How this goal asks you to merge. Follows ${workspace.name} (${workspaceMergeLabel}) unless overridden here.`}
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
          <p className="text-meta text-muted-foreground">
            A chip is one line in the reply box; Off leaves merging to you on GitHub.
          </p>
        </SettingsBlock>

        {/* Goal memory */}
        <SettingsBlock
          id="memory"
          highlighted={highlightedSection === 'memory'}
          title="Goal memory"
          description={`Facts this goal keeps in mind, alongside ${workspace.name}’s shared memory.`}
        >
          {memoryEntries.length > 0 ? (
            <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {memoryEntries.map((entry) => (
                <div key={entry.key} className="flex items-start gap-3 px-3 py-2.5 text-ui">
                  <span className="min-w-0 flex-1 text-foreground">{entry.text}</span>
                  <button
                    type="button"
                    disabled={forgetMemoryMutation.isPending}
                    onClick={() => forgetMemoryMutation.mutate(entry.key)}
                    className="shrink-0 text-meta text-muted-foreground hover:text-foreground disabled:opacity-50"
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
            className="flex items-center gap-2"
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
        </SettingsBlock>

        {/* Status & lifecycle */}
        <SettingsBlock
          id="status"
          highlighted={highlightedSection === 'status'}
          title="Status"
          description="Pause, reopen or mark this goal as done. Tasks it started stay where they are."
        >
          {goal.status !== 'active' && pausedWithGoalCount > 0 ? (
            <label className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card/50 px-3 py-2 text-ui">
              <span>
                Turn its {pausedWithGoalCount} paused {pausedWithGoalCount === 1 ? 'routine' : 'routines'} back on when reopening
              </span>
              <Switch
                aria-label="Resume paused routines on reopen"
                checked={resumeRoutines}
                onCheckedChange={setResumeRoutines}
              />
            </label>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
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
                  Pause goal
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={lifecycleMutation.isPending}
                  onClick={() => lifecycleMutation.mutate('done')}
                >
                  <CheckIcon className="size-3.5" aria-hidden="true" />
                  Mark as done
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
              className="text-danger hover:text-danger"
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2Icon className="size-3.5" aria-hidden="true" />
              Delete…
            </Button>
          </div>
        </SettingsBlock>

        {/* Link to workspace settings */}
        <div className="border-t border-border pt-6">
          <Link
            to={workspaceSettingsPath(workspace.id)}
            className="inline-flex items-center gap-2 text-ui font-medium text-muted-foreground hover:text-foreground"
          >
            <SettingsIcon className="size-4" aria-hidden="true" />
            Workspace settings for {workspace.name}
          </Link>
        </div>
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
    </NewViewPage>
  )
}
