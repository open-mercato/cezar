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
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import {
  createWorkflowForProject,
  deleteWorkflowForProject,
  getSkillsForProject,
} from '@/api/client'
import { useWorkspaceRoutines } from '@/api/goals'
import { useProjects, useRunsForProject } from '@/api/queries'
import { CenteredState } from '@/components/centered-state'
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import {
  managerAccessOf,
  type ManagerSummary,
  type ProjectListEntry,
  type WorkflowCatalogEntry,
} from '@open-mercato/cezar-api-client'

import { useNewViewPhone } from './new-view-shell'
import { routineKeys } from './routines-source'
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
  workflowItemKey,
  type WorkspaceWorkflowItem,
} from './use-workspace-workflows'
import {
  defaultStepDraft,
  draftStepId,
  draftToStep,
  findWorkflowItem,
  slugify,
  MAX_WORKFLOW_STEPS,
  stepListIssue,
  stepToDraft,
  workflowEditAction,
  workflowStartsReadOnly,
  type StepDraft,
} from './workflow-draft'

/** Radix Select forbids an empty item value: "no skill" / "no retry" ride this sentinel. */
const NONE = '__none__'
const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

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
  onClose,
}: {
  /** Null when reached via `/w/workflows/:name` without a workspace context. */
  workspace: ManagerSummary | null
  mode: 'view' | 'new'
  workflowName?: string
  /** Optional custom close handler; defaults to navigating back or to workspace settings. */
  onClose?: () => void
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const phone = useNewViewPhone()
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
    return findWorkflowItem(allItems, lookupName, lookupProject)
  }, [allItems, mode, copyFromName, copyFromProject, workflowName, queryProjectId])

  const [editing, setEditing] = useState(mode === 'new')

  useEffect(() => {
    setEditing(mode === 'new')
  }, [mode, workflowName, queryProjectId, copyFromName])

  const fallbackPath = workspace ? `${workspaceSettingsPath(workspace.id)}#workflows` : NEW_VIEW_HOME
  const closeSheet = () => {
    if (onClose) {
      onClose()
      return
    }
    if (location.key !== 'default' && window.history.length > 1) {
      void navigate(-1)
    } else {
      void navigate(fallbackPath, { replace: true })
    }
  }

  let body: ReactNode
  if (loading && !targetItem && (mode === 'view' || copyFromName)) {
    body = (
      <div className="p-6">
        <SheetHeader className="sr-only">
          <SheetTitle>Workflow</SheetTitle>
          <SheetDescription>Loading workflow</SheetDescription>
        </SheetHeader>
        <p className="text-meta text-muted-foreground">Loading workflow…</p>
      </div>
    )
  } else if (mode === 'view' && !targetItem) {
    body = (
      <div className="p-6">
        <SheetHeader className="sr-only">
          <SheetTitle>{workflowName ?? 'Workflow'}</SheetTitle>
          <SheetDescription>Workflow not found</SheetDescription>
        </SheetHeader>
        <CenteredState
          icon={<WorkflowIcon />}
          title="Workflow not found"
          subtitle="It may have been deleted, or it lives in a project that isn’t in this workspace."
          action={
            <Button type="button" variant="outline" onClick={closeSheet}>
              Close
            </Button>
          }
        />
      </div>
    )
  } else if (editing && targetItem?.workflow.graph) {
    body = (
      <div className="p-6">
        <SheetHeader className="sr-only">
          <SheetTitle>{targetItem.workflow.name}</SheetTitle>
          <SheetDescription>Graph workflow</SheetDescription>
        </SheetHeader>
        <CenteredState
          icon={<WorkflowIcon />}
          title="A graph workflow is edited on its canvas"
          subtitle="Saving it as a list of steps would drop its branches, gates and pushes."
          action={
            <Button type="button" variant="outline" onClick={() => setEditing(false)}>
              Back
            </Button>
          }
        />
      </div>
    )
  } else if (editing) {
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
    body = (
      <WorkflowEditorView
        workspace={workspace}
        projects={scopedProjects}
        isNew={mode === 'new'}
        initialProjectId={initialProjectId}
        initialName={initialName}
        sourceWorkflow={targetItem?.workflow}
        onCancel={() => {
          if (mode === 'new') {
            closeSheet()
          } else {
            setEditing(false)
          }
        }}
        onSaved={() => {
          // A new workflow inside a workspace moves on to its own page (the editor navigates there).
          if (mode === 'view') setEditing(false)
          else if (!workspace) closeSheet()
        }}
      />
    )
  } else {
    body = (
      <WorkflowReadView
        workspace={workspace}
        item={targetItem!}
        allItems={allItems}
        projects={scopedProjects}
        onEdit={() => setEditing(true)}
        onDeleted={closeSheet}
      />
    )
  }

  return (
    <Sheet open onOpenChange={(next) => { if (!next) closeSheet() }}>
      <SheetContent
        side={phone ? 'bottom' : 'right'}
        data-slot="workflow-sheet"
        className={cn(
          'gap-0 overflow-y-auto p-0',
          phone ? 'max-h-[92dvh] rounded-t-2xl' : 'w-full sm:max-w-[560px]',
        )}
      >
        {body}
      </SheetContent>
    </Sheet>
  )
}

function WorkflowReadView({
  workspace,
  item,
  allItems,
  projects,
  onEdit,
  onDeleted,
}: {
  workspace: ManagerSummary | null
  item: WorkspaceWorkflowItem
  allItems: readonly WorkspaceWorkflowItem[]
  projects: readonly ProjectListEntry[]
  onEdit: () => void
  onDeleted: () => void
}) {
  const queryClient = useQueryClient()
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const { workflow, projectId, projectName } = item
  const isBuiltIn = workflow.source === 'built-in'
  const chips = workflowCapabilityChips(workflow.capabilities)

  // Routines in this workspace using this workflow
  const routinesQuery = useWorkspaceRoutines(workspace?.id)
  const usedByRoutines = useMemo(
    () =>
      (routinesQuery.data?.routines ?? []).filter((routine) => {
        if (routine.target.kind !== 'run-task' || routine.target.workflow !== workflow.name) return false
        const resolved = findWorkflowItem(allItems, routine.target.workflow, routine.target.projectId)
        return resolved !== undefined && workflowItemKey(resolved) === workflowItemKey(item)
      }),
    [routinesQuery.data?.routines, workflow.name, allItems, item],
  )

  // Tasks in the owning project (or workspace's first project) using this workflow
  const runsProjectId = projectId ?? projects[0]?.id ?? null
  const runsQuery = useRunsForProject(runsProjectId, null)
  const usedByTaskCount = useMemo(() => {
    if (!runsProjectId) return 0
    return (runsQuery.data ?? []).filter((run) => run.workflow === workflow.name && !run.archived).length
  }, [runsProjectId, runsQuery.data, workflow.name])

  const fileDisplay = isBuiltIn
    ? 'Built into cezar'
    : workflow.path ?? `.ai/cezar/workflows/${workflow.name}.yaml`

  const handleDelete = async () => {
    if (!projectId) return
    setDeleting(true)
    try {
      await deleteWorkflowForProject(projectId, workflow.name)
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: projectWorkflowsQueryKey(projectId) }),
        queryClient.invalidateQueries({ queryKey: routineKeys.workflows(projectId) }),
      ])
      toast(`Deleted ${workflow.name}.`)
      setDeleteOpen(false)
      onDeleted()
    } catch (error) {
      toast(errorMessage(error), { tone: 'danger' })
    } finally {
      setDeleting(false)
    }
  }

  const copyTargetProject = defaultWriteProject(workspace, projects)
  const graphProjectId = projectId ?? copyTargetProject?.id
  const editAction = workflowEditAction(workflow, isBuiltIn ? graphProjectId : projectId)
  const copyHref = workspace
    ? newWorkflowPath(workspace.id, {
        copyFrom: workflow.name,
        ...(projectId ? { copyProject: projectId } : {}),
        ...(copyTargetProject ? { projectId: copyTargetProject.id } : {}),
      })
    : null

  return (
    <div data-slot="new-view-workflow-page" className="flex flex-col">
      <SheetHeader className="px-5 pt-5 pb-0">
        <p className="text-meta text-muted-foreground">
          Workflow · {isBuiltIn ? 'Built into cezar' : (projectName ?? projectId)}
        </p>
        <SheetTitle className="font-mono text-xl font-semibold tracking-tight text-foreground">
          {workflow.name}
        </SheetTitle>
        <SheetDescription className={workflow.description ? 'text-ui text-muted-foreground' : 'sr-only'}>
          {workflow.description ?? `Workflow ${workflow.name}`}
        </SheetDescription>
      </SheetHeader>

      <div className="flex flex-col gap-5 px-5 pt-3 pb-6">
        {/* Capabilities */}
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
          {editAction === 'copy' && copyHref ? (
            <Button asChild variant="outline" size="sm">
              <Link to={copyHref}>
                <CopyIcon className="size-3.5" aria-hidden="true" />
                Copy into a project to edit
              </Link>
            </Button>
          ) : editAction === 'graph' && graphProjectId ? (
            // A `version: 2` graph has no linear form to save back; it is edited on its canvas.
            <Button asChild variant="outline" size="sm">
              <Link to={`/p/${encodeURIComponent(graphProjectId)}/workflows/${encodeURIComponent(workflow.name)}`}>
                <ExternalLinkIcon className="size-3.5" aria-hidden="true" />
                Open in graph editor
              </Link>
            </Button>
          ) : editAction === 'edit' ? (
            <Button type="button" variant="outline" size="sm" onClick={onEdit}>
              <PencilIcon className="size-3.5" aria-hidden="true" />
              Edit
            </Button>
          ) : null}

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
    </div>
  )
}

function WorkflowEditorView({
  workspace,
  projects,
  isNew,
  initialProjectId,
  initialName,
  sourceWorkflow,
  onCancel,
  onSaved,
}: {
  workspace: ManagerSummary | null
  projects: readonly ProjectListEntry[]
  isNew: boolean
  initialProjectId: string
  initialName: string
  sourceWorkflow?: WorkflowCatalogEntry
  onCancel: () => void
  onSaved: () => void
}) {
  const navigate = useNavigate()
  const queryClient = useQueryClient()

  const [projectId, setProjectId] = useState(initialProjectId)
  const [name, setName] = useState(initialName)
  const [description, setDescription] = useState(sourceWorkflow?.description ?? '')
  const [initialReadOnly] = useState(() => (sourceWorkflow ? workflowStartsReadOnly(sourceWorkflow) : false))
  const [readOnly, setReadOnly] = useState(initialReadOnly)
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
    setSteps((current) => (current.length >= MAX_WORKFLOW_STEPS ? current : [...current, defaultStepDraft(kind, current)]))
  }

  const tooManySteps = `A workflow saved here holds at most ${MAX_WORKFLOW_STEPS} steps; remove ${steps.length - MAX_WORKFLOW_STEPS} to save.`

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
    if (steps.length > MAX_WORKFLOW_STEPS) {
      setError(tooManySteps)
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
    const listIssue = stepListIssue(steps)
    if (listIssue) {
      setError(listIssue)
      return
    }

    setError(null)
    setSaving(true)
    try {
      const tools = readOnly === initialReadOnly ? 'keep' : readOnly ? 'readonly' : 'standard'
      const payloadSteps = steps.map((step, index) => draftToStep(step, index, tools, readOnly))
      const saved = await createWorkflowForProject(projectId, {
        name: cleanName,
        ...(description.trim() ? { description: description.trim() } : {}),
        steps: payloadSteps,
        overwrite: !isNew,
      })
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: projectWorkflowsQueryKey(projectId) }),
        queryClient.invalidateQueries({ queryKey: routineKeys.workflows(projectId) }),
      ])
      toast(`Saved to ${saved.path}.`)
      // Leave the editor even when the URL below is the one already shown (it carried `?project=`).
      onSaved()
      if (workspace) void navigate(workflowPath(workspace.id, saved.name, projectId), { replace: true })
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  const selectedProject = projects.find((project) => project.id === projectId)
  const previewSlug = slugify(name) || '<name>'

  return (
    <div data-slot="new-view-workflow-editor" className="flex flex-col">
      <SheetHeader className="px-5 pt-5 pb-0">
        <SheetTitle className="text-xl font-semibold tracking-tight text-foreground">
          {isNew ? 'New workflow' : `Edit ${initialName}`}
        </SheetTitle>
        <SheetDescription className="font-mono text-meta text-muted-foreground">
          {selectedProject ? `${selectedProject.name}/.ai/cezar/workflows/${previewSlug}.yaml` : 'Workflow editor'}
        </SheetDescription>
      </SheetHeader>

      <div className="flex flex-col gap-5 px-5 pt-4 pb-6">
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
          <div className="flex flex-col gap-1.5">
            <span className="text-meta font-medium text-muted-foreground">Project</span>
            <Select value={projectId} onValueChange={setProjectId} disabled={!isNew || saving || projects.length <= 1}>
              <SelectTrigger aria-label="Project" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {projects.map((project) => (
                  <SelectItem key={project.id} value={project.id}>
                    {project.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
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
            <span className="text-meta font-medium text-muted-foreground">Steps ({steps.length}/{MAX_WORKFLOW_STEPS})</span>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving || steps.length >= MAX_WORKFLOW_STEPS}
                onClick={() => addStep('agent')}
              >
                <PlusIcon className="size-3.5" aria-hidden="true" />
                Agent step
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={saving || steps.length >= MAX_WORKFLOW_STEPS}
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
                    {skills.length > 0 || step.skill ? (
                      <div className="flex items-center gap-2">
                        <span className="text-meta text-muted-foreground">Skill (optional)</span>
                        <Select value={step.skill || NONE} onValueChange={(next) => updateStep(index, { skill: next === NONE ? '' : next })}>
                          <SelectTrigger size="sm" aria-label={`Step ${index + 1} skill`} className="text-meta">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NONE}>None</SelectItem>
                            {/* A step keeps a skill this list does not hold (not loaded yet, or found elsewhere). */}
                            {step.skill && !skills.some((skill) => skill.name === step.skill) ? (
                              <SelectItem value={step.skill}>/{step.skill}</SelectItem>
                            ) : null}
                            {skills.map((skill) => (
                              <SelectItem key={skill.name} value={skill.name}>
                                /{skill.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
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
                        <Select value={step.retry || NONE} onValueChange={(next) => updateStep(index, { retry: next === NONE ? '' : next })}>
                          <SelectTrigger size="sm" aria-label={`Step ${index + 1} retry target`} className="text-meta">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value={NONE}>Stop (no retry)</SelectItem>
                            {steps.slice(0, index).map((prev, prevIdx) => {
                              const prevId = draftStepId(prev, prevIdx)
                              return (
                                <SelectItem key={prevId} value={prevId}>
                                  {prev.name || prevId}
                                </SelectItem>
                              )
                            })}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}
                  </div>
                )}
              </fieldset>
            ))}
          </div>
        </div>

        {!error && steps.length > MAX_WORKFLOW_STEPS ? (
          <p role="alert" className="text-ui text-danger">
            {tooManySteps}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-ui text-danger">
            {error}
          </p>
        ) : null}

        <div className="flex items-center gap-2 border-t border-border pt-4">
          <Button type="button" size="sm" disabled={saving || steps.length > MAX_WORKFLOW_STEPS} onClick={() => void handleSave()}>
            {saving ? 'Saving…' : 'Save workflow'}
          </Button>
          <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={onCancel}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  )
}
