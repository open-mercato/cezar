import { useQueries } from '@tanstack/react-query'
import { AlertTriangleIcon, ChevronDownIcon, ChevronRightIcon, FileCode2Icon, HistoryIcon, PencilIcon, PlayIcon, SparkleIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { ManagerSummary, RoutineScriptCommit, RoutineScriptGit, RoutineScriptImprovement, RoutineScriptRun, RoutineScriptsResponse } from '@open-mercato/cezar-api-client'

import {
  getRoutineScripts,
  migrateRoutineScripts,
  restoreRoutineScript,
  routineScriptKeys,
  saveRoutineScript,
  useRoutineScriptCopies,
  useRoutineScriptFile,
  useRoutineScriptHistory,
  useRoutineScriptImprovements,
  useRoutineScriptRuns,
  useRoutineScripts,
  useScriptsMutation,
} from '@/api/routine-scripts'
import { CodeEditor } from '@/components/code-editor'
import { CodeView } from '@/components/code-view'
import { SyntaxDiff } from '@/components/syntax-diff'
import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { toast } from '@/components/ui/toaster'
import { langForScript } from '@/lib/lang-for-script'
import { cn } from '@/lib/utils'

import { routinePath, routineScriptsPath } from './paths'
import { EditWithAgentBox, ImprovementBadge, RunButton, runHeadline, ScriptImprovePanel, ScriptRunCard, useScriptRun, useStartScriptRun } from './routine-script-run'
import { useWorkspaceRoutines } from './routines-source'

/** Routine scripts in cezar's own store (`~/.cezar/scripts`): the routine panel's card and the Scripts page. */

const fileName = (path: string) => path.split('/').pop() ?? path
const when = (at: string) => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
const SETTINGS_SCRIPTS = '/settings/global/scripts'
const errorText = (cause: unknown) => (cause instanceof Error ? cause.message : 'That did not work')

/** One line on where the store's copies are: pushed, waiting, failing or behind. */
export function gitStatusText(git: RoutineScriptGit | undefined, path?: string): { text: string; tone: 'ok' | 'warn' | 'quiet' } {
  if (!git) return { text: 'Kept in ~/.cezar/scripts with its history. No repository attached.', tone: 'quiet' }
  if (git.lastPush && !git.lastPush.ok) return { text: `Push failed: ${git.lastPush.error ?? 'unknown error'}`, tone: 'warn' }
  if (git.behind > 0) return { text: `${git.behind} ${git.behind === 1 ? 'change' : 'changes'} in the repository not pulled yet.`, tone: 'warn' }
  const waiting = path ? git.unpushed.includes(path) : git.ahead > 0
  if (waiting) return { text: git.autoPush ? 'Pushing to the repository…' : 'Not pushed yet. Push it from Settings › Scripts.', tone: 'warn' }
  return { text: `In ${git.target}, branch ${git.branch}.`, tone: 'ok' }
}

export function GitStatusLine({ git, path, className }: { git: RoutineScriptGit | undefined; path?: string; className?: string }) {
  const status = gitStatusText(git, path)
  return (
    <p data-slot="script-git-status" data-tone={status.tone} className={cn('text-meta', status.tone === 'warn' ? 'text-warning' : 'text-muted-foreground', className)}>
      {status.text}{' '}<Link className="underline underline-offset-2" to={SETTINGS_SCRIPTS}>Git settings</Link>
    </p>
  )
}

export { lineDiff } from '@/lib/line-diff'

/** Highlighted, numbered, wrapped: the script view, a copy preview, the routine card's head. */
function Code({ text, slot, path }: { text: string; slot?: string; path: string }) {
  return <CodeView text={text} lang={langForScript(path, text)} slot={slot} />
}

const authorText = (commit: RoutineScriptCommit) => (commit.author.kind === 'you' ? 'you' : commit.author.label || commit.author.kind)

/** A script's commits, newest first; picking one shows what it changed. */
export function ScriptHistory({ projectId, path }: { projectId: string; path: string }) {
  const history = useRoutineScriptHistory(projectId, path)
  const [open, setOpen] = useState<string | null>(null)
  const version = useRoutineScriptFile(projectId, path, open ?? undefined, !!open)
  const runner = useStartScriptRun(projectId, path)
  const [runId, setRunId] = useState<string | null>(null)
  const run = useScriptRun(projectId, path, runId)
  if (history.isPending) return <p className="text-meta text-muted-foreground">Reading its history…</p>
  if (history.isError) return <p role="alert" className="text-meta text-danger">{history.error.message}</p>
  if (!history.data.commits.length) return <p className="text-meta text-muted-foreground">No saved versions yet.</p>
  return (
    <ol data-slot="script-history" className="flex flex-col">
      {history.data.commits.map((commit) => (
        <li key={commit.sha} className="border-t border-border first:border-t-0">
          <button type="button" className="flex w-full items-baseline gap-2 py-1.5 text-left text-meta hover:text-foreground" onClick={() => setOpen(open === commit.sha ? null : commit.sha)}>
            {open === commit.sha ? <ChevronDownIcon className="size-3 shrink-0" aria-hidden="true" /> : <ChevronRightIcon className="size-3 shrink-0" aria-hidden="true" />}
            <span className="min-w-0 flex-1 truncate text-foreground">{commit.message}</span>
            <span className="shrink-0 text-muted-foreground">{authorText(commit)} · {when(commit.at)}</span>
          </button>
          {open === commit.sha ? (
            version.data ? (
              <div className="flex flex-col gap-2 pb-3">
                <SyntaxDiff slot="script-diff" before={version.data.previous ?? ''} after={version.data.content} lang={langForScript(path, version.data.content)} />
                <div className="flex justify-end">
                  <Button size="sm" variant="ghost" data-slot="script-history-run" disabled={runner.pending} onClick={() => void runner.start({ sha: commit.sha }).then((id) => setRunId(id ?? null))}>
                    <PlayIcon aria-hidden="true" />Run this version
                  </Button>
                </div>
                {run?.sha === commit.sha ? <ScriptRunCard run={run} projectId={projectId} label={`Version ${commit.sha.slice(0, 7)}`} /> : null}
              </div>
            ) : <p className="pb-2 text-meta text-muted-foreground">Reading this version…</p>
          ) : null}
        </li>
      ))}
    </ol>
  )
}

/** Edit a stored script. Saving commits it; the user's own save approves it for the routines that run it. */
export function ScriptEditor({ projectId, path, onDone }: { projectId: string; path: string; onDone: () => void }) {
  const file = useRoutineScriptFile(projectId, path)
  const [draft, setDraft] = useState<string | null>(null)
  const [message, setMessage] = useState('')
  const save = useScriptsMutation((content: string, note: string) => saveRoutineScript(projectId, { path, content, ...(note.trim() ? { message: note.trim() } : {}) }))
  const runner = useStartScriptRun(projectId, path)
  const [runId, setRunId] = useState<string | null>(null)
  const run = useScriptRun(projectId, path, runId)
  if (file.isPending) return <p className="text-meta text-muted-foreground">Reading the script…</p>
  if (file.isError) return <p role="alert" className="text-meta text-danger">{file.error.message}</p>
  const content = draft ?? file.data.content
  return (
    <div data-slot="script-editor" className="flex flex-col gap-2">
      <CodeEditor aria-label={`Edit ${fileName(path)}`} className="max-h-[30rem] min-h-48" language={langForScript(path, content) ?? 'plaintext'} value={content} onChange={setDraft} />
      <Input aria-label="What changed" placeholder="What changed (optional)" value={message} onChange={(event) => setMessage(event.target.value)} />
      {run?.draft ? <ScriptRunCard run={run} projectId={projectId} label="Test run" /> : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" data-slot="script-test-run" disabled={runner.pending} onClick={() => void runner.start({ content }).then((id) => setRunId(id ?? null))}>
          <PlayIcon aria-hidden="true" />Test run
        </Button>
        <span className="flex-1" />
        <Button size="sm" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button size="sm" disabled={save.isPending || content === file.data.content} onClick={() => save.mutate([content, message], {
          onSuccess: () => { toast(`Saved ${fileName(path)}.`); onDone() },
          onError: (cause) => toast(errorText(cause), { tone: 'danger' }),
        })}>Save</Button>
      </div>
    </div>
  )
}

const sourceText = (source: 'worktree' | 'branch' | 'history', ref: string) =>
  source === 'worktree' ? `task worktree ${ref.slice(0, 8)}` : source === 'branch' ? `branch ${ref}` : `commit ${ref.slice(0, 8)}`

/** A missing script's copies, with Preview and Restore (into the store). */
export function RestoreScript({ projectId, automationId, path }: { projectId: string; automationId: string; path: string }) {
  const copies = useRoutineScriptCopies(projectId, automationId)
  const [preview, setPreview] = useState<string | null>(null)
  const restore = useScriptsMutation((copyId: string) => restoreRoutineScript(projectId, automationId, copyId))
  return (
    <div data-slot="script-missing" className="flex flex-col gap-2 rounded-lg bg-danger-strong/12 px-3 py-2 text-meta">
      <p className="flex items-center gap-2"><AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden="true" /><span><span className="font-mono">{fileName(path)}</span> is missing, so this routine fails.</span></p>
      {copies.isPending ? <p className="text-muted-foreground">Looking for copies on task branches and in worktrees…</p> : null}
      {copies.isError ? <p role="alert" className="text-danger">{copies.error.message}</p> : null}
      {copies.data && !copies.data.copies.length ? <p className="text-muted-foreground">No copy was found. Edit the routine to point at another script.</p> : null}
      {copies.data?.copies.map((copy, index) => (
        <div key={copy.id} className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex-1">{index === 0 ? 'Newest copy' : 'Copy'} in {sourceText(copy.source, copy.ref)}{copy.at ? ` · ${when(copy.at)}` : ''}</span>
            <Button size="sm" variant="ghost" onClick={() => setPreview(preview === copy.id ? null : copy.id)}>{preview === copy.id ? 'Hide' : 'Preview'}</Button>
            <Button size="sm" data-slot="script-restore" disabled={restore.isPending} onClick={() => restore.mutate([copy.id], {
              onSuccess: () => toast(`Restored ${fileName(path)} into cezar’s scripts.`),
              onError: (cause) => toast(errorText(cause), { tone: 'danger' }),
            })}>Restore</Button>
          </div>
          {preview === copy.id ? <Code text={copy.content} slot="script-copy-preview" path={path} /> : null}
        </div>
      ))}
    </div>
  )
}

/** The routine panel's Script card: what it runs, its history, edit, restore and a link to the Scripts page. */
export function RoutineScriptCard({ workspaceId, projectId, automationId, canEdit }: { workspaceId: string; projectId: string; automationId: string; canEdit: boolean }) {
  const scripts = useRoutineScripts(projectId, { enabled: canEdit })
  const [mode, setMode] = useState<'view' | 'history' | 'edit'>('view')
  const migrate = useScriptsMutation(() => migrateRoutineScripts(projectId, [automationId]))
  const routine = scripts.data?.routines.find((candidate) => candidate.id === automationId)
  const refs = routine?.prepareRefs ?? routine?.refs
  const ref = refs?.find((candidate) => !candidate.exists) ?? refs?.[0]
  const file = useRoutineScriptFile(projectId, ref?.kind === 'store' && ref.exists ? ref.path : undefined, undefined, mode === 'view')
  if (!canEdit || !ref) return null
  const stored = ref.kind === 'store'
  return (
    <section data-slot="routine-script-card" className="flex flex-col gap-2 rounded-xl border border-border px-3.5 py-3">
      <header className="flex flex-wrap items-center gap-2">
        <FileCode2Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
        <span className="min-w-[9rem] flex-1 truncate font-mono text-meta">{fileName(ref.path)}</span>
        {stored && ref.exists ? (
          <>
            <Button size="sm" variant={mode === 'history' ? 'outline' : 'ghost'} onClick={() => setMode(mode === 'history' ? 'view' : 'history')}><HistoryIcon aria-hidden="true" />History</Button>
            <Button size="sm" variant={mode === 'edit' ? 'outline' : 'ghost'} onClick={() => setMode(mode === 'edit' ? 'view' : 'edit')}><PencilIcon aria-hidden="true" />Edit</Button>
          </>
        ) : null}
        <Link data-slot="routine-script-open" className="text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
          to={stored ? routineScriptsPath(workspaceId, { project: projectId, path: ref.path }) : routineScriptsPath(workspaceId)}>Open in Scripts</Link>
      </header>
      {!ref.exists ? <RestoreScript projectId={projectId} automationId={automationId} path={ref.path} /> : null}
      {ref.exists && !stored ? (
        <p data-slot="routine-script-move" className="flex flex-wrap items-center gap-2 text-meta">
          <span className="min-w-[12rem] flex-1 text-warning">{ref.notMoved ? `Not moved: ${ref.notMoved}` : ref.inWorktree ? 'It runs from a task worktree, which cezar removes after the task.' : 'It lives in the project checkout, where a reset or a branch switch can remove it.'}</span>
          <Button size="sm" variant="outline" disabled={migrate.isPending} onClick={() => migrate.mutate([], {
            onSuccess: (result) => toast(result.moved.length ? `Moved ${fileName(ref.path)} into cezar’s scripts.` : result.failed[0]?.error ?? 'Nothing moved.', result.moved.length ? undefined : { tone: 'danger' }),
            onError: (cause) => toast(errorText(cause), { tone: 'danger' }),
          })}>Move to cezar’s scripts</Button>
        </p>
      ) : null}
      {stored && ref.exists && mode === 'view' ? (
        <>
          {file.data ? <Code text={file.data.content.split('\n').slice(0, 8).join('\n')} slot="routine-script-head" path={ref.path} /> : null}
          <LastChange files={scripts.data?.files} path={ref.path} />
          <GitStatusLine git={scripts.data?.git} path={ref.path} />
        </>
      ) : null}
      {stored && ref.exists && mode === 'history' ? <ScriptHistory projectId={projectId} path={ref.path} /> : null}
      {stored && ref.exists && mode === 'edit' ? <ScriptEditor projectId={projectId} path={ref.path} onDone={() => setMode('view')} /> : null}
    </section>
  )
}

function LastChange({ files, path }: { files: RoutineScriptsResponse['files'] | undefined; path: string }) {
  const last = files?.find((file) => file.path === path)?.lastCommit
  if (!last) return null
  return <p className="text-meta text-muted-foreground">Last change {when(last.at)} by {authorText(last)}: {last.message}</p>
}

/** Every connected project's store read, for the Routines header link and the Scripts page. */
export function useWorkspaceScripts(projectIds: readonly string[], enabled: boolean) {
  const results = useQueries({
    queries: projectIds.map((projectId) => ({
      queryKey: routineScriptKeys.list(projectId),
      queryFn: ({ signal }: { signal: AbortSignal }) => getRoutineScripts(projectId, false, signal),
      enabled,
      networkMode: 'always' as const,
    })),
  })
  return projectIds.map((projectId, index) => ({ projectId, query: results[index]! }))
}

const missingRefs = (data: RoutineScriptsResponse | undefined) => data?.routines.filter((routine) => routine.refs.some((ref) => !ref.exists)) ?? []
const projectRefs = (data: RoutineScriptsResponse | undefined) => data?.routines.filter((routine) => routine.refs.some((ref) => ref.kind === 'project' && ref.exists)) ?? []

/** The Routines header's way to the Scripts page: a count, and what is missing. */
export function ScriptsLink({ workspaceId, projectIds }: { workspaceId: string; projectIds: readonly string[] }) {
  const all = useWorkspaceScripts(projectIds, true)
  const files = all.reduce((sum, { query }) => sum + (query.data?.files.filter((file) => !file.path.startsWith('tests/')).length ?? 0), 0)
  const missing = all.reduce((sum, { query }) => sum + missingRefs(query.data).length, 0)
  return (
    <Link data-slot="routines-scripts-link" to={routineScriptsPath(workspaceId)} className="inline-flex items-center gap-1.5 text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
      <FileCode2Icon className="size-3.5" aria-hidden="true" />Scripts{files ? ` · ${files}` : ''}
      {missing ? <span className="text-danger">· {missing} missing</span> : null}
    </Link>
  )
}

/** The Scripts page: every script the workspace's routines run, its routine, history and git status. */
export function ScriptsPage({ workspaceId, projects }: { workspaceId: string; projects: ReadonlyArray<{ id: string; name: string }> }) {
  const all = useWorkspaceScripts(projects.map((project) => project.id), true)
  const [params, setParams] = useSearchParams()
  const openKey = params.get('script') ? `${params.get('project') ?? ''}\u0000${params.get('script')}` : null
  const toggle = (projectId: string, path: string) => {
    const next = new URLSearchParams(params)
    if (openKey === `${projectId}\u0000${path}`) { next.delete('script'); next.delete('project') }
    else { next.set('project', projectId); next.set('script', path) }
    setParams(next, { replace: true })
  }
  if (all.length && all.every(({ query }) => query.isPending)) return <ScreenLoading label="Loading scripts…" />
  const failed = all.find(({ query }) => query.isError)
  if (failed && all.every(({ query }) => !query.data)) {
    return <CenteredState icon={<FileCode2Icon />} tone="danger" heading="h2" title="Scripts did not load" subtitle={failed.query.error?.message ?? ''} />
  }
  const git = all.find(({ query }) => query.data)?.query.data?.git
  const dir = all.find(({ query }) => query.data)?.query.data?.dir
  return (
    <div data-slot="new-view-scripts" className="mx-auto flex w-full max-w-[860px] flex-col gap-4">
      <div>
        <h2 className="mb-1.5 text-xl font-semibold tracking-[-0.02em]">Scripts</h2>
        <p className="text-meta text-muted-foreground">The scripts your routines run, kept in {dir ?? '~/.cezar/scripts'} with every change.</p>
        <GitStatusLine git={git} />
      </div>
      {all.map(({ projectId, query }) => {
        const project = projects.find((candidate) => candidate.id === projectId)
        return query.data ? (
          <ProjectScripts key={projectId} workspaceId={workspaceId} projectId={projectId} projectName={project?.name ?? projectId} data={query.data} openKey={openKey} onToggle={toggle} multi={projects.length > 1} />
        ) : null
      })}
    </div>
  )
}

function ProjectScripts({ workspaceId, projectId, projectName, data, openKey, onToggle, multi }: {
  workspaceId: string; projectId: string; projectName: string; data: RoutineScriptsResponse; openKey: string | null; onToggle: (projectId: string, path: string) => void; multi: boolean
}) {
  const missing = missingRefs(data)
  const inProject = projectRefs(data)
  const files = data.files.filter((file) => file.path.startsWith(`${data.project}/`) || file.path.startsWith('tests/'))
  const migrate = useScriptsMutation((ids: string[]) => migrateRoutineScripts(projectId, ids))
  const improvements = useRoutineScriptImprovements(projectId, files.length > 0).data?.improvements
  if (!files.length && !missing.length && !inProject.length) {
    return multi ? null : <p className="rounded-xl border border-dashed border-border px-5 py-6 text-meta text-muted-foreground">No routine runs a script yet. A script routine you add keeps its script here.</p>
  }
  return (
    <section data-slot="scripts-project" className="flex flex-col">
      {multi ? <h3 className="mb-1 text-ui font-semibold">{projectName}</h3> : null}
      {missing.map((routine) => {
        const ref = routine.refs.find((candidate) => !candidate.exists)!
        return (
          <div key={routine.id} data-slot="scripts-missing-row" className="border-t border-border py-2.5">
            <p className="mb-1.5 text-meta"><Link className="underline-offset-2 hover:underline" to={routinePath(workspaceId, `automation:${projectId}:${routine.id}`)}>{routine.name}</Link></p>
            <RestoreScript projectId={projectId} automationId={routine.id} path={ref.path} />
          </div>
        )
      })}
      {inProject.length ? (
        <div data-slot="scripts-migrate" className="flex flex-wrap items-center gap-2 border-t border-border py-2.5 text-meta">
          <span className="min-w-[12rem] flex-1 text-warning">{inProject.length === 1 ? '1 routine runs a script' : `${inProject.length} routines run scripts`} from the project folder or a task worktree, which can disappear.</span>
          <Button size="sm" variant="outline" disabled={migrate.isPending} onClick={() => migrate.mutate([inProject.map((routine) => routine.id)], {
            onSuccess: (result) => toast(result.failed.length ? `Moved ${result.moved.length}; ${result.failed.length} could not move: ${result.failed[0]!.error}` : `Moved ${result.moved.length} into cezar’s scripts.`, result.failed.length ? { tone: 'danger' } : undefined),
            onError: (cause) => toast(errorText(cause), { tone: 'danger' }),
          })}>Move {inProject.length === 1 ? 'it' : 'them'} into cezar’s scripts</Button>
        </div>
      ) : null}
      {files.map((file) => {
        const key = `${projectId}\u0000${file.path}`
        return (
          <ScriptRow key={file.path} workspaceId={workspaceId} projectId={projectId} file={file} git={data.git} open={openKey === key}
            onToggle={() => onToggle(projectId, file.path)} improvement={improvements?.find((row) => row.path === file.path)} />
        )
      })}
    </section>
  )
}

/** The closed row's word for its last run; a stopped or interrupted run is never "Nothing to do". */
export function lastRunLabel(run: RoutineScriptRun, tone: 'ok' | 'quiet' | 'bad' | 'busy'): string {
  if (run.status === 'running') return 'Running'
  if (run.status === 'stopped') return run.error ? 'Interrupted' : 'Stopped'
  if (tone === 'ok') return run.gate && run.result?.agentStarts ? 'Found work' : 'Ran'
  if (tone === 'bad') return 'Failed'
  return 'Nothing to do'
}

function ScriptRow({ workspaceId, projectId, file, git, open, onToggle, improvement }: {
  workspaceId: string; projectId: string; file: RoutineScriptsResponse['files'][number]; git: RoutineScriptGit | undefined; open: boolean; onToggle: () => void
  improvement?: RoutineScriptImprovement
}) {
  const [tab, setTab] = useState<'script' | 'history' | 'edit'>('script')
  const [box, setBox] = useState<{ initial?: string; fromTaskId?: string } | null>(null)
  const [hidden, setHidden] = useState<string | null>(null)
  const content = useRoutineScriptFile(projectId, file.path, undefined, open && tab === 'script')
  const runs = useRoutineScriptRuns(projectId, file.path)
  const runner = useStartScriptRun(projectId, file.path)
  const unpushed = !!git?.unpushed.includes(file.path)
  const routines = useMemo(() => file.routines, [file.routines])
  const [routineId, setRoutineId] = useState<string | undefined>(undefined)
  // The newest run of the saved script (or an older version), not a draft's: that is the row's last result.
  const last = runs.data?.runs.find((run) => !run.draft && !run.sha)
  const shown = last && last.id !== hidden ? last : undefined
  const headline = last ? runHeadline(last) : undefined
  const run = (automationId?: string) => {
    if (automationId) setRoutineId(automationId)
    if (!open) onToggle()
    setHidden(null)
    void runner.start(automationId ?? routineId ? { automationId: automationId ?? routineId } : {})
  }
  const review = () => {
    if (!open) onToggle()
  }
  return (
    <div data-slot="scripts-row" className="border-t border-border">
      <div className="flex items-center gap-3">
        <button type="button" data-slot="scripts-row-toggle" aria-expanded={open} onClick={onToggle} className="flex min-w-0 flex-1 items-center gap-3 py-2.5 text-left">
          {open ? <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" /> : <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />}
          <span className="min-w-0 flex-1">
            <span className="block truncate font-mono text-ui">{file.path.startsWith('tests/') ? file.path : fileName(file.path)}</span>
            <span className="block truncate text-meta text-muted-foreground">
              {routines.length ? routines.map((routine) => routine.name).join(', ') : file.path.startsWith('tests/') ? 'Test' : 'No routine runs it'}
              {file.lastCommit ? ` · ${when(file.lastCommit.at)} by ${authorText(file.lastCommit)}` : ''}
            </span>
          </span>
        </button>
        {improvement && improvement.status !== 'unchanged' && improvement.status !== 'failed' ? <ImprovementBadge improvement={improvement} onReview={review} /> : headline ? (
          <span data-slot="scripts-row-last-run" data-tone={headline.tone} className="inline-flex shrink-0 items-center gap-1.5 text-meta text-muted-foreground max-sm:hidden">
            <span className={cn('size-2 rounded-full', headline.tone === 'ok' ? 'bg-success' : headline.tone === 'bad' ? 'bg-danger' : headline.tone === 'busy' ? 'animate-pulse bg-primary' : 'bg-muted-foreground')} aria-hidden="true" />
            {lastRunLabel(last!, headline.tone)}
          </span>
        ) : null}
        {git ? <span data-slot="scripts-row-git" className={cn('shrink-0 text-meta max-sm:hidden', unpushed ? 'text-warning' : 'text-muted-foreground')}>{unpushed ? 'Not pushed' : 'Pushed'}</span> : null}
      </div>
      {open ? (
        <div className="flex flex-col gap-2.5 pb-3 pl-6">
          <div className="flex flex-wrap items-center gap-1">
            {(['script', 'history', 'edit'] as const).map((name) => (
              <Button key={name} size="sm" variant={tab === name ? 'outline' : 'ghost'} onClick={() => setTab(name)}>{name === 'script' ? 'Script' : name === 'history' ? 'History' : 'Edit'}</Button>
            ))}
            <span className="flex-1" />
            {routines.map((routine) => (
              <Link key={routine.id} className="truncate text-meta text-muted-foreground underline-offset-2 hover:text-foreground hover:underline max-sm:hidden" to={routinePath(workspaceId, `automation:${projectId}:${routine.id}`)}>{routine.name}</Link>
            ))}
            <Button size="sm" variant={box ? 'outline' : 'ghost'} data-slot="script-edit-agent" aria-label="Edit with agent" aria-expanded={!!box}
              disabled={improvement?.status === 'working' || improvement?.status === 'waiting'} onClick={() => setBox(box ? null : {})}>
              <SparkleIcon className="text-primary" aria-hidden="true" /><span className="max-sm:sr-only">Edit with agent</span>
            </Button>
            <RunButton routines={routines} pending={runner.pending || last?.status === 'running'} onRun={run} compact />
          </div>
          {box ? (
            <EditWithAgentBox projectId={projectId} path={file.path} initial={box.initial} fromTaskId={box.fromTaskId}
              automationId={routineId ?? routines[0]?.id} onClose={() => setBox(null)} />
          ) : null}
          {improvement ? <ScriptImprovePanel key={improvement.taskId} projectId={projectId} improvement={improvement} onChangeFurther={() => setBox({ fromTaskId: improvement.taskId })} /> : null}
          {shown && improvement?.status !== 'ready' ? (
            <ScriptRunCard run={shown} projectId={projectId} onAgain={() => run(shown.automationId)} onDismiss={() => setHidden(shown.id)}
              onFix={improvement ? undefined : (request) => setBox({ initial: request })} />
          ) : null}
          {tab === 'script' ? (content.data ? <Code text={content.data.content} slot="scripts-row-content" path={file.path} /> : <p className="text-meta text-muted-foreground">Reading the script…</p>) : null}
          {tab === 'history' ? <ScriptHistory projectId={projectId} path={file.path} /> : null}
          {tab === 'edit' ? <ScriptEditor projectId={projectId} path={file.path} onDone={() => setTab('script')} /> : null}
        </div>
      ) : null}
    </div>
  )
}

/** The Scripts route's body: the workspace's projects, then the page. */
export function WorkspaceScriptsPage({ workspace }: { workspace: ManagerSummary }) {
  const data = useWorkspaceRoutines(workspace)
  if (data.loading && !data.projects.length) return <ScreenLoading label="Loading scripts…" />
  if (data.automationsOff || !data.canEditScripts) {
    return <CenteredState icon={<FileCode2Icon />} heading="h2" title="Scripts are local" subtitle="Routine scripts are kept and edited in the local cockpit." />
  }
  return <ScriptsPage workspaceId={workspace.id} projects={data.projects} />
}
