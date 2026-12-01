import {
  BotIcon,
  BrainIcon,
  LockIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'

import { useWorkspaceRoutines } from '@/api/goals'
import { useDeleteManager, useUpdateManager } from '@/api/managers'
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
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { isInactive } from '@/lib/managers'
import { cn } from '@/lib/utils'
import { ManagerAgentDialog } from '@/routes/manager/manager-agent-dialog'
import { MemoryDialog } from '@/routes/manager/manager-memory'
import { useCheckNow } from '@/routes/manager/manager-settings'
import {
  MANAGER_CRON_MINUTES,
  managerAccessOf,
  type ManagerAccess,
  type ManagerSummary,
  type MergeProposalsMode,
  type UpdateManagerInput,
  type WorkspaceAutonomy,
  type WorkspaceNotifyMode,
} from '@open-mercato/cezar-api-client'

import { NewViewPage, useWorkspaceCrumb } from './new-view-shell'
import { NEW_VIEW_HOME, newWorkflowPath, workflowPath, workspacePath } from './paths'
import {
  resolveWorkspaceProjects,
  useWorkspaceWorkflows,
  workflowCapabilityChips,
  workflowItemKey,
} from './use-workspace-workflows'
import { findWorkflowItem } from './workflow-draft'

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

export const AUTONOMY_OPTIONS: ReadonlyArray<{
  value: WorkspaceAutonomy
  label: string
  description: string
}> = [
  {
    value: 'ask',
    label: 'Ask before starting work',
    description: 'Looks around, proposes a plan, waits for your yes.',
  },
  {
    value: 'routine',
    label: 'Handle routine work, ask before big changes',
    description: 'Starts tasks and routines on its own; asks before merges, new routines or external writes.',
  },
  {
    value: 'all',
    label: 'Handle everything within its rules',
    description: 'Works through goals and fixes continuously; locked safety rules still ask.',
  },
]

export const NOTIFY_OPTIONS: ReadonlyArray<{ value: WorkspaceNotifyMode; label: string }> = [
  { value: 'decisions', label: 'Decisions only' },
  { value: 'everything', label: 'Everything' },
  { value: 'off', label: 'Off' },
]

export const MERGE_PROPOSAL_OPTIONS: ReadonlyArray<{ value: MergeProposalsMode; label: string }> = [
  { value: 'card', label: 'Card' },
  { value: 'chip', label: 'Chip' },
  { value: 'off', label: 'Off' },
]

const CRON_LABELS: Record<number, string> = {
  0: 'Off (manual only)',
  5: 'Every 5 minutes',
  15: 'Every 15 minutes',
  30: 'Every 30 minutes',
  60: 'Every hour',
  240: 'Every 4 hours',
  1440: 'Once a day',
}

/** Calm two-column block matching the prototype's `.sblock`. */
export function SettingsBlock({
  id,
  highlighted,
  title,
  description,
  children,
}: {
  id?: string
  highlighted?: boolean
  title: string
  description: string
  children: ReactNode
}) {
  return (
    <section
      id={id}
      data-slot="nv-settings-block"
      data-highlighted={highlighted ? 'true' : undefined}
      className={cn(
        'grid scroll-mt-20 grid-cols-1 gap-4 border-t border-border py-6 transition-colors duration-500 first:border-t-0 first:pt-2 md:grid-cols-[220px_minmax(0,1fr)] md:gap-8',
        highlighted && '-mx-3 rounded-xl bg-violet/8 px-3 ring-1 ring-violet/35',
      )}
    >
      <div>
        <h2 className="text-ui font-semibold text-foreground">{title}</h2>
        <p className="mt-1 text-meta leading-relaxed text-muted-foreground">{description}</p>
      </div>
      <div className="flex min-w-0 flex-col gap-3">{children}</div>
    </section>
  )
}

/** Segmented radio group shared by workspace and goal settings. */
export function SegmentedControl<V extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
}: {
  label: string
  value: V
  options: ReadonlyArray<{ value: V; label: string }>
  onChange: (value: V) => void
  disabled?: boolean
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex w-fit flex-wrap gap-0.5 rounded-md border border-border bg-card p-0.5"
    >
      {options.map((option) => {
        const checked = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={checked}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              'rounded-sm px-3 py-1.5 text-ui font-medium transition-colors disabled:opacity-50',
              checked ? 'bg-muted text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

const SECTION_ANCHOR_ALIASES: Record<string, string> = {
  'set-projects': 'projects',
  'set-rules': 'rules',
  'set-notify': 'notify',
  'set-merges': 'merges',
  'set-workflows': 'workflows',
  'set-checks': 'checks',
  'set-agent': 'agent',
  'set-memory': 'memory',
  'set-pause': 'pause',
}

function normalizeSettingsAnchor(hash: string): string | null {
  const raw = hash.replace(/^#/, '').trim()
  if (!raw) return null
  return SECTION_ANCHOR_ALIASES[raw] ?? raw
}

export function WorkspaceSettingsPage({ workspace }: { workspace: ManagerSummary }) {
  const navigate = useNavigate()
  const { hash } = useLocation()
  const update = useUpdateManager(workspace.id)
  const remove = useDeleteManager(workspace.id)
  const checkNow = useCheckNow(workspace.id)
  const projectsQuery = useProjects()
  const allProjects = useMemo(
    () => (projectsQuery.data?.projects ?? []).filter((project) => project.status !== 'missing'),
    [projectsQuery.data?.projects],
  )
  const connectedProjects = useMemo(
    () => resolveWorkspaceProjects(workspace, allProjects),
    [workspace, allProjects],
  )

  const [name, setName] = useState(workspace.name)
  const [instructions, setInstructions] = useState(workspace.instructions)
  const [agentDialogOpen, setAgentDialogOpen] = useState(false)
  const [memoryDialogOpen, setMemoryDialogOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [highlightedSection, setHighlightedSection] = useState<string | null>(null)

  useEffect(() => {
    setName(workspace.name)
    setInstructions(workspace.instructions)
  }, [workspace.id, workspace.name, workspace.instructions])

  useEffect(() => {
    const targetId = normalizeSettingsAnchor(hash)
    if (!targetId) {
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
  }, [hash])

  const patchWorkspace = (patch: UpdateManagerInput, savedMessage?: string) => {
    update.mutate(patch, {
      onSuccess: () => {
        if (savedMessage) toast(savedMessage)
      },
      onError: (error) => toast(errorMessage(error), { tone: 'danger' }),
    })
  }

  const dirtyIdentity =
    name.trim() !== workspace.name || instructions.trim() !== workspace.instructions.trim()

  const saveIdentity = () => {
    const trimmed = name.trim()
    if (!trimmed) {
      toast('Workspace name cannot be empty.', { tone: 'danger' })
      return
    }
    patchWorkspace({ name: trimmed, instructions: instructions.trim() }, 'Saved.')
  }

  // ---- Projects helpers ----------------------------------------------------------------------
  const isAllProjects = workspace.projects === 'all'
  const availableToAdd = useMemo(() => {
    if (isAllProjects) return []
    const current = new Set(workspace.projects)
    return allProjects.filter((project) => !current.has(project.id))
  }, [allProjects, isAllProjects, workspace.projects])

  const setProjectAccess = (projectId: string, access: ManagerAccess) => {
    const nextMap: Record<string, ManagerAccess> = { ...(workspace.projectAccess ?? {}), [projectId]: access }
    patchWorkspace({ projectAccess: nextMap })
  }

  const removeProject = (projectId: string) => {
    if (workspace.projects === 'all') return
    const next = workspace.projects.filter((id) => id !== projectId)
    if (next.length === 0) return
    patchWorkspace({ projects: next })
  }

  const addProject = (projectId: string) => {
    if (!projectId || isAllProjects) return
    if (workspace.projects.includes(projectId)) return
    patchWorkspace({ projects: [...workspace.projects, projectId] })
  }

  const toggleAllProjects = (all: boolean) => {
    if (all) {
      patchWorkspace({ projects: 'all' })
    } else if (allProjects.length > 0) {
      patchWorkspace({ projects: allProjects.map((project) => project.id) })
    }
  }

  // ---- Pause / Resume & Delete ---------------------------------------------------------------
  const paused = isInactive(workspace)
  const togglePause = () => {
    patchWorkspace(
      { active: paused, ...(paused ? { catchUp: true as const } : {}) },
      paused ? `${workspace.name} resumed.` : `${workspace.name} paused.`,
    )
  }

  const confirmDelete = () => {
    remove.mutate(undefined, {
      onSuccess: () => {
        setDeleteOpen(false)
        void navigate(NEW_VIEW_HOME, { replace: true })
      },
      onError: (error) => toast(errorMessage(error), { tone: 'danger' }),
    })
  }

  // ---- Effective settings with prototype defaults --------------------------------------------
  const autonomy: WorkspaceAutonomy = workspace.autonomy ?? 'routine'
  const notifyMode: WorkspaceNotifyMode = workspace.notifyMode ?? (workspace.notify === false ? 'off' : 'decisions')
  const mergeProposals: MergeProposalsMode = workspace.mergeProposals ?? 'card'
  const failback = workspace.failback ?? 'available'
  const backups = workspace.backups ?? []
  const crumb = useWorkspaceCrumb(workspace.id, 'Settings')

  return (
    <NewViewPage
      {...crumb}
      back={{ to: workspacePath(workspace.id), label: workspace.name }}
      slot="new-view-settings-page"
    >
      <div className="flex flex-col">
        <div data-slot="nv-settings-title" className="pb-4">
          <h2 className="text-xl font-semibold tracking-tight text-foreground">{workspace.name}</h2>
          <p className="mt-0.5 text-ui text-muted-foreground">Workspace settings</p>
        </div>

        {/* Name and purpose */}
        <SettingsBlock title="Name and purpose" description="How the workspace introduces itself and guides its goals.">
          <Input
            aria-label="Workspace name"
            value={name}
            maxLength={80}
            onChange={(event) => setName(event.target.value)}
            placeholder="Workspace name"
          />
          <Textarea
            aria-label="Purpose and instructions"
            rows={3}
            value={instructions}
            maxLength={20_000}
            onChange={(event) => setInstructions(event.target.value)}
            placeholder="What this workspace looks after…"
          />
          <div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!dirtyIdentity || update.isPending}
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
          description="Shared by every goal here. Write lets a goal start work; read only lets it look and propose."
        >
          <label className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card/50 px-3 py-2 text-ui">
            <span>Include all projects on this computer</span>
            <Switch
              aria-label="Include all projects"
              checked={isAllProjects}
              disabled={update.isPending || (!isAllProjects && allProjects.length === 0)}
              onCheckedChange={toggleAllProjects}
            />
          </label>
          <div className="flex flex-col gap-2">
            {connectedProjects.map((project) => {
              const access = managerAccessOf(workspace, project.id)
              return (
                <div
                  key={project.id}
                  data-slot="nv-settings-project-row"
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-ui">{project.name}</span>
                  <SegmentedControl
                    label={`Access for ${project.name}`}
                    value={access}
                    options={[
                      { value: 'read', label: 'Read' },
                      { value: 'write', label: 'Write' },
                    ]}
                    disabled={update.isPending}
                    onChange={(next) => setProjectAccess(project.id, next)}
                  />
                  {!isAllProjects && connectedProjects.length > 1 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Remove ${project.name}`}
                      disabled={update.isPending}
                      onClick={() => removeProject(project.id)}
                    >
                      <XIcon className="size-3.5" aria-hidden="true" />
                    </Button>
                  ) : null}
                </div>
              )
            })}
            {!isAllProjects && availableToAdd.length > 0 ? (
              <select
                aria-label="Add a project"
                value=""
                disabled={update.isPending}
                onChange={(event) => addProject(event.target.value)}
                className="h-9 rounded-md border border-border bg-card px-2.5 text-ui text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
              >
                <option value="">Add a project…</option>
                {availableToAdd.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            ) : null}
          </div>
        </SettingsBlock>

        {/* How much it does alone + rules */}
        <SettingsBlock
          id="rules"
          highlighted={highlightedSection === 'rules'}
          title="How much it does alone"
          description="A goal can override this in its own settings."
        >
          <div role="radiogroup" aria-label="Autonomy" className="flex flex-col gap-1.5">
            {AUTONOMY_OPTIONS.map((option) => {
              const checked = autonomy === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={checked}
                  disabled={update.isPending}
                  onClick={() => patchWorkspace({ autonomy: option.value })}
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

          <div className="mt-1 flex flex-col divide-y divide-border rounded-lg border border-border">
            <div className="flex items-center gap-2.5 px-3 py-2.5 text-ui text-muted-foreground">
              <LockIcon className="size-3.5 shrink-0 text-soft-foreground" aria-hidden="true" />
              <span className="flex-1">Never merge, turn on a routine or write through a connector without me.</span>
            </div>
            <label className="flex items-center justify-between gap-3 px-3 py-2.5 text-ui">
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-foreground">Follow up on its tasks</span>
                <span className="block text-meta text-muted-foreground">
                  Reply on its own when a task it started or follows settles or waits on you.
                </span>
              </span>
              <Switch
                aria-label="Follow up on its tasks"
                checked={workspace.followUp !== false}
                disabled={update.isPending}
                onCheckedChange={(followUp) => patchWorkspace({ followUp })}
              />
            </label>
            <label className="flex items-center justify-between gap-3 px-3 py-2.5 text-ui">
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-foreground">Cancel or switch any task</span>
                <span className="block text-meta text-muted-foreground">
                  Let it cancel or switch the agent of tasks it did not start in its write projects.
                </span>
              </span>
              <Switch
                aria-label="Cancel or switch any task"
                checked={workspace.cancelAnyTask === true}
                disabled={update.isPending}
                onCheckedChange={(cancelAnyTask) => patchWorkspace({ cancelAnyTask })}
              />
            </label>
          </div>
        </SettingsBlock>

        {/* Notifications */}
        <SettingsBlock
          id="notify"
          highlighted={highlightedSection === 'notify'}
          title="Notifications"
          description="On your phone or desktop, outside cezar, each one named by the goal that asks. Each goal can differ."
        >
          <SegmentedControl
            label="Notifications"
            value={notifyMode}
            options={NOTIFY_OPTIONS}
            disabled={update.isPending}
            onChange={(next) => patchWorkspace({ notifyMode: next, notify: next !== 'off' })}
          />
        </SettingsBlock>

        {/* Merge proposals */}
        <SettingsBlock
          id="merges"
          highlighted={highlightedSection === 'merges'}
          title="Merge proposals"
          description="How a goal asks you to merge. A chip is one line in the reply box; off means you merge on GitHub yourself. Each goal can override this."
        >
          <SegmentedControl
            label="Merge proposals"
            value={mergeProposals}
            options={MERGE_PROPOSAL_OPTIONS}
            disabled={update.isPending}
            onChange={(next) =>
              patchWorkspace(
                { mergeProposals: next },
                next === 'off'
                  ? 'Merges are no longer proposed in this workspace. Goals that set their own keep it.'
                  : `Merges are proposed as a ${next}.`,
              )
            }
          />
        </SettingsBlock>

        {/* Workflows */}
        <WorkflowsSettingsSection
          workspace={workspace}
          projects={connectedProjects}
          highlighted={highlightedSection === 'workflows'}
        />

        {/* Checks */}
        <SettingsBlock
          id="checks"
          highlighted={highlightedSection === 'checks'}
          title="Checks"
          description="How often its goals look for something new. No change, no model call."
        >
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={paused}
              onClick={checkNow}
            >
              <RefreshCwIcon className="size-3.5" aria-hidden="true" />
              Check now
            </Button>
            <select
              aria-label="Check every"
              value={String(workspace.cronMinutes)}
              disabled={update.isPending}
              onChange={(event) => {
                const cronMinutes = Number(event.target.value) as ManagerSummary['cronMinutes']
                patchWorkspace({ cronMinutes })
              }}
              className="h-8 rounded-md border border-border bg-card px-2.5 text-ui text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              {MANAGER_CRON_MINUTES.map((minutes) => (
                <option key={minutes} value={String(minutes)}>
                  {CRON_LABELS[minutes] ?? `Every ${minutes} minutes`}
                </option>
              ))}
            </select>
          </div>
        </SettingsBlock>

        {/* Manager agent and accounts */}
        <SettingsBlock
          id="agent"
          highlighted={highlightedSection === 'agent'}
          title="Agent and accounts"
          description="What this workspace and its goals run on, and what happens when it runs out of tokens."
        >
          <div className="flex flex-col gap-2.5 rounded-lg border border-border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-ui">
                <BotIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                <span className="font-medium text-foreground">
                  {workspace.runner ?? 'Default agent'}
                  {workspace.model ? ` · ${workspace.model}` : ''}
                </span>
                {workspace.agentProfile ? (
                  <span className="text-meta text-muted-foreground">({workspace.agentProfile})</span>
                ) : null}
              </div>
              <Button type="button" variant="outline" size="sm" onClick={() => setAgentDialogOpen(true)}>
                Configure…
              </Button>
            </div>

            {backups.length > 0 ? (
              <div className="flex flex-col gap-1 border-t border-border pt-2 text-meta text-muted-foreground">
                {backups.map((backup, index) => (
                  <div key={`${backup.runner}-${backup.agentProfile ?? index}`} className="flex items-center justify-between gap-2">
                    <span>
                      Backup {index + 1}: {backup.runner}
                      {backup.model ? ` · ${backup.model}` : ''}
                      {backup.agentProfile ? ` (${backup.agentProfile})` : ''}
                    </span>
                    {workspace.activeAgent?.agent.slot === index + 1 ? (
                      <span className="font-medium text-foreground">in use now</span>
                    ) : null}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-meta text-muted-foreground">No backup agent configured.</p>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-2.5">
              <span className="text-meta text-muted-foreground">When #1 is available again</span>
              <SegmentedControl
                label="Failback behavior"
                value={failback}
                options={[
                  { value: 'available', label: 'Switch back automatically' },
                  { value: 'manual', label: 'Wait until I switch' },
                ]}
                disabled={update.isPending}
                onChange={(next) => patchWorkspace({ failback: next })}
              />
            </div>

            <div className="flex flex-wrap items-center gap-3 pt-1">
              {(workspace.activeAgent?.agent.slot ?? 0) > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={update.isPending}
                  onClick={() => patchWorkspace({ switchToPrimary: true }, 'Switched back to primary agent.')}
                >
                  Switch back to #1 now
                </Button>
              ) : null}
              <Link
                to="/settings/global/agents"
                className="text-meta font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                Manage agents and accounts
              </Link>
            </div>
          </div>
        </SettingsBlock>

        {/* Shared memory */}
        <SettingsBlock
          id="memory"
          highlighted={highlightedSection === 'memory'}
          title="Shared memory"
          description="Facts every goal here keeps in mind. Each goal can also keep facts of its own."
        >
          <div>
            <Button type="button" variant="outline" size="sm" onClick={() => setMemoryDialogOpen(true)}>
              <BrainIcon className="size-3.5" aria-hidden="true" />
              Open shared memory
            </Button>
          </div>
        </SettingsBlock>

        {/* Pause or delete */}
        <SettingsBlock
          id="pause"
          highlighted={highlightedSection === 'pause'}
          title="Pause or delete"
          description="Running tasks finish; nothing new starts, and updates wait for you."
        >
          <div className="flex flex-wrap items-center gap-2">
            {paused ? (
              <>
                <span className="text-ui text-muted-foreground">This workspace is paused.</span>
                <Button type="button" variant="outline" size="sm" disabled={update.isPending} onClick={togglePause}>
                  <PlayIcon className="size-3.5" aria-hidden="true" />
                  Resume
                </Button>
              </>
            ) : (
              <Button type="button" variant="outline" size="sm" disabled={update.isPending} onClick={togglePause}>
                <PauseIcon className="size-3.5" aria-hidden="true" />
                Pause workspace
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
      </div>

      {agentDialogOpen ? (
        <ManagerAgentDialog
          manager={workspace}
          onPatch={(patch) => patchWorkspace(patch)}
          onClose={() => setAgentDialogOpen(false)}
          onCloseAutoFocus={() => {}}
        />
      ) : null}

      {memoryDialogOpen ? (
        <MemoryDialog
          manager={workspace}
          open
          onOpenChange={setMemoryDialogOpen}
        />
      ) : null}

      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {workspace.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Its goals, chat history and jobs are gone for good. Tasks and project workflows stay where they are.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-danger text-danger-foreground hover:brightness-[0.96]"
              onClick={confirmDelete}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </NewViewPage>
  )
}

function WorkflowsSettingsSection({
  workspace,
  projects,
  highlighted,
}: {
  workspace: ManagerSummary
  projects: ReturnType<typeof resolveWorkspaceProjects>
  highlighted?: boolean
}) {
  const { groups, allItems, loading } = useWorkspaceWorkflows(projects)
  const routinesQuery = useWorkspaceRoutines(workspace.id)

  // A routine runs its project's file of that name, else the built-in: count it on that entry.
  const routineCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const routine of routinesQuery.data?.routines ?? []) {
      if (routine.target.kind !== 'run-task') continue
      const item = findWorkflowItem(allItems, routine.target.workflow, routine.target.projectId)
      if (item) counts.set(workflowItemKey(item), (counts.get(workflowItemKey(item)) ?? 0) + 1)
    }
    return counts
  }, [routinesQuery.data?.routines, allItems])

  return (
    <SettingsBlock
      id="workflows"
      highlighted={highlighted}
      title="Workflows"
      description="How a routine or task runs: its steps, and what it may do. Each lives in its project as a file, reviewed like code; built-ins come with cezar."
    >
      {loading && groups.length === 0 ? (
        <p className="text-meta text-muted-foreground">Loading workflows…</p>
      ) : groups.length === 0 ? (
        <p className="text-meta text-muted-foreground">Connect a project to see its workflows.</p>
      ) : (
        <div className="flex flex-col gap-4">
          {groups.map((group) => (
            <div key={group.key} className="flex flex-col gap-1">
              <p className="text-meta font-medium text-muted-foreground">{group.label}</p>
              <div className="flex flex-col divide-y divide-border rounded-lg border border-border">
                {group.items.map((item) => {
                  const chips = workflowCapabilityChips(item.workflow.capabilities)
                  const routineCount = routineCounts.get(workflowItemKey(item)) ?? 0
                  return (
                    <Link
                      key={`${group.key}:${item.workflow.name}`}
                      to={workflowPath(workspace.id, item.workflow.name, item.projectId)}
                      data-slot="nv-workflow-row"
                      className="flex flex-wrap items-center gap-2 px-3 py-2 text-left transition-colors hover:bg-muted/60"
                    >
                      <span className="min-w-0 flex-1 truncate font-mono text-ui text-foreground">
                        {item.workflow.name}
                      </span>
                      <span className="flex flex-wrap items-center gap-1">
                        {chips.map((chip) => (
                          <span
                            key={chip.id}
                            className={cn(
                              'rounded-full border px-2 py-0.5 text-micro',
                              chip.tone === 'warn'
                                ? 'border-pending/40 bg-pending/10 text-pending-strong'
                                : 'border-border bg-muted/60 text-muted-foreground',
                            )}
                          >
                            {chip.label}
                          </span>
                        ))}
                      </span>
                      {routineCount > 0 ? (
                        <span className="text-meta text-muted-foreground tabular-nums">
                          {routineCount} {routineCount === 1 ? 'routine' : 'routines'}
                        </span>
                      ) : null}
                    </Link>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}

      <div>
        <Button asChild variant="outline" size="sm">
          <Link to={newWorkflowPath(workspace.id)}>
            <PlusIcon className="size-3.5" aria-hidden="true" />
            New workflow
          </Link>
        </Button>
      </div>
    </SettingsBlock>
  )
}
