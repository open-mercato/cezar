import { BotIcon, CheckIcon, FolderIcon } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { useMemo, useRef, useState } from 'react'

import { createGoal, sendGoalMessage } from '@/api/goals'
import { managerKeys, updateManager, useCreateManager } from '@/api/managers'
import { useMarkSetupFresh, useProjectBranches } from '@/api/new-view-setup'
import {
  useAgentProfiles,
  useGithubOwners,
  useProjects,
  useProviderStatus,
  useRegisterProject,
  useRepoSuggestions,
} from '@/api/queries'
import { AddAccountDialog } from '@/components/add-account/add-account-dialog'
import { AddProjectMenu } from '@/components/add-project-menu'
import { Select, SelectContent, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/toaster'
import { PROVIDER_LABELS } from '@/lib/provider-auth-alert'
import { cn } from '@/lib/utils'
import type { CreateManagerInput, ProjectListEntry, ProviderId, RepoSuggestion, WorkspaceAutonomy, WorkspaceNotifyMode } from '@open-mercato/cezar-api-client'

import { useNewViewPhone } from '../new-view-shell'
import { Spinner } from './frame'


export interface FirstRunResult {
  workspaceId: string
  workspaceName: string
  goalId: string
  goalTitle: string
  agent: string
  projects: Array<{ name: string; branch: string }>
}

function ownerOf(project: { repoUrl?: string | undefined }): string | undefined {
  return project.repoUrl ? /github\.com\/([^/]+)\//.exec(project.repoUrl)?.[1] : undefined
}

/** Prototype `wsNameFor`/`wsNameWhy`: one repo names it; several sharing an owner take the owner's name. */
export function workspaceNameFor(projects: readonly ProjectListEntry[]): { name: string; why: string } {
  if (projects.length === 0) return { name: 'My work', why: '' }
  if (projects.length === 1) return { name: projects[0]!.name, why: 'from the repository' }
  const counts = new Map<string, number>()
  for (const p of projects) {
    const owner = ownerOf(p)
    if (owner) counts.set(owner, (counts.get(owner) ?? 0) + 1)
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
  if (top && top[1] >= 2) return { name: top[0], why: top[1] === projects.length ? 'from the repositories’ owner' : 'from the owner of most of them' }
  return { name: projects[0]!.name, why: 'from the first repository' }
}

/** One-off unless it reads like ongoing work (prototype `startGoal`). */
function kindOf(text: string): 'once' | 'ongoing' {
  return /^(keep|always|each|every)\b/i.test(text.trim()) ? 'ongoing' : 'once'
}

function goalTitle(text: string): string {
  const firstLine = text.trim().split('\n')[0]!.trimEnd()
  const line = firstLine.replace(/[.!]+$/, '').trimEnd() || firstLine
  return line.length > 120 ? `${line.slice(0, 119).trimEnd()}…` : line
}

interface AgentChoice {
  value: string
  label: string
  provider: ProviderId
  profileId?: string
}

/** Every signed-in agent with each of its accounts (prototype `acctOptions()`), default first. */
// Action rows in the agent select; never a real choice value.
const ADD_ACCOUNT = '__add'
const MANAGE_AGENTS = '__manage'

function useAgentChoices(): { choices: AgentChoice[]; fallback: string | undefined; capable: ProviderId[] } {
  const providers = useProviderStatus()
  const profiles = useAgentProfiles()
  return useMemo(() => {
    const connected = (providers.data?.providers ?? []).filter((row) => row.status === 'connected' && row.enabled !== false)
    const choices: AgentChoice[] = []
    let fallback: string | undefined
    for (const row of connected) {
      const name = PROVIDER_LABELS[row.provider] ?? row.provider
      const accounts = (profiles.data?.profiles ?? []).filter((p) => p.provider === row.provider && !p.pending)
      if (accounts.length === 0) {
        choices.push({ value: `${row.provider}:`, label: name, provider: row.provider })
        fallback ??= `${row.provider}:`
        continue
      }
      for (const account of accounts) {
        const value = `${row.provider}:${account.id}`
        choices.push({ value, label: `${name} · ${account.label}`, provider: row.provider, ...(account.id !== 'default' ? { profileId: account.id } : {}) })
        if (account.isDefault) fallback ??= value
      }
    }
    return { choices, fallback: fallback ?? choices[0]?.value, capable: profiles.data?.profileCapableProviders ?? [] }
  }, [providers.data, profiles.data])
}

const AUTONOMY = {
  ask: 'Ask me first',
  routine: 'Handle routine work',
  all: 'Handle all it may',
} satisfies Record<WorkspaceAutonomy, string>

const NOTIFICATIONS = {
  decisions: 'Decisions only',
  everything: 'Everything',
  off: 'Off',
} satisfies Record<WorkspaceNotifyMode, string>

/** The last onboarding step also serves New workspace from the sidebar and phone workspace list. */
export function GoalStep({
  note,
  onAgents,
  onGithub,
  onDone,
  onCancel,
}: {
  note?: string | undefined
  onAgents: () => void
  onGithub: () => void
  onDone: (result: FirstRunResult) => void
  onCancel?: (() => void) | undefined
}) {
  const phone = useNewViewPhone()
  const projects = useProjects()
  const suggestions = useRepoSuggestions()
  const owners = useGithubOwners()
  const register = useRegisterProject()
  const createManager = useCreateManager()
  const queryClient = useQueryClient()
  const markFresh = useMarkSetupFresh()
  const { choices, fallback, capable } = useAgentChoices()
  const usable = useMemo(() => (projects.data?.projects ?? []).filter((p) => p.status === 'ok' && !p.unregistered), [projects.data])
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<string[] | null>(null)
  const [branch, setBranch] = useState<Record<string, string>>({})
  const [agent, setAgent] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState<string | null>(null)
  const [purpose, setPurpose] = useState('')
  const [autonomy, setAutonomy] = useState<WorkspaceAutonomy>('routine')
  const [notifyMode, setNotifyMode] = useState<WorkspaceNotifyMode>('decisions')
  const [error, setError] = useState('')
  const [invalid, setInvalid] = useState<'goal' | 'projects' | null>(null)
  const [busy, setBusy] = useState(false)
  const [allFound, setAllFound] = useState(false)
  const [registering, setRegistering] = useState<string | null>(null)
  const goalInput = useRef<HTMLTextAreaElement>(null)
  const projectGroup = useRef<HTMLDivElement>(null)
  // A double Enter must not make two workspaces, and a retry after a failed goal reuses the one made.
  const inFlight = useRef(false)
  const madeManager = useRef<string | null>(null)

  // Default: the project cezar was started in (prototype: storefront ticked).
  const chosenProjects = usable.filter((p) => picked ? picked.includes(p.id) : p.id === projects.data?.bootProject)
  const chosen = chosenProjects.map((p) => p.id)
  const auto = workspaceNameFor(chosenProjects)
  const defaultName = auto.name.slice(0, 80)
  const workspaceName = name?.trim() || defaultName
  const agentValue = agent && choices.some((c) => c.value === agent) ? agent : fallback
  const agentChoice = choices.find((c) => c.value === agentValue)
  const found = (suggestions.data?.repos ?? []).filter((repo) => !repo.projectId && !usable.some((p) => p.root === repo.path))
  const shownFound = allFound ? found : found.slice(0, 4)
  const githubMissing = owners.data !== undefined && !owners.data.available

  const tick = (id: string) => {
    setInvalid(null)
    setPicked((current) => {
      const base = current ?? chosen
      return base.includes(id) ? base : [...base, id]
    })
  }
  const toggle = (id: string) => {
    setInvalid(null)
    setPicked((current) => {
      const base = current ?? chosen
      return base.includes(id) ? base.filter((x) => x !== id) : [...base, id]
    })
  }
  const addFound = (repo: RepoSuggestion) => {
    setRegistering(repo.path)
    register.mutate(repo.path, {
      onSuccess: ({ project }) => tick(project.id),
      onError: (cause: Error) => setError(cause.message),
      onSettled: () => setRegistering(null),
    })
  }

  async function start() {
    if (inFlight.current || registering !== null) return
    const outcome = text.trim()
    setInvalid(null)
    setError('')
    const title = goalTitle(outcome)
    if (!title) {
      setInvalid('goal')
      goalInput.current?.focus()
      return
    }
    if (chosen.length === 0) {
      setInvalid('projects')
      projectGroup.current?.focus()
      return
    }
    inFlight.current = true
    setBusy(true)
    try {
      const branches = Object.fromEntries(chosen.flatMap((id) => (branch[id] ? [[id, branch[id]!]] : [])))
      const settings = {
        name: workspaceName,
        instructions: purpose.trim(),
        projects: chosen,
        projectAccess: Object.fromEntries(chosen.map((id) => [id, 'write'] as const)),
        autonomy,
        notifyMode,
        // The pick is both the workspace's own agent and the one its tasks run on.
        ...(agentChoice ? { runner: agentChoice.provider, taskRunner: agentChoice.provider, ...(agentChoice.profileId ? { agentProfile: agentChoice.profileId } : {}) } : {}),
      } satisfies CreateManagerInput
      // A retry reuses the workspace the failed attempt made, brought up to what the form says now.
      const manager = madeManager.current
        ? await updateManager(madeManager.current, { ...settings, projectBranches: branches, notify: notifyMode !== 'off' }).finally(
            () => void queryClient.invalidateQueries({ queryKey: managerKeys.list }),
          )
        : await createManager.mutateAsync({
            ...settings,
            // Workspaces in the new view wake on events only, never on the 15-minute check timer.
            cronMinutes: 0,
            ...(Object.keys(branches).length ? { projectBranches: branches } : {}),
          })
      madeManager.current = manager.id
      const { goal } = await createGoal(manager.id, {
        title,
        kind: kindOf(outcome),
        projects: chosen,
        ...(outcome.length > 120 || outcome.includes('\n') ? { purpose: outcome } : {}),
      })
      // The request is the goal chat's first message, so its manager starts from the user's words.
      await sendGoalMessage(manager.id, goal.id, { text: outcome }).catch(() => {
        toast('The goal was made, but your request did not reach its chat. Send it again there.', { tone: 'danger' })
      })
      // Started fresh: the first-visit review never offers to regroup this workspace's tasks.
      await markFresh.mutateAsync(manager.id).catch(() => undefined)
      // Stays in flight: the step leaves on `onDone`, and a late Enter must not start a second one.
      madeManager.current = null
      onDone({
        workspaceId: manager.id,
        workspaceName: manager.name,
        goalId: goal.id,
        goalTitle: goal.title,
        agent: agentChoice?.label ?? 'The default agent',
        projects: chosenProjects.map((p) => ({ name: p.name, branch: branch[p.id] ?? p.branch ?? 'HEAD' })),
      })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start. Try again.')
      setBusy(false)
      inFlight.current = false
    }
  }

  if (projects.isPending) {
    return (
      <p className="si-now" role="status">
        <Spinner />
        Loading your projects…
      </p>
    )
  }

  return (
    <>
      <h2>New workspace</h2>
      {note ? <p className="fr-note">{note}</p> : null}
      <form className="fr-form" onSubmit={(event) => { event.preventDefault(); void start() }} aria-busy={busy}>
        <fieldset className="fr-fields" disabled={busy}>
          <div className="fr-identity">
            <div className="fr-field">
              <label htmlFor="first-name">Workspace name</label>
              <input id="first-name" className="inp" value={name ?? defaultName} maxLength={80}
                aria-describedby={name === null && auto.why ? 'first-name-hint' : undefined}
                autoComplete="off" placeholder={defaultName} onChange={(event) => setName(event.target.value)} />
              {name === null && auto.why ? <small id="first-name-hint" className="soft">Suggested {auto.why}</small> : null}
            </div>
            <label className="fr-field">
              <span>Purpose <span className="soft">· optional</span></span>
              <input className="inp" value={purpose} maxLength={20_000}
                placeholder="e.g. Get releases out the door" onChange={(event) => setPurpose(event.target.value)} />
            </label>
          </div>
          <label className="fr-label" htmlFor="first-goal">First goal</label>
          <div className="frc" data-slot="first-box">
            <textarea
              ref={goalInput}
              id="first-goal"
              data-slot="first-input"
              aria-invalid={invalid === 'goal' || undefined}
              aria-describedby={invalid === 'goal' ? 'first-goal-error' : undefined}
              rows={phone ? 3 : 2}
              maxLength={2000}
              value={text}
              onChange={(e) => {
                setText(e.target.value)
                setInvalid(null)
                setError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void start()
                }
              }}
              placeholder="e.g. Ship the checkout redesign, reviewed and merged"
            />
            <div className="frc-f">
              {choices.length > 0 ? (
                <span className="fr-using" data-slot="fr-using">
                  <BotIcon className="size-3.5" aria-hidden="true" />
                  <Select
                    value={agentValue}
                    onValueChange={(value) => {
                      if (value === ADD_ACCOUNT) return setAdding(true)
                      if (value === MANAGE_AGENTS) return onAgents()
                      setAgent(value)
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label="Agent and account"
                      data-slot="fr-agent"
                      className="h-7 min-w-0 max-w-[240px] border-0 bg-transparent px-1 text-ui text-foreground shadow-none hover:bg-transparent focus-visible:ring-0"
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {choices.map((c) => (
                        <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>
                      ))}
                      <SelectSeparator />
                      {capable.length > 0 ? <SelectItem value={ADD_ACCOUNT}>Add an account…</SelectItem> : null}
                      <SelectItem value={MANAGE_AGENTS}>Manage agents…</SelectItem>
                    </SelectContent>
                  </Select>
                </span>
              ) : (
                <span className="fr-using" data-slot="fr-using">
                  <BotIcon className="size-3.5" aria-hidden="true" />
                  <span>No agent signed in</span>
                  <button type="button" className="linkbtn" style={{ padding: '0 6px' }} onClick={onAgents}>Sign in</button>
                </span>
              )}
              <span className="soft small frc-k">Enter to create · Shift+Enter for a new line</span>
            </div>
          </div>
          {invalid === 'goal' ? <p className="err" role="alert" id="first-goal-error">Describe the goal in a few words first.</p> : null}

          <p className="fr-l">
            Projects <span className="cnt">{chosen.length} picked</span>
          </p>
          <div className="frps" ref={projectGroup} tabIndex={-1} role="group" aria-label="Projects"
            aria-describedby={invalid === 'projects' ? 'first-projects-error' : undefined}>
            {usable.length === 0 && found.length === 0 ? (
              <div className="frp">
                <span className="soft small" style={{ padding: '8px 0' }} data-slot="first-no-projects">
                  {suggestions.isPending ? 'Looking for repositories on this computer…' : 'No projects yet. Open a folder, clone one from GitHub, or start a new one.'}
                </span>
              </div>
            ) : null}
            {usable.map((project) => (
              <ProjectRow
                key={project.id}
                project={project}
                on={chosen.includes(project.id)}
                branch={branch[project.id]}
                onToggle={() => toggle(project.id)}
                onBranch={(value) => setBranch({ ...branch, [project.id]: value })}
              />
            ))}
            {found.length > 0 ? (
              <>
                <div className="frp-h" data-slot="first-found">Found on this computer</div>
                {shownFound.map((repo) => (
                  <div key={repo.path} className="frp found">
                    <button type="button" className="frp-pick" role="checkbox" aria-checked={false} onClick={() => addFound(repo)} disabled={registering !== null}>
                      <span className="cbx">{registering === repo.path ? <Spinner /> : null}</span>
                      <span className="mono">{repo.name}</span>
                      <span className="soft small mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{repo.path.replace(/\/[^/]+$/, '')}</span>
                    </button>
                    <span className="frp-c">
                      <button type="button" className="tbtn" onClick={() => addFound(repo)} disabled={registering !== null}>Add</button>
                    </span>
                  </div>
                ))}
                {found.length > shownFound.length ? (
                  <div className="frp">
                    <button type="button" className="tbtn" onClick={() => setAllFound(true)}>Show {found.length - shownFound.length} more</button>
                  </div>
                ) : null}
              </>
            ) : null}
            <div className="frp add">
              <AddProjectMenu className="tbtn h-auto px-0 font-normal" onAdded={tick} />
              {githubMissing ? (
                <button type="button" className="tbtn" onClick={onGithub} data-slot="first-connect-github">
                  <FolderIcon className="size-3" aria-hidden="true" />
                  Connect GitHub to clone
                </button>
              ) : null}
              <span className="grow" />
            </div>
          </div>

          {invalid === 'projects' ? <p className="err" role="alert" id="first-projects-error">Pick at least one project.</p> : null}
          <div className="fr-preferences">
            <Preference label="How much its goals do alone" name="autonomy" options={AUTONOMY} value={autonomy} onChange={setAutonomy} />
            <Preference label="Notify me" name="notifications" options={NOTIFICATIONS} value={notifyMode} onChange={setNotifyMode} />
          </div>
          {error ? <p className="err" role="alert">{error}</p> : null}
          <div className="fr-actions">
            {onCancel ? <button type="button" className="btn btn-ghost" onClick={onCancel}>Cancel</button> : null}
            <button type="submit" className="btn btn-primary" disabled={registering !== null} data-slot="first-go">
              {busy ? <Spinner /> : null}
              {busy ? 'Creating…' : 'Create workspace'}
            </button>
          </div>
        </fieldset>
      </form>
      {adding ? <AddAccountDialog open onOpenChange={(open) => !open && setAdding(false)} providers={capable} /> : null}
    </>
  )
}

function Preference<Value extends string>({
  label,
  name,
  options,
  value,
  onChange,
}: {
  label: string
  name: string
  options: Record<Value, string>
  value: Value
  onChange: (choice: Value) => void
}) {
  return (
    <fieldset className="fr-choice">
      <legend className="fr-label">{label}</legend>
      <div className="fr-options">
        {(Object.keys(options) as Value[]).map((choice) => (
          <label key={choice}>
            <input type="radio" name={name} checked={value === choice} onChange={() => onChange(choice)} />
            <span>{options[choice]}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function ProjectRow({
  project,
  on,
  branch,
  onToggle,
  onBranch,
}: {
  project: ProjectListEntry
  on: boolean
  branch: string | undefined
  onToggle: () => void
  onBranch: (value: string) => void
}) {
  const owner = ownerOf(project)
  const branches = useProjectBranches(on ? project.id : undefined)
  const head = branches.data?.head ?? project.branch
  const list = branches.data?.branches.length ? branches.data.branches : head ? [head] : []
  const ready = !branches.isPending && list.length > 0
  return (
    <div className={cn('frp', on && 'on')} data-slot={`first-proj-${project.id}`}>
      <button type="button" className="frp-pick" role="checkbox" aria-checked={on} onClick={onToggle}>
        <span className="cbx">{on ? <CheckIcon className="size-3" aria-hidden="true" /> : null}</span>
        <span className="mono">
          {owner ? <span className="soft">{owner}/</span> : null}
          {project.name}
        </span>
      </button>
      {on ? (
        <span className="frp-c">
          <Select value={ready ? (branch ?? head) : undefined} onValueChange={onBranch} disabled={!ready}>
            <SelectTrigger size="sm" aria-label={`Branch of ${project.name}`} data-slot={`first-branch-${project.id}`} className="max-w-[160px] font-mono text-label">
              <SelectValue placeholder={branches.isPending ? (branch ?? head ?? 'Loading…') : 'HEAD'} />
            </SelectTrigger>
            <SelectContent>
              {list.map((b) => (
                <SelectItem key={b} value={b} className="font-mono">{b}{b === head ? ' · HEAD' : ''}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </span>
      ) : null}
    </div>
  )
}
