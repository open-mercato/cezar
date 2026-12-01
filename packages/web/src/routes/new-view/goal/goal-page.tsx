import { BrainIcon, CheckIcon, EllipsisIcon, ListIcon, RepeatIcon, RotateCcwIcon, SettingsIcon, TargetIcon } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { ApiError } from '@/api/client'
import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import type { DecideAction } from '@/routes/manager/manager-approval'
import { MemoryDialog } from '@/routes/manager/manager-memory'
import { ManagerMessageRow } from '@/routes/manager/manager-message'
import type { ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'

import { NewViewPage, useNewViewPhone } from '../new-view-shell'
import { goalPath } from '../paths'
import { sendToGoal, useGoalThread } from './goal-chat'
import { GoalTaskView } from './goal-task-view'
import {
  useGoalDecide,
  useGoalDetail,
  useGoalMemory,
  useGoalMemoryWrite,
  useGoalMessages,
  useMarkGoalDone,
  useReopenGoal,
  type GoalSummary,
} from './goal-data'
import { AllTasksView, GoalPanel, GoalScopeContext } from './goal-panel'
import { GoalReplyBox, useGoalDecisions, type Decision } from './goal-reply'

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** F5's goal settings page (`/ws/:id/goals/:goal/settings`, PR 2608): the one place goal settings live. */
export const goalSettingsHref = (workspaceId: string, goalId: string) => `${goalPath(workspaceId, goalId)}/settings`

/** What the goal settings page does not hold (prototype `goalMenu`'s tail): its memory, and Reopen. */
function GoalMore({ goal, onMemory, onReopen }: { goal: GoalSummary; onMemory: () => void; onReopen: () => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="More for this goal" title="More for this goal" data-slot="goal-more">
          <EllipsisIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem data-slot="goal-memory-open" onSelect={onMemory}>
          <BrainIcon aria-hidden="true" />
          Goal memory{goal.memoryCount ? ` · ${goal.memoryCount}` : ''}
        </DropdownMenuItem>
        {goal.status === 'done' ? (
          <DropdownMenuItem onSelect={onReopen}>
            <RotateCcwIcon aria-hidden="true" />
            Reopen this goal
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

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
export function GoalPage({ manager, goalId, back }: { manager: ManagerSummary; goalId: string; back: { to: string; label: string } }) {
  const phone = useNewViewPhone()
  const detail = useGoalDetail(manager.id, goalId)
  const goal = detail.data?.goal
  const tasks = useMemo(() => detail.data?.tasks ?? [], [detail.data])
  const messages = useGoalMessages(manager.id, goalId, Boolean(goal))
  const stored = useMemo(() => messages.data ?? [], [messages.data])
  const goalMessages = useGoalThread(manager, goalId, stored)
  const navigate = useNavigate()
  const { projectId: taskProject, id: taskRun, view: taskViewParam } = useParams()
  const openTask = taskProject && taskRun ? { projectId: taskProject, view: taskViewParam === 'changes' ? 'changes' as const : undefined } : null
  const scope = useMemo(() => ({ workspaceId: manager.id, goalId }), [manager.id, goalId])
  const decisions = useGoalDecisions(manager, tasks, stored, goal?.effectiveMergeProposals ?? 'card')
  const answered = useAnswered(decisions, goalId)
  const decide = useGoalDecide(manager.id, goalId)
  const markDone = useMarkGoalDone(manager.id, goalId)
  const reopen = useReopenGoal(manager.id, goalId)
  const [panel, setPanel] = useState(!phone)
  const [allTasks, setAllTasks] = useState(false)
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [askResume, setAskResume] = useState(false)
  const memory = useGoalMemory(manager.id, goalId, memoryOpen)
  const memoryWrite = useGoalMemoryWrite(manager.id, goalId)
  useEffect(() => { setAllTasks(false) }, [goalId])
  useEffect(() => { if (taskRun) setAllTasks(false) }, [taskRun])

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
  const pausedRoutines = goal.routineRefs.filter((ref) => ref.pausedWithGoal).length
  const doReopen = (resumeRoutines: boolean) => reopen.mutate({ resumeRoutines }, {
    onSuccess: () => toast(resumeRoutines && pausedRoutines ? 'Reopened, with its routines back on.' : 'Reopened.'),
    onError: (error) => toast(errorText(error), { tone: 'danger' }),
  })
  const startReopen = () => (pausedRoutines ? setAskResume(true) : doReopen(false))
  const doMarkDone = () => markDone.mutate(undefined, {
    onSuccess: () => toast(goal.routineCount ? `Marked done. Its ${goal.routineCount === 1 ? 'routine is' : `${goal.routineCount} routines are`} paused.` : 'Marked done.'),
    onError: (error) => toast(errorText(error), { tone: 'danger' }),
  })
  const KindIcon = goal.kind === 'ongoing' ? RepeatIcon : TargetIcon
  const showPanel = panel && (!phone || !allTasks)
  const actions = (
    <>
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
      <GoalMore goal={goal} onMemory={() => setMemoryOpen(true)} onReopen={startReopen} />
      <Button asChild variant="ghost" size="icon-sm" aria-label="Goal settings" title="Goal settings">
        <Link to={goalSettingsHref(manager.id, goalId)} data-slot="goal-settings"><SettingsIcon aria-hidden="true" /></Link>
      </Button>
    </>
  )

  return (
    <NewViewPage
      title={goal.title}
      subtitle={phone ? manager.name : undefined}
      leading={<KindIcon className="size-4 text-muted-foreground" aria-label={goal.kind === 'ongoing' ? 'Recurring goal' : 'One-off goal'} />}
      actions={actions}
      back={back}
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
                onSend={(text) => sendToGoal(manager, goal, text)}
                onDecide={decide}
                onMergeSettings={() => navigate(goalSettingsHref(manager.id, goalId))}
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
            className={phone ? 'flex-1' : 'w-80 shrink-0 border-l border-border'}
          />
        ) : null}
      </div>
      </GoalScopeContext.Provider>
      <MemoryDialog
        manager={manager}
        open={memoryOpen}
        onOpenChange={setMemoryOpen}
        source={{
          query: memory,
          write: memoryWrite,
          title: 'Goal memory',
          description: `What this goal keeps for itself, apart from what ${manager.name} shares with every goal.`,
        }}
      />
      <AlertDialog open={askResume} onOpenChange={setAskResume}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reopen “{goal.title}”?</AlertDialogTitle>
            <AlertDialogDescription>
              Marking it done paused {pausedRoutines === 1 ? 'its routine' : `its ${pausedRoutines} routines`}. Turn {pausedRoutines === 1 ? 'it' : 'them'} back on too?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel onClick={() => doReopen(false)}>Reopen only</AlertDialogCancel>
            <AlertDialogAction onClick={() => doReopen(true)}>Reopen and resume</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </NewViewPage>
  )
}
