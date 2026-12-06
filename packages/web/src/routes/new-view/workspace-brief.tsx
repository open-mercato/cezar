import { useQueryClient } from '@tanstack/react-query'
import type { ManagerMessage, ManagerSummary, QuestionPreview } from '@open-mercato/cezar-api-client'
import { PlusIcon, SendIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'

import { ApiError } from '@/api/client'
import { createGoal, goalQueryKeys, linkRoutineToGoal, linkTaskToGoal, useGoals, type GoalSummary } from '@/api/goals'
import { createWorkspaceTask, getManagerMessages, getManagers, sendManagerMessage, updateManagerReviewReceipt, useManagerChat, useSetManagerActive, useUpdateManager } from '@/api/managers'
import { reviewReceiptError } from '@/api/review-receipts'
import { useProjects } from '@/api/queries'
import { useChatDraft } from '@/components/composer/held-draft'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetHeader, SheetTitle, SheetTrigger } from '@/components/ui/sheet'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { toast } from '@/components/ui/toaster'
import { readChatDraft } from '@/lib/chat-drafts'
import { AskForm } from '@/routes/task-thread/ask-card'
import { Markdown } from '@/routes/task-thread/markdown'

import { GoalFirstMessageRecovery, useGoalFirstMessage } from './goal-first-message'
import { useMoveGoalTask } from './goal/goal-data'
import { useNewViewPhone } from './new-view-shell'
import { goalPath, goalTaskPath, newViewTaskPath, routinesPath, workspaceChatPath } from './paths'
import { INTERVALS, sayKind, saySpec, type SayProject, type SaySpec } from './say-route'
import { AnswerPrimary, GoalSwatch, WorkspaceHomeAnswer } from './workspace-home-answer'
import { WorkspaceHomeSuggestions } from './workspace-home-suggestions'
import { MAX_PREDICTIONS, useWorkspacePredictions } from './workspace-predictions'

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
type Receipt = {
  kind: 'receipt'
  request?: string
  headline: string
  /** A goal in this workspace the work went to: its colour leads the headline and the primary button. */
  goalId?: string
  detail?: string
  primary: { label: string; to: string }
  /** The task can move to another goal of this workspace (the goal task view's Move, #2616). */
  move?: { goalId: string; projectId: string; runId: string }
}
type Response =
  | Receipt
  | { kind: 'routed'; reply: Assistant; request: string }
  | { kind: 'asked'; text: string; floor: number | null }
  | { kind: 'routine'; spec: Routine; goalId: string; createdGoal?: GoalSummary; armed?: boolean; adjusting?: boolean; request: string }

export function WorkspaceBrief({ workspace, inPhoneSheet = false }: { workspace: ManagerSummary; inPhoneSheet?: boolean }) {
  // A workspace switch retires its pending timer and restores that workspace's draft on return.
  return <BriefComposer key={workspace.id} workspace={workspace} inPhoneSheet={inPhoneSheet} />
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
  const finishGoal = (goal: { goalId: string; title: string; text: string }) => setResponse({
    kind: 'receipt', request: goal.text.trim(), headline: `New goal: ${goal.title}`, goalId: goal.goalId,
    detail: 'It is new work, so it became its own goal and starts there.',
    primary: { label: `Open goal: ${goal.title}`, to: goalPath(workspace.id, goal.goalId) },
  })

  const showRouted = (reply: Assistant, request: string) => {
    const task = reply.sourceTasks?.[0]
    const goal = reply.routedGoal
    const local = goal?.workspaceId === workspace.id ? goals.find((entry) => entry.id === goal.goalId) : undefined
    const title = local?.title || (goal ? /^Passed to “(.+?)”(?: in .*)?\.$/s.exec(reply.text)?.[1] : undefined)
    const firstLine = reply.text.split('\n', 1)[0] || 'Sent to task'
    if (reply.ask) {
      setResponse({ kind: 'routed', reply, request })
    } else if (task) {
      setResponse({
        kind: 'receipt', request,
        headline: title ? `Added to ${title}` : firstLine,
        ...(local ? { goalId: local.id } : {}),
        detail: goal ? `It fits a goal you already have, so I filed it there. ${title ? firstLine : ''}`.trim() : firstLine,
        primary: {
          label: 'Open task',
          to: goal ? goalTaskPath(goal.workspaceId, goal.goalId, task.projectId, task.runId) : newViewTaskPath(task.projectId, task.runId),
        },
        ...(local ? { move: { goalId: local.id, projectId: task.projectId, runId: task.runId } } : {}),
      })
    } else if (goal) {
      setResponse({
        kind: 'receipt', request,
        headline: title ? `Added to ${title}` : reply.text,
        ...(local ? { goalId: local.id } : {}),
        detail: 'It fits a goal you already have, so I passed it to that goal.',
        primary: { label: title ? `Open goal: ${title}` : 'Open goal', to: goalPath(goal.workspaceId, goal.goalId) },
      })
    } else {
      setResponse({ kind: 'routed', reply, request })
    }
    refreshGoals()
  }

  const clearDraft = (sent: string) => {
    const stored = readChatDraft(draftKey)
    if (!stored || stored === sent) setText('')
  }

  const send = async (draft: string) => {
    timer.current = null
    if (activeSends.has(workspace.id)) {
      setPhase(null)
      setError('A request is already being sent from this workspace.')
      return
    }
    activeSends.add(workspace.id)
    setPhase('sending')
    let newWork = false
    try {
      const said = draft.trim()
      const kind = sayKind(said)
      const proposal = WORKSPACE_PROPOSAL.test(said)
      if (kind === 'ask' && !proposal) {
        const floor = await getManagerMessages(workspace.id, undefined, { limit: 1 })
          .then((result) => result.messages.at(-1)?.seq ?? -1, () => null)
        const result = await sendManagerMessage(workspace.id, said)
        if (result.routing?.kind === 'assistant') showRouted(result.routing, said)
        else setResponse({ kind: 'asked', text: said, floor })
      } else {
        const result = await sendManagerMessage(workspace.id, draft, undefined, undefined, proposal ? { propose: true } : { routeOnly: true })
        if (result.routing?.kind === 'assistant') {
          showRouted(result.routing, said)
        } else if (proposal) {
          setResponse({
            kind: 'receipt', request: said, headline: 'Sent to workspace chat',
            detail: 'It changes work already underway, so the workspace proposes it in its chat for you to approve.',
            primary: { label: 'Open chat', to: workspaceChatPath(workspace.id) },
          })
        } else {
          const spec = saySpec(said, kind, projects)
          if (spec.kind === 'routine') {
            const fit = findFittingGoalForRoutine(goals, spec.routine)
            setResponse({ kind: 'routine', spec: spec.routine, goalId: fit?.id ?? NEW_RECURRING_GOAL, request: said })
            return
          }
          if (spec.kind === 'goal') {
            newWork = true
            const delivered = await firstMessage.start({ input: { ...spec.goal, purpose: said }, text: draft })
            if (delivered) finishGoal({ ...delivered, text: draft })
          }
          if (spec.kind === 'task') {
            const { projectId, workflow, title } = spec.task
            if (!projectId) throw new Error('This workspace has no project to run a task in.')
            newWork = true
            const { runId, agent } = await createWorkspaceTask(workspace.id, { projectId, workflow, task: said })
            const receipt: Receipt = {
              kind: 'receipt', request: said, headline: `${agent?.queuedUntil ? 'Queued' : 'Started'} task: ${title}`,
              detail: 'Could not file it under Quick tasks.',
              primary: { label: 'Open task', to: newViewTaskPath(projectId, runId) },
            }
            try {
              const quick = goals.find((goal) => goal.title === QUICK_TASKS && goal.status !== 'done')
                ?? (await createGoal(workspace.id, { title: QUICK_TASKS, kind: 'ongoing', purpose: 'Small one-off tasks you asked for.' })).goal
              await linkTaskToGoal(workspace.id, quick.id, { projectId, runId })
              receipt.goalId = quick.id
              receipt.detail = 'It is small, so it runs on its own in Quick tasks and lands when it is done.'
              receipt.primary.to = goalTaskPath(workspace.id, quick.id, projectId, runId)
              receipt.move = { goalId: quick.id, projectId, runId }
            } catch {
              // The receipt already says the task was not filed.
            }
            setResponse(receipt)
            refreshGoals()
          }
        }
      }
      clearDraft(draft)
    } catch (failure) {
      const detail = failure instanceof Error ? failure.message : 'Could not send this request.'
      // Goal creation and task start have no idempotency key before their first response.
      const uncertain = newWork && mayHaveApplied(failure)
      if (uncertain) setUncertainDraft(draft.trim())
      setError(uncertain ? `Could not confirm whether work started. Check the workspace before sending again. ${detail}` : detail)
    } finally {
      activeSends.delete(workspace.id)
      setPhase(null)
    }
  }

  const queueSend = () => {
    if (!text.trim() || text.trim() === uncertainDraft || timer.current !== null || phase || unavailable || firstMessage.busy || firstMessage.pending) return
    if (response?.kind === 'routine' || response?.kind === 'routed' && response.reply.ask) return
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
      if (result.routing?.kind === 'assistant') showRouted(result.routing, response.request)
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
      if (result.message.kind === 'assistant' && result.message.ask) showRouted(result.message, response.request)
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
        ? {
            kind: 'receipt', request: current.request, headline: `Enabled ${spec.name} in ${target.title}`, goalId: target.id,
            detail: 'It runs on its own schedule and keeps its results in that goal.',
            primary: { label: `Open goal: ${target.title}`, to: goalPath(workspace.id, target.id) },
          }
        : {
            kind: 'receipt', request: current.request, headline: `Enabled ${spec.name}.`,
            detail: `Could not file it under ${target.title}.`,
            primary: { label: 'Open routines', to: routinesPath(workspace.id) },
          })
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
  const backToSuggestions = () => {
    setResponse(null)
    input.current?.focus({ preventScroll: true })
  }
  const prefill = (draft: string) => {
    setError(undefined)
    setText(draft)
    input.current?.focus({ preventScroll: true })
  }
  const heading = `What should ${workspace.name} do next?`

  const contents = (
    <div data-slot="workspace-brief" className={`flex flex-1 flex-col items-center ${inPhoneSheet ? '' : compact ? 'px-1 pt-6 pb-8' : 'px-6 pt-[clamp(3rem,22vh,13rem)] pb-16'}`}>
      <div className="flex w-full max-w-[640px] flex-col gap-3">
        {inPhoneSheet ? null : (
          <h1 className={`mb-2 text-center font-semibold tracking-tight text-foreground ${compact ? 'text-2xl' : 'text-3xl'}`} data-slot="ws-home-heading">{heading}</h1>
        )}
        {firstMessage.pending ? (
          <GoalFirstMessageRecovery message={firstMessage.pending} busy={firstMessage.busy} onRetry={async () => {
            const delivered = await firstMessage.retry()
            if (delivered) {
              clearDraft(delivered.text)
              finishGoal(delivered)
            }
          }} />
        ) : (
          <form data-slot="ws-say" className="rounded-xl border border-border bg-card focus-within:border-primary/55" onSubmit={(event) => {
            event.preventDefault()
            queueSend()
          }}>
            <textarea
              ref={input}
              autoFocus={compact && !inPhoneSheet && !unavailable}
              rows={2}
              value={text}
              readOnly={phase !== null || held}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault()
                  queueSend()
                }
              }}
              aria-label={heading}
              placeholder="Describe the work, ask a question, or say “every Monday…”"
              className="block min-h-16 w-full resize-none bg-transparent px-4 pt-3.5 text-base leading-normal text-foreground outline-none placeholder:text-soft-foreground sm:min-h-20"
            />
            <div className="flex items-end justify-between gap-3 px-4 pb-3">
              <span className="min-w-0 text-label text-soft-foreground">Becomes a goal, joins one, or asks you to decide</span>
              <Button type="submit" size="sm" className="shrink-0" aria-label="Send" disabled={!text.trim() || text.trim() === uncertainDraft || phase !== null || held || firstMessage.busy || unavailable}>
                Send <SendIcon aria-hidden="true" />
              </Button>
            </div>
          </form>
        )}
        {status ? <p className={LINE}>{status}</p> : null}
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
          <ReceiptCard workspaceId={workspace.id} receipt={response} goals={goals} onMoved={setResponse} onBack={backToSuggestions} />
        ) : null}
        {response?.kind === 'routed' ? (
          <WorkspaceHomeAnswer slot="ws-say-routed" request={response.request} tone={routedAsk ? 'ask' : 'done'}
            headline={routedAsk ? response.reply.text.split('\n', 1)[0] || 'Which goal is this part of?' : response.reply.text}
            onBack={backToSuggestions}>
            {routedAsk ? (
              <AskForm
                key={response.reply.id}
                ask={{ ...routedAsk, id: response.reply.id }}
                ownerId={workspace.id}
                delivery={{ mode: 'live', isPending: sending, send: answerRouting }}
                asker={workspace.name}
                composerBelow={false}
                reviewSubmit={reviewSubmit}
              />
            ) : null}
          </WorkspaceHomeAnswer>
        ) : null}
        {response?.kind === 'asked' ? <AskReply workspaceId={workspace.id} text={response.text} floor={response.floor} onBack={backToSuggestions} /> : null}
        {response?.kind === 'routine' ? (
          <WorkspaceHomeAnswer slot="ws-say-routine" request={response.request} tone="ask" headline="Set this up as a routine?" onBack={backToSuggestions}>
            <RoutineApproval
              value={response}
              goals={goals}
              busy={sending || unavailable}
              onChange={setResponse}
              onConfirm={() => void confirmRoutine()}
              onEdit={backToSuggestions}
            />
          </WorkspaceHomeAnswer>
        ) : null}
        {response || phase ? null : <Suggestions workspace={workspace} onPrefill={prefill} />}
      </div>
    </div>
  )
  if (!inPhoneSheet) return contents
  return (
    <Sheet open={sheetOpen} onOpenChange={setSheetOpen}>
      <SheetTrigger asChild>
        <Button className="min-h-11 w-full max-w-64"><PlusIcon aria-hidden="true" /> Say something</Button>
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
    <section className="space-y-2.5 text-ui" aria-label="Routine approval">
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

function AskReply({ workspaceId, text, floor, onBack }: { workspaceId: string; text: string; floor: number | null; onBack: () => void }) {
  const { messages } = useManagerChat(workspaceId)
  const reply = askReplyText(messages, text, floor)
  return (
    <WorkspaceHomeAnswer slot="ws-say-reply" request={text} headline={reply ? 'Answered' : 'Sent to workspace chat'} onBack={onBack}>
      {reply ? <div className="text-ui text-muted-foreground"><Markdown>{reply}</Markdown></div> : null}
      <div><AnswerPrimary to={workspaceChatPath(workspaceId)} color={null}>Open chat</AnswerPrimary></div>
    </WorkspaceHomeAnswer>
  )
}

function Suggestions({ workspace, onPrefill }: { workspace: ManagerSummary; onPrefill: (text: string) => void }) {
  const { predictions, loading } = useWorkspacePredictions(workspace)
  return loading ? null : <WorkspaceHomeSuggestions predictions={predictions.slice(0, MAX_PREDICTIONS)} onPrefill={onPrefill} />
}

function ReceiptCard({ workspaceId, receipt, goals, onMoved, onBack }: {
  workspaceId: string
  receipt: Receipt
  goals: readonly GoalSummary[]
  onMoved: (receipt: Receipt) => void
  onBack: () => void
}) {
  const moveTask = useMoveGoalTask(workspaceId)
  const goal = receipt.goalId ? goals.find((entry) => entry.id === receipt.goalId) : undefined
  const move = receipt.move
  const targets = move ? goals.filter((entry) => entry.id !== move.goalId && entry.status !== 'done') : []
  const headline = goal && receipt.headline.endsWith(goal.title)
    ? <>{receipt.headline.slice(0, -goal.title.length)}{goal.color ? <GoalSwatch color={goal.color} className="mx-1 align-[-1px]" /> : null}{goal.title}</>
    : receipt.headline
  const doMove = (targetId: string) => {
    if (!move) return
    const target = targets.find((entry) => entry.id === targetId)
    if (!target) return
    moveTask.mutate({ targetGoalId: target.id, projectId: move.projectId, runId: move.runId }, {
      onSuccess: () => onMoved({
        ...receipt, headline: `Moved to ${target.title}`, goalId: target.id,
        detail: 'The task now belongs to this goal.',
        primary: { label: 'Open task', to: goalTaskPath(workspaceId, target.id, move.projectId, move.runId) },
        move: { ...move, goalId: target.id },
      }),
      onError: (failure) => toast(failure instanceof Error ? failure.message : 'Could not move the task.', { tone: 'danger' }),
    })
  }
  return (
    <WorkspaceHomeAnswer slot="ws-say-done" request={receipt.request} headline={headline} onBack={onBack}>
      {receipt.detail ? <p className="text-ui text-muted-foreground">{receipt.detail}</p> : null}
      <div className="flex flex-wrap items-center gap-3">
        <AnswerPrimary to={receipt.primary.to} color={goal?.color ?? null}>{receipt.primary.label}</AnswerPrimary>
        {receipt.primary.label === 'Open task' && goal ? <Link to={goalPath(workspaceId, goal.id)} className={`${LINK} text-ui`}>Open goal</Link> : null}
        {targets.length > 0 ? (
          <Select value="" disabled={moveTask.isPending} onValueChange={doMove}>
            <SelectTrigger aria-label="Move to another goal" size="sm" className="w-auto"><SelectValue placeholder="Move" /></SelectTrigger>
            <SelectContent>
              {targets.map((entry) => <SelectItem key={entry.id} value={entry.id}>{entry.title}</SelectItem>)}
            </SelectContent>
          </Select>
        ) : null}
      </div>
    </WorkspaceHomeAnswer>
  )
}

type ChatLine = { kind: string; seq: number; text?: string }

/** The latest reply to the submitted question, bounded by the transcript's pre-send cursor. */
export function askReplyText(messages: readonly ChatLine[], text: string, floor: number | null): string {
  const asked = messages.filter((message) => message.kind === 'user' && message.text === text)
  const mine = floor === null ? asked.at(-1) : asked.find((message) => message.seq > floor)
  const reply = mine ? messages.find((message) => message.kind === 'assistant' && message.seq > mine.seq) : undefined
  return reply?.text ?? ''
}
