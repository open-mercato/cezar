import { CheckIcon, ListIcon, RepeatIcon, SettingsIcon, TargetIcon } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { ApiError } from '@/api/client'
import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import type { DecideAction } from '@/routes/manager/manager-approval'
import { useManagerActivityActions } from '@/routes/manager/manager-activity'
import { ManagerMessageRow } from '@/routes/manager/manager-message'
import type { ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'

import { NewViewPage, useNewViewPhone } from '../new-view-shell'
import { goalPath, NEW_VIEW_HOME } from '../paths'
import { GoalTaskView } from './goal-task-view'
import { NEW_VIEW_HOME } from '../paths'
import { GoalSettingsPopover } from '../goal-settings-page'
import {
  useGoalDecide,
  useGoalDetail,
  useGoalMessages,
  useSendGoalMessage,
  useMarkGoalDone,
  type GoalSummary,
} from './goal-data'
import { AllTasksView, GoalPanel, GoalScopeContext } from './goal-panel'
import { GoalRoutines } from './goal-routines'
import { GoalReplyBox, useGoalDecisions, type Decision } from './goal-reply'

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** F5's goal settings page (`/ws/:id/goals/:goal/settings`, PR 2608): the one place goal settings live. */
export const goalSettingsHref = (workspaceId: string, goalId: string, section?: 'memory' | 'merges' | 'status') =>
  `${goalPath(workspaceId, goalId)}/settings${section ? `#${section}` : ''}`

/** A quiet line where a question sits in the reply box instead (prototype `msgHTML` `dec`). */
function AskedLine({ decision }: { decision: Decision }) {
  const what = decision.kind === 'action'
    ? decision.action.type === 'merge-pr' ? `Merge ${decision.action.title ?? `#${decision.action.number}`}?` : 'An approval'
    : decision.ask?.questions[0]?.question ?? decision.headline ?? 'A question'
  return (
    <p data-slot="goal-asked" className="text-center text-meta text-muted-foreground">
      Asked you: <b className="font-semibold text-foreground">{what}</b> · in the reply box
    </p>
  )
}

/** How many decisions were settled while the page was open, so "2 of 2" survives the first answer. */
export function useAnswered(decisions: readonly Decision[], goalId: string): number {
  const seen = useRef(new Set<string>())
  const [answered, setAnswered] = useState(0)
  useEffect(() => { seen.current = new Set(); setAnswered(0) }, [goalId])
  useEffect(() => {
    const open = new Set(decisions.map((decision) => decision.id))
    let gone = 0
    for (const id of seen.current) if (!open.has(id)) gone++
    seen.current = new Set([...[...seen.current].filter((id) => open.has(id)), ...open])
    if (decisions.length === 0) setAnswered(0)
    else if (gone) setAnswered((count) => count + gone)
  }, [decisions])
  return answered
}

function GoalChat({ manager, goal, messages, decisions, decide }: { manager: ManagerSummary; goal: GoalSummary; messages: readonly ManagerMessage[]; decisions: readonly Decision[]; decide: DecideAction }) {
  const box = useRef<HTMLDivElement>(null)
  const inReplyBox = useMemo(() => new Set(decisions.map((decision) => decision.id)), [decisions])
  const origin = useMemo(() => ({ id: manager.id, name: manager.name }), [manager.id, manager.name])
  useLayoutEffect(() => {
    const node = box.current
    if (node) node.scrollTop = node.scrollHeight
  }, [messages.length, decisions.length])
  return (
    <section ref={box} aria-label={`Conversation about ${goal.title}`} tabIndex={0} data-slot="goal-transcript" className="min-h-0 flex-1 overflow-y-auto overscroll-contain outline-none">
      <div className="mx-auto flex w-full max-w-[860px] flex-col gap-5 px-4 py-6 md:px-6">
        {goal.purpose ? <p className="rounded-xl bg-muted/50 px-4 py-3 text-ui text-muted-foreground">{goal.purpose}</p> : null}
        {messages.length === 0 ? <p className="py-8 text-center text-ui text-muted-foreground">Ask how it is going, or say what to do next.</p> : null}
        {messages.filter((message) => !inReplyBox.has(message.id)).map((message) => (
          <ManagerMessageRow key={message.id} message={message} origin={origin} onDecide={decide} />
        ))}
        {decisions[0] ? <AskedLine decision={decisions[0]} /> : null}
      </div>
    </section>
  )
}

/**
 * A goal's page (prototype `goalPage()`, scenarios merge, onebyone, taskview, goalreached,
 * goalchat, goalmemory): its chat and reply box, with its task panel beside them.
 */
export function GoalPage({ manager, goalId, back, settingsOpen = false }: { manager: ManagerSummary; goalId: string; back: { to: string; label: string }; settingsOpen?: boolean }) {
  const phone = useNewViewPhone()
  const detail = useGoalDetail(manager.id, goalId)
  const goal = detail.data?.goal
  const tasks = useMemo(() => detail.data?.tasks ?? [], [detail.data])
  const messages = useGoalMessages(manager.id, goalId, Boolean(goal))
  const goalMessages = useMemo(() => messages.data ?? [], [messages.data])
  const send = useSendGoalMessage(manager.id, goalId)
  const activity = useManagerActivityActions()
  // A 409 says the manager is inactive even when the cached summary has not caught up yet.
  const [refused, setRefused] = useState(false)
  const paused = manager.inactive !== undefined || refused
  useEffect(() => { if (manager.inactive === undefined) setRefused(false) }, [manager.inactive])
  const navigate = useNavigate()
  const { projectId: taskProject, id: taskRun, view: taskViewParam } = useParams()
  const openTask = taskProject && taskRun ? { projectId: taskProject, view: taskViewParam === 'changes' ? 'changes' as const : undefined } : null
  const scope = useMemo(() => ({ workspaceId: manager.id, goalId }), [manager.id, goalId])
  const decisions = useGoalDecisions(manager, tasks, goalMessages, goal?.effectiveMergeProposals ?? 'card')
  const answered = useAnswered(decisions, goalId)
  const decide = useGoalDecide(manager.id, goalId)
  const markDone = useMarkGoalDone(manager.id, goalId)
  const [panel, setPanel] = useState(!phone)
  const [allTasks, setAllTasks] = useState(false)
  useEffect(() => { setAllTasks(false) }, [goalId])
  // On a phone the panel covers the main column: opening a task must close it, or the task stays hidden.
  useEffect(() => {
    if (!taskRun) return
    setAllTasks(false)
    if (phone) setPanel(false)
  }, [taskRun, phone])

  if (detail.isPending) return <ScreenLoading label="Loading goal…" />
  if (detail.isError && !(detail.error instanceof ApiError && detail.error.status === 404)) {
    return <CenteredState icon={<TargetIcon />} tone="danger" title="This goal could not load" subtitle={errorText(detail.error)} />
  }
  if (!goal) {
    return (
      <NewViewPage title="Goal" subtitle={manager.name} back={back} slot="new-view-goal-page">
        <CenteredState icon={<TargetIcon />} heading="h2" title="This goal is gone" subtitle="It was deleted, or the link is from another computer." />
      </NewViewPage>
    )
  }

  const done = goal.status === 'done'
  // Reopen (and turning paused routines back on) lives in F5's goal settings, Status section.
  const startReopen = () => navigate(goalSettingsHref(manager.id, goalId, 'status'))
  const doMarkDone = () => markDone.mutate(undefined, {
    onSuccess: () => toast(goal.routineCount ? `Marked done. Its ${goal.routineCount === 1 ? 'routine is' : `${goal.routineCount} routines are`} paused.` : 'Marked done.'),
    onError: (error) => toast(errorText(error), { tone: 'danger' }),
  })
  const KindIcon = goal.kind === 'ongoing' ? RepeatIcon : TargetIcon
  const showPanel = panel && (!phone || !allTasks)
  const sendToGoal = async (text: string) => {
    try {
      return await send.mutateAsync(text)
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setRefused(true)
        throw new Error(`Not sent: ${manager.name} is paused. Resume it to get an answer.`)
      }
      throw error
    }
  }
  const actions = (
    <>
      {paused ? (
        // Prototype `header()`: a paused workspace shows "Paused · Resume" in the title row.
        <Button variant="outline" size="sm" className="rounded-full" data-slot="goal-manager-paused" title={`${manager.name} is inactive: nothing answers here until you resume it`} onClick={() => void activity.reactivate(manager)}>
          Paused · Resume
        </Button>
      ) : null}
      {done ? (
        <span data-slot="goal-done-pill" className="rounded-full bg-muted px-2.5 py-0.5 text-meta text-muted-foreground">
          Done{goal.doneAt ? ` ${new Date(goal.doneAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : ''}
        </span>
      ) : (
        <Button variant="ghost" size="sm" data-slot="goal-mark-done" disabled={markDone.isPending} onClick={doMarkDone}>
          <CheckIcon aria-hidden="true" />
          <span className={cn(phone && 'sr-only')}>Mark goal as done</span>
        </Button>
      )}
      <Button
        variant={panel ? 'outline' : 'ghost'}
        size="sm"
        aria-pressed={panel}
        aria-controls="goal-panel"
        data-slot="goal-panel-toggle"
        title={`${panel ? 'Hide' : 'Show'} this goal’s tasks`}
        onClick={() => setPanel(!panel)}
      >
        <ListIcon aria-hidden="true" />
        Tasks{tasks.length ? <span className="tabular-nums text-muted-foreground">{tasks.length}</span> : null}
      </Button>
      {/* F5's popover (sheet on a phone) over this page; `/goals/:goal/settings#section` opens it (preview integration). */}
      <GoalSettingsPopover
        workspace={manager}
        goalId={goalId}
        open={settingsOpen}
        onOpenChange={(next) => void navigate(next ? goalSettingsHref(manager.id, goalId) : goalPath(manager.id, goalId), { replace: true })}
        trigger={
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Goal settings" title="Goal settings" data-slot="goal-settings">
            <SettingsIcon aria-hidden="true" />
          </Button>
        }
      />
    </>
  )

  return (
    <NewViewPage
      // Phone (prototype phone goal header): "‹ Goals" back to the Manager tab, the title on up to two
      // lines, its kind underneath instead of a leading icon.
      title={phone ? <span className="line-clamp-2 whitespace-normal">{goal.title}</span> : goal.title}
      subtitle={phone ? (
        <span className="inline-flex items-center gap-1">
          <KindIcon className="size-3" aria-hidden="true" />
          {goal.kind === 'ongoing' ? 'Recurring' : 'One-off'}
        </span>
      ) : undefined}
      leading={phone ? undefined : <KindIcon className="size-4 text-muted-foreground" aria-label={goal.kind === 'ongoing' ? 'Recurring goal' : 'One-off goal'} />}
      actions={actions}
      back={phone ? { to: NEW_VIEW_HOME, label: 'Goals' } : back}
      slot="new-view-goal-page"
      fill
    >
      <GoalScopeContext.Provider value={scope}>
      <div data-slot="goal-page" className="flex min-h-0 flex-1">
        {phone && showPanel ? null : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {openTask ? (
              <GoalTaskView key={`${openTask.projectId}/${taskRun}`} projectId={openTask.projectId} view={openTask.view} backTo={goalPath(manager.id, goalId)} />
            ) : allTasks ? (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><AllTasksView tasks={tasks} onClose={() => setAllTasks(false)} /></div>
            ) : (
              <GoalChat manager={manager} goal={goal} messages={goalMessages} decisions={decisions} decide={decide} />
            )}
            {/* An open task has its own composer: writing there reaches the task (scenario `goalchat`). */}
            <div className={cn('mx-auto w-full max-w-[860px] px-3 pb-3 md:px-6', openTask && 'hidden')}>
              <GoalReplyBox
                manager={manager}
                goal={goal}
                decisions={decisions}
                answered={answered}
                onSend={sendToGoal}
                onDecide={decide}
                onMergeSettings={() => navigate(goalSettingsHref(manager.id, goalId, 'merges'))}
                onReopen={startReopen}
              />
            </div>
          </div>
        )}
        {showPanel ? (
          <GoalPanel
            tasks={tasks}
            allOpen={allTasks}
            onToggleAll={() => { setAllTasks(!allTasks); if (phone) setPanel(false) }}
            onHide={() => setPanel(false)}
            routines={<GoalRoutines manager={manager} goalId={goalId} />}
            className={phone ? 'flex-1' : 'w-80 shrink-0 border-l border-border'}
          />
        ) : null}
      </div>
      </GoalScopeContext.Provider>
      {activity.dialog}
    </NewViewPage>
  )
}
