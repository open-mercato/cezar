import { useQueryClient } from '@tanstack/react-query'
import { CheckCircle2Icon, ChevronRightIcon, MessageSquareIcon, PlayIcon, RepeatIcon, SendIcon, SettingsIcon, SparklesIcon, TargetIcon } from 'lucide-react'
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'

import { newViewRunKeys, useBriefRuns } from '@/api/new-view-runs'
import { cez, runManagerJobNow, unwrap } from '@/api/client'
import { useAttention } from '@/api/attention'
import { createGoal, goalQueryKeys, linkRoutineToGoal, linkTaskToGoal, useGoals, type GoalSummary } from '@/api/goals'
import { createWorkspaceTask, getManagerMessages, getManagers, sendManagerMessage, useManagerChat, useSetManagerActive, useUpdateManager } from '@/api/managers'
import { useProjects } from '@/api/queries'
import { StatusDot, type StatusDotTone } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/toaster'
import { inlineReferenceText } from '@/lib/managers'
import { PROVIDER_LABELS } from '@/lib/provider-auth-alert'
import { cn } from '@/lib/utils'
import { Markdown } from '@/routes/task-thread/markdown'
import { AskForm } from '@/routes/task-thread/ask-card'
import type { BriefChange, BriefFailedRoutine, BriefHintRun, BriefRoutineChange, BriefRunsResponse, ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'

import { GoalFirstMessageRecovery, useGoalFirstMessage } from './goal-first-message'
import { nowItemHref } from './now-decision-target'
import { openClosedWorkspacesSection } from './new-view-sidebar'
import { doneGoalsPath, goalDecisionPath, goalPath, goalTaskPath, newGoalPath, newViewTaskPath, routinePath, routinesPath, type NewGoalDraftState, workspaceChatPath, workspaceSettingsPath } from './paths'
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
  const [storedSeenAt, markSeen] = useSeenAt(workspace.id)
  const seenAt = storedSeenAt && Number.isFinite(Date.parse(storedSeenAt)) ? new Date(storedSeenAt).toISOString() : null
  const brief = useBriefRuns(workspace.id, seenAt ?? startOfToday())
  return (
    <div data-slot="workspace-brief" className="flex flex-col gap-0.5">
      <StatusLines workspace={workspace} brief={brief} seenAt={seenAt} markSeen={markSeen} />
      <SayLine key={workspace.id} workspace={workspace} projects={projects} candidates={brief.data?.candidates} />
      <SettingsRow workspace={workspace} enabledRoutineCount={brief.data?.enabledRoutineCount} />
    </div>
  )
}

// ---- the two lines ----------------------------------------------------------------------------

function startOfToday(): string {
  const day = new Date()
  day.setHours(0, 0, 0, 0)
  return day.toISOString()
}

const count = (n: number, one: string, many = `${one}s`) => `${n === 1 ? 'one' : n === 2 ? 'two' : n === 3 ? 'three' : String(n)} ${n === 1 ? one : many}`

/** "Two tasks finished, one ready for you, one failed" (prototype `changesLine`). */
export function changesSentence(counts: BriefRunsResponse['changeCounts']): string {
  const n = (state: keyof typeof counts) => counts[state]
  const parts: string[] = []
  if (n('landed')) parts.push(`${count(n('landed'), 'change')} landed`)
  if (n('done')) parts.push(`${count(n('done'), 'task')} finished`)
  if (n('waiting_on_you')) parts.push(`${count(n('waiting_on_you'), 'ready', 'ready')} for you`)
  if (n('failed')) parts.push(`${count(n('failed'), 'failed', 'failed')}`)
  if (n('in_progress')) parts.push(`${count(n('in_progress'), 'in progress', 'in progress')}`)
  if (n('routine')) parts.push(`routines reported ${n('routine') === 1 ? 'once' : `${n('routine')} times`}`)
  const text = parts.join(', ')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

const STATE_TONE = { landed: 'success', done: 'success', waiting_on_you: 'pending', failed: 'danger', in_progress: 'violet' } as const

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

function StatusLines({ workspace, brief, seenAt, markSeen }: {
  workspace: ManagerSummary
  brief: ReturnType<typeof useBriefRuns>
  seenAt: string | null
  markSeen: (at: string) => void
}) {
  const goalsQuery = useGoals(workspace.id)
  const goals = goalsQuery.data?.goals
  // A failed load must not read as "Nothing needs you" (an empty list); a failed refetch keeps the list.
  const goalsFailed = goalsQuery.isError && !goalsQuery.data
  const changes = brief.data?.changes ?? []
  const counts = brief.data?.changeCounts
  const changeCount = counts ? Object.values(counts).reduce((sum, total) => sum + total, 0) : 0
  const [listOpen, setListOpen] = useState(false)
  const [decisionsOpen, setDecisionsOpen] = useState(false)
  const attention = useAttention()
  const taskGoals = useMemo(() => {
    const byTask = new Map<string, GoalSummary>()
    for (const goal of goals ?? []) {
      const checklistTasks = (goal.checklist?.mine ?? []).flatMap(({ task }) => task ? [task] : [])
      for (const ref of [...goal.taskRefs, ...checklistTasks]) {
        const key = `${ref.projectId}/${ref.runId}`
        const current = byTask.get(key)
        if (!current || (current.status === 'done' && goal.status !== 'done')) byTask.set(key, goal)
      }
    }
    return byTask
  }, [goals])
  const workspaceDecisions = (attention.data?.items ?? []).flatMap((item) => {
    if (item.settled || item.kind === 'failed' || item.kind === 'message') return []
    const { projectId, runId } = item
    const goal = projectId && runId ? taskGoals.get(`${projectId}/${runId}`) : undefined
    if (!goal && item.managerId !== workspace.id) return []
    const to = goal && projectId && runId
      ? goalTaskPath(workspace.id, goal.id, projectId, runId, item.kind === 'review' ? 'changes' : undefined) + (item.kind === 'question' ? '#ask' : item.kind === 'task' ? '#reply' : '')
      : nowItemHref(item)
    const goalTitle = goal?.title ?? goals?.find((candidate) => candidate.id === item.goalId)?.title
    return [{ key: item.key, title: inlineReferenceText(item.title), context: goalTitle ?? item.detail ?? 'Workspace chat', to, at: item.since }]
  })
  const goalDecisions = brief.data?.goalDecisions ?? []
  const pending = [
    ...workspaceDecisions,
    ...goalDecisions.map(({ goalId, goalTitle, messageId, title, at }) => ({
      key: `goal:${goalId}/${messageId}`, title: inlineReferenceText(title), context: goalTitle, to: goalDecisionPath(workspace.id, goalId, messageId), at,
    })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  const failures = brief.data?.failedRoutines ?? []
  const deciding = attention.isPending || goalsQuery.isPending || brief.isPending
  const incomplete = goalsFailed || (attention.isError && !attention.data) || (brief.isError && !brief.data)
  const setActive = useSetManagerActive()
  const updateManager = useUpdateManager(workspace.id)
  const tidy = brief.data?.tidy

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
          This workspace’s goals did not load. Some task questions may be missing.
          <button type="button" className={LINK} onClick={() => void goalsQuery.refetch()} data-slot="ws-goals-retry">Try again</button>
        </p>
      ) : null}
      <p className={cn(LINE, 'mb-1.5')} data-slot="ws-changed">
        <span className={LINE_KEY}>{seenAt ? `Since you looked at ${clock(seenAt)}` : 'Today'}</span>
        {brief.isError && !brief.data ? (
          <span role="alert">Changes did not load. <button type="button" className={LINK} onClick={() => void brief.refetch()}>Try again</button></span>
        ) : brief.isPending ? (
          <span className="text-soft-foreground">Checking for changes…</span>
        ) : counts && changes.length ? (
          <>
            <button type="button" className={LINK} aria-expanded={listOpen} onClick={() => setListOpen((open) => !open)} data-slot="ws-changes">
              {changesSentence(counts)}
            </button>
            <button type="button" className="text-meta text-muted-foreground hover:text-foreground max-sm:basis-full max-sm:text-left" onClick={onSeen} data-slot="ws-seen">Mark as seen</button>
          </>
        ) : (
          <span className="text-soft-foreground">nothing new.</span>
        )}
      </p>
      {listOpen && changes.length ? <ChangeList workspaceId={workspace.id} changes={changes} total={changeCount} /> : null}
      {pending.length || failures.length ? (
        <section className="mb-1.5" data-slot="ws-needs" aria-label="Needs you">
          <h2 className="mb-1 text-meta text-pending-strong">Needs you</h2>
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {(decisionsOpen ? pending : pending.slice(0, 8)).map(({ key, title, context, to }) => (
              <li key={key}>
                <Link to={to} className="flex items-center gap-2.5 px-3 py-1.5 text-ui hover:bg-muted">
                  <StatusDot tone="pending" />
                  <span className="min-w-0 flex-1 break-words">
                    <span className="block">{title}</span>
                    <span className="block text-meta text-soft-foreground">{context}</span>
                  </span>
                  <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                </Link>
              </li>
            ))}
            {failures.map((failure) => <FailedRoutineRow key={`${failure.routineId}/${failure.runId}`} workspace={workspace} failure={failure} />)}
          </ul>
          <div className="flex flex-wrap gap-x-3 text-meta text-soft-foreground">
            {pending.length > 8 ? <button type="button" className={LINK} aria-expanded={decisionsOpen} onClick={() => setDecisionsOpen((open) => !open)}>{decisionsOpen ? 'Show fewer decisions' : `Show ${pending.length - 8} more decisions`}</button> : null}
            {decisionsOpen && (brief.data?.goalDecisionCount ?? 0) > goalDecisions.length ? <span>Showing the latest {goalDecisions.length} of {brief.data?.goalDecisionCount} goal decisions.</span> : null}
            {(brief.data?.failedRoutineCount ?? 0) > failures.length ? <Link to={routinesPath(workspace.id)} className={LINK}>See all {brief.data?.failedRoutineCount} failed routines</Link> : null}
          </div>
        </section>
      ) : !incomplete && !deciding ? (
        <p className={cn(LINE, 'mb-1.5')} data-slot="ws-needs">
          <b className="font-semibold text-foreground">Nothing needs you.</b>
        </p>
      ) : null}
      {attention.isError && !attention.data ? (
        <p className={LINE} role="alert">Decisions did not load. <button type="button" className={LINK} onClick={() => void attention.refetch()}>Retry decisions</button></p>
      ) : null}
    </>
  )
}

const ROUTINE_OUTCOME = { done: 'Completed', failed: 'Failed', cancelled: 'Cancelled' } as const
const ROUTINE_TONE = { done: 'success', failed: 'danger', cancelled: 'neutral' } as const
const TASK_OUTCOME = { landed: 'Landed', done: 'Finished', failed: 'Failed', waiting_on_you: 'Ready for you', in_progress: 'In progress' } as const

function routineRunPath(workspaceId: string, change: BriefRoutineChange): string {
  const dest = change.destination
  if (dest.kind === 'task' && dest.projectId && dest.runId) {
    return change.goalId ? goalTaskPath(workspaceId, change.goalId, dest.projectId, dest.runId) : newViewTaskPath(dest.projectId, dest.runId)
  }
  if (dest.kind === 'message' && dest.goalId && dest.messageId) {
    return `${goalPath(workspaceId, dest.goalId)}#message-${encodeURIComponent(dest.messageId)}`
  }
  return routinePath(workspaceId, change.routineId)
}

function FailedRoutineRow({ workspace, failure }: { workspace: ManagerSummary; failure: BriefFailedRoutine }) {
  const queryClient = useQueryClient()
  const [status, setStatus] = useState<{ text: string; error?: boolean }>()
  const locked = useRef(false)
  const rerun = async () => {
    if (locked.current || !failure.canRerun || workspace.closed || workspace.inactive) return
    locked.current = true
    setStatus({ text: 'Starting…' })
    try {
      const source = failure.source
      let queued = false
      if (source.kind === 'manager-job') {
        queued = (await runManagerJobNow(source.managerId, source.jobId)).queued
      } else {
        const param = { projectId: source.projectId, id: encodeURIComponent(source.automationId) }
        const automation = cez.api.v1.p[':projectId'].automations[':id']
        if (source.automationKind === 'schedule') await unwrap(await automation.run.$post({ param, query: {} }), '/automations/:id/run')
        else await unwrap(await automation.check.$post({ param, json: { mode: 'execute' } }), '/automations/:id/check')
      }
      setStatus({ text: queued ? 'Queued' : 'Started' })
      void queryClient.invalidateQueries({ queryKey: newViewRunKeys.briefWorkspace(workspace.id) })
      void queryClient.invalidateQueries({ queryKey: newViewRunKeys.now })
      void queryClient.invalidateQueries({ queryKey: goalQueryKeys.routines(workspace.id) })
    } catch (error) {
      locked.current = false
      setStatus({ text: error instanceof Error ? error.message : 'Could not start the routine.', error: true })
    }
  }
  return (
    <li className="flex items-start gap-2.5 px-3 py-1.5 text-ui">
      <StatusDot tone="danger" className="mt-1.5" />
      <div className="min-w-0 flex-1 break-words">
        <Link to={routinePath(workspace.id, failure.routineId)} className={LINK}>{failure.name}</Link>
        <p className="text-meta text-soft-foreground">{inlineReferenceText(failure.summary)}</p>
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-meta">
          <Link to={routineRunPath(workspace.id, failure)} className={LINK}>Open failed run</Link>
          {failure.canRerun && !workspace.closed && !workspace.inactive ? <button type="button" className={cn(LINK, 'disabled:opacity-50')} disabled={status !== undefined && !status.error} onClick={() => void rerun()}>Rerun</button> : null}
          {status ? <span role={status.error ? 'alert' : 'status'} className={status.error ? 'text-danger' : 'text-muted-foreground'}>{status.text}</span> : null}
        </div>
      </div>
    </li>
  )
}

function ChangeList({ workspaceId, changes, total }: { workspaceId: string; changes: readonly BriefChange[]; total: number }) {
  const row = (key: string, to: string, at: string, tone: StatusDotTone, title: string, detail: string) => (
    <li key={key}>
      <Link to={to} className="flex items-center gap-2.5 px-3 py-1.5 text-ui hover:bg-muted">
        <span className="w-14 shrink-0 text-meta text-soft-foreground tabular-nums">{clock(at)}</span>
        <StatusDot tone={tone} />
        <span className="min-w-0 flex-1 break-words">
          <span className="block">{title}</span>
          <span className="block text-meta text-soft-foreground">{detail}</span>
        </span>
      </Link>
    </li>
  )
  return (
    <ul data-slot="ws-change-list" className="mb-2 flex flex-col rounded-xl border border-border bg-card py-1">
      {changes.map((change) => {
        if (change.kind === 'routine') {
          return row(`${change.routineId}/${change.runId}`, routineRunPath(workspaceId, change), change.at, ROUTINE_TONE[change.outcome], change.name,
            [ROUTINE_OUTCOME[change.outcome], inlineReferenceText(change.summary)].filter(Boolean).join(' · '))
        }
        const { projectId, runId, at, goalId, goalTitle, title, taskState, prNumber } = change
        const to = goalId ? goalTaskPath(workspaceId, goalId, projectId, runId) : newViewTaskPath(projectId, runId)
        return row(`${projectId}/${runId}`, to, at, STATE_TONE[taskState], title,
          [TASK_OUTCOME[taskState], prNumber === undefined ? undefined : `PR #${prNumber}`, goalTitle ?? projectId].filter(Boolean).join(' · '))
      })}
      {total > changes.length ? <li className="px-3 py-1 text-meta text-soft-foreground">Showing the latest {changes.length} of {total} changes.</li> : null}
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

function SayLine({ workspace, projects, candidates }: { workspace: ManagerSummary; projects: readonly SayProject[]; candidates: readonly BriefHintRun[] | undefined }) {
  const [text, setText] = useState('')
  const [card, setCard] = useState<Card | null>(null)
  const [routing, setRouting] = useState(false)
  const firstMessage = useGoalFirstMessage(workspace.id, 'brief')
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [routineGoalId, setRoutineGoalId] = useState<string>(NEW_RECURRING_GOAL)
  const updateManager = useUpdateManager(workspace.id)
  const goals = useGoals(workspace.id).data?.goals
  // Only an unseen reply or an active question needs the workspace's recent transcript.
  const chat = useManagerChat(workspace.id, (workspace.unread > 0 && workspace.pendingQuestions === 0) || card?.state === 'asked')

  const ask = async (said: string) => {
    const floor = chat.isSuccess
      ? chat.messages.at(-1)?.seq ?? -1
      : await getManagerMessages(workspace.id, undefined, { limit: 1 })
        .then((response) => response.messages.at(-1)?.seq ?? -1, () => null)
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
      const to = reply.routedGoal
        ? goalTaskPath(reply.routedGoal.workspaceId, reply.routedGoal.goalId, task.projectId, task.runId)
        : newViewTaskPath(task.projectId, task.runId)
      setCard({ state: 'done', text: said, result: reply.text.split('\n', 1)[0] ?? '', open: { to, label: 'Open task' } })
    } else if (reply.routedGoal && !reply.ask) {
      setCard({ state: 'done', text: said, result: reply.text, open: { to: goalPath(reply.routedGoal.workspaceId, reply.routedGoal.goalId), label: 'Open goal' } })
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
        const result = await sendManagerMessage(workspace.id, text, undefined, undefined, { routeOnly: true })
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
      const state: NewGoalDraftState = { goalDraft: { ...card.spec.goal, purpose: card.text } }
      navigate(newGoalPath(workspace.id), { state })
      return
    }
    setOpen({ adjusting: !card.adjusting, armed: false })
  }

  const suggestions = useMemo(() => saySuggestions(goals ?? [], projects, [QUICK_TASKS]), [goals, projects])
  const showExamples = !text && !card && suggestions.length > 0
  const draft = text.trim() ? saySpec(text.trim(), 'goal', projects) : undefined
  const newGoalState: NewGoalDraftState | undefined = draft?.kind === 'goal' ? { goalDraft: { ...draft.goal, purpose: text } } : undefined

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
            <Link to={newGoalPath(workspace.id)} state={newGoalState} data-slot="ws-new-goal" className="whitespace-nowrap">New goal page</Link>
          </Button>
          <Button size="icon-sm" aria-label="Send" onClick={() => void submit()} disabled={!text.trim() || routing || firstMessage.busy}>
            <SendIcon aria-hidden="true" />
          </Button>
        </div>
      </div>
      <LatestInChat workspace={workspace} messages={chat.messages} />
      <WorkspaceHint workspace={workspace} runs={candidates} />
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
function LatestInChat({ workspace, messages }: { workspace: ManagerSummary; messages: readonly ManagerMessage[] }) {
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

function SettingsRow({ workspace, enabledRoutineCount }: { workspace: ManagerSummary; enabledRoutineCount: number | undefined }) {
  const settings = workspaceSettingsPath(workspace.id)
  const agent = workspace.activeAgent
    ? 'on backup'
    : (PROVIDER_LABELS as Record<string, string>)[workspace.runner ?? 'claude'] ?? workspace.runner ?? 'Claude Code'
  // The read model counts the projects' automations beside the manager's jobs; jobs alone until it loads.
  const routines = enabledRoutineCount ?? workspace.jobs.filter((job) => job.enabled).length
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
