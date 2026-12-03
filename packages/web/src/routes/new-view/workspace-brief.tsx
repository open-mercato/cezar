import { useQueries, useQueryClient } from '@tanstack/react-query'
import { CheckCircle2Icon, ChevronRightIcon, MessageSquareIcon, PlayIcon, RepeatIcon, SendIcon, SettingsIcon, SparklesIcon, TargetIcon } from 'lucide-react'
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'

import { useAttention } from '@/api/attention'
import { createGoal, getGoalDetail, goalQueryKeys, linkRoutineToGoal, linkTaskToGoal, useGoals, useWorkspaceRoutines, type GoalSummary, type GoalTaskEntry } from '@/api/goals'
import { createWorkspaceTask, getManagers, sendManagerMessage, useManagerChat, useSetManagerActive, useUpdateManager } from '@/api/managers'
import { useSetupPlan } from '@/api/new-view-setup'
import { useProjects } from '@/api/queries'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/toaster'
import { PROVIDER_LABELS } from '@/lib/provider-auth-alert'
import { cn } from '@/lib/utils'
import { Markdown } from '@/routes/task-thread/markdown'
import { AskForm } from '@/routes/task-thread/ask-card'
import type { ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'

import { GoalFirstMessageRecovery, useGoalFirstMessage } from './goal-first-message'
import { openClosedWorkspacesSection } from './new-view-sidebar'
import { doneGoalsPath, goalPath, newGoalPath, newViewTaskPath, routinesPath, workspaceChatPath, workspaceSettingsPath } from './paths'
import { INTERVALS, sayKind, saySuggestions, saySpec, type SayKind, type SayProject, type SaySpec } from './say-route'
import { useSeenAt } from './seen-at'
import { WorkspaceHint } from './workspace-hint'

/**
 * The workspace page, Brief direction (#uc=ws-brief, declare-goal, declare-routine): what changed
 * since you looked and what needs you, a line each; one line to say what you want next; a row of
 * settings. Goals stay in the sidebar and are never listed here.
 */
export function WorkspaceBrief({ workspace }: { workspace: ManagerSummary }) {
  const { data: projectList } = useProjects()
  const projects = useMemo<SayProject[]>(() => {
    const names = new Map((projectList?.projects ?? []).map((project) => [project.id, project.name]))
    return workspace.connectedProjectIds.map((id) => ({ id, name: names.get(id) ?? id }))
  }, [projectList, workspace.connectedProjectIds])
  return (
    <div data-slot="workspace-brief" className="flex flex-col gap-0.5">
      <StatusLines workspace={workspace} />
      <SayLine key={workspace.id} workspace={workspace} projects={projects} />
      <SettingsRow workspace={workspace} />
    </div>
  )
}

// ---- the two lines ----------------------------------------------------------------------------

interface Change {
  key: string
  at: string
  goal: GoalSummary
  task: GoalTaskEntry
}

const CHANGE_STATES = new Set(['done', 'waiting_on_you', 'failed', 'in_progress'])

function startOfToday(): string {
  const day = new Date()
  day.setHours(0, 0, 0, 0)
  return day.toISOString()
}

/** Tasks of the workspace's goals that moved after `since`, newest first, one row per task. */
function useChanges(workspaceId: string, goals: readonly GoalSummary[], since: string): Change[] {
  const withTasks = goals.filter((goal) => goal.taskCount > 0)
  const details = useQueries({
    queries: withTasks.map((goal) => ({
      queryKey: goalQueryKeys.detail(workspaceId, goal.id),
      queryFn: ({ signal }: { signal: AbortSignal }) => getGoalDetail(workspaceId, goal.id, { signal }),
      staleTime: 30_000,
    })),
  })
  const stamp = details.map((detail) => detail.dataUpdatedAt).join(',')
  return useMemo(() => {
    const byTask = new Map<string, Change>()
    details.forEach((detail, index) => {
      const goal = withTasks[index]
      if (!goal || !detail.data) return
      for (const task of detail.data.tasks) {
        if (!CHANGE_STATES.has(task.taskState)) continue
        const at = task.finishedAt ?? task.lastActivityAt
        if (at <= since) continue
        const key = `${task.projectId}/${task.runId}`
        const known = byTask.get(key)
        if (!known || known.at < at) byTask.set(key, { key, at, goal, task })
      }
    })
    return [...byTask.values()].sort((a, b) => (a.at < b.at ? 1 : -1))
    // `stamp` and the ids stand for the query results and goals, which are new arrays every render.
  }, [stamp, since, withTasks.map((goal) => goal.id).join(',')])
}

const count = (n: number, one: string, many = `${one}s`) => `${n === 1 ? 'one' : n === 2 ? 'two' : n === 3 ? 'three' : String(n)} ${n === 1 ? one : many}`

/** "Two tasks finished, one ready for you, one failed" (prototype `changesLine`). */
export function changesSentence(changes: readonly Pick<Change, 'task'>[]): string {
  const n = (state: string) => changes.filter((change) => change.task.taskState === state).length
  const parts: string[] = []
  if (n('done')) parts.push(`${count(n('done'), 'task')} finished`)
  if (n('waiting_on_you')) parts.push(`${count(n('waiting_on_you'), 'ready', 'ready')} for you`)
  if (n('failed')) parts.push(`${count(n('failed'), 'failed', 'failed')}`)
  if (n('in_progress')) parts.push(`${count(n('in_progress'), 'in progress', 'in progress')}`)
  const text = parts.join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const STATE_TONE = { done: 'success', waiting_on_you: 'pending', failed: 'danger', in_progress: 'violet' } as const

function clock(iso: string): string {
  const date = new Date(iso)
  const today = new Date()
  const sameDay = date.toDateString() === today.toDateString()
  return sameDay
    ? date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : date.toLocaleDateString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })
}

const LINE = 'flex flex-wrap items-baseline gap-x-2.5 gap-y-1.5 text-ui text-muted-foreground'
// On a phone each line's key sits on its own row, as in the prototype's phone Brief.
const LINE_KEY = 'mr-1 text-meta text-soft-foreground max-sm:basis-full'
const LINK = 'text-foreground underline decoration-foreground/35 underline-offset-2 hover:decoration-foreground'

function StatusLines({ workspace }: { workspace: ManagerSummary }) {
  const goalsQuery = useGoals(workspace.id)
  const goals = goalsQuery.data?.goals
  // A failed load must not read as "Nothing needs you" (an empty list); a failed refetch keeps the list.
  const goalsFailed = goalsQuery.isError && !goalsQuery.data
  const live = useMemo(() => (goals ?? []).filter((goal) => goal.status !== 'done'), [goals])
  const [seenAt, markSeen] = useSeenAt(workspace.id)
  const since = seenAt ?? startOfToday()
  const changes = useChanges(workspace.id, live, since)
  const [listOpen, setListOpen] = useState(false)
  const attention = useAttention().data?.items
  const goalTasks = useMemo(() => new Set(live.flatMap((goal) => goal.taskRefs.map((ref) => `${ref.projectId}/${ref.runId}`))), [live])
  // What waits on the workspace itself, not on one of its goals' tasks: its chat's questions and approvals.
  const ownItems = (attention ?? []).filter((item) => item.managerId === workspace.id && !item.settled && !(item.runId && goalTasks.has(`${item.projectId}/${item.runId}`)))
  const needGoals = live.filter((goal) => goal.waitingTaskCount > 0)
  const setActive = useSetManagerActive()
  const updateManager = useUpdateManager(workspace.id)
  const tidy = useSetupPlan().data?.tidy

  const onSeen = () => {
    markSeen(changes[0]?.at ?? new Date().toISOString())
    setListOpen(false)
    toast('Marked as seen. New changes show here as they come.')
  }

  const reopen = () => {
    updateManager.mutate(
      { closed: null },
      {
        onSuccess: () => toast(`Reopened ${workspace.name}.`),
        onError: (cause) => toast(cause instanceof Error ? cause.message : 'Could not reopen workspace.', { tone: 'danger' }),
      },
    )
  }

  const tidyParts: string[] = []
  if (tidy?.filedGoals) tidyParts.push(`Filed ${tidy.filedGoals} finished ${tidy.filedGoals === 1 ? 'goal' : 'goals'} as done`)
  if (tidy?.closedWorkspaces) tidyParts.push(`${tidyParts.length ? 'closed' : 'Closed'} ${tidy.closedWorkspaces} quiet ${tidy.closedWorkspaces === 1 ? 'workspace' : 'workspaces'}`)

  return (
    <>
      {workspace.closed ? (
        <p className={cn(LINE, 'mb-1.5')} data-slot="ws-closed">
          <span className={LINE_KEY}>Closed</span>
          {workspace.closed.reason}. Reopen to return it to your active workspaces.
          <button type="button" className={LINK} disabled={updateManager.isPending} onClick={reopen} data-slot="ws-reopen">Reopen</button>
        </p>
      ) : null}
      {workspace.inactive ? (
        <p className={cn(LINE, 'mb-1.5')} data-slot="ws-paused">
          <span className={LINE_KEY}>Paused</span>
          Since {clock(workspace.inactive.since)}: running tasks finish, nothing new starts.
          <button type="button" className={LINK} onClick={() => setActive.mutate({ id: workspace.id, active: true })}>Resume</button>
        </p>
      ) : null}
      {!workspace.closed && tidy && tidyParts.length > 0 ? (
        <p className={cn(LINE, 'mb-1.5 text-meta')} data-slot="ws-tidy-note">
          <span>{tidyParts.join(' and ')}. Reopen any with one click.</span>
          {tidy.filedGoals > 0 ? (
            <Link to={doneGoalsPath(workspace.id)} className={LINK} data-slot="ws-tidy-done">See the done goals</Link>
          ) : null}
          {tidy.closedWorkspaces > 0 ? (
            <button type="button" className={LINK} onClick={() => openClosedWorkspacesSection()} data-slot="ws-tidy-closed">Closed workspaces</button>
          ) : null}
        </p>
      ) : null}
      {goalsFailed ? (
        <p className={cn(LINE, 'mb-1.5')} data-slot="ws-goals-error" role="alert">
          <span className={cn(LINE_KEY, 'text-danger')}>Could not load</span>
          This workspace’s goals did not load, so what changed and what needs you are unknown.
          <button type="button" className={LINK} onClick={() => void goalsQuery.refetch()} data-slot="ws-goals-retry">Try again</button>
        </p>
      ) : null}
      {goalsFailed ? null : <p className={cn(LINE, 'mb-1.5')} data-slot="ws-changed">
        <span className={LINE_KEY}>{seenAt ? `Since you looked at ${clock(seenAt)}` : 'Today'}</span>
        {changes.length ? (
          <>
            <button type="button" className={LINK} aria-expanded={listOpen} onClick={() => setListOpen((open) => !open)} data-slot="ws-changes">
              {changesSentence(changes)}
            </button>
            <button type="button" className="text-meta text-muted-foreground hover:text-foreground max-sm:basis-full max-sm:text-left" onClick={onSeen} data-slot="ws-seen">Mark as seen</button>
          </>
        ) : (
          <span className="text-soft-foreground">nothing new.</span>
        )}
      </p>}
      {listOpen && changes.length ? <ChangeList workspaceId={workspace.id} changes={changes} /> : null}
      {needGoals.length || ownItems.length ? (
        <p className={cn(LINE, 'mb-1.5')} data-slot="ws-needs">
          <span className={cn(LINE_KEY, 'text-pending-strong')}>Needs you</span>
          {needGoals.slice(0, 2).map((goal, index) => (
            <span key={goal.id}>
              <Link to={goalPath(workspace.id, goal.id)} className={LINK}>{goal.title}</Link>
              {index < Math.min(needGoals.length, 2) - 1 ? ',' : ''}
            </span>
          ))}
          {needGoals.length > 2 ? <span className="text-soft-foreground">and {count(needGoals.length - 2, 'more', 'more')}</span> : null}
          {ownItems.length ? (
            <>
              {needGoals.length ? <span aria-hidden="true">·</span> : null}
              {/* Its questions and approvals are answered on Now, filtered to this workspace. */}
              <Link to={workspaceChatPath(workspace.id)} className={LINK}>
                {count(ownItems.length, 'thing')} waiting in the workspace chat
              </Link>
            </>
          ) : null}
        </p>
      ) : goalsFailed ? null : (
        <p className={cn(LINE, 'mb-1.5')} data-slot="ws-needs">
          <b className="font-semibold text-foreground">Nothing needs you.</b>
        </p>
      )}
    </>
  )
}

function ChangeList({ workspaceId, changes }: { workspaceId: string; changes: readonly Change[] }) {
  return (
    <ul data-slot="ws-change-list" className="mb-2 flex flex-col rounded-xl border border-border bg-card py-1">
      {changes.map(({ key, at, goal, task }) => (
        <li key={key}>
          <Link to={newViewTaskPath(task.projectId, task.runId)} className="flex items-center gap-2.5 px-3 py-1.5 text-ui hover:bg-muted">
            <span className="w-14 shrink-0 text-meta text-soft-foreground tabular-nums">{clock(at)}</span>
            <StatusDot tone={STATE_TONE[task.taskState as keyof typeof STATE_TONE] ?? 'neutral'} pulse={task.taskState === 'in_progress'} />
            <span className="min-w-0 flex-1">
              <span className="block truncate">{task.title}</span>
              <span className="block truncate text-meta text-soft-foreground">{goal.title}</span>
            </span>
          </Link>
        </li>
      ))}
      <li className="px-3 pt-1 pb-1.5 text-meta text-soft-foreground">
        Goals keep their own history: <Link to={goalPath(workspaceId, changes[0]!.goal.id)} className={LINK}>open {changes[0]!.goal.title}</Link>
      </li>
    </ul>
  )
}

// ---- the say line -----------------------------------------------------------------------------

type Card =
  | { state: 'open'; text: string; spec: SaySpec; armed?: boolean; adjusting?: boolean; busy?: boolean }
  | { state: 'done'; text: string; result: string; open?: { to: string; label: string } }
  | { state: 'asked'; text: string; askedAt: number; floor: number | null }
  | { state: 'routing'; text: string; reply: Extract<ManagerMessage, { kind: 'assistant' }> }

const KINDS: { kind: SayKind; label: string; icon: ReactNode }[] = [
  { kind: 'goal', label: 'Goal', icon: <TargetIcon className="size-3" aria-hidden="true" /> },
  { kind: 'routine', label: 'Routine', icon: <RepeatIcon className="size-3" aria-hidden="true" /> },
  { kind: 'task', label: 'One-off task', icon: <PlayIcon className="size-3" aria-hidden="true" /> },
  { kind: 'ask', label: 'Just ask', icon: <MessageSquareIcon className="size-3" aria-hidden="true" /> },
]

const QUICK_TASKS = 'Quick tasks'
const NEW_RECURRING_GOAL = '__new_goal__'

function findFittingGoalForSay(goals: readonly GoalSummary[], name: string, prompt: string): GoalSummary | undefined {
  const active = goals.filter((g) => g.status !== 'done' && g.title !== QUICK_TASKS)
  if (active.length === 0) return undefined
  const wordsOf = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^a-z0-9\s]+/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 4),
    )
  const rWords = wordsOf(`${name} ${prompt}`)
  const norm = `${name} ${prompt}`.toLowerCase()
  let best: { goal: GoalSummary; score: number } | undefined
  for (const goal of active) {
    const tWords = wordsOf(goal.title)
    const pWords = wordsOf(goal.purpose ?? '')
    let score = 0
    for (const w of rWords) {
      if (tWords.has(w)) score += 3
      else if (pWords.has(w)) score += 1
    }
    const nt = goal.title.trim().toLowerCase()
    if (nt.length >= 4 && norm.includes(nt)) score += 5
    if (score >= 5 && (!best || score > best.score)) best = { goal, score }
  }
  return best?.goal
}

function SayLine({ workspace, projects }: { workspace: ManagerSummary; projects: readonly SayProject[] }) {
  const [text, setText] = useState('')
  const [card, setCard] = useState<Card | null>(null)
  const [routing, setRouting] = useState(false)
  const firstMessage = useGoalFirstMessage(workspace.id, 'brief')
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [routineGoalId, setRoutineGoalId] = useState<string>(NEW_RECURRING_GOAL)
  const updateManager = useUpdateManager(workspace.id)
  const goals = useGoals(workspace.id).data?.goals
  // Loaded before a question is asked, so its reply is told apart from the chat's history.
  const chat = useManagerChat(workspace.id)

  const ask = async (said: string) => {
    const floor = chat.isSuccess ? (chat.messages.at(-1)?.seq ?? -1) : null
    setCard({ state: 'asked', text: said, askedAt: Date.now(), floor })
    try {
      const result = await sendManagerMessage(workspace.id, said, undefined, undefined, workspace.inactive ? { reactivate: true } : undefined)
      if (result.routing?.kind === 'assistant') showRouted(said, result.routing)
    } catch (error) {
      setCard(null)
      setText(said)
      toast(error instanceof Error ? error.message : 'Could not send it to the workspace.', { tone: 'danger' })
    }
  }

  const showRouted = (said: string, reply: Extract<ManagerMessage, { kind: 'assistant' }>) => {
    const task = reply.sourceTasks?.[0]
    if (task && !reply.ask) {
      setCard({ state: 'done', text: said, result: reply.text.split('\n', 1)[0] ?? '', open: { to: newViewTaskPath(task.projectId, task.runId), label: 'Open task' } })
    } else {
      setCard({ state: 'routing', text: said, reply })
    }
  }

  const submit = async () => {
    const said = text.trim()
    if (!said || routing || firstMessage.busy) return
    setText('')
    const kind = sayKind(said)
    if (kind === 'ask') void ask(said)
    else {
      setRouting(true)
      try {
        const result = await sendManagerMessage(workspace.id, said, undefined, undefined, { routeOnly: true })
        if (result.routing?.kind === 'assistant') {
          showRouted(said, result.routing)
          return
        }
      } catch (error) {
        setText((draft) => draft || said)
        toast(error instanceof Error ? error.message : 'Could not send it to the workspace.', { tone: 'danger' })
        return
      } finally {
        setRouting(false)
      }
      const nextSpec = saySpec(said, kind, projects)
      if (nextSpec.kind === 'routine') {
        const fit = findFittingGoalForSay(goals ?? [], nextSpec.routine.name, nextSpec.routine.prompt)
        setRoutineGoalId(fit?.id ?? NEW_RECURRING_GOAL)
      }
      setCard({ state: 'open', text, spec: nextSpec })
    }
  }

  const answerRouting = async (choice: string) => {
    if (card?.state !== 'routing' || routing) return 'This question is being answered.'
    setRouting(true)
    try {
      const result = await sendManagerMessage(workspace.id, choice, undefined, card.reply.id)
      if (result.routing?.kind === 'assistant') showRouted(card.text, result.routing)
      return undefined
    } catch (error) {
      return error instanceof Error ? error.message : 'Could not send your choice.'
    } finally {
      setRouting(false)
    }
  }

  const setOpen = (patch: Partial<Extract<Card, { state: 'open' }>>) =>
    setCard((current) => (current?.state === 'open' ? { ...current, ...patch } : current))

  const refreshGoals = () => queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(workspace.id) })

  const finishGoal = (goal: { goalId: string; title: string; text: string }) => {
    setCard({
      state: 'done',
      text: goal.text,
      result: `Started the goal “${goal.title}”. It has its own chat now.`,
      open: { to: goalPath(workspace.id, goal.goalId), label: 'Open' },
    })
  }

  const confirmPreview = async () => {
    if (card?.state !== 'open' || card.busy || firstMessage.busy || firstMessage.pending) return
    const { spec } = card
    const said = card.text.trim()
    if (spec.kind === 'routine' && !card.armed) {
      setOpen({ armed: true })
      return
    }
    setOpen({ busy: true })
    try {
      if (spec.kind === 'goal') {
        const delivered = await firstMessage.start({
          input: { title: spec.goal.title, kind: spec.goal.kind, purpose: said },
          text: card.text,
        })
        if (delivered) finishGoal(delivered)
      } else if (spec.kind === 'routine') {
        // The list is replaced whole: build on the server's jobs, not this render's, so a job added meanwhile stays.
        const current = (await getManagers()).managers.find((manager) => manager.id === workspace.id)?.jobs ?? workspace.jobs
        const prevIds = new Set(current.map((j) => j.id))
        const jobs = current.map(({ id, name, prompt, everyMinutes, enabled }) => ({ id, name, prompt, everyMinutes, enabled }))
        const updated = await updateManager.mutateAsync({ jobs: [...jobs, { name: spec.routine.name, prompt: spec.routine.prompt, everyMinutes: spec.routine.everyMinutes, enabled: true }] })
        const addedJob = updated.jobs.find((j) => !prevIds.has(j.id)) ?? updated.jobs.at(-1)
        const existingGoal = routineGoalId !== NEW_RECURRING_GOAL ? goals?.find((g) => g.id === routineGoalId && g.status !== 'done') : undefined
        const targetGoal = existingGoal ?? (await createGoal(workspace.id, {
          title: spec.routine.name,
          kind: 'ongoing',
          purpose: `Runs “${spec.routine.name}” and keeps its results in one place.`,
        })).goal
        if (addedJob) {
          await linkRoutineToGoal(workspace.id, targetGoal.id, { kind: 'manager-job', jobId: addedJob.id }).catch(() => undefined)
        }
        await refreshGoals()
        const when = INTERVALS.find((interval) => interval.minutes === spec.routine.everyMinutes)?.label ?? spec.routine.when
        setCard({
          state: 'done',
          text: said,
          result: existingGoal
            ? `Added the routine “${spec.routine.name}” to “${targetGoal.title}”, on. ${when}.`
            : `Started the recurring goal “${targetGoal.title}” with this routine, on. ${when}.`,
          open: { to: goalPath(workspace.id, targetGoal.id), label: 'Open goal' },
        })
      } else if (spec.kind === 'task') {
        const projectId = spec.task.projectId
        if (!projectId) throw new Error('This workspace has no project to run a task in.')
        // The workspace's own task route: the task runs on the workspace's accounts, not the project default.
        const created = await createWorkspaceTask(workspace.id, { projectId, workflow: spec.task.workflow, task: said })
        const run = { id: created.runId }
        // The run exists now: a failure to file it must not offer a retry that starts a second one.
        let filed = false
        try {
          const quick = goals?.find((goal) => goal.title === QUICK_TASKS && goal.status !== 'done')
            ?? (await createGoal(workspace.id, { title: QUICK_TASKS, kind: 'ongoing', purpose: 'Small one-off tasks you asked for.' })).goal
          if (run) await linkTaskToGoal(workspace.id, quick.id, { projectId, runId: run.id })
          filed = true
        } catch {
          // Reported in the result line below.
        }
        await refreshGoals()
        const project = projects.find((candidate) => candidate.id === projectId)?.name ?? projectId
        setCard({
          state: 'done',
          text: said,
          result: filed
            ? `Started the task “${spec.task.title}” in ${project}, filed under ${QUICK_TASKS}.`
            : `Started the task “${spec.task.title}” in ${project}. It could not be filed under ${QUICK_TASKS}.`,
          ...(run ? { open: { to: newViewTaskPath(projectId, run.id), label: 'Open' } } : {}),
        })
      }
    } catch (error) {
      setOpen({ busy: false, armed: false })
      toast(error instanceof Error ? error.message : 'That did not work. Try again.', { tone: 'danger' })
    }
  }

  const switchKind = (kind: SayKind) => {
    if (card?.state !== 'open') return
    if (kind === 'ask') void ask(card.text.trim())
    else {
      const nextSpec = saySpec(card.text.trim(), kind, projects)
      if (nextSpec.kind === 'routine') {
        const fit = findFittingGoalForSay(goals ?? [], nextSpec.routine.name, nextSpec.routine.prompt)
        setRoutineGoalId(fit?.id ?? NEW_RECURRING_GOAL)
      }
      setCard({ state: 'open', text: card.text, spec: nextSpec })
    }
  }

  const adjust = () => {
    if (card?.state !== 'open') return
    if (card.spec.kind === 'goal') {
      const query = new URLSearchParams({ title: card.spec.goal.title, kind: card.spec.goal.kind, purpose: card.text })
      navigate(`${newGoalPath(workspace.id)}?${query}`)
      return
    }
    setOpen({ adjusting: !card.adjusting, armed: false })
  }

  const suggestions = useMemo(() => saySuggestions(goals ?? [], projects, [QUICK_TASKS]), [goals, projects])
  const showExamples = !text && !card && suggestions.length > 0

  if (firstMessage.pending) {
    return (
      <div data-slot="ws-say" className="mt-3">
        <GoalFirstMessageRecovery
          message={firstMessage.pending}
          busy={firstMessage.busy}
          onRetry={async () => {
            const delivered = await firstMessage.retry()
            if (delivered) finishGoal(delivered)
          }}
        />
      </div>
    )
  }

  return (
    <div data-slot="ws-say" className="mt-3">
      <div className="rounded-[14px] border border-border bg-card focus-within:border-primary/55">
        <textarea
          id="ws-say-input"
          rows={2}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void submit()
            }
          }}
          aria-label="Say what you want"
          placeholder="Say what you want: something to get done, something to do regularly, or a question"
          className="block w-full resize-none border-0 bg-transparent px-4 pt-3 pb-1 text-lead leading-normal text-foreground outline-none placeholder:text-soft-foreground"
        />
        <div className="flex items-center gap-2.5 px-2.5 pt-1.5 pb-2">
          <span className="flex min-w-0 items-center gap-1.5 text-meta text-soft-foreground">
            <SparklesIcon className="size-3 shrink-0" aria-hidden="true" />
            <span className="truncate">{routing ? 'Checking where this goes…' : 'Existing tasks get your instruction directly. New work comes back as a preview.'}</span>
          </span>
          <span className="flex-1" />
          <Button asChild variant="ghost" size="sm">
            <Link to={newGoalPath(workspace.id)} data-slot="ws-new-goal" className="whitespace-nowrap">New goal page</Link>
          </Button>
          <Button size="icon-sm" aria-label="Send" onClick={() => void submit()} disabled={!text.trim() || routing || firstMessage.busy}>
            <SendIcon aria-hidden="true" />
          </Button>
        </div>
      </div>
      <LatestInChat workspace={workspace} />
      <WorkspaceHint workspace={workspace} />
      {showExamples ? (
        <p className="mt-2 flex flex-wrap gap-1.5" data-slot="ws-say-examples">
          {suggestions.map((example) => (
            <button
              key={example}
              type="button"
              className="rounded-full border border-border px-2.5 py-1 text-meta text-muted-foreground hover:bg-muted hover:text-foreground"
              onClick={() => {
                setText(example)
                document.getElementById('ws-say-input')?.focus()
              }}
            >
              {example}
            </button>
          ))}
        </p>
      ) : null}
      {card ? (
        <div className="mt-2.5 flex flex-col gap-1.5" data-slot="ws-say-thread">
          <p className="self-end rounded-xl bg-muted px-3 py-1.5 text-ui">{card.text}</p>
          {card.state === 'open' ? (
            <PreviewCard
              card={card}
              projects={projects}
              goals={goals ?? []}
              routineGoalId={routineGoalId}
              onRoutineGoalChange={setRoutineGoalId}
              onKind={switchKind}
              onConfirm={() => void confirmPreview()}
              onAdjust={adjust}
              onDrop={() => setCard(null)}
              onChange={(spec) => setOpen({ spec })}
            />
          ) : card.state === 'done' ? (
            <div className="flex items-center gap-2 rounded-xl border border-border bg-card px-3 py-2 text-ui text-muted-foreground" data-slot="ws-say-done">
              <CheckCircle2Icon className="size-3.5 shrink-0 text-success" aria-hidden="true" />
              <span className="flex-1">{card.result}</span>
              {card.open ? (
                <Link to={card.open.to} className="inline-flex items-center gap-0.5 text-meta font-semibold text-foreground hover:underline">
                  {card.open.label}
                  <ChevronRightIcon className="size-3" aria-hidden="true" />
                </Link>
              ) : null}
            </div>
          ) : card.state === 'routing' ? (
            card.reply.ask ? (
              <AskForm
                key={card.reply.id}
                ask={{ id: card.reply.id, questions: card.reply.ask.questions }}
                ownerId={workspace.id}
                delivery={{ mode: 'live', isPending: routing, send: answerRouting }}
                asker={workspace.name}
                composerBelow={false}
              />
            ) : <p className="rounded-xl border border-border bg-card px-3 py-2 text-ui">{card.reply.text}</p>
          ) : (
            <AskReply key={card.askedAt} workspaceId={workspace.id} text={card.text} floor={card.floor} />
          )}
        </div>
      ) : null}
    </div>
  )
}

function PreviewCard({
  card,
  projects,
  goals,
  routineGoalId,
  onRoutineGoalChange,
  onKind,
  onConfirm,
  onAdjust,
  onDrop,
  onChange,
}: {
  card: Extract<Card, { state: 'open' }>
  projects: readonly SayProject[]
  goals: readonly GoalSummary[]
  routineGoalId: string
  onRoutineGoalChange: (goalId: string) => void
  onKind: (kind: SayKind) => void
  onConfirm: () => void
  onAdjust: () => void
  onDrop: () => void
  onChange: (spec: SaySpec) => void
}) {
  const { spec } = card
  const projectName = (id: string | null) => projects.find((project) => project.id === id)?.name ?? id ?? 'no project'
  const activeGoals = goals.filter((g) => g.status !== 'done' && g.title !== QUICK_TASKS)
  const chosenGoal = routineGoalId !== NEW_RECURRING_GOAL ? activeGoals.find((g) => g.id === routineGoalId) : undefined
  let title = ''
  let body: ReactNode = null
  let yes = ''
  if (spec.kind === 'goal') {
    title = spec.goal.title
    body = `${spec.goal.kind === 'ongoing' ? 'Recurring' : 'One-off'} goal, with its own chat, tasks and routines. Its manager plans the first step and asks you when it needs to.`
    yes = 'Start goal'
  } else if (spec.kind === 'routine') {
    title = chosenGoal ? `${spec.routine.name} (in “${chosenGoal.title}”)` : spec.routine.name
    const when = INTERVALS.find((interval) => interval.minutes === spec.routine.everyMinutes)?.label ?? spec.routine.when
    body = chosenGoal
      ? `${when}, the workspace’s manager does this and reports in its chat. Routines always live inside a goal — this fits “${chosenGoal.title}”.`
      : `${when}, the workspace’s manager does this and reports in its chat. Routines always live inside a goal, so it starts a recurring goal of its own.`
    yes = card.armed ? 'Press again to turn it on' : chosenGoal ? `Add to “${chosenGoal.title}”` : 'Start a recurring goal'
  } else if (spec.kind === 'task') {
    title = spec.task.title
    body = (
      <>
        One task, <span className="font-mono">{spec.task.workflow}</span> in <span className="font-mono">{projectName(spec.task.projectId)}</span>, filed under {QUICK_TASKS}. It ends at review, as usual.
      </>
    )
    yes = 'Start task'
  }
  const field = 'h-8 rounded-md border border-border bg-background px-2 text-ui'
  return (
    <div data-slot="ws-say-card" className="rounded-xl border border-border bg-card px-3 py-2.5 text-ui">
      <p className="mb-1.5 text-meta text-soft-foreground">I’d make this a</p>
      <div role="radiogroup" aria-label="Make it a" className="mb-2 inline-flex flex-wrap rounded-lg border border-border p-0.5">
        {KINDS.map(({ kind, label, icon }) => (
          <button
            key={kind}
            type="button"
            role="radio"
            aria-checked={spec.kind === kind}
            onClick={() => onKind(kind)}
            className={cn('inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-meta', spec.kind === kind ? 'bg-muted font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground')}
          >
            {icon}
            {label}
          </button>
        ))}
      </div>
      <p className="mb-0.5 font-semibold">{title}</p>
      <p className="mb-2.5 text-meta text-muted-foreground">{body}</p>
      {card.adjusting && spec.kind === 'routine' ? (
        <div className="mb-2.5 flex flex-wrap items-center gap-2">
          <input
            aria-label="Routine name"
            className={cn(field, 'min-w-0 flex-1')}
            value={spec.routine.name}
            maxLength={80}
            onChange={(event) => onChange({ ...spec, routine: { ...spec.routine, name: event.target.value } })}
          />
          <Select value={String(spec.routine.everyMinutes)} onValueChange={(value) => onChange({ ...spec, routine: { ...spec.routine, everyMinutes: Number(value) } })}>
            <SelectTrigger aria-label="How often" size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(INTERVALS.some((interval) => interval.minutes === spec.routine.everyMinutes) ? INTERVALS : [{ minutes: spec.routine.everyMinutes, label: spec.routine.when }, ...INTERVALS]).map((interval) => (
                <SelectItem key={interval.minutes} value={String(interval.minutes)}>{interval.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={routineGoalId} onValueChange={onRoutineGoalChange}>
            <SelectTrigger aria-label="Goal for routine" size="sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {activeGoals.map((g) => (
                <SelectItem key={g.id} value={g.id}>{g.title}</SelectItem>
              ))}
              <SelectItem value={NEW_RECURRING_GOAL}>A new recurring goal for it</SelectItem>
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {card.adjusting && spec.kind === 'task' && projects.length > 1 ? (
        <div className="mb-2.5 flex items-center gap-2">
          <label className="text-meta text-muted-foreground" htmlFor="ws-say-project">Project</label>
          <Select value={spec.task.projectId ?? undefined} onValueChange={(value) => onChange({ ...spec, task: { ...spec.task, projectId: value } })}>
            <SelectTrigger id="ws-say-project" size="sm">
              <SelectValue placeholder="Pick a project" />
            </SelectTrigger>
            <SelectContent>
              {projects.map((project) => <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={card.armed ? 'contrast' : 'primary'} onClick={onConfirm} disabled={card.busy || (spec.kind === 'routine' && !spec.routine.name.trim()) || (spec.kind === 'task' && !spec.task.projectId)} data-slot="ws-say-yes">
          {yes}
        </Button>
        <Button size="sm" variant="ghost" onClick={onAdjust} data-slot="ws-say-adjust">{card.adjusting ? 'Done adjusting' : 'Adjust'}</Button>
        <button type="button" className="text-meta text-muted-foreground hover:text-foreground" onClick={onDrop}>Not now</button>
      </div>
    </div>
  )
}

/** A question goes to the workspace's manager; its answer shows here, in place, and in the chat. */
function AskReply({ workspaceId, text, floor }: { workspaceId: string; text: string; floor: number | null }) {
  const { messages } = useManagerChat(workspaceId)
  const replyText = askReplyText(messages, text, floor)
  return (
    <div data-slot="ws-say-reply" className="rounded-xl border border-border bg-card px-3 py-2.5 text-ui">
      {replyText ? (
        <Markdown>{replyText}</Markdown>
      ) : (
        <p className="text-muted-foreground">Asking the workspace…</p>
      )}
      <Link to={workspaceChatPath(workspaceId)} className="mt-1.5 inline-flex items-center gap-0.5 text-meta text-muted-foreground hover:text-foreground">
        Continue in chat
        <ChevronRightIcon className="size-3" aria-hidden="true" />
      </Link>
    </div>
  )
}

/**
 * What the quiet line under the say line says (prototype 1e5fb8a0d): only while the chat waits on the
 * user. An open question reads "Asks you in chat"; otherwise the newest unseen line, in plain words.
 */
export function latestChatLine(
  messages: readonly { kind: string; text?: string }[],
  workspace: Pick<ManagerSummary, 'unread' | 'pendingQuestions'>,
): { kind: 'asks' } | { kind: 'line'; text: string } | null {
  if (workspace.pendingQuestions > 0) return { kind: 'asks' }
  if (workspace.unread === 0) return null
  const last = [...messages].reverse().find((message) => message.kind !== 'user' && typeof message.text === 'string' && message.text.trim())
  const plain = (last?.text ?? '').replace(/\[\[[^\]]*\]\]/g, '').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim()
  if (!plain) return null
  return { kind: 'line', text: plain.length > 90 ? `${plain.slice(0, 89).trimEnd()}…` : plain }
}

/** One quiet line under the say line while the workspace chat waits on the user, with a way there. */
function LatestInChat({ workspace }: { workspace: ManagerSummary }) {
  const { messages } = useManagerChat(workspace.id)
  const line = latestChatLine(messages, workspace)
  if (!line) return null
  return (
    <p data-slot="ws-latest-chat" className="mt-2 flex min-w-0 items-center gap-1.5 text-meta text-soft-foreground">
      {line.kind === 'asks' ? (
        <span className="shrink-0 text-muted-foreground">Asks you in chat</span>
      ) : (
        <>
          <span className="shrink-0">Latest in chat:</span>
          <span className="min-w-0 truncate text-muted-foreground">{line.text}</span>
        </>
      )}
      <span aria-hidden="true">·</span>
      <Link to={workspaceChatPath(workspace.id)} className="shrink-0 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">Open chat</Link>
    </p>
  )
}

type ChatLine = { kind: string; seq: number; text?: string }

/**
 * The reply to the question `text`. `floor` is the chat's last seq when it was asked, so an earlier
 * identical question is not this one; asked before the chat loaded (null), the newest match is.
 */
export function askReplyText(messages: readonly ChatLine[], text: string, floor: number | null): string {
  const asked = messages.filter((message) => message.kind === 'user' && message.text === text)
  const mine = floor === null ? asked.at(-1) : asked.find((message) => message.seq > floor)
  const reply = mine ? messages.find((message) => message.kind === 'assistant' && message.seq > mine.seq) : undefined
  return reply?.text ?? ''
}

// ---- settings chips ---------------------------------------------------------------------------

const MERGES = { card: 'as a card', chip: 'as a chip', off: 'don’t propose' } as const
const NOTIFY = { decisions: 'decisions', everything: 'everything', off: 'off' } as const

function SettingsRow({ workspace }: { workspace: ManagerSummary }) {
  const settings = workspaceSettingsPath(workspace.id)
  const agent = workspace.activeAgent
    ? 'on backup'
    : (PROVIDER_LABELS as Record<string, string>)[workspace.runner ?? 'claude'] ?? workspace.runner ?? 'Claude Code'
  // The read model counts the projects' automations beside the manager's jobs; jobs alone until it loads.
  const readModel = useWorkspaceRoutines(workspace.id).data?.routines
  const routines = readModel ? readModel.filter((routine) => routine.enabled).length : workspace.jobs.filter((job) => job.enabled).length
  const chip = 'inline-flex items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-meta text-foreground hover:bg-muted'
  const item = (to: string, label: string, value: ReactNode, slot: string, warn = false) => (
    <Link to={to} className={cn(chip, warn && 'border-pending/45 text-pending-strong')} data-slot={slot}>
      <span className="text-soft-foreground">{label}</span>
      {value}
    </Link>
  )
  return (
    <div data-slot="ws-settings-row" className="mt-[18px] flex flex-wrap gap-1.5 border-t border-border pt-3.5">
      {item(`${settings}#projects`, 'Projects', workspace.projects === 'all' ? 'all' : workspace.connectedProjectIds.length, 'ws-set-projects')}
      {item(`${settings}#agent`, 'Agent', agent, 'ws-set-agent', Boolean(workspace.activeAgent))}
      {item(`${settings}#merges`, 'Merges', MERGES[workspace.mergeProposals ?? 'card'], 'ws-set-merges')}
      {item(`${settings}#notify`, 'Notify', NOTIFY[workspace.notifyMode ?? 'decisions'], 'ws-set-notify')}
      {routines ? item(routinesPath(workspace.id), 'Routines', routines, 'ws-set-routines') : null}
      <Link to={settings} className={chip} data-slot="ws-set-all">
        <SettingsIcon className="size-3" aria-hidden="true" />
        All settings
      </Link>
    </div>
  )
}
