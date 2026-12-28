import { AlertTriangleIcon, FolderIcon, LockIcon, PlusIcon, XIcon } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import { useProjects } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { managerAccessOf, type ManagerSummary } from '@open-mercato/cezar-api-client'

import { workspaceSettingsPath } from './paths'
import type { Routine, RoutineActions, RoutineRepo, WorkspaceRoutines } from './routines-source'

/** `owner/name` from a project's forge web root. */
const slugOf = (repoUrl: string | undefined) => repoUrl?.replace(/^[a-z]+:\/\/[^/]+\//i, '').replace(/\/$/, '')

/** The sentence chip: up to two repo names, else how many. */
export function reposChipText(routine: Routine, names: ReadonlyMap<string, string>): string {
  const repos = routine.repos ?? []
  return repos.length <= 2 ? repos.map((repo) => names.get(repo.projectId) ?? repo.projectId).join(', ') : `${repos.length} repos`
}

/** Another project's own routine for the same work, which adding its repo can fold in. */
export function foldCandidate(routine: Routine, projectId: string, routines: readonly Routine[]): Routine | undefined {
  return routines.find((other) => other.id !== routine.id && other.source.kind === 'automation' && other.source.projectId === projectId
    && other.source.automationKind === 'schedule' && other.what.kind === 'task' && !!other.what.prepareMode
    && !other.replacedBy && !(other.projectIds && other.projectIds.length > 1)
    && (other.title === routine.title || (!!routine.prepareRun && other.prepareRun === routine.prepareRun)))
}

/**
 * "Its repos", the twin of "Its steps": the repos one script checks, each with its state, × to stop
 * checking one, and "Add a repo". The sentence's "in …" chip opens and closes it.
 */
export function RoutineRepos({ routine, workspace, data, actions, startAdding = false }: {
  routine: Routine
  /** Opened from a single-repo routine's "Add a repo": the picker shows at once. */
  startAdding?: boolean
  workspace: ManagerSummary
  data: WorkspaceRoutines
  actions: RoutineActions
}) {
  const projects = useProjects().data?.projects ?? []
  const byId = new Map(projects.map((project) => [project.id, project]))
  const nameOf = (id: string) => data.projects.find((project) => project.id === id)?.name ?? byId.get(id)?.name ?? id
  const repoOf = (id: string) => slugOf(byId.get(id)?.repoUrl)
  const repos = routine.repos ?? []
  const home = repos[0]?.projectId
  const each = routine.reposRunIn === 'each'
  const [removing, setRemoving] = useState<string | null>(null)
  const [adding, setAdding] = useState(startAdding)
  const [picked, setPicked] = useState<string | null>(null)
  const [fold, setFold] = useState(true)
  const busy = actions.busy
  const settings = `${workspaceSettingsPath(workspace.id)}#projects`

  const remove = async (projectId: string) => {
    try {
      await actions.changeRepos(routine, { remove: projectId })
      setRemoving(null)
      toast(`Stopped checking ${nameOf(projectId)}. Past runs stay.`)
    } catch (error) { toast(error instanceof Error ? error.message : 'That did not save', { tone: 'danger' }) }
  }
  const add = async (projectId: string, foldIn: string | undefined) => {
    try {
      const result = await actions.changeRepos(routine, { add: projectId, ...(foldIn ? { foldIn } : {}) })
      setPicked(null)
      setAdding(false)
      const folded = foldIn ? ` Its own routine is paused${result.seen ? `, ${result.seen === 1 ? '1 handled PR' : `${result.seen} handled PRs`} carried over` : ''}.` : ''
      toast(result.paused
        ? `Added ${nameOf(projectId)}. “${routine.title}” is paused until you approve its script there.${folded}`
        : `Added ${nameOf(projectId)}: it joins next round.${folded}`)
      for (const warning of result.warnings ?? []) toast(warning, { tone: 'danger' })
    } catch (error) { toast(error instanceof Error ? error.message : 'That did not save', { tone: 'danger' }) }
  }

  const state = (repo: RoutineRepo) => repo.state === 'approval'
    ? <><span className="text-pending-strong">Waits for script approval</span> · <button type="button" className="text-primary hover:underline" onClick={() => document.querySelector('[data-slot="routine-detail"]')?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>Review</button></>
    : repo.state === 'joining' ? <span className="text-muted-foreground">Joins next round · open PRs today count as seen</span>
      : repo.projectId === home ? <span className="text-soft-foreground">{each ? 'Routine lives here' : 'Script runs here'}</span> : null

  const listed = new Set(repos.map((repo) => repo.projectId))
  const inWorkspace = data.projects.filter((project) => !listed.has(project.id))
  const outside = projects.filter((project) => !listed.has(project.id) && !data.projects.some((own) => own.id === project.id))
  const candidate = picked ? foldCandidate(routine, picked, data.routines) : undefined
  const projectsJson = JSON.stringify(repos.filter((repo) => repo.state !== 'approval').map((repo) => ({ id: repo.projectId, ...(repoOf(repo.projectId) ? { repo: repoOf(repo.projectId) } : {}) }))).replaceAll('},{', '},\n {')

  return (
    <div data-slot="routine-repos" className="rounded-xl border border-border px-3 py-2.5 text-meta">
      <p className="flex items-center gap-2">
        <span className="text-soft-foreground">Its repos</span>
        <span className="flex-1" />
        <button type="button" data-slot="routine-repo-add" disabled={busy} onClick={() => { setAdding(true); setPicked(null) }} className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground disabled:opacity-60">
          <PlusIcon className="size-3.5" aria-hidden="true" />Add a repo
        </button>
      </p>
      <ol className="mt-1 flex flex-col text-meta">
        {repos.map((repo) => {
          const id = repo.projectId
          if (removing === id) {
            return (
              <li key={id} data-slot="routine-repo-remove" className="flex flex-wrap items-center gap-2 rounded-md px-1.5 py-1 text-xs text-danger-strong">
                <span className="min-w-0 flex-1">Stop checking {nameOf(id)}? Running tasks keep going; past runs stay.</span>
                <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>Keep</Button>
                <Button size="sm" variant="destructive" disabled={busy} onClick={() => void remove(id)} data-slot="routine-repo-remove-confirm">Remove</Button>
              </li>
            )
          }
          const shown = state(repo)
          return (
            <li key={id} data-slot="routine-repo" data-project={id} className="group flex min-w-0 items-start gap-2 rounded-md px-1.5 py-1 hover:bg-muted/60 sm:items-center">
              <FolderIcon className="mt-1 size-3 shrink-0 text-soft-foreground sm:mt-0" aria-hidden="true" />
              <span className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-2">
                <span className="block truncate sm:inline sm:shrink-0">{nameOf(id)} {repoOf(id) ? <span className="font-mono text-xs text-soft-foreground">{repoOf(id)}</span> : null}</span>
                <span className="hidden flex-1 sm:block" />
                {shown ? <span className="block text-xs sm:min-w-0 sm:truncate">{shown}</span> : null}
              </span>
              {id === home ? <span className="size-6 shrink-0" /> : (
                <button type="button" aria-label={`Remove ${nameOf(id)}`} title={`Stop checking ${nameOf(id)}`} disabled={busy} onClick={() => setRemoving(id)}
                  className="inline-flex size-6 shrink-0 items-center justify-center rounded-sm text-muted-foreground opacity-60 hover:bg-muted hover:text-foreground hover:opacity-100 disabled:opacity-40">
                  <XIcon className="size-3" aria-hidden="true" />
                </button>
              )}
            </li>
          )
        })}
      </ol>
      {picked ? (
        <div data-slot="routine-repo-confirm" className="mt-1.5 flex flex-col gap-2 rounded-lg border border-primary/50 px-3 py-2.5 text-meta">
          <p className="text-ui font-medium">Add {nameOf(picked)}</p>
          <p className="text-muted-foreground">{each ? 'It waits for you to approve the script there, then' : 'From the next round'} the script checks {repoOf(picked) ?? nameOf(picked)} too. PRs already open count as seen, so only new ones start a task.</p>
          {candidate ? (
            <>
              <label className="flex items-start gap-2">
                <input type="checkbox" data-slot="routine-repo-fold" checked={fold} onChange={(event) => setFold(event.target.checked)} className="mt-0.5" />
                <span><span className="text-foreground">Fold in its own “{candidate.title}”</span><br /><span className="text-muted-foreground">Pauses that routine and keeps the PRs it already handled, so they don’t start again.</span></span>
              </label>
              {fold ? null : <p className="flex items-center gap-1.5 text-warning"><AlertTriangleIcon className="size-3" aria-hidden="true" />Both routines would review {nameOf(picked)}’s PRs.</p>}
            </>
          ) : null}
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => { setPicked(null); setAdding(false) }}>Cancel</Button>
            <Button size="sm" disabled={busy} data-slot="routine-repo-add-confirm"
              onClick={() => void add(picked, candidate && fold && candidate.source.kind === 'automation' ? candidate.source.automationId : undefined)}>Add {nameOf(picked)}</Button>
          </div>
        </div>
      ) : adding ? (
        <div data-slot="routine-repo-picker" className="mt-1.5 flex flex-col gap-1.5">
          <p className="text-meta text-muted-foreground">Projects in this workspace. The script gets the new list from the next round; it needs no edit.</p>
          {inWorkspace.length ? inWorkspace.map((project) => managerAccessOf(workspace, project.id) === 'read' ? (
            <div key={project.id} aria-disabled="true" className="flex w-full items-start gap-2.5 rounded-lg border border-border px-3 py-2 text-left opacity-70">
              <LockIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1"><span className="block text-ui font-medium">{project.name}</span>
                <span className="block text-meta text-muted-foreground">Read-only in this workspace: no tasks start there. <Link to={settings} className="text-primary hover:underline">Change in settings</Link></span></span>
            </div>
          ) : (
            <button key={project.id} type="button" data-slot="routine-repo-pick" data-project={project.id} onClick={() => { setPicked(project.id); setFold(true) }}
              className="flex w-full items-start gap-2.5 rounded-lg border border-border px-3 py-2 text-left hover:bg-card">
              <FolderIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1"><span className="block text-ui font-medium">{project.name}</span>
                <span className="block text-meta text-muted-foreground">{[repoOf(project.id), foldCandidate(routine, project.id, data.routines) ? `has its own “${foldCandidate(routine, project.id, data.routines)!.title}”` : undefined].filter(Boolean).join(' · ') || 'No GitHub remote'}</span></span>
            </button>
          )) : <p className="text-meta text-muted-foreground">Every project in this workspace is already here.</p>}
          {outside.map((project) => (
            <div key={project.id} aria-disabled="true" className="flex w-full items-start gap-2.5 rounded-lg border border-dashed border-border px-3 py-2 text-left opacity-70">
              <FolderIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
              <span className="min-w-0 flex-1"><span className="block text-ui font-medium">{project.name}</span>
                <span className="block text-meta text-muted-foreground">Not in this workspace · <Link to={settings} className="text-primary hover:underline">Connect it</Link></span></span>
            </div>
          ))}
          <div className="flex justify-end"><Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Cancel</Button></div>
        </div>
      ) : null}
      <details data-slot="routine-repo-how" className="mt-1.5 text-meta">
        <summary className="cursor-pointer text-muted-foreground">How items find their repo</summary>
        <div className="mt-2 flex flex-col gap-1.5 text-muted-foreground">
          <p>{each ? 'The script runs in each repo, and also gets the whole list:' : `The script runs once, in ${home ? nameOf(home) : 'its repo'}, and gets this list:`}</p>
          <pre className="overflow-auto rounded-md bg-muted px-2 py-1 font-mono text-xs text-foreground">CEZ_PROJECTS={projectsJson}</pre>
          <p>Each item names its repo: <span className="font-mono">project</span>, <span className="font-mono">repo</span> or a PR <span className="font-mono">url</span>. Its task starts in that repo’s checkout. An item from any other repo is skipped and logged, never run elsewhere.</p>
          <p>A GitLab project in nested groups is listed by its last two path segments (<span className="font-mono">group/sub/project</span> → <span className="font-mono">sub/project</span>), the way cezar reads its remote. Pass the full path to tools like <span className="font-mono">glab -R</span> yourself.</p>
        </div>
      </details>
    </div>
  )
}
