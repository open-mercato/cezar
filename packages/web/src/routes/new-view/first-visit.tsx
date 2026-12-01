import { BotIcon, CheckCircle2Icon, HomeIcon, ListIcon, RepeatIcon, TargetIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'

import { useCreateManager } from '@/api/managers'
import {
  useApplySetup,
  useSetupAvailability,
  useSetupPlan,
  useSkipSetup,
  useUndoSetup,
  type SetupPlanResponse,
  type SetupSuggestion,
  type SetupWorkspace,
} from '@/api/new-view-setup'
import type { TaskState } from '@open-mercato/cezar-api-client'

import { OnboardingScreen, Spinner, StepRail } from './onboarding/frame'
import { goalPath, NEW_VIEW_HOME, NEW_VIEW_WELCOME, workspacePath } from './paths'

/**
 * First visit of an existing user (prototype `onboarding()`, scenarios `ob-tasks`, `ob-auto`,
 * `ob-managers`), in the bare layout: what cezar found, what it would create (each line adjustable),
 * then Set it up or Set it up myself, and a finished state that opens the workspace. Nothing is
 * deleted, moved or re-run; Classic keeps showing everything; `/w/setup` undoes it.
 */
export function NewViewFirstVisit() {
  const plan = useSetupPlan()
  const availability = useSetupAvailability()
  // Held here: applying flips the plan to `applied`, which would otherwise swap the finished state out.
  const [made, setMade] = useState<Made | null>(null)
  // Held here too: undo flips the plan back, which unmounts the screen that asked for it.
  const [undoNote, setUndoNote] = useState<string | null>(null)
  if (made) return <Applied made={made} />
  if (availability === 'off') {
    return (
      <OnboardingScreen slot="new-view-first-visit-off">
        <h2>Managers are off</h2>
        <p className="lead">First-visit setup arranges your work into workspaces, and workspaces are managers. This cezar runs with managers turned off, so there is nothing to set up here.</p>
        <div className="ob-acts">
          <Link className="btn btn-primary" to={NEW_VIEW_HOME}>Open my workspaces</Link>
        </div>
      </OnboardingScreen>
    )
  }
  if (plan.isPending) {
    return (
      <OnboardingScreen slot="new-view-first-visit">
        <p className="si-now" role="status"><Spinner />Looking at what is here…</p>
      </OnboardingScreen>
    )
  }
  if (!plan.data) {
    return (
      <OnboardingScreen slot="new-view-first-visit">
        <h2>Could not read what is here</h2>
        <p className="lead">{plan.error instanceof Error ? plan.error.message : 'The server did not answer.'}</p>
        <div className="ob-acts">
          <button type="button" className="btn btn-primary" onClick={() => void plan.refetch()}>Try again</button>
        </div>
      </OnboardingScreen>
    )
  }
  if (plan.data.status !== 'pending') return <SetupDone plan={plan.data} note={undoNote} onUndone={setUndoNote} />
  return <Review plan={plan.data} note={undoNote} onApplied={setMade} />
}

const DOT: Record<TaskState, string> = {
  queued: 'd-off',
  in_progress: 'd-run',
  waiting_on_you: 'd-wait',
  done: 'd-done',
  failed: 'd-fail',
  cancelled: 'd-off',
  closed_after_inactivity: 'd-off',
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
const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten']
const word = (n: number) => WORDS[n] ?? String(n)

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

const flip = (set: ReadonlySet<string>, key: string) => {
  const next = new Set(set)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  return next
}

interface Made {
  workspaces: Array<{ managerId: string; name: string; goals: Array<{ key: string; title: string; kind: 'once' | 'ongoing'; tasks: number; routines: number }> }>
}

function Review({ plan: live, note, onApplied }: { plan: SetupPlanResponse; note: string | null; onApplied: (made: Made) => void }) {
  // Frozen while the review is open: a refetch that lists a workspace a failed attempt made would
  // re-key every suggestion and silently drop the user's unticks and renames.
  const [plan] = useState(live)
  const navigate = useNavigate()
  const apply = useApplySetup()
  const skip = useSkipSetup()
  const createManager = useCreateManager()
  const [open, setOpen] = useState<string | null>(null)
  const [goalOpen, setGoalOpen] = useState<string | null>(null)
  // Everything starts ticked (prototype): the user unticks what should stay as it is.
  const [offGoals, setOffGoals] = useState<ReadonlySet<string>>(new Set())
  const [offItems, setOffItems] = useState<ReadonlySet<string>>(new Set())
  const [titles, setTitles] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  // The "All projects" workspace made by an attempt whose apply failed: a retry reuses it.
  const madeManagers = useRef(new Map<string, string>())
  const inFlight = useRef(false)
  const busy = apply.isPending || skip.isPending || createManager.isPending

  const found = plan.found
  const all = plan.workspaces.flatMap((ws) => ws.suggestions.map((s) => ({ ws, s })))
  const openTasks = all.flatMap(({ s }) => s.tasks.map((t) => ({ t, goal: s })))
  const routines = [...all.flatMap(({ s }) => s.routines), ...plan.workspaces.flatMap((ws) => ws.workspaceRoutines)]
  const kept = all.filter(({ ws, s }) => !offGoals.has(sKey(ws, s)))
  const routineGoals = all.filter(({ s }) => s.reason === 'routine')
  const keptRoutineGoals = routineGoals.filter(({ ws, s }) => !offGoals.has(sKey(ws, s)))
  const keptRoutines = keptRoutineGoals.reduce((n, { s }) => n + s.routines.filter((r) => !offItems.has(r.routineId)).length, 0)
  const sKey2 = (s: SetupSuggestion) => sKey(all.find((x) => x.s === s)!.ws, s)
  const lineProps: LineProps = {
    offGoals,
    offItems,
    titles,
    goalOpen,
    setGoalOpen,
    onGoal: (k) => setOffGoals(flip(offGoals, k)),
    onItem: (k) => setOffItems(flip(offItems, k)),
    onTitle: (k, v) => setTitles({ ...titles, [k]: v }),
  }
  const linkedTasks = kept.reduce((n, { s }) => n + s.tasks.filter((t) => !offItems.has(tKey(t))).length, 0)
  const foundLine = [
    count(found.projects.length, 'project'),
    count(found.tasks, 'task'),
    found.automations ? count(found.automations, 'automation') : '',
    found.managers ? count(found.managers, 'manager') : '',
  ].filter(Boolean)

  async function accept() {
    if (inFlight.current) return
    inFlight.current = true
    setError('')
    try {
      const workspaces: Array<{ managerId: string; goals: ReturnType<typeof goalsOf> }> = []
      const summary: Made = { workspaces: [] }
      for (const ws of plan.workspaces) {
        const goals = goalsOf(ws, offGoals, offItems, titles)
        let managerId = ws.managerId ?? madeManagers.current.get(ws.name) ?? null
        // No manager yet (prototype `ob-tasks`): the one "All projects" workspace is made first.
        if (managerId === null) {
          managerId = (await createManager.mutateAsync({ name: ws.name, instructions: '', projects: 'all' })).id
          madeManagers.current.set(ws.name, managerId)
        }
        workspaces.push({ managerId, goals })
        summary.workspaces.push({ managerId, name: ws.name, goals: goals.map((g) => ({ key: g.key, title: g.title, kind: g.kind, tasks: g.tasks.length, routines: g.routines.length })) })
      }
      await apply.mutateAsync({ workspaces })
      onApplied(summary)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not set it up. Try again.')
    } finally {
      inFlight.current = false
    }
  }

  async function manual() {
    if (inFlight.current) return
    inFlight.current = true
    setError('')
    try {
      await skip.mutateAsync()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save that. Try again.')
      return
    } finally {
      inFlight.current = false
    }
    const note = `Your ${count(found.tasks, 'task')}${found.automations ? `, ${count(found.automations, 'automation')}` : ''}${found.managers ? ` and ${count(found.managers, 'manager')}` : ''} stay as they are.`
    // With workspaces already there, the first goal is one of theirs; otherwise the first run starts one.
    navigate(found.managers > 0 ? NEW_VIEW_HOME : `${NEW_VIEW_WELCOME}?step=goal`, { state: { note } })
  }

  return (
    <OnboardingScreen slot="new-view-first-visit">
      <p className="kick">New view · your first visit</p>
      <h2>Set up cezar around your work?</h2>
      <p className="lead">You already use cezar. I can arrange what is here so this view becomes your default. Nothing is deleted, moved off your disk or re-run.</p>
      {note ? <p className="fr-note" data-slot="setup-undo-note">{note}</p> : null}
      <p className="ob-found">
        Found {foundLine.map((x, i) => <span key={x}>{i ? ' · ' : ''}<b>{x}</b></span>)}{' '}
        <button type="button" className="linkbtn" onClick={() => setOpen(open === 'found' ? null : 'found')} aria-expanded={open === 'found'} data-slot="ob-found">
          {open === 'found' ? 'Hide' : 'See them'}
        </button>
      </p>
      {open === 'found' ? (
        <div className="ob-more">
          <p><b>Projects</b> {found.projects.map((p, i) => <span key={p.id}>{i ? ', ' : ''}{p.name} <span className="soft">({count(p.tasks, 'task')})</span></span>)}</p>
          {openTasks.length ? <p><b>Open tasks</b> {openTasks.slice(0, 8).map(({ t }, i) => <span key={tKey(t)}>{i ? ', ' : ''}{t.title} <span className="soft">· {STATE_WORD[t.taskState]}</span></span>)}{openTasks.length > 8 ? <span className="soft">, and {openTasks.length - 8} more</span> : null}</p> : null}
          {routines.length ? <p><b>Automations and jobs</b> {routines.map((r, i) => <span key={r.routineId}>{i ? ', ' : ''}{r.name} <span className="soft">· {r.when.toLowerCase()}</span></span>)}</p> : null}
          {found.managers ? <p><b>Managers</b> {plan.workspaces.filter((w) => w.managerId).map((w, i) => <span key={w.managerId}>{i ? ', ' : ''}{w.name} <span className="soft">· {w.projects === 'all' ? 'all projects' : w.projects.join(', ')}</span></span>)}</p> : null}
        </div>
      ) : null}

      <div className="ob-card" data-slot="ob-card">
        <p className="ob-h">I would create</p>
        {plan.workspaces.map((ws) => (
          <WorkspaceBlock
            key={ws.managerId ?? '__new'}
            ws={ws}
            open={open}
            setOpen={setOpen}
            line={lineProps}
          />
        ))}
        {routineGoals.length > 0 ? (
          <>
            <Row
              icon={<RepeatIcon className="size-3.5" />}
              title={keptRoutines ? <>{word(keptRoutines)} {keptRoutines === 1 ? 'automation or job becomes a routine' : 'automations and jobs become routines'}</> : <>No automations moved</>}
              sub={keptRoutineGoals.length ? `Each belongs to a recurring goal: ${keptRoutineGoals.map(({ s }) => titles[sKey2(s)] ?? s.title).join(', ')}` : 'They keep running as they are'}
              action={<AdjustButton open={open === 'routines'} onClick={() => setOpen(open === 'routines' ? null : 'routines')} slot="ob-adjust-routines" />}
            />
            {open === 'routines' ? (
              <div className="ob-more">
                {routineGoals.map(({ ws, s }) => <GoalLine key={sKey(ws, s)} ws={ws} s={s} {...lineProps} />)}
                <p className="soft small">They run exactly as before: same schedule, same history. Unticked ones stay with their workspace.</p>
              </div>
            ) : null}
          </>
        ) : null}
        <Row
          icon={<ListIcon className="size-3.5" />}
          title={<>Your {count(found.tasks, 'task')} keep their history</>}
          sub={`${linkedTasks} open ${linkedTasks === 1 ? 'one lands' : 'ones land'} in the goals above; the rest stay in Tasks and in Classic, for the record`}
          action={<AdjustButton open={open === 'tasks'} onClick={() => setOpen(open === 'tasks' ? null : 'tasks')} slot="ob-adjust-tasks" label="See where" />}
        />
        {open === 'tasks' ? (
          <div className="ob-more">
            {openTasks.map(({ t, goal }) => (
              <p key={tKey(t)} className="ob-map"><span className={`dot ${DOT[t.taskState]}`} />{t.title} <span className="soft">· {t.projectId} → {goal.title}</span></p>
            ))}
            <p className="soft small">{found.tasks - openTasks.length} other tasks stay in Tasks and in Classic. Nothing is re-run or deleted.</p>
          </div>
        ) : null}
      </div>
      {error ? <p className="err" role="alert">{error}</p> : null}
      <div className="ob-acts">
        <button type="button" className="btn btn-primary" onClick={() => void accept()} disabled={busy} data-slot="ob-accept">
          {busy && !skip.isPending ? <Spinner /> : null}
          {busy && !skip.isPending ? 'Setting it up…' : 'Set it up'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => void manual()} disabled={busy} data-slot="ob-manual">Set it up myself</button>
      </div>
      <p className="soft small">You can change any of it later, from each workspace’s settings and chat, or undo it from More › First-visit setup.</p>
    </OnboardingScreen>
  )
}

export function goalsOf(ws: SetupWorkspace, offGoals: ReadonlySet<string>, offItems: ReadonlySet<string>, titles: Record<string, string>) {
  return ws.suggestions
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
}

interface LineProps {
  offGoals: ReadonlySet<string>
  offItems: ReadonlySet<string>
  titles: Record<string, string>
  goalOpen: string | null
  setGoalOpen: (key: string | null) => void
  onGoal: (key: string) => void
  onItem: (key: string) => void
  onTitle: (key: string, value: string) => void
}

function AdjustButton({ open, onClick, slot, label = 'Adjust' }: { open: boolean; onClick: () => void; slot: string; label?: string }) {
  return (
    <button type="button" className="tbtn" onClick={onClick} aria-expanded={open} data-slot={slot}>
      {open ? 'Done' : label}
    </button>
  )
}

/** Prototype `obRow` for one workspace: a line, and under Adjust the goals made from its open work. */
function WorkspaceBlock({ ws, open, setOpen, line }: { ws: SetupWorkspace; open: string | null; setOpen: (key: string | null) => void; line: LineProps }) {
  const key = `ws:${ws.managerId ?? '__new'}`
  const goals = ws.suggestions.filter((s) => s.reason !== 'routine')
  const kept = goals.filter((s) => !line.offGoals.has(sKey(ws, s)))
  const projects = ws.projects === 'all' ? 'All your projects' : ws.projects.join(', ')
  const sub = [
    ws.managerId ? `${projects}; same rules, agent and memory` : `${projects}, write access. Its goals share them, with its rules and agent`,
    kept.length ? `${word(kept.length).toLowerCase()} ${kept.length === 1 ? 'goal' : 'goals'} from open work: ${kept.map((s) => line.titles[sKey(ws, s)] ?? s.title).join(', ')}` : 'no goals from open work',
  ].join(' · ')
  return (
    <>
      <Row
        icon={ws.managerId ? <BotIcon className="size-3.5" /> : <HomeIcon className="size-3.5" />}
        title={ws.managerId ? <>Your manager <b>{ws.name}</b> becomes a workspace</> : <>One workspace, <b>{ws.name}</b></>}
        sub={sub}
        action={goals.length ? <AdjustButton open={open === key} onClick={() => setOpen(open === key ? null : key)} slot={`ob-adjust-ws-${ws.managerId ?? 'new'}`} /> : undefined}
      />
      {open === key ? (
        <div className="ob-more">
          {goals.map((s) => <GoalLine key={sKey(ws, s)} ws={ws} s={s} {...line} />)}
          {ws.memoryCount ? <p className="soft small">Its {count(ws.memoryCount, 'memory', 'memories')} stay the workspace’s own.</p> : null}
        </div>
      ) : null}
    </>
  )
}

/** One suggested goal: tick it, and Adjust its name and what goes in it. */
function GoalLine({ ws, s, ...line }: { ws: SetupWorkspace; s: SetupSuggestion } & LineProps) {
  const key = sKey(ws, s)
  const on = !line.offGoals.has(key)
  const isOpen = line.goalOpen === key
  const title = line.titles[key] ?? s.title
  const tasks = s.tasks.filter((t) => !line.offItems.has(tKey(t))).length
  const routines = s.routines.filter((r) => !line.offItems.has(r.routineId)).length
  const what = [tasks ? count(tasks, 'task') : '', routines ? count(routines, 'routine') : ''].filter(Boolean).join(', ')
  return (
    <div>
      <label className={`ob-chk${on ? '' : ' off'}`}>
        <input type="checkbox" checked={on} onChange={() => line.onGoal(key)} data-slot={`ob-goal-${s.key}`} />
        <span className="grow">
          <span className="ob-map">
            {s.kind === 'ongoing' ? <RepeatIcon className="size-3 soft" aria-hidden="true" /> : <TargetIcon className="size-3 soft" aria-hidden="true" />}
            {title}
          </span>
          <span className="ob-s">{what ? `${what} · ` : ''}{s.reason === 'routine' ? `in ${ws.name}` : s.why}</span>
        </span>
        <button
          type="button"
          className="tbtn"
          style={{ fontSize: 12.5, padding: 0 }}
          onClick={(e) => {
            e.preventDefault()
            line.setGoalOpen(isOpen ? null : key)
          }}
          aria-expanded={isOpen}
          data-slot={`ob-adjust-${s.key}`}
        >
          {isOpen ? 'Done' : 'Adjust'}
        </button>
      </label>
      {isOpen ? (
        <div className="ob-more" style={{ marginLeft: 22 }}>
          <p className="ob-map">
            <span className="soft">Name</span>
            <input className="inp" style={{ height: 30, fontSize: 13 }} value={title} onChange={(e) => line.onTitle(key, e.target.value)} aria-label="Goal name" />
          </p>
          {s.tasks.map((t) => (
            <label key={tKey(t)} className={`ob-chk${line.offItems.has(tKey(t)) ? ' off' : ''}`}>
              <input type="checkbox" checked={!line.offItems.has(tKey(t))} onChange={() => line.onItem(tKey(t))} />
              <span className="grow"><span className="ob-map"><span className={`dot ${DOT[t.taskState]}`} />{t.title}</span><span className="ob-s">{t.projectId} · {STATE_WORD[t.taskState]}{t.prNumber ? ` · #${t.prNumber}` : ''}</span></span>
            </label>
          ))}
          {s.routines.map((r) => (
            <label key={r.routineId} className={`ob-chk${line.offItems.has(r.routineId) ? ' off' : ''}`}>
              <input type="checkbox" checked={!line.offItems.has(r.routineId)} onChange={() => line.onItem(r.routineId)} />
              <span className="grow"><span>{r.name}</span><span className="ob-s">{r.when}</span></span>
            </label>
          ))}
          <p className="soft small">Unticked ones stay where they are. Nothing is re-run or deleted.</p>
        </div>
      ) : null}
    </div>
  )
}

function Row({ icon, title, sub, action }: { icon: ReactNode; title: ReactNode; sub: string; action?: ReactNode }) {
  return (
    <div className="ob-row">
      <span className="ob-ic" aria-hidden="true">{icon}</span>
      <span className="grow">
        <span className="ob-t">{title}</span>
        <span className="ob-s">{sub}</span>
      </span>
      {action}
    </div>
  )
}

const AUTO_OPEN_MS = 5_000

/** Finished state of the review: what was made, per workspace, then the first workspace opens. */
function Applied({ made }: { made: Made }) {
  const navigate = useNavigate()
  const [paused, setPaused] = useState(false)
  const first = made.workspaces[0]
  const openFirst = () => navigate(first ? workspacePath(first.managerId) : NEW_VIEW_HOME, { replace: true })
  // The latest opener in a ref, so a parent render does not restart the countdown.
  const openRef = useRef(openFirst)
  openRef.current = openFirst
  const hasFirst = Boolean(first)
  useEffect(() => {
    if (paused || !hasFirst) return
    const timer = window.setTimeout(() => openRef.current(), AUTO_OPEN_MS)
    return () => window.clearTimeout(timer)
  }, [paused, hasFirst])
  const tick = <CheckCircle2Icon className="ic size-4" aria-hidden="true" />
  const goals = made.workspaces.reduce((n, w) => n + w.goals.length, 0)
  return (
    <OnboardingScreen slot="new-view-first-visit-done">
      <div onPointerDown={() => setPaused(true)}>
        <StepRail steps={[{ id: 'review', label: 'Review what cezar found', state: 'done' }, { id: 'ready', label: 'Ready', state: 'current' }]} />
        <h2>Set up from what was here</h2>
        <p className="lead">{count(made.workspaces.length, 'workspace')} with {count(goals, 'goal')}. Tasks, managers and automations were not changed; each routine runs exactly as before.</p>
        <div className="fr-done" data-slot="ob-made">
          {made.workspaces.map((w) => (
            <p key={w.managerId}>
              {tick}
              <span>
                <b>{w.name}</b>{w.goals.length ? ': ' : ' (no new goals)'}
                {w.goals.map((g, i) => <span key={g.key}>{i ? ', ' : ''}{g.title} <span className="soft">({[g.tasks ? count(g.tasks, 'task') : '', g.routines ? count(g.routines, 'routine') : ''].filter(Boolean).join(', ')})</span></span>)}
              </span>
            </p>
          ))}
        </div>
        <div className="ob-acts">
          <button type="button" className="btn btn-primary" onClick={openFirst} data-slot="ob-open">Open {first?.name ?? 'my workspaces'}</button>
        </div>
        <p className="soft small">{paused ? 'Take your time.' : 'Opening it in a moment…'} Undo it any time from More › First-visit setup.</p>
      </div>
    </OnboardingScreen>
  )
}

/** `/w/setup` after the answer: what setup made, and the way back (undo removes only those goals). */
function SetupDone({ plan, note, onUndone }: { plan: SetupPlanResponse; note: string | null; onUndone: (note: string) => void }) {
  const navigate = useNavigate()
  const undo = useUndoSetup()
  const [error, setError] = useState('')
  const when = useMemo(() => (plan.at ? new Date(plan.at).toLocaleString() : ''), [plan.at])
  const applied = plan.status === 'applied'
  async function runUndo() {
    setError('')
    try {
      onUndone(undoNoteFor(await undo.mutateAsync()))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not undo it. Try again.')
    }
  }
  const byWorkspace = plan.workspaces.filter((w) => w.managerId && plan.created.some((c) => c.managerId === w.managerId))
  return (
    <OnboardingScreen slot="new-view-setup-done">
      <p className="kick">New view · first-visit setup</p>
      <h2>{applied ? 'Set up from what was here' : plan.status === 'skipped' ? 'You set it up yourself' : 'Nothing to set up'}</h2>
      <p className="lead">
        {applied
          ? `${when ? `On ${when}, ` : ''}cezar made ${count(plan.created.length, 'goal')} from your open tasks and routines. Your tasks, managers and automations were not changed.`
          : plan.status === 'skipped'
            ? 'Your tasks, managers and automations stay as they are.'
            : plan.status === 'new'
              ? 'There is no work here yet to arrange. Start your first workspace, and its goals and tasks gather there.'
              : 'Every open task and routine already belongs to a goal.'}
      </p>
      {applied && byWorkspace.length ? (
        <div className="fr-done">
          {byWorkspace.map((w) => (
            <p key={w.managerId}>
              <CheckCircle2Icon className="ic size-4" aria-hidden="true" />
              <span><b>{w.name}</b>: {plan.created.filter((c) => c.managerId === w.managerId).map((c, i) => (
                <span key={c.goalId}>{i ? ', ' : ''}<button type="button" className="linkbtn" onClick={() => navigate(goalPath(w.managerId!, c.goalId))}>{c.title ?? c.goalId}</button></span>
              ))}</span>
            </p>
          ))}
        </div>
      ) : null}
      {note ? <p className="fr-note" data-slot="setup-undo-note">{note}</p> : null}
      {error ? <p className="err" role="alert">{error}</p> : null}
      <div className="ob-acts">
        {plan.status === 'new' ? (
          <button type="button" className="btn btn-primary" onClick={() => navigate(NEW_VIEW_WELCOME)}>Start your first workspace</button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => navigate(NEW_VIEW_HOME)}>Open my workspaces</button>
        )}
        {applied || plan.status === 'skipped' ? (
          <button type="button" className="btn btn-ghost" disabled={undo.isPending} onClick={() => void runUndo()} data-slot="setup-undo">
            {undo.isPending ? <Spinner /> : null}
            {applied ? 'Undo the setup' : 'Show the review again'}
          </button>
        ) : null}
      </div>
      {applied ? <p className="soft small">Undo removes only the goals setup made, and their links. Goals you made yourself or worked in since stay, and so does every workspace, including one setup made.</p> : null}
    </OnboardingScreen>
  )
}

/** What undo did, said on whichever screen the recomputed plan shows next. */
export function undoNoteFor(result: { status: string; removed: number; kept: number }): string {
  const again = result.status === 'pending' ? 'The review shows again.' : ''
  if (result.removed === 0 && result.kept === 0) return again || 'There was nothing to remove.'
  const parts = [`Removed ${count(result.removed, 'goal')}`]
  if (result.kept) parts.push(`kept ${result.kept} you had worked in`)
  return [`${parts.join('; ')}.`, again].filter(Boolean).join(' ')
}
