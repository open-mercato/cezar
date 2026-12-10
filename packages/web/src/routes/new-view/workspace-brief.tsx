import { useQueryClient } from '@tanstack/react-query'
import { controlFreePreview, parseQuestionKey, stripControlLines, type ManagerGoalProposalChoice, type ManagerMessage, type ManagerSummary, type QuestionPreview, type SayRouteResponse } from '@open-mercato/cezar-api-client'
import { PlusIcon, SendIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'

import { useAttention } from '@/api/attention'
import { ApiError } from '@/api/client'
import { createGoal, goalQueryKeys, linkRoutineToGoal, useGoals, type GoalSummary } from '@/api/goals'
import { getManagerMessages, getManagers, sendManagerMessage, updateManagerReviewReceipt, useManagerChat, useSetManagerActive, useUpdateManager } from '@/api/managers'
import { reviewReceiptError } from '@/api/review-receipts'
import { useProjects } from '@/api/queries'
import { routeSay } from '@/api/say-route'
import { useChatDraft } from '@/components/composer/held-draft'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/toaster'
import { readChatDraft } from '@/lib/chat-drafts'
import { AskForm } from '@/routes/task-thread/ask-card'
import { Markdown } from '@/routes/task-thread/markdown'

import { GoalFirstMessageRecovery, useGoalFirstMessage } from './goal-first-message'
import { useNewViewPhone } from './new-view-shell'
import { nowItemHref } from './now-decision-target'
import { goalPath, goalTaskPath, newViewTaskPath, routinesPath, workspaceChatPath } from './paths'
import { SayAnswerCard, SayAskChoices } from './say-answer'
import { INTERVALS, sayKind, saySpec, type SayProject, type SaySpec } from './say-route'
import { routedSayReceipt, type SayReceipt } from './say-send'
import { WorkspaceBriefActivity } from './workspace-brief-activity'

const LINK = 'text-muted-foreground underline decoration-foreground/30 underline-offset-2 hover:text-foreground'
const LINE = 'flex flex-wrap items-baseline gap-x-2 gap-y-1 px-1 text-meta text-muted-foreground'
const SEND_WINDOW_MS = 4_000
const QUICK_TASKS = 'Quick tasks'
const NEW_RECURRING_GOAL = '__new_goal__'

// The existing workspace chat proposal flow handles changes to work that is already underway.
const WORKSPACE_PROPOSAL = /^(?:(?:please|kindly)\s+)?(?:move|reassign|shift|close|cancel|pause|drop|abandon|shelve|kill|merge|deploy|publish|enable|mark\b.*\bdone)\b|\b(?:no longer wanted|no longer needed|done with|is done|are done|wrapped up)\b/i
const activeSends = new Set<string>()

function mayHaveApplied(failure: unknown): boolean {
  return !(failure instanceof ApiError) || failure.status < 400 || failure.status === 408 || failure.status >= 500
}

type Assistant = Extract<ManagerMessage, { kind: 'assistant' }>
type Routine = Extract<SaySpec, { kind: 'routine' }>['routine']
type Response =
  | { kind: 'receipt'; text: string; to: string }
  | { kind: 'routed'; reply: Assistant }
  | { kind: 'asked'; text: string; floor: number | null }
  | { kind: 'routine'; spec: Routine; goalId: string; createdGoal?: GoalSummary; armed?: boolean; adjusting?: boolean }
  // Do something's router (item-7fb3fc): a decided send's answer card, or the choices before an unclear one is sent.
  | { kind: 'answer'; receipt: SayReceipt }
  | { kind: 'choose'; ask: NonNullable<SayRouteResponse['ask']>; draft: string }

export function WorkspaceBrief({ workspace, inPhoneSheet = false }: { workspace: ManagerSummary; inPhoneSheet?: boolean }) {
  // A workspace switch retires its pending timer and restores that workspace's draft on return.
  return <BriefComposer key={workspace.id} workspace={workspace} inPhoneSheet={inPhoneSheet} />
}

function WaitingCards({ workspaceId, goals, answeringId }: {
  workspaceId: string
  goals: readonly GoalSummary[]
  answeringId?: string | undefined
}) {
  const phone = useNewViewPhone()
  const attention = useAttention().data
  const goalCards = new Set<string>()
  let count = 0
  let firstGoal: string | undefined
  for (const goal of goals) {
    const cards = goal.attention?.openCards
    if (!cards || !cards.questions && !cards.approvals) continue
    firstGoal ??= goal.id
    count += cards.questions + cards.approvals
    for (const id of cards.messageIds ?? []) {
      if (goalCards.has(id)) count -= 1
      goalCards.add(id)
    }
  }

  const workspaceCards = new Map<string, NonNullable<typeof attention>['items'][number]>()
  for (const item of attention?.items ?? []) {
    if (item.managerId !== workspaceId || item.settled || item.projectId && item.runId) continue
    const question = item.kind === 'question' && item.questionKey ? parseQuestionKey(item.questionKey) : undefined
    const id = item.kind === 'approval' ? item.actionId : question?.kind === 'manager' && question.managerId === workspaceId ? question.messageId : undefined
    if (!id || id === answeringId || goalCards.has(id)) continue
    // Older projections can identify the owning goal without providing individual card IDs.
    const cards = goals.find((goal) => goal.id === item.goalId)?.attention?.openCards
    if (cards && !cards.messageIds && (item.kind === 'question' ? cards.questions : cards.approvals) > 0) continue
    workspaceCards.set(id, item)
  }

  count += workspaceCards.size
  const workspaceCard = workspaceCards.values().next().value
  const to = firstGoal ? goalPath(workspaceId, firstGoal) : workspaceCard ? nowItemHref(workspaceCard, phone) : null
  return count > 0 && to ? (
    <p className={LINE} data-slot="ws-open-questions">
      <Link to={to} className={LINK}>{count} {count === 1 ? 'question' : 'questions'} waiting · open</Link>
    </p>
  ) : null
}

function BriefComposer({ workspace, inPhoneSheet }: { workspace: ManagerSummary; inPhoneSheet: boolean }) {
  const queryClient = useQueryClient()
  const { data: projectList } = useProjects()
  const projects = useMemo<SayProject[]>(() => {
    const names = new Map((projectList?.projects ?? []).map((project) => [project.id, project.name]))
    return workspace.connectedProjectIds.map((id) => ({ id, name: names.get(id) ?? id }))
  }, [projectList, workspace.connectedProjectIds])
  const goals = useGoals(workspace.id).data?.goals ?? []
  const phone = useNewViewPhone()
  const compact = phone || inPhoneSheet
  const [sheetOpen, setSheetOpen] = useState(inPhoneSheet)
  const draftKey = `workspace-brief:${workspace.id}`
  const [text, setText] = useChatDraft(draftKey)
  const [response, setResponse] = useState<Response | null>(null)
  const [phase, setPhase] = useState<'queued' | 'sending' | null>(null)
  const [error, setError] = useState<string>()
  const [uncertainDraft, setUncertainDraft] = useState<string>()
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const firstMessage = useGoalFirstMessage(workspace.id, 'brief')
  const updateManager = useUpdateManager(workspace.id)
  const setActive = useSetManagerActive()
  const unavailable = Boolean(workspace.closed || workspace.inactive)

  useEffect(() => () => {
    if (timer.current !== null) clearTimeout(timer.current)
  }, [])

  const refreshGoals = () => void queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(workspace.id), exact: true })
  const finishGoal = (goal: { goalId: string; title: string }) =>
    setResponse({ kind: 'receipt', text: `New goal: ${goal.title}`, to: goalPath(workspace.id, goal.goalId) })

  const showRouted = (reply: Assistant) => {
    const task = reply.sourceTasks?.[0]
    const goal = reply.routedGoal
    if (reply.ask) {
      setResponse({ kind: 'routed', reply })
    } else if (task) {
      const to = goal
        ? goalTaskPath(goal.workspaceId, goal.goalId, task.projectId, task.runId)
        : newViewTaskPath(task.projectId, task.runId)
      setResponse({ kind: 'receipt', text: controlFreePreview(reply.text.split('\n').find((line) => controlFreePreview(line)) ?? '') || 'Sent to task', to })
    } else if (goal) {
      const title = (goal.workspaceId === workspace.id && goals.find((entry) => entry.id === goal.goalId)?.title)
        || /^Passed to “(.+?)”(?: in .*)?\.$/s.exec(reply.text)?.[1]
      setResponse({ kind: 'receipt', text: title ? `Added to ${title}` : controlFreePreview(reply.text), to: goalPath(goal.workspaceId, goal.goalId) })
    } else {
      setResponse({ kind: 'routed', reply })
    }
    refreshGoals()
  }

  const clearDraft = (sent: string) => {
    const stored = readChatDraft(draftKey)
    if (!stored || stored === sent) setText('')
  }

  const send = async (draft: string, choice?: ManagerGoalProposalChoice) => {
    timer.current = null
    if (activeSends.has(workspace.id)) {
      setPhase(null)
      setError('A request is already being sent from this workspace.')
      return
    }
    activeSends.add(workspace.id)
    setPhase('sending')
    try {
      const said = draft.trim()
      const kind = choice ? 'work' : sayKind(said)
      if (kind === 'ask' && !WORKSPACE_PROPOSAL.test(said)) {
        // A question is conversation: the manager answers it in place.
        const floor = await getManagerMessages(workspace.id, undefined, { limit: 1 })
          .then((result) => result.messages.at(-1)?.seq ?? -1, () => null)
        const result = await sendManagerMessage(workspace.id, said)
        if (result.routing?.kind === 'assistant') showRouted(result.routing)
        else setResponse({ kind: 'asked', text: said, floor })
      } else if (kind === 'routine') {
        // A routine waits for its own explicit approval.
        const spec = saySpec(said, kind, projects)
        if (spec.kind === 'routine') {
          const fit = findFittingGoalForRoutine(goals, spec.routine)
          setResponse({ kind: 'routine', spec: spec.routine, goalId: fit?.id ?? NEW_RECURRING_GOAL })
          return
        }
      } else {
        // Work goes through Do something's router: a sure one runs at once, an unclear one asks first.
        if (!choice) {
          const route = await routeSay(said, workspace.id).catch(() => null)
          if (route?.ask) {
            setResponse({ kind: 'choose', ask: route.ask, draft })
            return
          }
        }
        const result = await sendManagerMessage(workspace.id, said, undefined, undefined, { propose: true, decide: { always: true, ...(choice ? { choice } : {}) } })
        if (result.routing?.kind === 'assistant' && result.routing.ask) {
          showRouted(result.routing)
        } else {
          setResponse({ kind: 'answer', receipt: routedSayReceipt({
            request: said, headline: `Sent to ${workspace.name}`,
            text: 'It went to the workspace chat, which files it and starts the work.',
            to: workspaceChatPath(workspace.id), workspaceId: workspace.id,
            ...(result.messageId ? { follow: { workspaceId: workspace.id, messageId: result.messageId } } : {}),
          }, result.routing) })
          refreshGoals()
        }
      }
      clearDraft(draft)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not send this request.')
    } finally {
      activeSends.delete(workspace.id)
      setPhase(null)
    }
  }

  const queueSend = () => {
    if (!text.trim() || text.trim() === uncertainDraft || timer.current !== null || phase || unavailable || firstMessage.busy || firstMessage.pending) return
    if (response?.kind === 'routine' || response?.kind === 'choose' || response?.kind === 'routed' && response.reply.ask) return
    if (activeSends.has(workspace.id)) {
      setError('A request is already being sent from this workspace.')
      return
    }
    setError(undefined)
    setResponse(null)
    setPhase('queued')
    timer.current = setTimeout(() => void send(text), SEND_WINDOW_MS)
  }

  const cancelSend = () => {
    if (timer.current === null) return
    clearTimeout(timer.current)
    timer.current = null
    setPhase(null)
    input.current?.focus({ preventScroll: true })
  }

  const answerRouting = async (choice: string) => {
    if (response?.kind !== 'routed' || activeSends.has(workspace.id)) return 'This question is being answered.'
    activeSends.add(workspace.id)
    setPhase('sending')
    try {
      const result = await sendManagerMessage(workspace.id, choice, undefined, response.reply.id)
      if (result.routing?.kind === 'assistant') showRouted(result.routing)
      return undefined
    } catch (failure) {
      return failure instanceof Error ? failure.message : 'Could not send your choice.'
    } finally {
      activeSends.delete(workspace.id)
      setPhase(null)
    }
  }

  const reviewSubmit = async (answer: string, preview: QuestionPreview) => {
    if (response?.kind !== 'routed' || activeSends.has(workspace.id)) return 'This question is being answered.'
    activeSends.add(workspace.id)
    setPhase('sending')
    try {
      const result = await updateManagerReviewReceipt(queryClient, workspace.id, response.reply.id, {
        operation: 'submit', answer, preview,
      })
      if (result.message.kind === 'assistant' && result.message.ask) showRouted(result.message)
      else setResponse(null)
      return undefined
    } catch (failure) {
      return reviewReceiptError(failure)
    } finally {
      activeSends.delete(workspace.id)
      setPhase(null)
    }
  }

  const confirmRoutine = async () => {
    if (response?.kind !== 'routine' || activeSends.has(workspace.id) || unavailable) return
    if (!response.armed) {
      setResponse({ ...response, armed: true })
      return
    }
    activeSends.add(workspace.id)
    setPhase('sending')
    setError(undefined)
    const { spec, goalId } = response
    let current = response
    let writing = false
    try {
      const existing = goals.find((goal) => goal.id === goalId && goal.status !== 'done')
      let target = existing ?? current.createdGoal
      if (!target) {
        writing = true
        const { goal } = await createGoal(workspace.id, {
          title: spec.name, kind: 'ongoing', purpose: `Runs “${spec.name}” and keeps its results in one place.`,
        })
        target = goal
        current = { ...current, createdGoal: target }
        writing = false
        refreshGoals()
      }
      // The update replaces the full list, so preserve jobs added since the preview.
      const managers = await getManagers()
      const jobs = (managers.managers.find((manager) => manager.id === workspace.id)?.jobs ?? workspace.jobs)
        .map(({ id, name, prompt, everyMinutes, enabled }) => ({ id, name, prompt, everyMinutes, enabled }))
      writing = true
      const updated = await updateManager.mutateAsync({ jobs: [...jobs, { name: spec.name, prompt: spec.prompt, everyMinutes: spec.everyMinutes, enabled: true }] })
      writing = false
      const added = updated.jobs.find((job) => !jobs.some(({ id }) => job.id === id))
      const linked = added && await linkRoutineToGoal(workspace.id, target.id, { kind: 'manager-job', jobId: added.id }).then(() => true, () => false)
      setResponse(linked
        ? { kind: 'receipt', text: `Enabled ${spec.name} in ${target.title}`, to: goalPath(workspace.id, target.id) }
        : { kind: 'receipt', text: `Enabled ${spec.name}. Could not file it under ${target.title}.`, to: routinesPath(workspace.id) })
      clearDraft(text)
      refreshGoals()
    } catch (failure) {
      const detail = failure instanceof Error ? failure.message : 'Could not enable the routine.'
      if (writing && mayHaveApplied(failure)) {
        setUncertainDraft(text.trim())
        setResponse(null)
        setError(`Could not confirm the routine. Check the workspace before sending again. ${detail}`)
      } else {
        setResponse({ ...current, armed: false })
        setError(detail)
      }
    } finally {
      activeSends.delete(workspace.id)
      setPhase(null)
    }
  }

  const status = workspace.closed
    ? <span>Closed. <button type="button" className={LINK} disabled={updateManager.isPending} onClick={() => updateManager.mutate({ closed: null }, {
      onError: (failure) => toast(failure.message, { tone: 'danger' }),
    })}>Reopen</button></span>
    : workspace.inactive
      ? <span>Paused. <button type="button" className={LINK} disabled={setActive.isPending} onClick={() => setActive.mutate({ id: workspace.id, active: true })}>Resume</button></span>
      : null
  const routedAsk = response?.kind === 'routed' ? response.reply.ask : undefined
  const held = response?.kind === 'routine' || routedAsk !== undefined
  const sending = phase === 'sending' || firstMessage.busy

  const contents = (
    <div data-slot="workspace-brief" className={`flex flex-1 flex-col items-center ${compact ? '' : 'justify-center'}`}>
      <div className="flex w-full max-w-[640px] flex-col gap-2.5">
        {status ? <p className={LINE}>{status}</p> : null}
        {inPhoneSheet ? null : <WorkspaceBriefActivity key={workspace.id} workspaceId={workspace.id} />}
        {firstMessage.pending ? (
          <GoalFirstMessageRecovery message={firstMessage.pending} busy={firstMessage.busy} onRetry={async () => {
            const delivered = await firstMessage.retry()
            if (delivered) {
              clearDraft(delivered.text)
              finishGoal(delivered)
            }
          }} />
        ) : (
          <form data-slot="ws-say" className="border border-border bg-card focus-within:border-primary/55" onSubmit={(event) => {
            event.preventDefault()
            queueSend()
          }}>
            <textarea
              ref={input}
              autoFocus={compact && !inPhoneSheet && !unavailable}
              rows={3}
              value={text}
              readOnly={phase !== null || held}
              onChange={(event) => {
                setText(event.target.value)
                if (response?.kind === 'choose') setResponse(null)
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  queueSend()
                }
              }}
              aria-label="What do you want done?"
              placeholder="What do you want done?"
              className="block min-h-24 w-full resize-none bg-transparent px-4 pt-3.5 text-base leading-normal text-foreground outline-none placeholder:text-soft-foreground sm:min-h-28"
            />
            <div className="flex justify-end px-3 pb-3">
              <Button type="submit" size="icon" aria-label="Send" disabled={!text.trim() || text.trim() === uncertainDraft || phase !== null || held || firstMessage.busy || unavailable}>
                <SendIcon aria-hidden="true" />
              </Button>
            </div>
          </form>
        )}
        {phase === 'queued' ? (
          <div className={LINE} data-slot="ws-say-pending">
            <span role="status">Sending shortly…</span>
            <button type="button" className={LINK} onClick={cancelSend}>Undo</button>
            <button type="button" className={LINK} onClick={cancelSend}>Change</button>
          </div>
        ) : null}
        {sending && !firstMessage.pending ? <p className={LINE} role="status">Sending…</p> : null}
        {error ? <p className={`${LINE} text-danger`} role="alert">{error}</p> : null}
        {response?.kind === 'receipt' ? (
          <div className={LINE} data-slot="ws-say-done">
            <span role="status" className="min-w-0 wrap-anywhere">{response.text}</span>
            <Link to={response.to} className={LINK}>Open</Link>
          </div>
        ) : null}
        {response?.kind === 'routed' ? (
          routedAsk ? (
            <AskForm
              key={response.reply.id}
              ask={{ ...routedAsk, id: response.reply.id }}
              ownerId={workspace.id}
              delivery={{ mode: 'live', isPending: sending, send: answerRouting }}
              asker={workspace.name}
              composerBelow={false}
              reviewSubmit={reviewSubmit}
            />
          ) : <p className={LINE} role="status">{stripControlLines(response.reply.text)}</p>
        ) : null}
        {response?.kind === 'choose' && !sending ? (
          <SayAskChoices ask={response.ask} className="px-1" onPick={(choice) => {
            const { draft } = response
            setResponse(null)
            void send(draft, choice)
          }} />
        ) : null}
        {response?.kind === 'answer' ? (
          <SayAnswerCard
            receipt={response.receipt}
            onMoved={(moved) => setResponse({ kind: 'answer', receipt: moved })}
            onBack={() => { setResponse(null); input.current?.focus({ preventScroll: true }) }}
          />
        ) : null}
        {response?.kind === 'asked' ? <AskReply workspaceId={workspace.id} text={response.text} floor={response.floor} /> : null}
        {response?.kind === 'routine' ? (
          <RoutineApproval
            value={response}
            goals={goals}
            busy={sending || unavailable}
            onChange={setResponse}
            onConfirm={() => void confirmRoutine()}
            onEdit={() => { setResponse(null); input.current?.focus({ preventScroll: true }) }}
          />
        ) : null}
        {inPhoneSheet ? null : <WaitingCards workspaceId={workspace.id} goals={goals} answeringId={routedAsk && response?.kind === 'routed' ? response.reply.id : undefined} />}
      </div>
    </div>
  )
  if (!inPhoneSheet) return contents
  return (
    <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
      <SheetTrigger asChild>
        <Button className="min-h-11 w-full max-w-64"><PlusIcon aria-hidden="true" /> Do something</Button>
      </SheetTrigger>
      <SheetContent side="bottom" aria-describedby={undefined} className="max-h-[85dvh] gap-0 rounded-t-2xl" onOpenAutoFocus={(event) => {
        if (!input.current || unavailable) return
        event.preventDefault()
        input.current.focus()
      }}>
        <SheetHeader><SheetTitle>Tell {workspace.name} what you need</SheetTitle></SheetHeader>
        <div className="min-h-0 overflow-y-auto px-4 pb-[max(1rem,env(safe-area-inset-bottom))]" onClick={(event) => {
          if (event.target instanceof Element && event.target.closest('a[href^="/"]')) setSheetOpen(false)
        }}>
          {contents}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function findFittingGoalForRoutine(goals: readonly GoalSummary[], routine: Routine): GoalSummary | undefined {
  const wordsOf = (text: string) => new Set(text.toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').split(/\s+/).filter((word) => word.length >= 4))
  const request = `${routine.name} ${routine.prompt}`.toLowerCase()
  const words = wordsOf(request)
  let best: { goal: GoalSummary; score: number } | undefined
  for (const goal of goals) {
    if (goal.status === 'done' || goal.title === QUICK_TASKS) continue
    const title = wordsOf(goal.title)
    const purpose = wordsOf(goal.purpose ?? '')
    let score = 0
    for (const word of words) {
      if (title.has(word)) score += 3
      else if (purpose.has(word)) score += 1
    }
    const name = goal.title.trim().toLowerCase()
    if (name.length >= 4 && request.includes(name)) score += 5
    if (score >= 5 && (!best || score > best.score)) best = { goal, score }
  }
  return best?.goal
}

function RoutineApproval({ value, goals, busy, onChange, onConfirm, onEdit }: {
  value: Extract<Response, { kind: 'routine' }>
  goals: readonly GoalSummary[]
  busy: boolean
  onChange: (value: Extract<Response, { kind: 'routine' }>) => void
  onConfirm: () => void
  onEdit: () => void
}) {
  const { spec, armed, adjusting, goalId, createdGoal } = value
  const activeGoals = goals.filter((goal) => goal.status !== 'done' && goal.title !== QUICK_TASKS)
  const goal = createdGoal ?? activeGoals.find((entry) => entry.id === goalId)
  const interval = INTERVALS.find((entry) => entry.minutes === spec.everyMinutes)
  const intervals = interval ? INTERVALS : [{ minutes: spec.everyMinutes, label: spec.when }, ...INTERVALS]
  return (
    <section className="space-y-2.5 rounded-xl border border-border bg-card px-3 py-2.5 text-ui" aria-label="Routine approval">
      <p className="font-semibold">{spec.name}</p>
      <p className="text-meta text-muted-foreground">{interval?.label ?? spec.when} · {goal ? goal.title : 'New recurring goal'}</p>
      {adjusting ? (
        <fieldset disabled={busy} className="flex flex-wrap gap-2">
          <input aria-label="Routine name" className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2" value={spec.name} maxLength={80}
            onChange={(event) => onChange({ ...value, spec: { ...spec, name: event.target.value }, armed: false })} />
          <Select value={String(spec.everyMinutes)} disabled={busy} onValueChange={(minutes) => onChange({ ...value, spec: { ...spec, everyMinutes: Number(minutes) }, armed: false })}>
            <SelectTrigger aria-label="How often" size="sm"><SelectValue /></SelectTrigger>
            <SelectContent>
              {intervals.map((entry) => <SelectItem key={entry.minutes} value={String(entry.minutes)}>{entry.label}</SelectItem>)}
            </SelectContent>
          </Select>
          {createdGoal ? null : (
            <Select value={goalId} disabled={busy} onValueChange={(id) => onChange({ ...value, goalId: id, armed: false })}>
              <SelectTrigger aria-label="Goal for routine" size="sm"><SelectValue /></SelectTrigger>
              <SelectContent>
                {activeGoals.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.title}</SelectItem>)}
                <SelectItem value={NEW_RECURRING_GOAL}>New recurring goal</SelectItem>
              </SelectContent>
            </Select>
          )}
        </fieldset>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant={armed ? 'contrast' : 'primary'} onClick={onConfirm} disabled={busy || !spec.name.trim()}>
          {armed ? 'Confirm and enable' : 'Enable routine'}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => onChange({ ...value, adjusting: !adjusting, armed: false })}>
          {adjusting ? 'Done adjusting' : 'Adjust'}
        </Button>
        <button type="button" className={LINK} disabled={busy} onClick={onEdit}>Back to draft</button>
      </div>
    </section>
  )
}

function AskReply({ workspaceId, text, floor }: { workspaceId: string; text: string; floor: number | null }) {
  const { messages } = useManagerChat(workspaceId)
  const reply = askReplyText(messages, text, floor)
  return reply ? (
    <div data-slot="ws-say-reply" className="px-1 text-ui text-muted-foreground">
      <Markdown>{reply}</Markdown>
      <Link to={workspaceChatPath(workspaceId)} className={LINK}>Open</Link>
    </div>
  ) : (
    <div className={LINE}>
      <span role="status">Sent to workspace chat</span>
      <Link to={workspaceChatPath(workspaceId)} className={LINK}>Open</Link>
    </div>
  )
}

type ChatLine = { kind: string; seq: number; text?: string }

/** The latest reply to the submitted question, bounded by the transcript's pre-send cursor. */
export function askReplyText(messages: readonly ChatLine[], text: string, floor: number | null): string {
  const asked = messages.filter((message) => message.kind === 'user' && message.text === text)
  const mine = floor === null ? asked.at(-1) : asked.find((message) => message.seq > floor)
  const reply = mine ? messages.find((message) => message.kind === 'assistant' && message.seq > mine.seq) : undefined
  return reply?.text ? stripControlLines(reply.text) : ''
}
