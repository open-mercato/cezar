import { BrainIcon, CheckIcon, ListIcon, RepeatIcon, RotateCcwIcon, SettingsIcon, TargetIcon } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { ApiError } from '@/api/client'
import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import { decideManagerAction } from '@/api/managers'
import type { DecideAction } from '@/routes/manager/manager-approval'
import { MemoryDialog } from '@/routes/manager/manager-memory'
import { ManagerMessageRow } from '@/routes/manager/manager-message'
import type { ManagerMessage, ManagerSummary } from '@open-mercato/cezar-api-client'

import { NewViewPage, useNewViewPhone } from '../new-view-shell'
import {
  useGoalDetail,
  useGoalMemory,
  useGoalMemoryWrite,
  useGoalMessages,
  useMarkGoalDone,
  useReopenGoal,
  useSendGoalMessage,
  useUpdateGoal,
  type GoalSummary,
  type MergeProposalsMode,
} from './goal-data'
import { AllTasksView, GoalPanel } from './goal-panel'
import { GoalReplyBox, useGoalDecisions, type Decision } from './goal-reply'

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))
type Settings = NonNullable<GoalSummary['settings']>
const lower = (text: string) => text.charAt(0).toLowerCase() + text.slice(1)

const MERGE_LABEL: Record<MergeProposalsMode, string> = { card: 'As a card', chip: 'As a chip', off: 'Don’t propose' }
const AUTONOMY_LABEL: Record<string, string> = { inherit: 'Like the workspace', ask: 'Asks first', routine: 'Handles the routine', all: 'Handles all it may' }
const NOTIFY_LABEL: Record<string, string> = { inherit: 'Like the workspace', decisions: 'Decisions only', everything: 'Everything', off: 'Off' }

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex items-center justify-between gap-3 text-ui">
      <span className="text-muted-foreground">{label}</span>
      {children}
    </label>
  )
}

function Pick({ value, options, onChange, slot, label }: { value: string; options: readonly (readonly [string, string])[]; onChange: (value: string) => void; slot?: string; label: string }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger size="sm" className="w-48" aria-label={label} data-slot={slot}><SelectValue /></SelectTrigger>
      <SelectContent>
        {options.map(([key, text]) => <SelectItem key={key} value={key}>{text}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

/** The goal's ⚙ (prototype `goalMenu`): kind, what it does alone, merges, notifications, memory. */
function GoalSettings({ manager, goal, open, onOpenChange, focusMerges, onMemory, onReopen }: {
  manager: ManagerSummary
  goal: GoalSummary
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Opened from a merge proposal's ⚙: the Merges row is the one that matters. */
  focusMerges: boolean
  onMemory: () => void
  onReopen: () => void
}) {
  const update = useUpdateGoal(manager.id, goal.id)
  const patch = (next: Parameters<typeof update.mutate>[0]) => update.mutate(next, { onError: (error) => toast(errorText(error), { tone: 'danger' }) })
  const settings = goal.settings ?? {}
  const workspaceMerges = manager.mergeProposals ?? 'card'
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverAnchor asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Goal settings" title="Goal settings" aria-expanded={open} data-slot="goal-settings" onClick={() => onOpenChange(!open)}>
          <SettingsIcon aria-hidden="true" />
        </Button>
      </PopoverAnchor>
      <PopoverContent align="end" className="flex w-96 flex-col gap-2.5">
        <p className="eyebrow text-soft-foreground">This goal</p>
        <Row label="Kind">
          <Pick label="Kind" value={goal.kind} onChange={(kind) => patch({ kind: kind as GoalSummary['kind'] })} options={[['once', 'One-off'], ['ongoing', 'Recurring']]} />
        </Row>
        <Row label="Does alone">
          <Pick label="Does alone" value={settings.autonomy ?? 'inherit'} onChange={(autonomy) => patch({ settings: { ...settings, autonomy: autonomy as Settings['autonomy'] } })} options={Object.entries(AUTONOMY_LABEL)} />
        </Row>
        <div className={cn('-mx-2 rounded-lg px-2 py-1', focusMerges && 'bg-info/10 ring-1 ring-info/40')}>
          <Row label="Merges">
            <Pick
              label="How merges are proposed"
              slot="goal-merges"
              value={settings.mergeProposals ?? 'inherit'}
              onChange={(mergeProposals) => patch({ settings: { ...settings, mergeProposals: mergeProposals as Settings['mergeProposals'] } })}
              options={[['inherit', `Like the workspace (${lower(MERGE_LABEL[workspaceMerges])})`], ...Object.entries(MERGE_LABEL)]}
            />
          </Row>
          {focusMerges ? <p className="mt-1 text-meta text-muted-foreground">A chip is one line in the reply box; “Don’t propose” leaves merging to you on GitHub. Workspace settings set it for every goal.</p> : null}
        </div>
        <Row label="Notify me">
          <Pick label="Notify me" value={settings.notifyMode ?? 'inherit'} onChange={(notifyMode) => patch({ settings: { ...settings, notifyMode: notifyMode as Settings['notifyMode'] } })} options={Object.entries(NOTIFY_LABEL)} />
        </Row>
        <div className="my-0.5 h-px bg-border" />
        <Button variant="ghost" size="sm" className="justify-start" data-slot="goal-memory-open" onClick={() => { onOpenChange(false); onMemory() }}>
          <BrainIcon aria-hidden="true" />
          Goal memory{goal.memoryCount ? ` · ${goal.memoryCount}` : ''}
        </Button>
        {goal.status === 'done' ? (
          <Button variant="ghost" size="sm" className="justify-start" onClick={() => { onOpenChange(false); onReopen() }}>
            <RotateCcwIcon aria-hidden="true" />
            Reopen this goal
          </Button>
        ) : null}
      </PopoverContent>
    </Popover>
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
function useAnswered(decisions: readonly Decision[], goalId: string): number {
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

function GoalChat({ manager, goal, messages, decisions }: { manager: ManagerSummary; goal: GoalSummary; messages: readonly ManagerMessage[]; decisions: readonly Decision[] }) {
  const box = useRef<HTMLDivElement>(null)
  const inReplyBox = useMemo(() => new Set(decisions.map((decision) => decision.id)), [decisions])
  const origin = useMemo(() => ({ id: manager.id, name: manager.name }), [manager.id, manager.name])
  const decide = useMemo<DecideAction>(() => (actionId, decision, opts) => decideManagerAction(manager.id, actionId, decision, opts), [manager.id])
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
  const goalMessages = useMemo(() => messages.data ?? [], [messages.data])
  const decisions = useGoalDecisions(manager, tasks, goalMessages, goal?.effectiveMergeProposals ?? 'card')
  const answered = useAnswered(decisions, goalId)
  const send = useSendGoalMessage(manager.id, goalId)
  const markDone = useMarkGoalDone(manager.id, goalId)
  const reopen = useReopenGoal(manager.id, goalId)
  const [panel, setPanel] = useState(!phone)
  const [allTasks, setAllTasks] = useState(false)
  const [settings, setSettings] = useState<{ open: boolean; merges: boolean }>({ open: false, merges: false })
  const [memoryOpen, setMemoryOpen] = useState(false)
  const [askResume, setAskResume] = useState(false)
  const memory = useGoalMemory(manager.id, goalId, memoryOpen)
  const memoryWrite = useGoalMemoryWrite(manager.id, goalId)
  useEffect(() => { setAllTasks(false) }, [goalId])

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
      <GoalSettings
        manager={manager}
        goal={goal}
        open={settings.open}
        focusMerges={settings.merges}
        onOpenChange={(open) => setSettings({ open, merges: open && settings.merges })}
        onMemory={() => setMemoryOpen(true)}
        onReopen={startReopen}
      />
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
      <div data-slot="goal-page" className="flex min-h-0 flex-1">
        {phone && showPanel ? null : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {allTasks ? (
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain"><AllTasksView tasks={tasks} onClose={() => setAllTasks(false)} /></div>
            ) : (
              <GoalChat manager={manager} goal={goal} messages={goalMessages} decisions={decisions} />
            )}
            <div className="mx-auto w-full max-w-[860px] px-3 pb-3 md:px-6">
              <GoalReplyBox
                manager={manager}
                goal={goal}
                decisions={decisions}
                answered={answered}
                onSend={(text) => send.mutateAsync(text)}
                onMergeSettings={() => setSettings({ open: true, merges: true })}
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
