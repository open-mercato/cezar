import {
  ArrowDownIcon,
  ArrowUpIcon,
  BotIcon,
  CopyIcon,
  ExternalLinkIcon,
  PencilIcon,
  PlusIcon,
  TerminalIcon,
  Trash2Icon,
  WorkflowIcon,
} from 'lucide-react'
import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import {
  createWorkflowForProject,
  deleteWorkflowForProject,
  getSkillsForProject,
} from '@/api/client'
import { useGoals, useWorkspaceRoutines } from '@/api/goals'
import { useProjects, useRunsForProject } from '@/api/queries'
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
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import {
  managerAccessOf,
  type ManagerSummary,
  type ProjectListEntry,
  type WorkflowCatalogEntry,
  type WorkflowStepDef,
} from '@open-mercato/cezar-api-client'

import { NewViewPage } from './new-view-shell'
import {
  NEW_VIEW_HOME,
  newWorkflowPath,
  routinesPath,
  workflowPath,
  workspaceSettingsPath,
} from './paths'
import {
  projectWorkflowsQueryKey,
  resolveWorkspaceProjects,
  useWorkspaceWorkflows,
  workflowCapabilityChips,
} from './use-workspace-workflows'

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

const READ_ONLY_TOOLS = ['Read', 'Grep', 'Glob', 'LS']

interface StepDraft {
  id: string
  kind: 'agent' | 'check'
  name: string
  prompt: string
  skill: string
  command: string
  retry: string
}

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

function stepToDraft(step: WorkflowStepDef, index: number): StepDraft {
  const isCheck = Boolean(step.command)
  return {
    id: step.id || `step-${index + 1}`,
    kind: isCheck ? 'check' : 'agent',
    name: step.name ?? step.id ?? (isCheck ? 'Run checks' : 'Do the task'),
    prompt: step.prompt ?? '',
    skill: step.skill ?? '',
    command: step.command ?? '',
    retry: step.onFail?.retry ?? '',
  }
}

function draftToStep(draft: StepDraft, index: number, readOnly: boolean): WorkflowStepDef {
  const stepId = slugify(draft.id || draft.name) || `step-${index + 1}`
  if (draft.kind === 'check') {
    return {
      id: stepId,
      ...(draft.name.trim() ? { name: draft.name.trim() } : {}),
      command: draft.command.trim(),
      ...(draft.retry.trim() ? { onFail: { retry: draft.retry.trim(), max: 2 } } : {}),
    }
  }
  return {
    id: stepId,
    ...(draft.name.trim() ? { name: draft.name.trim() } : {}),
    ...(draft.prompt.trim() ? { prompt: draft.prompt.trim() } : {}),
    ...(draft.skill.trim() ? { skill: draft.skill.trim() } : {}),
    ...(readOnly ? { allowedTools: READ_ONLY_TOOLS } : {}),
  }
}

function defaultStepDraft(kind: 'agent' | 'check', index: number): StepDraft {
  return {
    id: kind === 'agent' ? `agent-${index + 1}` : `check-${index + 1}`,
    kind,
    name: kind === 'agent' ? 'New agent step' : 'Run the tests',
    prompt: '',
    skill: '',
    command: kind === 'check' ? 'npm test' : '',
    retry: '',
  }
}

function defaultWriteProject(
  workspace: ManagerSummary | null,
  projects: readonly ProjectListEntry[],
): ProjectListEntry | undefined {
  if (workspace) {
    const write = projects.find((project) => managerAccessOf(workspace, project.id) === 'write')
    if (write) return write
  }
  return projects[0]
}

export function WorkflowDetailPage({
  workspace,
  mode,
  workflowName,
}: {
  /** Null when reached via `/w/workflows/:name` without a workspace context. */
  workspace: ManagerSummary | null
  mode: 'view' | 'new'
  workflowName?: string
}) {
  const [searchParams] = useSearchParams()
  const queryProjectId = searchParams.get('project') ?? undefined
  const copyFromName = searchParams.get('copy') ?? undefined
  const copyFromProject = searchParams.get('copyProject') ?? undefined

  const projectsQuery = useProjects()
  const allProjects = useMemo(
    () => (projectsQuery.data?.projects ?? []).filter((project) => project.status !== 'missing'),
    [projectsQuery.data?.projects],
  )
  const scopedProjects = useMemo(() => {
    if (workspace) return resolveWorkspaceProjects(workspace, allProjects)
    if (queryProjectId) {
      const match = allProjects.find((project) => project.id === queryProjectId)
      return match ? [match] : allProjects.slice(0, 1)
    }
    return allProjects.slice(0, 1)
  }, [workspace, allProjects, queryProjectId])

  const { allItems, loading } = useWorkspaceWorkflows(scopedProjects)

  const targetItem = useMemo(() => {
    const lookupName = mode === 'new' ? copyFromName : workflowName
    if (!lookupName) return undefined
    const lookupProject = mode === 'new' ? copyFromProject : queryProjectId
    if (lookupProject) {
      const exact = allItems.find(
        (item) => item.workflow.name === lookupName && item.projectId === lookupProject,
      )
      if (exact) return exact
    }
    return allItems.find((item) => item.workflow.name === lookupName)
  }, [allItems, mode, copyFromName, copyFromProject, workflowName, queryProjectId])

  const [editing, setEditing] = useState(mode === 'new')

  useEffect(() => {
    setEditing(mode === 'new')
  }, [mode, workflowName, queryProjectId, copyFromName])

  const backLink = workspace
    ? { to: `${workspaceSettingsPath(workspace.id)}#set-workflows`, label: 'Settings' }
    : { to: NEW_VIEW_HOME, label: 'Workspaces' }

  if (loading && !targetItem && (mode === 'view' || copyFromName)) {
    return <ScreenLoading label="Loading workflow…" />
  }

  if (mode === 'view' && !targetItem) {
    return (
      <NewViewPage title={workflowName ?? 'Workflow'} subtitle="Workflow" back={backLink} slot="new-view-workflow-page">
        <CenteredState
          icon={<WorkflowIcon />}
          title="Workflow not found"
          subtitle="It may have been deleted, or it lives in a project that isn’t in this workspace."
          action={
            <Button asChild variant="outline">
              <Link to={backLink.to}>Back</Link>
            </Button>
          }
        />
      </NewViewPage>
    )
  }

  if (editing) {
    const fallbackProject = defaultWriteProject(workspace, scopedProjects)
    const initialProjectId =
      mode === 'new'
        ? (queryProjectId ?? fallbackProject?.id ?? '')
        : (targetItem?.projectId ?? fallbackProject?.id ?? '')
    const initialName =
      mode === 'new'
        ? copyFromName && targetItem
          ? `${targetItem.workflow.name}-${slugify(scopedProjects.find((p) => p.id === initialProjectId)?.name ?? 'custom') || 'custom'}`
          : ''
        : (targetItem?.workflow.name ?? '')
    return (
      <WorkflowEditorView
        workspace={workspace}
        projects={scopedProjects}
        isNew={mode === 'new'}
        initialProjectId={initialProjectId}
        initialName={initialName}
        sourceWorkflow={targetItem?.workflow}
        back={backLink}
        onCancel={() => {
          if (mode === 'new') {
            window.history.back()
          } else {
            setEditing(false)
          }
        }}
      />
    )
  }

  return (
    <WorkflowReadView
      workspace={workspace}
      item={targetItem!}
      projects={scopedProjects}
      back={backLink}
      onEdit={() => setEditing(true)}
    />
  )
}

function WorkflowReadView({
  workspace,
  item,
  projects,
  back,
  onEdit,
}: {
  workspace: ManagerSummary | null
  item: { workflow: WorkflowCatalogEntry; projectId: string | undefined; projectName: string | undefined }
  projects: readonly ProjectListEntry[]
  back: { to: string; label: string }
  onEdit: () => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const { workflow, projectId, projectName } = item
  const isBuiltIn = workflow.source === 'built-in'
  const chips = workflowCapabilityChips(workflow.capabilities)

  // Routines in this workspace using this workflow
  const routinesQuery = useWorkspaceRoutines(workspace?.id)
  const usedByRoutines = useMemo(
    () => (routinesQuery.data?.routines ?? []).filter((routine) => routine.target.kind === 'run-task' && routine.target.workflow === workflow.name),
    [routinesQuery.data?.routines, workflow.name],
  )

  // Tasks in the owning project (or workspace's first project) using this workflow
  const runsProjectId = projectId ?? projects[0]?.id ?? null
  const runsQuery = useRunsForProject(runsProjectId, null)
  const usedByTaskCount = useMemo(() => {
    if (!runsProjectId) return 0
    return (runsQuery.data ?? []).filter((run) => run.workflow === workflow.name && !run.archived).length
  }, [runsProjectId, runsQuery.data, workflow.name])

  // Goals count (optional context)
  useGoals(workspace?.id)

  const fileDisplay = isBuiltIn
    ? 'Built into cezar'
    : workflow.path ?? `.ai/cezar/workflows/${workflow.name}.yaml`

  const handleDelete = async () => {
    if (!projectId) return
    setDeleting(true)
    try {
      await deleteWorkflowForProject(projectId, workflow.name)
      await queryClient.invalidateQueries({ queryKey: projectWorkflowsQueryKey(projectId) })
      toast(`Deleted ${workflow.name}.`)
      setDeleteOpen(false)
      void navigate(workspace ? `${workspaceSettingsPath(workspace.id)}#set-workflows` : NEW_VIEW_HOME, {
        replace: true,
      })
    } catch (error) {
      toast(errorMessage(error), { tone: 'danger' })
    } finally {
      setDeleting(false)
    }
  }

  const copyTargetProject = defaultWriteProject(workspace, projects)
  const copyHref = workspace
    ? newWorkflowPath(workspace.id, {
        copyFrom: workflow.name,
        ...(projectId ? { copyProject: projectId } : {}),
        ...(copyTargetProject ? { projectId: copyTargetProject.id } : {}),
      })
    : null

  return (
    <NewViewPage
      title={workflow.name}
      subtitle={`Workflow · ${isBuiltIn ? 'Built into cezar' : (projectName ?? projectId)}`}
      leading={<WorkflowIcon className="size-4 text-muted-foreground" aria-hidden="true" />}
      back={back}
      slot="new-view-workflow-page"
    >
      <div className="flex flex-col gap-6">
        {/* Description & Capabilities */}
        <div className="flex flex-col gap-3">
          {workflow.description ? (
            <p className="text-body text-muted-foreground">{workflow.description}</p>
          ) : null}
          <div className="flex flex-wrap gap-1.5" data-slot="nv-workflow-capabilities">
            {chips.map((chip) => (
              <span
                key={chip.id}
                title={chip.description}
                className={cn(
                  'inline-flex items-center rounded-full border px-2.5 py-0.5 text-meta font-medium',
                  chip.tone === 'warn'
                    ? 'border-pending/40 bg-pending/10 text-pending-strong'
                    : 'border-border bg-muted/60 text-muted-foreground',
                )}
              >
                {chip.label}
              </span>
            ))}
          </div>
        </div>

        {/* Steps */}
        <section className="flex flex-col gap-2.5">
          <h2 className="eyebrow text-soft-foreground">Steps</h2>
          <ol className="flex flex-col gap-2" data-slot="nv-workflow-steps">
            {workflow.steps.map((step, index) => {
              const isCheck = Boolean(step.command)
              return (
                <li
                  key={`${step.id}-${index}`}
                  className="flex flex-col gap-1.5 rounded-lg border border-border bg-card/50 p-3.5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-micro font-semibold text-muted-foreground tabular-nums">
                      {index + 1}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-sm bg-muted px-1.5 py-0.5 text-micro font-medium text-muted-foreground">
                      {isCheck ? (
                        <TerminalIcon className="size-3" aria-hidden="true" />
                      ) : (
                        <BotIcon className="size-3" aria-hidden="true" />
                      )}
                      {isCheck ? 'Check' : 'Agent'}
                    </span>
                    <span className="text-ui font-medium text-foreground">
                      {step.name ?? step.id}
                    </span>
                    {step.skill ? (
                      <span className="rounded-sm border border-border px-1.5 py-0.5 font-mono text-micro text-muted-foreground">
                        /{step.skill}
                      </span>
                    ) : null}
                    {step.onFail?.retry ? (
                      <span className="text-meta text-muted-foreground">
                        on fail → retry <span className="font-mono">{step.onFail.retry}</span>
                      </span>
                    ) : null}
                  </div>
                  {isCheck && step.command ? (
                    <pre className="overflow-x-auto rounded-md bg-muted/60 px-2.5 py-1.5 font-mono text-meta text-foreground">
                      {step.command}
                    </pre>
                  ) : step.prompt ? (
                    <p className="whitespace-pre-wrap text-meta leading-relaxed text-muted-foreground">
                      {step.prompt}
                    </p>
                  ) : null}
                </li>
              )
            })}
          </ol>
        </section>

        {/* Facts: Used by & File */}
        <dl className="grid grid-cols-1 gap-x-6 gap-y-2 rounded-lg border border-border px-4 py-3 text-ui sm:grid-cols-[120px_minmax(0,1fr)]">
          <dt className="text-meta font-medium text-muted-foreground">Used by</dt>
          <dd className="text-ui text-foreground">
            {usedByRoutines.length === 0 && usedByTaskCount === 0 ? (
              <span className="text-muted-foreground">Nothing yet.</span>
            ) : (
              <span className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
                {usedByRoutines.map((routine, idx) => (
                  <span key={routine.id}>
                    {workspace ? (
                      <Link
                        to={routinesPath(workspace.id)}
                        className="underline decoration-border underline-offset-4 hover:decoration-foreground"
                      >
                        {routine.name}
                      </Link>
                    ) : (
                      routine.name
                    )}
                    {idx < usedByRoutines.length - 1 ? ',' : ''}
                  </span>
                ))}
                {usedByRoutines.length > 0 && usedByTaskCount > 0 ? (
                  <span className="text-muted-foreground">·</span>
                ) : null}
                {usedByTaskCount > 0 ? (
                  <span className="text-muted-foreground">
                    {usedByTaskCount} {usedByTaskCount === 1 ? 'task' : 'tasks'}
                  </span>
                ) : null}
              </span>
            )}
          </dd>

          <dt className="text-meta font-medium text-muted-foreground">File</dt>
          <dd className="truncate font-mono text-meta text-muted-foreground" title={fileDisplay}>
            {fileDisplay}
          </dd>
        </dl>

        {/* Actions */}
        <div className="flex flex-wrap items-center gap-2">
          {isBuiltIn ? (
            copyHref ? (
              <Button asChild variant="outline" size="sm">
                <Link to={copyHref}>
                  <CopyIcon className="size-3.5" aria-hidden="true" />
                  Copy into a project to edit
                </Link>
              </Button>
            ) : null
          ) : workflow.graph && projectId ? (
            <>
              <Button asChild variant="outline" size="sm">
                <Link to={`/p/${encodeURIComponent(projectId)}/workflows/${encodeURIComponent(workflow.name)}`}>
                  <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
                  Open in graph editor
                </Link>
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={onEdit}>
                <PencilIcon className="size-3.5" aria-hidden="true" />
                Edit as steps
              </Button>
            </>
          ) : (
            <Button type="button" variant="outline" size="sm" onClick={onEdit}>
              <PencilIcon className="size-3.5" aria-hidden="true" />
              Edit
            </Button>
          )}

          {workspace ? (
            <Button asChild variant="ghost" size="sm">
              <Link to={newWorkflowPath(workspace.id)}>
                <PlusIcon className="size-3.5" aria-hidden="true" />
                New workflow
              </Link>
            </Button>
          ) : null}

          {!isBuiltIn && projectId ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="ml-auto text-danger hover:text-danger"
              onClick={() => setDeleteOpen(true)}
            >
              <Trash2Icon className="size-3.5" aria-hidden="true" />
              Delete
            </Button>
          ) : null}
        </div>
      </div>

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete workflow “{workflow.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes <span className="font-mono">{fileDisplay}</span> from the repository.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              className="bg-danger text-danger-foreground hover:brightness-[0.96]"
              onClick={() => void handleDelete()}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </NewViewPage>
  )
}

function WorkflowEditorView({
  workspace,
  projects,
  isNew,
  initialProjectId,
  initialName,
  sourceWorkflow,
  back,
  onCancel,
}: {
  workspace: ManagerSummary | null
  projects: readonly ProjectListEntry[]
  isNew: boolean
  initialProjectId: string
  initialName: string
  sourceWorkflow?: WorkflowCatalogEntry
  back: { to: string; label: string }
  onCancel: () => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [projectId, setProjectId] = useState(initialProjectId)
  const [name, setName] = useState(initialName)
  const [description, setDescription] = useState(sourceWorkflow?.description ?? '')
  const [readOnly, setReadOnly] = useState(() => {
    if (!sourceWorkflow) return false
    const c = sourceWorkflow.capabilities
    return !c.push && !c.openPr && !c.postToGithub
  })
  const [steps, setSteps] = useState<StepDraft[]>(() => {
    if (sourceWorkflow?.steps.length) {
      return sourceWorkflow.steps.map(stepToDraft)
    }
    return [
      {
        id: 'do-work',
        kind: 'agent',
        name: 'Do the work',
        prompt: '{{task}}',
        skill: '',
        command: '',
        retry: '',
      },
      {
        id: 'run-tests',
        kind: 'check',
        name: 'Run the tests',
        prompt: '',
        skill: '',
        command: 'npm test',
        retry: 'do-work',
      },
    ]
  })
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const skillsQuery = useQuery({
    queryKey: [projectId, 'skills'],
    queryFn: ({ signal }) => getSkillsForProject(projectId, { signal }),
    enabled: Boolean(projectId),
    staleTime: 60_000,
  })
  const skills = skillsQuery.data ?? []

  const updateStep = (index: number, patch: Partial<StepDraft>) => {
    setSteps((current) => current.map((step, i) => (i === index ? { ...step, ...patch } : step)))
  }

  const moveStep = (index: number, delta: -1 | 1) => {
    setSteps((current) => {
      const next = [...current]
      const target = index + delta
      if (target < 0 || target >= next.length) return current
      const tmp = next[index]!
      next[index] = next[target]!
      next[target] = tmp
      return next
    })
  }

  const removeStep = (index: number) => {
    setSteps((current) => (current.length <= 1 ? current : current.filter((_, i) => i !== index)))
  }

  const addStep = (kind: 'agent' | 'check') => {
    setSteps((current) => (current.length >= 8 ? current : [...current, defaultStepDraft(kind, current.length)]))
  }

  const handleSave = async () => {
    const cleanName = slugify(name)
    if (!cleanName) {
      setError('Give it a name, like visual-check.')
      return
    }
    if (!projectId) {
      setError('Pick a project to save this workflow into.')
      return
    }
    if (steps.length === 0) {
      setError('Add at least one step.')
      return
    }
    for (const step of steps) {
      if (step.kind === 'check' && !step.command.trim()) {
        setError('Every check step needs a command.')
        return
      }
      if (step.kind === 'agent' && !step.prompt.trim() && !step.skill.trim()) {
        setError('Every agent step needs a prompt or a skill.')
        return
      }
    }

    setError(null)
    setSaving(true)
    try {
      const payloadSteps = steps.map((step, index) => draftToStep(step, index, readOnly))
      const saved = await createWorkflowForProject(projectId, {
        name: cleanName,
        ...(description.trim() ? { description: description.trim() } : {}),
        steps: payloadSteps,
        overwrite: !isNew,
      })
      await queryClient.invalidateQueries({ queryKey: projectWorkflowsQueryKey(projectId) })
      toast(`Saved to ${saved.path}.`)
      if (workspace) {
        void navigate(workflowPath(workspace.id, saved.name, projectId), { replace: true })
      } else {
        onCancel()
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const selectedProject = projects.find((project) => project.id === projectId)
  const previewSlug = slugify(name) || '<name>'

  return (
    <NewViewPage
      title={isNew ? 'New workflow' : `Edit ${initialName}`}
      subtitle={selectedProject ? `Saves to ${selectedProject.name}/.ai/cezar/workflows/${previewSlug}.yaml` : 'Workflow editor'}
      leading={<WorkflowIcon className="size-4 text-muted-foreground" aria-hidden="true" />}
      back={back}
      slot="new-view-workflow-editor"
    >
      <div className="flex flex-col gap-5">
        {/* Project & Name */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className="text-meta font-medium text-muted-foreground">Name</span>
            <Input
              aria-label="Workflow name"
              value={name}
              disabled={!isNew || saving}
              placeholder="visual-check"
              maxLength={80}
              onChange={(event) => setName(event.target.value)}
              className="font-mono"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-meta font-medium text-muted-foreground">Project</span>
            <select
              aria-label="Project"
              value={projectId}
              disabled={!isNew || saving || projects.length <= 1}
              onChange={(event) => setProjectId(event.target.value)}
              className="h-9 rounded-md border border-border bg-card px-2.5 text-ui text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60"
            >
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
        </div>

        {/* Description */}
        <label className="flex flex-col gap-1.5">
          <span className="text-meta font-medium text-muted-foreground">Description</span>
          <Input
            aria-label="Workflow description"
            value={description}
            disabled={saving}
            placeholder="What this workflow does, in one line."
            maxLength={2000}
            onChange={(event) => setDescription(event.target.value)}
          />
        </label>

        {/* Permissions / What it may do */}
        <div className="flex flex-col gap-1.5">
          <span className="text-meta font-medium text-muted-foreground">What it may do</span>
          <div role="radiogroup" aria-label="Workflow permissions" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              role="radio"
              aria-checked={!readOnly}
              disabled={saving}
              onClick={() => setReadOnly(false)}
              className={cn(
                'rounded-lg border px-3 py-2 text-left transition-colors',
                !readOnly ? 'border-foreground/30 bg-muted/60 text-foreground' : 'border-border text-muted-foreground hover:text-foreground',
              )}
            >
              <span className="block text-ui font-medium text-foreground">Standard (branch, PRs, tools)</span>
              <span className="block text-meta text-muted-foreground">
                Agent steps can edit, run commands, push a branch and open pull requests.
              </span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={readOnly}
              disabled={saving}
              onClick={() => setReadOnly(true)}
              className={cn(
                'rounded-lg border px-3 py-2 text-left transition-colors',
                readOnly ? 'border-foreground/30 bg-muted/60 text-foreground' : 'border-border text-muted-foreground hover:text-foreground',
              )}
            >
              <span className="block text-ui font-medium text-foreground">Read only</span>
              <span className="block text-meta text-muted-foreground">
                Restricts agent steps to read tools (Read, Grep, Glob, LS).
              </span>
            </button>
          </div>
        </div>

        {/* Steps editor */}
        <div className="flex flex-col gap-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-meta font-medium text-muted-foreground">Steps ({steps.length}/8)</span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving || steps.length >= 8}
                onClick={() => addStep('agent')}
              >
                <PlusIcon className="size-3.5" aria-hidden="true" />
                Agent step
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving || steps.length >= 8}
                onClick={() => addStep('check')}
              >
                <PlusIcon className="size-3.5" aria-hidden="true" />
                Check step
              </Button>
            </div>
          </div>

          <div className="flex flex-col gap-3">
            {steps.map((step, index) => (
              <fieldset
                key={index}
                data-slot="nv-workflow-step-editor"
                className="flex flex-col gap-2.5 rounded-lg border border-border bg-card/40 p-3.5"
              >
                <legend className="sr-only">Step {index + 1}</legend>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-micro font-semibold text-muted-foreground tabular-nums">
                    {index + 1}
                  </span>
                  <div className="inline-flex rounded-md border border-border bg-card p-0.5 text-micro">
                    <button
                      type="button"
                      onClick={() => updateStep(index, { kind: 'agent' })}
                      className={cn(
                        'rounded-sm px-2 py-0.5 font-medium',
                        step.kind === 'agent' ? 'bg-muted text-foreground' : 'text-muted-foreground',
                      )}
                    >
                      Agent
                    </button>
                    <button
                      type="button"
                      onClick={() => updateStep(index, { kind: 'check', skill: '' })}
                      className={cn(
                        'rounded-sm px-2 py-0.5 font-medium',
                        step.kind === 'check' ? 'bg-muted text-foreground' : 'text-muted-foreground',
                      )}
                    >
                      Check
                    </button>
                  </div>
                  <Input
                    aria-label={`Step ${index + 1} title`}
                    value={step.name}
                    placeholder="Step title"
                    onChange={(event) => updateStep(index, { name: event.target.value })}
                    className="h-8 min-w-[160px] flex-1"
                  />
                  <div className="flex items-center gap-0.5">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Move step up"
                      disabled={index === 0 || saving}
                      onClick={() => moveStep(index, -1)}
                    >
                      <ArrowUpIcon className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Move step down"
                      disabled={index === steps.length - 1 || saving}
                      onClick={() => moveStep(index, 1)}
                    >
                      <ArrowDownIcon className="size-3.5" aria-hidden="true" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label="Remove step"
                      disabled={steps.length <= 1 || saving}
                      onClick={() => removeStep(index)}
                    >
                      <Trash2Icon className="size-3.5" aria-hidden="true" />
                    </Button>
                  </div>
                </div>

                {step.kind === 'agent' ? (
                  <>
                    <Textarea
                      aria-label={`Step ${index + 1} prompt`}
                      rows={3}
                      value={step.prompt}
                      placeholder="What the agent should do… (you can use {{task}})"
                      onChange={(event) => updateStep(index, { prompt: event.target.value })}
                    />
                    {skills.length > 0 ? (
                      <div className="flex items-center gap-2">
                        <span className="text-meta text-muted-foreground">Skill (optional)</span>
                        <select
                          aria-label={`Step ${index + 1} skill`}
                          value={step.skill}
                          onChange={(event) => updateStep(index, { skill: event.target.value })}
                          className="h-8 rounded-md border border-border bg-card px-2 text-meta text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                        >
                          <option value="">None</option>
                          {skills.map((skill) => (
                            <option key={skill.name} value={skill.name}>
                              /{skill.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <div className="flex flex-col gap-2">
                    <Input
                      aria-label={`Step ${index + 1} command`}
                      value={step.command}
                      placeholder="npm test"
                      onChange={(event) => updateStep(index, { command: event.target.value })}
                      className="font-mono"
                    />
                    {index > 0 ? (
                      <div className="flex items-center gap-2">
                        <span className="text-meta text-muted-foreground">On failure, retry</span>
                        <select
                          aria-label={`Step ${index + 1} retry target`}
                          value={step.retry}
                          onChange={(event) => updateStep(index, { retry: event.target.value })}
                          className="h-8 rounded-md border border-border bg-card px-2 text-meta text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
                        >
                          <option value="">Stop (no retry)</option>
                          {steps.slice(0, index).map((prev, prevIdx) => {
                            const prevId = slugify(prev.id || prev.name) || `step-${prevIdx + 1}`
                            return (
                              <option key={prevId} value={prevId}>
                                {prev.name || prevId}
                              </option>
                            )
                          })}
                        </select>
                      </div>
                    ) : null}
                  </div>
                )}
              </fieldset>
            ))}
          </div>
        </div>

        {error ? (
          <p role="alert" className="text-ui text-danger">
            {error}
          </p>
        ) : null}

        <div className="flex items-center gap-2 border-t border-border pt-4">
          <Button type="button" size="sm" disabled={saving} onClick={() => void handleSave()}>
            {saving ? 'Saving…' : 'Save workflow'}
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </NewViewPage>
  )
}
