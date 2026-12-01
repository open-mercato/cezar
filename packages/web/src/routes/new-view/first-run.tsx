import { ArrowUpIcon, CheckIcon } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'

import { createGoal, sendGoalMessage } from '@/api/goals'
import { useCreateManager } from '@/api/managers'
import { useSkipSetup } from '@/api/new-view-setup'
import { useProjects, useProviderStatus, useWorkspaceUiState } from '@/api/queries'
import { AddProjectMenu } from '@/components/add-project-menu'
import { AgentStep } from '@/components/first-run'
import { ScreenLoading } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { hasSignedInAgent } from '@/lib/onboarding'
import { cn } from '@/lib/utils'
import type { ProjectListEntry } from '@open-mercato/cezar-api-client'

import { workspacePath } from './paths'

/**
 * The new view's first run (prototype `firstRun()`, scenarios `first` and `first-ready`): describe
 * one outcome, tick its projects with Read or Write, and Start. That makes the first workspace
 * (a manager) and its first goal, then lands on the workspace page.
 */
export function NewViewFirstRun({ note }: { note?: string }) {
  const providers = useProviderStatus()
  const skipped = useWorkspaceUiState().data?.onboarding?.agentCheckSkipped === true
  if (providers.data === undefined && !skipped) return <ScreenLoading label="Checking your agents…" />
  // Prototype `first`: sign in first, then the goal. Classic's sign-in page is the one cezar has.
  if (hasSignedInAgent(providers.data) === false && !skipped) {
    return (
      <FirstRunFrame>
        <Steps current="agent" />
        <AgentStep />
      </FirstRunFrame>
    )
  }
  return <FirstGoal note={note} needAgent={false} />
}

export function FirstRunFrame({ children, slot = 'new-view-first-run' }: { children: ReactNode; slot?: string }) {
  return (
    <div data-slot={slot} className="flex min-h-full">
      <div className="m-auto w-full max-w-[620px] px-6 py-10 sm:px-8">{children}</div>
    </div>
  )
}

function Steps({ current }: { current: 'agent' | 'goal' }) {
  const dot = 'inline-flex size-[18px] items-center justify-center rounded-full border text-[11px]'
  return (
    <ol className="mb-5 flex items-center gap-2.5 text-meta text-soft-foreground" aria-label="Steps">
      <li className={cn('flex items-center gap-1.5', current === 'agent' && 'text-foreground')} aria-current={current === 'agent' ? 'step' : undefined}>
        <span className={cn(dot, current === 'agent' ? 'border-primary' : 'border-success text-success')}>{current === 'agent' ? '1' : <CheckIcon className="size-3" aria-hidden="true" />}</span>Agent
      </li>
      <li aria-hidden="true" className="h-px w-7 bg-border" />
      <li className={cn('flex items-center gap-1.5', current === 'goal' && 'text-foreground')} aria-current={current === 'goal' ? 'step' : undefined}>
        <span className={cn(dot, current === 'goal' ? 'border-primary' : 'border-border')}>2</span>Goal
      </li>
    </ol>
  )
}

type Access = 'read' | 'write'

function ownerOf(project: ProjectListEntry): string | undefined {
  return project.repoUrl ? /github\.com\/([^/]+)\//.exec(project.repoUrl)?.[1] : undefined
}

/** Prototype `wsNameFor`: one project names it; several sharing an owner take the owner's name. */
export function workspaceNameFor(projects: readonly ProjectListEntry[]): { name: string; why: string } {
  if (projects.length === 0) return { name: 'My work', why: '' }
  if (projects.length === 1) return { name: projects[0]!.name, why: 'from the repository' }
  const counts = new Map<string, number>()
  for (const p of projects) {
    const owner = ownerOf(p)
    if (owner) counts.set(owner, (counts.get(owner) ?? 0) + 1)
  }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]
  if (top && top[1] >= 2) {
    return { name: top[0], why: top[1] === projects.length ? 'from the repositories’ owner' : 'from the owner of most of them' }
  }
  return { name: projects[0]!.name, why: 'from the first repository' }
}

/** One-off unless it reads like ongoing work (prototype `startGoal`). */
function kindOf(text: string): 'once' | 'ongoing' {
  return /^(keep|always|each|every)\b/i.test(text.trim()) ? 'ongoing' : 'once'
}

function goalTitle(text: string): string {
  const line = text.trim().split('\n')[0]!.replace(/[.!]+$/, '')
  return line.length > 120 ? `${line.slice(0, 119).trimEnd()}…` : line
}

function FirstGoal({ note, needAgent }: { note?: string; needAgent: boolean }) {
  const navigate = useNavigate()
  const projects = useProjects()
  const createManager = useCreateManager()
  const skipSetup = useSkipSetup()
  const usable = useMemo(() => (projects.data?.projects ?? []).filter((p) => p.status === 'ok'), [projects.data])
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<string[] | null>(null)
  const [access, setAccess] = useState<Record<string, Access>>({})
  const [name, setName] = useState<string | null>(null)
  const [renaming, setRenaming] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Default: the project cezar was started in, like the prototype's storefront.
  const chosen = picked ?? (projects.data ? usable.filter((p) => p.id === projects.data!.bootProject).map((p) => p.id) : [])
  const chosenProjects = usable.filter((p) => chosen.includes(p.id))
  const auto = workspaceNameFor(chosenProjects)
  const workspaceName = name ?? auto.name

  const toggle = (id: string) => setPicked(chosen.includes(id) ? chosen.filter((x) => x !== id) : [...chosen, id])

  async function start() {
    const outcome = text.trim()
    if (!outcome) return setError('Describe the goal in a few words first.')
    if (chosen.length === 0) return setError('Pick at least one project.')
    setError('')
    setBusy(true)
    try {
      const manager = await createManager.mutateAsync({
        name: workspaceName.slice(0, 80),
        instructions: '',
        projects: chosen,
        projectAccess: Object.fromEntries(chosen.map((id) => [id, access[id] ?? 'write'])),
      })
      const { goal } = await createGoal(manager.id, { title: goalTitle(outcome), kind: kindOf(outcome), purpose: outcome.length > 120 || outcome.includes('\n') ? outcome : undefined })
      // The request opens the goal's own chat, so its manager starts from the user's words.
      await sendGoalMessage(manager.id, goal.id, { text: outcome }).catch(() => undefined)
      // Started fresh: the first-visit review never offers to regroup this workspace's tasks.
      await skipSetup.mutateAsync().catch(() => undefined)
      navigate(workspacePath(manager.id))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start. Try again.')
      setBusy(false)
    }
  }

  if (projects.isPending) return <ScreenLoading label="Loading projects…" />
  return (
    <FirstRunFrame>
      {needAgent ? <Steps current="goal" /> : null}
      <h2 className="mt-1 mb-2 text-[26px] font-semibold tracking-tight">What should cezar work on first?</h2>
      <p className="mb-4 text-body text-muted-foreground">It becomes your first goal, with a chat of its own.</p>
      {note ? <p className="mb-4 border-l-2 border-primary pl-2.5 text-ui text-muted-foreground">{note}</p> : null}
      <div data-slot="first-box" className="mb-6 rounded-2xl border border-border bg-card shadow-xs transition-colors focus-within:border-primary/60">
        <textarea
          data-slot="first-input"
          aria-label="Describe one outcome"
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void start()
            }
          }}
          placeholder="Describe one outcome. For example: Ship the checkout redesign, reviewed and merged"
          className="block min-h-32 w-full resize-none bg-transparent px-4.5 pt-4 pb-1.5 text-[16.5px] leading-normal outline-none placeholder:text-soft-foreground"
        />
        <div className="flex items-center gap-2.5 px-3 pt-2 pb-2.5">
          <span className="flex-1" />
          <span className="hidden text-meta whitespace-nowrap text-soft-foreground sm:inline">Enter to start · Shift+Enter for a new line</span>
          <Button size="sm" onClick={() => void start()} disabled={busy} data-slot="first-go">
            Start <ArrowUpIcon aria-hidden="true" />
          </Button>
        </div>
      </div>
      <p className="mb-2 text-meta text-soft-foreground">
        Projects <span className="ml-1.5">{chosen.length} picked</span>
      </p>
      <div role="group" aria-label="Projects" className="rounded-xl border border-border">
        {usable.map((project) => {
          const on = chosen.includes(project.id)
          const owner = ownerOf(project)
          const level = access[project.id] ?? 'write'
          return (
            <div key={project.id} className="flex min-h-11 items-center gap-2.5 border-t border-border px-2.5 py-1.5 first:border-t-0">
              <button
                type="button"
                role="checkbox"
                aria-checked={on}
                onClick={() => toggle(project.id)}
                className={cn('flex min-w-0 flex-1 items-center gap-2.5 py-1.5 text-left font-mono text-ui', on ? 'text-foreground' : 'text-muted-foreground')}
              >
                <span className={cn('flex size-4 shrink-0 items-center justify-center rounded border', on ? 'border-primary bg-primary text-primary-foreground' : 'border-border')}>
                  {on ? <CheckIcon className="size-3" aria-hidden="true" /> : null}
                </span>
                <span className="truncate">
                  {owner ? <span className="text-soft-foreground">{owner}/</span> : null}
                  {project.name}
                </span>
              </button>
              {on ? (
                <span role="group" aria-label={`Access to ${project.name}`} className="flex shrink-0 overflow-hidden rounded-md border border-border text-meta">
                  {(['read', 'write'] as const).map((value) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={level === value}
                      onClick={() => setAccess({ ...access, [project.id]: value })}
                      className={cn('px-2.5 py-1', level === value ? 'bg-muted font-semibold text-foreground' : 'text-muted-foreground hover:bg-muted/60')}
                    >
                      {value === 'read' ? 'Read' : 'Write'}
                    </button>
                  ))}
                </span>
              ) : null}
            </div>
          )
        })}
        <div className="flex items-center gap-3 border-t border-border px-2.5 py-1.5 first:border-t-0">
          <AddProjectMenu />
          <span className="flex-1" />
          <span className="hidden text-meta text-soft-foreground sm:inline">Write lets goals change code; read only lets them look and propose.</span>
        </div>
      </div>
      {chosen.length > 0 ? (
        <p className="mt-4 flex flex-wrap items-center gap-2 text-ui" data-slot="first-ws-name">
          <span className="text-soft-foreground">Workspace</span>
          {renaming ? (
            <>
              <input
                autoFocus
                aria-label="Workspace name"
                value={workspaceName}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') setRenaming(false) }}
                className="h-8 rounded-md border border-border bg-background px-2 text-ui"
              />
              <Button variant="ghost" size="sm" onClick={() => setRenaming(false)}>Done</Button>
            </>
          ) : (
            <>
              <b className="font-semibold">{workspaceName}</b>
              <span className="text-soft-foreground">· {name ? 'your name' : auto.why}</span>
              <button type="button" className="text-primary hover:underline" onClick={() => setRenaming(true)}>Rename</button>
            </>
          )}
        </p>
      ) : null}
      {error ? <p role="alert" className="mt-2 text-ui text-destructive">{error}</p> : null}
    </FirstRunFrame>
  )
}
