import { BotIcon, HomeIcon, ListIcon, RepeatIcon, TargetIcon } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'

import { useCreateManager } from '@/api/managers'
import {
  useApplySetup,
  useSetupPlan,
  useSkipSetup,
  useUndoSetup,
  type SetupPlanResponse,
  type SetupSuggestion,
  type SetupWorkspace,
} from '@/api/new-view-setup'
import { ScreenLoading } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import type { TaskState } from '@open-mercato/cezar-api-client'

import { FirstRunFrame } from './first-run'
import { NEW_VIEW_HOME, workspacePath } from './paths'

/**
 * First visit of an existing user (prototype `onboarding()`, scenarios `ob-tasks`, `ob-auto`,
 * `ob-managers`, `existing`): what cezar found, the goals it would create, each line adjustable,
 * then Set it up or Set it up myself. Nothing is deleted, moved or re-run; Classic keeps showing
 * everything, and the setup can be undone from here.
 */
export function NewViewFirstVisit() {
  const plan = useSetupPlan()
  if (plan.isPending) return <ScreenLoading label="Looking at what is here…" />
  if (!plan.data) {
    return (
      <FirstRunFrame slot="new-view-first-visit">
        <p className="text-ui text-muted-foreground">Could not read what is here. {plan.error instanceof Error ? plan.error.message : ''}</p>
      </FirstRunFrame>
    )
  }
  if (plan.data.status !== 'pending') return <SetupDone plan={plan.data} />
  return <Review plan={plan.data} />
}

const DOT: Record<TaskState, string> = {
  queued: 'bg-muted-foreground/50',
  in_progress: 'bg-primary',
  waiting_on_you: 'bg-warning',
  done: 'bg-success',
  failed: 'bg-destructive',
  cancelled: 'bg-muted-foreground/40',
  closed_after_inactivity: 'bg-muted-foreground/40',
}

const STATE_WORD: Record<TaskState, string> = {
  queued: 'queued',
  in_progress: 'running',
  waiting_on_you: 'waiting on you',
  done: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
  closed_after_inactivity: 'closed after inactivity',
}

const sKey = (ws: SetupWorkspace, s: SetupSuggestion) => `${ws.managerId ?? '__new'}|${s.key}`
const tKey = (t: { projectId: string; runId: string }) => `${t.projectId}/${t.runId}`

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

function Review({ plan }: { plan: SetupPlanResponse }) {
  const navigate = useNavigate()
  const apply = useApplySetup()
  const skip = useSkipSetup()
  const createManager = useCreateManager()
  const [open, setOpen] = useState<string | null>(null)
  // Everything starts ticked (prototype): the user unticks what should stay as it is.
  const [offGoals, setOffGoals] = useState<ReadonlySet<string>>(new Set())
  const [offItems, setOffItems] = useState<ReadonlySet<string>>(new Set())
  const [titles, setTitles] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const busy = apply.isPending || skip.isPending || createManager.isPending

  const flip = (set: ReadonlySet<string>, key: string) => {
    const next = new Set(set)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  }

  const found = plan.found
  const foundLine = [
    count(found.projects.length, 'project'),
    count(found.tasks, 'task'),
    found.automations ? count(found.automations, 'automation') : '',
    found.managers ? count(found.managers, 'manager') : '',
  ].filter(Boolean)
  const suggestions = plan.workspaces.flatMap((ws) => ws.suggestions.map((s) => ({ ws, s })))
  const kept = suggestions.filter(({ ws, s }) => !offGoals.has(sKey(ws, s)))
  const linkedTasks = kept.reduce((n, { s }) => n + s.tasks.filter((t) => !offItems.has(tKey(t))).length, 0)

  async function accept() {
    setError('')
    try {
      const workspaces = []
      for (const ws of plan.workspaces) {
        const goals = ws.suggestions
          .filter((s) => !offGoals.has(sKey(ws, s)))
          .map((s) => ({
            key: s.key,
            title: (titles[sKey(ws, s)] ?? s.title).trim() || s.title,
            kind: s.kind,
            ...(s.purpose ? { purpose: s.purpose } : {}),
            tasks: s.tasks.filter((t) => !offItems.has(tKey(t))).map((t) => ({ projectId: t.projectId, runId: t.runId })),
            routines: s.routines.filter((r) => !offItems.has(r.routineId)).map((r) => r.link),
          }))
          .filter((g) => g.tasks.length > 0 || g.routines.length > 0)
        let managerId = ws.managerId
        // No manager yet (prototype `ob-tasks`): the one "All projects" workspace is made first.
        if (managerId === null) {
          const made = await createManager.mutateAsync({ name: ws.name, instructions: '', projects: 'all' })
          managerId = made.id
        }
        workspaces.push({ managerId, goals })
      }
      await apply.mutateAsync({ workspaces })
      const first = workspaces[0]?.managerId
      navigate(first ? workspacePath(first) : NEW_VIEW_HOME)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not set it up. Try again.')
    }
  }

  async function manual() {
    await skip.mutateAsync()
    navigate(NEW_VIEW_HOME)
  }

  return (
    <FirstRunFrame slot="new-view-first-visit">
      <p className="mb-1 text-meta text-soft-foreground">New view · your first visit</p>
      <h2 className="mt-1 mb-2 text-[26px] font-semibold tracking-tight">Set up cezar around your work?</h2>
      <p className="mb-4 text-body text-muted-foreground">
        You already use cezar. I can arrange what is here so this view becomes your default. Nothing is deleted, moved off your disk or re-run, and Classic keeps showing all of it.
      </p>
      <p className="mb-2.5 text-ui text-muted-foreground">
        Found {foundLine.map((x, i) => <span key={x}>{i ? ' · ' : ''}<b className="font-semibold text-foreground">{x}</b></span>)}{' '}
        <button type="button" className="text-primary hover:underline" onClick={() => setOpen(open === 'found' ? null : 'found')} aria-expanded={open === 'found'}>
          {open === 'found' ? 'Hide' : 'See them'}
        </button>
      </p>
      {open === 'found' ? (
        <More>
          <p><b className="text-foreground">Projects</b> {found.projects.map((p) => `${p.name} (${count(p.tasks, 'task')})`).join(', ')}</p>
          {found.managers ? <p><b className="text-foreground">Managers</b> {plan.workspaces.filter((w) => w.managerId).map((w) => w.name).join(', ')}</p> : null}
          <p><b className="text-foreground">Open tasks</b> {found.openTasks}</p>
        </More>
      ) : null}

      <div data-slot="ob-card" className="mt-1.5 mb-5 rounded-2xl border border-border bg-card px-3.5 pt-1.5 pb-2">
        <p className="mt-1.5 mb-0.5 text-meta text-soft-foreground">I would create</p>
        {plan.workspaces.map((ws) => (
          <WorkspaceBlock
            key={ws.managerId ?? '__new'}
            ws={ws}
            many={plan.workspaces.length > 1}
            open={open}
            setOpen={setOpen}
            offGoals={offGoals}
            offItems={offItems}
            titles={titles}
            onGoal={(k) => setOffGoals(flip(offGoals, k))}
            onItem={(k) => setOffItems(flip(offItems, k))}
            onTitle={(k, v) => setTitles({ ...titles, [k]: v })}
          />
        ))}
        <Row
          icon={<ListIcon />}
          title={<>Your {count(found.tasks, 'task')} keep their history</>}
          sub={`${linkedTasks} open ${linkedTasks === 1 ? 'one lands' : 'ones land'} in the goals above; the rest stay in Tasks and in Classic, as they are.`}
        />
      </div>
      {error ? <p role="alert" className="mb-3 text-ui text-destructive">{error}</p> : null}
      <div className="mb-2.5 flex flex-col gap-2.5 sm:flex-row sm:items-center">
        <Button onClick={() => void accept()} disabled={busy} data-slot="ob-accept">Set it up</Button>
        <Button variant="ghost" onClick={() => void manual()} disabled={busy} data-slot="ob-manual">Set it up myself</Button>
      </div>
      <p className="text-meta text-soft-foreground">You can change any of it later, from each workspace’s settings and chat, or undo it from More.</p>
    </FirstRunFrame>
  )
}

function WorkspaceBlock(props: {
  ws: SetupWorkspace
  many: boolean
  open: string | null
  setOpen: (key: string | null) => void
  offGoals: ReadonlySet<string>
  offItems: ReadonlySet<string>
  titles: Record<string, string>
  onGoal: (key: string) => void
  onItem: (key: string) => void
  onTitle: (key: string, value: string) => void
}) {
  const { ws, open, setOpen } = props
  const projects = ws.projects === 'all' ? 'All projects' : ws.projects.join(', ')
  const routinesLeft = ws.workspaceRoutines.length
  return (
    <>
      <Row
        icon={ws.managerId ? <BotIcon /> : <HomeIcon />}
        title={ws.managerId ? <>Your manager <b className="font-semibold">{ws.name}</b> becomes a workspace</> : <>One workspace, <b className="font-semibold">{ws.name}</b></>}
        sub={[
          projects,
          ws.managerId ? 'same projects, rules and agent' : 'write access; its goals share them',
          ws.memoryCount ? `its ${count(ws.memoryCount, 'memory', 'memories')} stay the workspace’s own` : '',
          routinesLeft ? `${count(routinesLeft, 'routine')} ${routinesLeft === 1 ? 'stays' : 'stay'} with the workspace` : '',
        ].filter(Boolean).join(' · ')}
      />
      {ws.suggestions.length === 0 ? (
        <p className="border-t border-border py-2.5 pl-7 text-meta text-soft-foreground">No open work to group here{ws.goalCount ? `; its ${count(ws.goalCount, 'goal')} stay as they are` : ''}.</p>
      ) : null}
      {ws.suggestions.map((s) => {
        const key = sKey(ws, s)
        const on = !props.offGoals.has(key)
        const isOpen = open === key
        const tasks = s.tasks.filter((t) => !props.offItems.has(tKey(t))).length
        const routines = s.routines.filter((r) => !props.offItems.has(r.routineId)).length
        const what = [tasks ? count(tasks, 'task') : '', routines ? count(routines, 'routine') : ''].filter(Boolean).join(' and ')
        return (
          <div key={key}>
            <div className="flex items-start gap-3 border-t border-border py-2.5">
              <input
                type="checkbox"
                checked={on}
                onChange={() => props.onGoal(key)}
                aria-label={`Create the goal ${props.titles[key] ?? s.title}`}
                className="mt-1 accent-primary"
              />
              <span className="min-w-0 flex-1">
                <span className={cn('flex items-center gap-1.5 text-[14.5px]', !on && 'text-muted-foreground line-through')}>
                  {s.kind === 'ongoing' ? <RepeatIcon className="size-3.5 shrink-0 text-soft-foreground" aria-hidden="true" /> : <TargetIcon className="size-3.5 shrink-0 text-soft-foreground" aria-hidden="true" />}
                  <span className="truncate">{props.titles[key] ?? s.title}</span>
                </span>
                <span className="block text-meta leading-snug text-soft-foreground">
                  {s.kind === 'ongoing' ? 'Recurring goal' : 'Goal'}{what ? ` with ${what}` : ''} · {s.reason === 'routine' ? `ran as ${s.routines.length === 1 ? 'a job or automation' : 'jobs and automations'} before` : s.why}
                </span>
              </span>
              <button type="button" className="shrink-0 text-meta text-primary hover:underline" onClick={() => setOpen(isOpen ? null : key)} aria-expanded={isOpen}>
                {isOpen ? 'Done' : 'Adjust'}
              </button>
            </div>
            {isOpen ? (
              <More>
                <label className="mb-1.5 flex items-center gap-2">
                  <span className="text-soft-foreground">Name</span>
                  <input
                    value={props.titles[key] ?? s.title}
                    onChange={(e) => props.onTitle(key, e.target.value)}
                    className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2 text-ui text-foreground"
                  />
                </label>
                {s.tasks.map((t) => (
                  <Check key={tKey(t)} on={!props.offItems.has(tKey(t))} onChange={() => props.onItem(tKey(t))}>
                    <span className={cn('mt-1.5 inline-block size-2 shrink-0 rounded-full', DOT[t.taskState])} aria-hidden="true" />
                    <span>{t.title} <span className="text-soft-foreground">· {t.projectId} · {STATE_WORD[t.taskState]}{t.prNumber ? ` · #${t.prNumber}` : ''}</span></span>
                  </Check>
                ))}
                {s.routines.map((r) => (
                  <Check key={r.routineId} on={!props.offItems.has(r.routineId)} onChange={() => props.onItem(r.routineId)}>
                    <RepeatIcon className="mt-1 size-3 shrink-0 text-soft-foreground" aria-hidden="true" />
                    <span>{r.name} <span className="text-soft-foreground">· {r.when.toLowerCase()} · runs exactly as before</span></span>
                  </Check>
                ))}
                <p className="mt-1 text-meta text-soft-foreground">Unticked ones stay where they are. Nothing is re-run or deleted.</p>
              </More>
            ) : null}
          </div>
        )
      })}
    </>
  )
}

function Row({ icon, title, sub }: { icon: ReactNode; title: ReactNode; sub: string }) {
  return (
    <div className="flex items-start gap-3 border-t border-border py-2.5 first-of-type:border-t-0">
      <span className="mt-0.5 text-soft-foreground [&_svg]:size-3.5" aria-hidden="true">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-[14.5px]">{title}</span>
        <span className="block text-meta leading-snug text-soft-foreground">{sub}</span>
      </span>
    </div>
  )
}

function More({ children }: { children: ReactNode }) {
  return <div className="mt-0.5 mb-2 ml-2.5 border-l-2 border-border py-1 pl-3.5 text-ui text-muted-foreground [&_p]:mb-1.5">{children}</div>
}

function Check({ on, onChange, children }: { on: boolean; onChange: () => void; children: ReactNode }) {
  return (
    <label className={cn('flex cursor-pointer items-start gap-2.5 py-1 text-ui', on ? 'text-foreground' : 'text-muted-foreground')}>
      <input type="checkbox" checked={on} onChange={onChange} className="mt-1 accent-primary" />
      <span className="flex min-w-0 flex-1 items-start gap-2">{children}</span>
    </label>
  )
}

/** After the answer: what setup made, and the way back (undo removes only the goals it created). */
function SetupDone({ plan }: { plan: SetupPlanResponse }) {
  const navigate = useNavigate()
  const undo = useUndoSetup()
  const [removed, setRemoved] = useState<number | null>(null)
  const when = useMemo(() => (plan.at ? new Date(plan.at).toLocaleString() : ''), [plan.at])
  const applied = plan.status === 'applied'
  return (
    <FirstRunFrame slot="new-view-setup-done">
      <p className="mb-1 text-meta text-soft-foreground">New view · first-visit setup</p>
      <h2 className="mt-1 mb-2 text-[22px] font-semibold tracking-tight">{applied ? 'Set up from what was here' : plan.status === 'skipped' ? 'You set it up yourself' : 'Nothing to set up'}</h2>
      <p className="mb-4 text-body text-muted-foreground">
        {applied
          ? `${when ? `On ${when}, ` : ''}cezar made ${count(plan.created.length, 'goal')} from your open tasks and routines. Your tasks, managers and automations were not changed.`
          : 'Your tasks, managers and automations stay as they are.'}
      </p>
      {removed !== null ? <p className="mb-3 text-ui text-muted-foreground">Removed {count(removed, 'goal')}. The review shows again.</p> : null}
      <div className="flex flex-col gap-2.5 sm:flex-row">
        <Button onClick={() => navigate(NEW_VIEW_HOME)}>Open my workspaces</Button>
        {applied || plan.status === 'skipped' ? <Button
          variant="ghost"
          disabled={undo.isPending}
          onClick={() => void undo.mutateAsync().then((r) => setRemoved(r.removed))}
          data-slot="setup-undo"
        >
          {applied ? 'Undo the setup' : 'Show the review again'}
        </Button> : null}
      </div>
      {applied ? <p className="mt-2.5 text-meta text-soft-foreground">Undo removes only the goals setup made, and their links. Goals you made yourself stay.</p> : null}
    </FirstRunFrame>
  )
}
