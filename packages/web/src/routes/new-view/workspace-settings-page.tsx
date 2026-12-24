import {
  BotIcon,
  BrainIcon,
  LockIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  Trash2Icon,
  XIcon,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { toast } from '@/components/ui/toaster'
import { isInactive } from '@/lib/managers'
import { cn } from '@/lib/utils'
import { ManagerAgentDialog } from '@/routes/manager/manager-agent-dialog'
import { MemoryDialog } from '@/routes/manager/manager-memory'
import {
  managerAccessOf,
  type ManagerAccess,
  type ManagerSummary,
  type MergeProposalsMode,
  type UpdateManagerInput,
  type WorkspaceAutonomy,
  type WorkspaceNotifyMode,
} from '@open-mercato/cezar-api-client'

import { AddRepoMenu } from './add-repo'
import { anchorTarget, useAnchorSeek } from './anchor-seek'
import { NewViewPage, useWorkspaceCrumb } from './new-view-shell'
import { NEW_VIEW_HOME, newWorkflowPath, workflowPath, workspaceMemoryPath, workspaceChatPath, workspaceSettingsPath } from './paths'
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

/** The Merges setting's three choices (#2608 kept `chip` storable: it reads as Ask first). */
export const MERGE_MODE_OPTIONS: ReadonlyArray<{ value: Exclude<MergeProposalsMode, 'chip'>; label: string; hint: string }> = [
  { value: 'off', label: 'Don’t propose', hint: 'Ready pull requests just show as ready.' },
  { value: 'card', label: 'Ask first', hint: 'A merge card in the chat; it merges when you approve.' },
  {
    value: 'auto',
    label: 'Merge automatically',
    hint: 'Merges any pull request in your projects the manager is asked to merge, as you through GitHub. If GitHub blocks it, you get the merge card with the reason.',
  },
]
/** The goal override's compact segments. */
export const MERGE_PROPOSAL_OPTIONS: ReadonlyArray<{ value: Exclude<MergeProposalsMode, 'chip'>; label: string }> = [
  { value: 'card', label: 'Ask first' },
  { value: 'auto', label: 'Automatic' },
  { value: 'off', label: 'Off' },
]
export const mergeModeOf = (mode: MergeProposalsMode | undefined): Exclude<MergeProposalsMode, 'chip'> =>
  mode === undefined || mode === 'chip' ? 'card' : mode
export const proposesMerges = (mode: MergeProposalsMode | undefined) => mode !== 'off'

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
  'set-agent': 'agent',
  'set-memory': 'memory',
  'set-pause': 'pause',
}

export function WorkspaceSettingsPage({ workspace }: { workspace: ManagerSummary }) {
  const navigate = useNavigate()
  const { hash, search, state } = useLocation()
  const update = useUpdateManager(workspace.id)
  const remove = useDeleteManager(workspace.id)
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
  const pickAgent = new URLSearchParams(search).get('agent') === 'pick'
  const memoryDialogOpen = new URLSearchParams(search).get('memory') === 'edit'
  const memoryTrigger = useRef<HTMLAnchorElement>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  // The workspace page's chips and the workflow sheet's fallback (#workflows) land on a section.
  const highlightedSection = useAnchorSeek(anchorTarget(hash, SECTION_ANCHOR_ALIASES))

  useEffect(() => {
    setName(workspace.name)
    setInstructions(workspace.instructions)
  }, [workspace.id, workspace.name, workspace.instructions])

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

  // One workspace switch (F5 #2608): write is the default; read-only covers every project here.
  const readOnly = connectedProjects.length > 0 && connectedProjects.every((project) => managerAccessOf(workspace, project.id) === 'read')
  const setReadOnly = (next: boolean) =>
    patchWorkspace({ access: next ? 'read' : 'write', projectAccess: {} }, next ? 'Goals here can look and propose only.' : 'Goals here can start work again.')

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
      back={{ to: workspaceChatPath(workspace.id), label: workspace.name }}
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
          description="Shared by every goal here."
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
          <label data-slot="nv-settings-read-only" className="flex items-center justify-between gap-3 rounded-lg border border-border bg-card/50 px-3 py-2 text-ui">
            <span className="flex flex-col">
              <span>Read-only</span>
              <span className="text-meta text-muted-foreground">Goals look and propose, but start no work.</span>
            </span>
            <Switch aria-label="Read-only" checked={readOnly} disabled={update.isPending} onCheckedChange={setReadOnly} />
          </label>
          <div className="flex flex-col gap-2">
            {connectedProjects.map((project) => {
              return (
                <div
                  key={project.id}
                  data-slot="nv-settings-project-row"
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-border px-3 py-2"
                >
                  <span className="min-w-0 flex-1 truncate font-mono text-ui">{project.name}</span>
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
              // An action picker: it never holds a value, so its placeholder shows again after each pick.
              <Select value="" onValueChange={addProject} disabled={update.isPending}>
                <SelectTrigger aria-label="Add a project" className="w-full">
                  <SelectValue placeholder="Add a project…" />
                </SelectTrigger>
                <SelectContent>
                  {availableToAdd.map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <AddRepoMenu
                workspace={workspace}
                trigger={(
                  <Button type="button" variant="outline" size="sm" data-slot="nv-settings-add-repo">
                    <PlusIcon className="size-3.5" aria-hidden="true" />
                    Add repo
                  </Button>
                )}
              />
              <span className="text-meta text-muted-foreground">A folder, a GitHub clone or a new repo; it joins this workspace.</span>
            </div>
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

        {/* Merges (scenario merge-off) */}
        <SettingsBlock
          id="merges"
          highlighted={highlightedSection === 'merges'}
          title="Merges"
          description="What happens when a pull request is ready. Each goal can override this."
        >
          <div role="radiogroup" aria-label="Merges" className="overflow-hidden rounded-xl border border-border" data-slot="merge-mode">
            {MERGE_MODE_OPTIONS.map((option) => {
              const checked = mergeModeOf(mergeProposals) === option.value
              return (
                <label
                  key={option.value}
                  className={cn(
                    'flex cursor-pointer gap-2.5 border-t border-border px-3 py-2.5 text-ui first:border-t-0',
                    checked && 'bg-accent/40',
                  )}
                >
                  <input
                    type="radio"
                    name="merge-mode"
                    value={option.value}
                    checked={checked}
                    disabled={update.isPending}
                    className="mt-0.5 size-4 shrink-0 accent-primary"
                    onChange={() =>
                      patchWorkspace(
                        { mergeProposals: option.value },
                        option.value === 'auto'
                          ? 'Ready pull requests will merge automatically.'
                          : option.value === 'card'
                            ? 'Goals will ask before merging.'
                            : 'Goals won’t ask to merge; ready pull requests just show as ready.',
                      )
                    }
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium text-foreground">
                      {option.label}
                      {option.value === 'card' && <span className="ml-1.5 text-label font-normal text-muted-foreground">default</span>}
                    </span>
                    <span className="block text-meta text-muted-foreground">{option.hint}</span>
                  </span>
                </label>
              )
            })}
          </div>
          {mergeModeOf(mergeProposals) !== 'off' && (
            <label className="mt-2.5 flex cursor-pointer gap-2.5 text-ui" data-slot="merge-wait-for-checks">
              <input
                type="checkbox"
                checked={workspace.mergeWaitForChecks === true}
                disabled={update.isPending}
                className="mt-0.5 size-4 shrink-0 accent-primary"
                onChange={(event) => patchWorkspace({ mergeWaitForChecks: event.target.checked })}
              />
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-foreground">Wait for checks to finish</span>
                <span className="block text-meta text-muted-foreground">
                  {mergeModeOf(mergeProposals) === 'auto'
                    ? 'Merges once a pull request’s checks finish, with no card while they run.'
                    : 'No merge card while a pull request’s checks are running; it appears once they finish.'}
                </span>
              </span>
            </label>
          )}
          {mergeModeOf(mergeProposals) === 'auto' && (
            <label className="mt-2.5 flex cursor-pointer gap-2.5 text-ui" data-slot="merge-without-review">
              <input
                type="checkbox"
                checked={workspace.mergeWithoutReview === true}
                disabled={update.isPending}
                className="mt-0.5 size-4 shrink-0 accent-primary"
                onChange={(event) => patchWorkspace({ mergeWithoutReview: event.target.checked })}
              />
              <span className="min-w-0 flex-1">
                <span className="block font-medium text-foreground">Merge without a review approval</span>
                <span className="block text-meta text-muted-foreground">
                  Bypasses a missing review when your account may and every other branch rule is met. Off: a pull request waiting on a review keeps its merge card.
                </span>
              </span>
            </label>
          )}
        </SettingsBlock>

        {/* Workflows */}
        <WorkflowsSettingsSection
          workspace={workspace}
          projects={connectedProjects}
          highlighted={highlightedSection === 'workflows'}
        />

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
            <Button asChild variant="outline" size="sm">
              <Link ref={memoryTrigger} to={workspaceMemoryPath(workspace.id)} state={{ closeMemoryToPrevious: true }}>
                <BrainIcon className="size-3.5" aria-hidden="true" />
                Open shared memory
              </Link>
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

      {agentDialogOpen || pickAgent ? (
        <ManagerAgentDialog
          manager={workspace}
          onPatch={(patch) => patchWorkspace(patch)}
          onClose={() => {
            setAgentDialogOpen(false)
            if (pickAgent) {
              const params = new URLSearchParams(search)
              params.delete('agent')
              void navigate({ search: params.toString(), hash }, { replace: true, state })
            }
          }}
          onCloseAutoFocus={() => {}}
          focusAccount={pickAgent}
        />
      ) : null}

      {memoryDialogOpen ? (
        <MemoryDialog
          manager={workspace}
          open
          onOpenChange={(open) => {
            if (open) return
            if ((state as { closeMemoryToPrevious?: boolean } | null)?.closeMemoryToPrevious) void navigate(-1)
            else void navigate(`${workspaceSettingsPath(workspace.id)}#memory`, { replace: true })
          }}
          onCloseAutoFocus={(event) => {
            event.preventDefault()
            memoryTrigger.current?.focus({ preventScroll: true })
          }}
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
