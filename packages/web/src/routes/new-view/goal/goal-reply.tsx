import { useQuery } from '@tanstack/react-query'
import { CheckCircle2Icon, GitMergeIcon, SettingsIcon } from 'lucide-react'
import { useMemo, useState } from 'react'

import { getPendingManagerActions, managerKeys, useManagerChat } from '@/api/managers'
import { useProjects } from '@/api/queries'
import { Composer } from '@/components/composer/composer'
import { ReferenceChip } from '@/components/reference-chip'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { cn } from '@/lib/utils'
import { ManagerMessageRow } from '@/routes/manager/manager-message'
import type { DecideAction } from '@/routes/manager/manager-approval'
import { supersededAskIds, type ManagerMessage, type ManagerSummary } from '@open-mercato/cezar-api-client'

import type { GoalSummary, GoalTask, MergeProposalsMode } from './goal-data'

type Action = Extract<ManagerMessage, { kind: 'action' }>
type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>
export type Decision = Action | Assistant

const isMerge = (message: Decision): message is Action => message.kind === 'action' && message.action.type === 'merge-pr'
const openAsk = (message: ManagerMessage): message is Assistant =>
  message.kind === 'assistant' && message.ask !== undefined && message.askAnswer === undefined && message.askClosed === undefined
const pendingAction = (message: ManagerMessage): message is Action => message.kind === 'action' && message.status === 'pending'

/**
 * What waits on the user in this goal, oldest first (prototype `openDecs`): the goal's own open
 * questions and approvals, plus the workspace's that name one of its tasks or pull requests.
 * Until the engine files decisions under goals, that naming is the link [nv-goal-decisions].
 */
export function selectGoalDecisions(tasks: readonly GoalTask[], goalMessages: readonly ManagerMessage[], workspaceMessages: readonly ManagerMessage[], mergeStyle: MergeProposalsMode): Decision[] {
  const prs = new Set(tasks.flatMap((task) => (task.prNumber ? [`${task.projectId}#${task.prNumber}`] : [])))
  const prNumbers = new Set(tasks.flatMap((task) => (task.prNumber ? [task.prNumber] : [])))
  const runs = new Set(tasks.map((task) => `${task.projectId}/${task.runId}`))
  const workspace = new Map<string, ManagerMessage>()
  for (const message of workspaceMessages) workspace.set(message.id, message)
  const all = [...workspace.values()]
  const superseded = supersededAskIds(all)
  const mine = (message: ManagerMessage): message is Decision => {
    if (pendingAction(message)) return message.action.type === 'merge-pr' && prs.has(`${message.action.projectId}#${message.action.number}`)
    if (!openAsk(message) || superseded.has(message.id)) return false
    return (message.ask?.about ?? []).some((ref) => ('pr' in ref && prNumbers.has(ref.pr)) || ('task' in ref && runs.has(ref.task)))
  }
  const ownSuperseded = supersededAskIds(goalMessages)
  const own = goalMessages.filter((message): message is Decision => pendingAction(message) || (openAsk(message) && !ownSuperseded.has(message.id)))
  return [...own, ...all.filter(mine)]
    .filter((message) => !(isMerge(message) && mergeStyle === 'off'))
    .sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))
}

export function useGoalDecisions(manager: ManagerSummary, tasks: readonly GoalTask[], goalMessages: readonly ManagerMessage[], mergeStyle: MergeProposalsMode): Decision[] {
  const chat = useManagerChat(manager.id)
  const pending = useQuery({
    queryKey: managerKeys.approvals(manager.id),
    queryFn: ({ signal }) => getPendingManagerActions(manager.id, signal),
    enabled: manager.pendingActions > 0,
  })
  return useMemo(
    () => selectGoalDecisions(tasks, goalMessages, [...(manager.pendingActions > 0 ? pending.data ?? [] : []), ...chat.messages], mergeStyle),
    [tasks, goalMessages, chat.messages, pending.data, manager.pendingActions, mergeStyle],
  )
}

/** What the reply box's free text says, per kind of decision (prototype `PH`). */
function placeholderFor(decision: Decision | undefined, goal: GoalSummary): string {
  if (!decision) return `Write about ${goal.title.charAt(0).toLowerCase()}${goal.title.slice(1)}`
  if (decision.kind === 'action') return decision.action.type === 'merge-pr' ? 'Or say what should change before it merges…' : 'Or say what you want instead…'
  return 'Or answer in your own words…'
}

/** A merge proposal as one line (goal or workspace setting "As a chip"). Merge takes two clicks. */
function MergeChip({ decision, onDecide, onSettings }: { decision: Action; onDecide: DecideAction; onSettings: () => void }) {
  const [armed, setArmed] = useState(false)
  const [busy, setBusy] = useState(false)
  if (decision.action.type !== 'merge-pr') return null
  const { projectId, number, title } = decision.action
  const decide = (verdict: 'approve' | 'dismiss') => {
    setBusy(true)
    void onDecide(decision.id, verdict)
      .catch((error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }))
      .finally(() => setBusy(false))
  }
  return (
    <div data-slot="goal-merge-chip" className="flex flex-wrap items-center gap-2 text-ui">
      <span className="text-meta font-semibold text-muted-foreground">Needs your approval</span>
      <ReferenceChip reference={{ kind: 'PR', number }} taskTitle={title ?? `#${number}`} projectId={projectId} />
      <span className="min-w-0 flex-1 truncate" title={title}>Merge {title ?? `#${number}`}?</span>
      <Button size="sm" disabled={busy} onClick={() => (armed ? decide('approve') : setArmed(true))} onBlur={() => setArmed(false)}>
        <GitMergeIcon aria-hidden="true" />
        {armed ? 'Confirm merge' : 'Merge'}
      </Button>
      <MergeExtras onDismiss={() => decide('dismiss')} onSettings={onSettings} busy={busy} />
    </div>
  )
}

function MergeExtras({ onDismiss, onSettings, busy }: { onDismiss: () => void; onSettings: () => void; busy: boolean }) {
  return (
    <>
      <Button variant="ghost" size="sm" disabled={busy} data-slot="goal-merge-dismiss" onClick={onDismiss}>Dismiss</Button>
      <Button variant="ghost" size="icon-sm" aria-label="How merges are proposed" title="How merges are proposed: card, chip or off" data-slot="goal-merge-settings" onClick={onSettings}>
        <SettingsIcon aria-hidden="true" />
      </Button>
    </>
  )
}

/**
 * The goal's reply box (prototype `responseArea`): the first open decision above the composer, one
 * at a time with "1 of N"; the composer under it answers in your own words or writes to the goal.
 * A done goal shows its done line with Reopen instead.
 */
export function GoalReplyBox({ manager, goal, decisions, answered, onSend, onDecide, onMergeSettings, onReopen }: {
  manager: ManagerSummary
  goal: GoalSummary
  decisions: readonly Decision[]
  /** Decisions settled since the page opened: the count keeps "2 of 2" honest as they go. */
  answered: number
  onSend: (text: string) => Promise<unknown>
  onDecide: DecideAction
  onMergeSettings: () => void
  onReopen: () => void
}) {
  const [draft, setDraft] = useState('')
  const [dismissing, setDismissing] = useState(false)
  const registry = useProjects().data?.projects
  const connected = useMemo(() => (registry ?? []).filter((project) => manager.connectedProjectIds.includes(project.id)), [registry, manager.connectedProjectIds])
  const origin = useMemo(() => ({ id: manager.id, name: manager.name }), [manager.id, manager.name])
  if (goal.status === 'done') {
    return (
      <div data-slot="goal-done-bar" className="flex items-center gap-3 rounded-xl border border-border bg-muted/50 px-4 py-3 text-ui">
        <CheckCircle2Icon aria-hidden="true" className="size-4 shrink-0 text-success" />
        <span className="min-w-0 flex-1">
          <b className="font-semibold">Done{goal.doneAt ? ` ${new Date(goal.doneAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}` : ''}.</b>{' '}
          {goal.routineRefs.some((ref) => ref.pausedWithGoal) ? <span className="text-muted-foreground">Its routines are paused.</span> : null}
        </span>
        <Button size="sm" data-slot="goal-reopen" onClick={onReopen}>Reopen goal</Button>
      </div>
    )
  }
  const decision = decisions[0]
  const total = answered + decisions.length
  const chip = decision && isMerge(decision) && goal.effectiveMergeProposals === 'chip'
  const label = decision ? (decision.kind === 'action' ? 'Needs your approval' : 'Needs your answer') : ''
  return (
    <div data-slot="goal-reply" className="flex flex-col gap-2">
      {decision ? (
        <div key={decision.id} data-slot="goal-decision" data-decision={decision.id} className={cn('flex flex-col gap-2 rounded-xl border border-info/40 bg-info/5 p-3', chip && 'py-2')}>
          {chip ? (
            <MergeChip decision={decision} onDecide={onDecide} onSettings={onMergeSettings} />
          ) : (
            <>
              <p className="text-meta font-semibold text-muted-foreground">
                {label}{total > 1 ? ` · ${answered + 1} of ${total}` : ''}
              </p>
              <div className="max-h-[45dvh] overflow-y-auto overscroll-contain">
                <ManagerMessageRow message={decision} origin={origin} onDecide={onDecide} projects={connected} />
              </div>
              {isMerge(decision) ? (
                <div className="flex justify-end gap-1">
                  <MergeExtras
                    busy={dismissing}
                    onDismiss={() => {
                      setDismissing(true)
                      void onDecide(decision.id, 'dismiss')
                        .catch((error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' }))
                        .finally(() => setDismissing(false))
                    }}
                    onSettings={onMergeSettings}
                  />
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}
      <Composer
        dictation={false}
        value={draft}
        onValueChange={setDraft}
        onSubmit={async (text, attachments) => {
          if (attachments.length > 0) throw new Error('Pictures cannot go to a goal’s chat yet: send the text alone.')
          return onSend(text)
        }}
        placeholder={placeholderFor(decision, goal)}
        ariaLabel={`Write about ${goal.title}`}
        sendShortcut="↵"
      />
    </div>
  )
}
