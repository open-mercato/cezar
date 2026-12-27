import { useQueryClient } from '@tanstack/react-query'
import { FOR_YOU_RANK, forYouBriefingLine, type ForYouActionContext, type ForYouItem, type ForYouKind, type ForYouResponse, type ForYouWorkspace } from '@open-mercato/cezar-api-client'
import { ChevronLeftIcon, ChevronRightIcon, ExternalLinkIcon, HistoryIcon, InboxIcon } from 'lucide-react'
import * as React from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'

import { attentionKeys, useAttention } from '@/api/attention'
import { changeForYouAnswer, handBackForYou, keepForYouAction, restartGoalTaskPreview } from '@/api/for-you'
import { goalQueryKeys, sendGoalTaskTryVerdict } from '@/api/goals'
import { useQuestions } from '@/api/questions'
import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { toast } from '@/components/ui/toaster'
import { LiveNowProvider, RelativeAge } from '@/lib/live-now'
import { inlineReferenceText } from '@/lib/managers'
import { cn } from '@/lib/utils'
import { ManagerProjectsContext, ManagerReferenceText } from '@/routes/manager/manager-reference'
import { optionAnswer } from '@/routes/now/now-attention-model'
import { OptionChips } from '@/routes/now/option-chips'
import { useNeedsYouActions } from '@/routes/now/use-needs-you-actions'
import { QuestionDetails } from '@/routes/questions/question-states'
import { SingleQuestionCard } from '@/routes/questions/questions-route'
import { DONT_POST_ANSWER } from '@/routes/task-thread/dont-post-answer'

import { useForYou } from './for-you'
import { ForYouSkipped } from './for-you-skipped'
import { actedToday, focusItem, forgetActed, noteActed, sendLater, useForYouState, useForYouVisit, type ActedEntry } from './for-you-store'
import { chatMessageHash } from './goal/chat-message-href'
import { NewViewPage, useNewViewPhone } from './new-view-shell'
import { FOR_YOU_WORKSPACE_PARAM, forYouWorkspacePath, goalPath, goalTaskPath, NEW_VIEW_FOR_YOU, NEW_VIEW_FOR_YOU_HISTORY, NEW_VIEW_TASKS, newViewTaskPath } from './paths'

/**
 * For you, Next up (spec 2026-12-18-for-you-next-up): one card, the next thing only the user can do,
 * with the rest in a short Up next queue. Machinery (the task, its logs) is one tap away.
 */
export function ForYouPage() {
  useForYouVisit()
  // Mounted so attention frames refresh the list (it is keyed under the attention key).
  useAttention()
  const forYou = useForYou()
  const state = useForYouState()
  const phone = useNewViewPhone()
  const [params] = useSearchParams()
  const data = forYou.data
  const clock = clockLabel(forYou.since)

  if (forYou.loading) return <ScreenLoading label="Loading what is for you…" />
  if (forYou.error) {
    return (
      <NewViewPage title="For you" slot="new-view-for-you">
        <CenteredState icon={<InboxIcon />} tone="danger" heading="h2" title="For you did not load" subtitle={forYou.error.message}
          action={<Button type="button" variant="outline" onClick={forYou.refetch}>Try again</Button>} />
      </NewViewPage>
    )
  }
  // The workspace stack is the phone's, and only with two or more workspaces (design variant C).
  const stacked = phone && (data?.workspaces.length ?? 0) > 1
  const workspaces = stacked ? forYouWorkspaces(data, forYou.items) : []
  const asked = params.get(FOR_YOU_WORKSPACE_PARAM)
  const scope = asked ? workspaces.find((workspace) => workspace.id === asked) : undefined
  if (scope) {
    const items = forYou.items.filter((item) => workspaceKeyOf(item.workspace?.id, workspaces) === scope.id)
    const history = `${NEW_VIEW_FOR_YOU_HISTORY}?${FOR_YOU_WORKSPACE_PARAM}=${encodeURIComponent(scope.id)}`
    return (
      <ForYouQueuePage key={scope.id} items={items} later={state.later} title={scope.name}
        briefing={forYouBriefingLine(scope.briefing, clock)} back
        doneToday={actedToday(state).filter((entry) => workspaceKeyOf(entry.workspaceId ?? entry.goal?.workspaceId, workspaces) === scope.id).length}
        today={scope.today} running={scope.running} retrying={scope.retrying} goalsMoving={scope.briefing.goalsMoving}
        history={history} here cleared={scope.name} calmTitle={`Nothing in ${scope.name}`} />
    )
  }
  const briefing = data ? forYouBriefingLine(data.briefing, clock) : ''
  if (stacked) return <WorkspaceStack workspaces={workspaces} items={forYou.items} ranked={data?.items ?? []} briefing={briefing} clock={clock} data={data} />
  return (
    <ForYouQueuePage items={forYou.items} later={state.later} title="For you" briefing={briefing} doneToday={forYou.doneToday}
      today={data?.history.today ?? 0} running={data?.moving.running ?? 0} retrying={data?.moving.retrying ?? 0} goalsMoving={data?.briefing.goalsMoving ?? 0} />
  )
}

/** Items For you could not place in a listed workspace get a card of their own. */
const ELSEWHERE = '-'
const workspaceKeyOf = (workspaceId: string | undefined, workspaces: readonly ForYouWorkspace[]) =>
  workspaceId && workspaces.some((workspace) => workspace.id === workspaceId) ? workspaceId : ELSEWHERE

/** The workspaces the stack lists: the server's, in its order, plus Elsewhere when an item has none of them. */
export function forYouWorkspaces(data: ForYouResponse | undefined, items: readonly ForYouItem[]): ForYouWorkspace[] {
  const list = [...(data?.workspaces ?? [])]
  if (items.some((item) => workspaceKeyOf(item.workspace?.id, list) === ELSEWHERE)) {
    list.push({ id: ELSEWHERE, name: 'Elsewhere', briefing: { since: data?.briefing.since ?? '', merged: [], goalsDone: 0, goalsMoving: 0 }, running: 0, retrying: 0, today: 0 })
  }
  return list
}

/** Told when an action on a card succeeded: a workspace page then returns to the stack once it is empty. */
const ForYouSettledContext = React.createContext<(() => void) | null>(null)

/** Back to the stack: Back itself when the stack opened this page, so phone Back never loops into it. */
function useBackToStack() {
  const navigate = useNavigate()
  const { state } = useLocation()
  const fromStack = (state as { forYouStack?: boolean } | null)?.forYouStack === true
  return React.useCallback(() => {
    if (fromStack) void navigate(-1)
    else void navigate(NEW_VIEW_FOR_YOU, { replace: true })
  }, [fromStack, navigate])
}

function ForYouQueuePage({ items, later, title, briefing, back = false, doneToday, today, running, retrying, goalsMoving, history = NEW_VIEW_FOR_YOU_HISTORY, here = false, cleared, calmTitle }: {
  items: readonly ForYouItem[]
  later: readonly string[]
  title: string
  briefing: string
  /** On the workspace stack: a way back to it in the header. */
  back?: boolean
  doneToday: number
  today: number
  running: number
  retrying: number
  goalsMoving: number
  /** The history this page opens: a workspace's own, filtered to it. */
  history?: string
  here?: boolean
  /** The workspace's name: emptying its queue here returns to the stack. */
  cleared?: string
  calmTitle?: string
}) {
  const { referenceProjects } = useNeedsYouActions()
  const toStack = useBackToStack()
  const n = items.length
  const left = React.useRef(n)
  left.current = n
  // Only after the action succeeded: a failure puts the item back and the page stays.
  const settled = React.useCallback(() => {
    if (!cleared || left.current > 0) return
    toast(`${cleared} is clear.`, HISTORY_TOAST)
    toStack()
  }, [cleared, toStack])
  const [focus, ...rest] = items
  const leading = back ? (
    <button type="button" onClick={toStack} data-slot="for-you-stack-back"
      className="-ml-1 inline-flex h-9 items-center gap-0.5 rounded-md pr-1 text-ui text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
      <ChevronLeftIcon className="size-4" aria-hidden="true" />For you
    </button>
  ) : undefined
  return (
    <NewViewPage title={title} subtitle={n ? `${n} for you · ${briefing}` : briefing} leading={leading} slot="new-view-for-you">
      <ManagerProjectsContext.Provider value={referenceProjects}>
        <ForYouSettledContext.Provider value={settled}>
          <LiveNowProvider intervalMs={30_000}>
            <div data-slot="for-you" className="mx-auto flex w-full max-w-[560px] flex-col">
              {focus ? (
                <>
                  <Progress done={doneToday} open={n} />
                  <FocusCard key={`${focus.key}\u0000${focus.since}`} item={focus} canLater={n > 1} />
                  {rest.length > 0 ? <UpNext items={rest} later={later} /> : null}
                </>
              ) : <Calm today={today} goalsMoving={goalsMoving} history={history} {...(calmTitle ? { title: calmTitle } : {})} />}
              <ForYouSkipped />
              <QuietLines today={focus ? today : 0} running={running} retrying={retrying} history={history} here={here} />
            </div>
          </LiveNowProvider>
        </ForYouSettledContext.Provider>
      </ManagerProjectsContext.Provider>
    </NewViewPage>
  )
}

/** A workspace card's line in the design's short words ("#409 merged · 2 moving"), else when its briefing starts. */
export function workspaceCardLine(briefing: ForYouWorkspace['briefing'], clock: string): string {
  const merged = briefing.merged.length === 1 ? `#${briefing.merged[0]!.number} merged` : briefing.merged.length > 1 ? `${briefing.merged.length} merged` : ''
  const parts = [merged, briefing.goalsDone ? `${briefing.goalsDone} done` : '', briefing.goalsMoving ? `${briefing.goalsMoving} moving` : ''].filter(Boolean)
  return parts.length ? parts.join(' · ') : `Since ${clock}`
}

/**
 * One card per workspace: its count, its next item and its own briefing. Busy workspaces sort by
 * their top item's kind, then the larger count, from the server's ranking (Later and focus move
 * nothing here); workspaces with nothing for you sit last.
 */
function WorkspaceStack({ workspaces, items, ranked, briefing, clock, data }: {
  workspaces: readonly ForYouWorkspace[]
  items: readonly ForYouItem[]
  ranked: readonly ForYouItem[]
  briefing: string
  clock: string
  data: ForYouResponse | undefined
}) {
  const n = items.length
  const open = new Set(items.map((item) => item.key))
  const byWorkspace = new Map<string, ForYouItem[]>()
  for (const item of ranked) {
    if (!open.has(item.key)) continue
    const key = workspaceKeyOf(item.workspace?.id, workspaces)
    byWorkspace.set(key, [...(byWorkspace.get(key) ?? []), item])
  }
  const top = (id: string) => FOR_YOU_RANK[byWorkspace.get(id)![0]!.kind]
  const busy = workspaces.filter((workspace) => byWorkspace.has(workspace.id))
    .sort((a, b) => top(a.id) - top(b.id) || byWorkspace.get(b.id)!.length - byWorkspace.get(a.id)!.length)
  const clear = workspaces.filter((workspace) => !byWorkspace.has(workspace.id))
  return (
    <NewViewPage title="For you" subtitle={n ? `${n} for you · ${briefing}` : briefing} slot="new-view-for-you">
      <div data-slot="for-you-stack" className="mx-auto flex w-full max-w-[560px] flex-col gap-2.5">
        {n === 0 ? <Calm today={data?.history.today ?? 0} goalsMoving={data?.briefing.goalsMoving ?? 0} /> : null}
        {busy.map((workspace) => {
          const mine = byWorkspace.get(workspace.id)!
          const next = mine[0]!
          return (
            <Link key={workspace.id} to={forYouWorkspacePath(workspace.id)} state={{ forYouStack: true }} data-slot="for-you-workspace-card"
              className="block rounded-2xl border border-border bg-card px-3.5 py-3 outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50">
              <span className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate text-body font-semibold text-foreground">{workspace.name}</span>
                <span data-slot="for-you-workspace-count" className="text-label font-semibold text-violet tabular-nums">{mine.length}</span>
              </span>
              <span className="mt-1 block truncate text-ui text-foreground">
                <span className={cn('eyebrow', KIND[next.kind].tone)}>{next.kind === 'branch' && next.branchNeed ? BRANCH_LABEL[next.branchNeed] : KIND[next.kind].label}</span>
                {' · '}{inlineReferenceText(next.title)}
              </span>
              <span className="mt-0.5 block truncate text-label text-soft-foreground">{workspaceCardLine(workspace.briefing, clock)}</span>
            </Link>
          )
        })}
        {n > 0 && clear.map((workspace) => {
          const line = workspaceCardLine(workspace.briefing, clock)
          return (
            <Link key={workspace.id} to={forYouWorkspacePath(workspace.id)} state={{ forYouStack: true }} data-slot="for-you-workspace-card" data-clear=""
              className="block rounded-2xl border border-border px-3.5 py-2.5 outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50">
              <span className="flex items-baseline gap-2">
                <span className="min-w-0 flex-1 truncate text-body text-muted-foreground">{workspace.name}</span>
                <span className="text-label text-soft-foreground">nothing for you</span>
              </span>
              {line.startsWith('Since ') ? null : <span className="mt-0.5 block truncate text-label text-soft-foreground">{line}</span>}
            </Link>
          )
        })}
        <ForYouSkipped />
        {data ? <QuietLines today={n ? data.history.today : 0} running={data.moving.running} retrying={data.moving.retrying} /> : null}
      </div>
    </NewViewPage>
  )
}

const KIND: Record<ForYouKind, { label: string; tone: string }> = {
  approve: { label: 'Approve', tone: 'text-success' },
  ask: { label: 'Answer', tone: 'text-violet' },
  publish: { label: 'Publish review', tone: 'text-info' },
  wait: { label: 'Waiting on you', tone: 'text-warning' },
  try: { label: 'Try it', tone: 'text-violet' },
  restart: { label: 'Restart preview', tone: 'text-info' },
  failed: { label: 'Failed · needs you', tone: 'text-danger' },
  branch: { label: 'Branch needs a hand', tone: 'text-danger' },
}

const BRANCH_LABEL = { 'fix-checks': 'Checks failing', 'resolve-conflicts': 'Merge conflicts', 'create-pr': 'Ready for a pull request' } as const

/** "10:30" today, "9 Dec, 10:30" before. */
export function clockLabel(at: string, now: Date = new Date()): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return date.toDateString() === now.toDateString() ? time : `${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`
}

/** Where the item came from: the goal chat at its message, else the goal, else the task. */
export function sourceHref(item: ForYouItem): string | undefined {
  if (item.workspace && item.goal) {
    return `${goalPath(item.workspace.id, item.goal.id)}${item.source ? chatMessageHash(item.source.messageId) : ''}`
  }
  if (item.task) return newViewTaskPath(item.task.projectId, item.task.runId)
  return undefined
}

/** The machinery one step away: the task beside its goal's chat, else the task page. */
export function detailsHref(item: ForYouItem): string | undefined {
  if (!item.task) return undefined
  return item.workspace && item.goal
    ? goalTaskPath(item.workspace.id, item.goal.id, item.task.projectId, item.task.runId)
    : newViewTaskPath(item.task.projectId, item.task.runId)
}

/** What For you sends with an action, so the route logs it in the history (spec 2026-12-18-for-you-history). */
export function forYouContext(item: ForYouItem, device: 'phone' | 'desktop'): ForYouActionContext {
  return {
    itemKey: item.key,
    title: item.title.slice(0, 500),
    device,
    ...(item.workspace ? { workspace: item.workspace } : {}),
    ...(item.goal ? { goal: item.goal } : {}),
    ...(item.source ? { sourceMessageId: item.source.messageId } : {}),
    ...(item.task ? { task: { projectId: item.task.projectId, runId: item.task.runId } } : {}),
  }
}

const HISTORY_TOAST = { action: { label: 'History', href: NEW_VIEW_FOR_YOU_HISTORY } } as const

function Progress({ done, open }: { done: number; open: number }) {
  const total = Math.min(done + open, 12)
  const filled = Math.min(done, Math.max(0, total - 1))
  return (
    <div data-slot="for-you-progress" aria-hidden="true" className="mb-3 flex gap-1">
      {Array.from({ length: total }, (_, index) => (
        <span key={index} className={cn('h-1 flex-1 rounded-full', index < filled ? 'bg-foreground' : index === filled ? 'bg-violet' : 'bg-border')} />
      ))}
    </div>
  )
}

function Kind({ item }: { item: ForYouItem }) {
  const meta = KIND[item.kind]
  return <p className={cn('eyebrow', meta.tone)}>{item.kind === 'branch' && item.branchNeed ? BRANCH_LABEL[item.branchNeed] : meta.label}</p>
}

function useActed(item: ForYouItem) {
  return React.useCallback((what: string) => {
    const entry: ActedEntry = {
      key: item.key, since: item.since, kind: item.kind, title: item.title, what, at: new Date().toISOString(),
      ...(item.workspace && item.goal ? { goal: { workspaceId: item.workspace.id, goalId: item.goal.id, title: item.goal.title } } : {}),
      ...(item.workspace ? { workspaceId: item.workspace.id } : {}),
      ...(item.source ? { messageId: item.source.messageId } : {}),
    }
    noteActed(entry)
  }, [item])
}

function FocusCard({ item, canLater }: { item: ForYouItem; canLater: boolean }) {
  const source = sourceHref(item)
  const details = detailsHref(item)
  const origin = item.attention?.managerId ? { id: item.attention.managerId, name: item.attention.managerName ?? item.workspace?.name ?? '' } : undefined
  return (
    <article data-slot="for-you-focus" data-kind={item.kind} className="rounded-2xl border border-border bg-card p-4 shadow-sm">
      <Kind item={item} />
      <h2 data-slot="for-you-title" className="mt-1.5 text-lead leading-snug font-semibold wrap-anywhere text-foreground">
        <ManagerReferenceText text={item.title} origin={origin} />
      </h2>
      {item.questionDetails ? <QuestionDetails className="mt-1.5"><ManagerReferenceText text={item.questionDetails} origin={origin} /></QuestionDetails> : null}
      {item.reopenedFrom ? (
        <p data-slot="for-you-reopened" className="mt-1.5 text-label text-violet">
          Reopened from history ·{' '}
          <Link to={`${NEW_VIEW_FOR_YOU_HISTORY}#${item.reopenedFrom.actionId}`} className="underline decoration-dotted underline-offset-2">
            {inlineReferenceText(item.reopenedFrom.what)} at {clockLabel(item.reopenedFrom.at)}
          </Link>
        </p>
      ) : null}
      {item.detail ? <p className="mt-1.5 text-ui leading-normal text-muted-foreground">{inlineReferenceText(item.detail)}</p> : null}
      <div data-slot="for-you-actions" className="mt-3 flex flex-wrap items-center gap-2">
        <Actions item={item} />
      </div>
      <div className="mt-3.5 flex items-center gap-2 border-t border-border pt-2.5 text-label text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {source ? (
            <Link to={source} data-slot="for-you-source" className="underline decoration-dotted underline-offset-2 hover:text-foreground">
              {[item.workspace?.name, item.goal?.title].filter(Boolean).map((part) => inlineReferenceText(part!)).join(' · ') || 'Open where it came from'}
            </Link>
          ) : item.workspace?.name}
          {' · '}<RelativeAge at={item.since} />
          {details ? <>{' · '}<Link to={details} data-slot="for-you-details" className="underline decoration-dotted underline-offset-2 hover:text-foreground">Details</Link></> : null}
        </span>
        {canLater ? (
          <Button type="button" size="sm" variant="ghost" data-slot="for-you-later" onClick={() => { sendLater(item.key); toast('Moved to the end of the queue.') }}>Later</Button>
        ) : null}
      </div>
    </article>
  )
}

/** The one primary action per kind; merges take two presses and reviews are read before posting. */
function Actions({ item }: { item: ForYouItem }) {
  const { attentionActions } = useNeedsYouActions()
  const queryClient = useQueryClient()
  const acted = useActed(item)
  const [busy, setBusy] = React.useState(false)
  const [armed, setArmed] = React.useState(false)
  const [noting, setNoting] = React.useState(false)
  const [note, setNote] = React.useState('')
  const [reading, setReading] = React.useState(false)
  const [own, setOwn] = React.useState('')
  const forYou = forYouContext(item, useNewViewPhone() ? 'phone' : 'desktop')
  const settled = React.useContext(ForYouSettledContext)
  const attention = item.attention
  const source = sourceHref(item)
  const details = detailsHref(item)
  const manager = item.workspace?.name || 'the manager'
  const run = (work: () => Promise<unknown>, what: string, said: string, failed: string) => {
    if (busy) return
    setBusy(true)
    acted(what)
    void work().then(() => {
      toast(said, HISTORY_TOAST)
      settled?.()
      // Its history count and the next item: Try it, restart and hand-back refresh nothing else.
      void queryClient.invalidateQueries({ queryKey: attentionKeys.all })
    }, (error: unknown) => {
      forgetActed(item.key, item.since)
      toast(`${failed}: ${error instanceof Error ? error.message : String(error)}`, { tone: 'danger' })
    }).finally(() => setBusy(false))
  }
  const open = (text: string, primary = false) => source
    ? <Button asChild size="sm" variant={primary ? 'primary' : 'ghost'}><Link to={source} data-slot="for-you-open">{text}</Link></Button>
    : null
  const handBack = item.handBack && item.workspace && item.goal && item.task
    ? () => run(() => handBackForYou({ workspaceId: item.workspace!.id, goalId: item.goal!.id, projectId: item.task!.projectId, runId: item.task!.runId, need: item.handBack!, forYou }),
      `Handed to ${manager}`, `Handed to ${manager}. It shows under Moving on its own.`, 'Could not hand it back')
    : undefined

  const reopened = item.reopenedFrom
  const keep = reopened ? (
    <Button size="sm" variant="ghost" disabled={busy} data-slot="for-you-keep"
      onClick={() => run(async () => {
        await keepForYouAction(reopened.actionId)
        await queryClient.invalidateQueries({ queryKey: attentionKeys.all })
      }, 'Kept', 'Kept what you decided.', 'Could not keep it')}>
      Keep what I decided
    </Button>
  ) : null
  // A reopened answer is answered again through the history (its question already closed).
  if (reopened && item.kind === 'ask' && !attention) {
    const change = (text: string, chosen?: string) => run(async () => {
      await changeForYouAnswer(reopened.actionId, { text, ...(chosen ? { chosen } : {}), device: forYou.device! })
      await queryClient.invalidateQueries({ queryKey: attentionKeys.all })
    }, `Changed: ${chosen ?? text}`, `Changed your answer to “${inlineReferenceText(chosen ?? text)}”.`, 'Could not change the answer')
    return (
      <>
        {item.options?.length ? (
          <div data-slot="for-you-change-options" className="flex basis-full flex-wrap gap-2">
            {item.options.map((label) => (
              <Button key={label} size="sm" variant="outline" disabled={busy} onClick={() => change(label, label)}>{inlineReferenceText(label)}</Button>
            ))}
          </div>
        ) : null}
        <form data-slot="for-you-change-own" className="flex w-full items-center gap-2" onSubmit={(event) => { event.preventDefault(); if (own.trim()) change(own.trim()) }}>
          <input value={own} maxLength={20_000} onChange={(event) => setOwn(event.target.value)} placeholder="Something else…" aria-label="Something else" autoComplete="off"
            className="h-[30px] min-w-0 flex-1 rounded-md border border-border bg-card px-2.5 text-ui outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
          <Button type="submit" size="sm" variant="outline" disabled={busy || !own.trim()}>Send</Button>
        </form>
        {keep}
      </>
    )
  }

  switch (item.kind) {
    case 'approve':
      if (!attention) return open('Open', true)
      return (
        <>
          <Button size="sm" disabled={busy} data-slot="for-you-approve" data-armed={armed || undefined}
            className={armed ? 'bg-success text-primary-foreground hover:bg-success/90' : undefined}
            onClick={() => {
              if (!armed) { setArmed(true); return }
              setArmed(false)
              run(() => attentionActions.decide(attention, 'approve', { forYou }), 'Approved', 'Approved.', 'Could not approve')
            }}
            onBlur={() => setArmed(false)}>
            {armed ? 'Press again to approve' : 'Approve'}
          </Button>
          {open('See it')}
        </>
      )
    case 'ask':
      if (attention?.options?.length) {
        return (
          <>
            <OptionChips options={attention.options} href={source ?? '#'} busy={busy} slot="for-you-answer" primaryFirst className="basis-full"
              onPick={(label) => run(() => attentionActions.answer(attention, optionAnswer(attention, label), { forYou }), `Answered: ${label}`, `Answered “${inlineReferenceText(label)}”.`, 'Could not send the answer')} />
            {open('Something else…')}
          </>
        )
      }
      return open('Answer', true)
    case 'publish':
      return (
        <>
          <Button size="sm" data-slot="for-you-read-draft" onClick={() => setReading(true)}>Read the draft</Button>
          <PublishSheet item={item} forYou={forYou} open={reading} onOpenChange={setReading}
            onDone={(text) => { setReading(false); acted(text === DONT_POST_ANSWER ? 'Not posted' : text === 'Dismissed' ? 'Dismissed' : 'Review sent'); toast('Sent.', HISTORY_TOAST); settled?.() }} />
        </>
      )
    case 'wait':
      return open('Reply', true)
    case 'try': {
      const tryIt = item.tryIt
      if (!tryIt || !item.workspace || !item.goal || !item.task) return open('Open', true)
      const external = /^https?:\/\//i.test(tryIt.target)
      const target = external ? tryIt.target : goalTaskPath(item.workspace.id, item.goal.id, item.task.projectId, item.task.runId, 'preview')
      const send = (verdict: 'good' | 'not-yet') => run(
        async () => {
          const text = note.trim()
          await sendGoalTaskTryVerdict(item.workspace!.id, item.goal!.id, item.task!, { verdict, ...(verdict === 'not-yet' && text ? { note: text } : {}), forYou })
          void queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(item.workspace!.id) })
        },
        verdict === 'good' ? 'Looks good' : `Not yet${note.trim() ? `: ${note.trim()}` : ''}`,
        verdict === 'good' ? `Thanks. ${manager} carries on with it.` : 'Sent back. It comes back here when it is ready again.',
        'Could not send it',
      )
      return (
        <>
          <Button asChild size="sm" variant="outline">
            {external
              ? <a href={target} target="_blank" rel="noreferrer" data-slot="for-you-try-open"><ExternalLinkIcon className="size-3.5" aria-hidden="true" />{tryIt.label ?? 'Open'}</a>
              : <Link to={target} data-slot="for-you-try-open"><ExternalLinkIcon className="size-3.5" aria-hidden="true" />{tryIt.label ?? 'Open preview'}</Link>}
          </Button>
          <Button size="sm" disabled={busy} data-slot="for-you-good" onClick={() => send('good')}>Looks good</Button>
          <Button size="sm" variant="ghost" disabled={busy} aria-expanded={noting} data-slot="for-you-not-yet" onClick={() => setNoting((value) => !value)}>Not yet</Button>
          {noting ? (
            <form data-slot="for-you-note" className="flex w-full items-center gap-2" onSubmit={(event) => { event.preventDefault(); send('not-yet') }}>
              <input autoFocus value={note} maxLength={1000} onChange={(event) => setNote(event.target.value)}
                placeholder="What is not right yet? (optional)" aria-label="What is not right yet? (optional)" autoComplete="off"
                className="h-[30px] min-w-0 flex-1 rounded-md border border-border bg-card px-2.5 text-ui outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
              <Button type="submit" size="sm" variant="outline" disabled={busy} data-slot="for-you-send-back">Send back</Button>
            </form>
          ) : null}
          {keep}
        </>
      )
    }
    case 'restart':
      if (!item.workspace || !item.goal || !item.task) return open('Open', true)
      return (
        <Button size="sm" disabled={busy} data-slot="for-you-restart"
          onClick={() => run(() => restartGoalTaskPreview(item.workspace!.id, item.goal!.id, item.task!, forYou), 'Restart asked',
            `${manager} restarts it. It comes back here to try.`, 'Could not ask for the restart')}>
          Restart preview
        </Button>
      )
    case 'failed':
    case 'branch':
      return (
        <>
          {handBack ? <Button size="sm" disabled={busy} data-slot="for-you-hand-back" onClick={handBack}>Let {manager} handle it</Button> : open('Open', true)}
          {details ? <Button asChild size="sm" variant="ghost"><Link to={details} data-slot="for-you-logs">Look myself</Link></Button> : null}
          {keep}
        </>
      )
  }
}

/** The review draft in full: the Questions card, so items, state and body are picked before anything posts. */
function PublishSheet({ item, forYou, open, onOpenChange, onDone }: { item: ForYouItem; forYou: ForYouActionContext; open: boolean; onOpenChange: (open: boolean) => void; onDone: (text: string) => void }) {
  const questions = useQuestions(open)
  const question = questions.data?.open.find((entry) => entry.key === item.attention?.questionKey)
  const source = sourceHref(item)
  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="bottom" aria-describedby={undefined} data-slot="for-you-publish-sheet" className="max-h-[88dvh] gap-0 overflow-y-auto rounded-t-2xl px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <SheetTitle className="px-1 pb-2 text-body font-semibold">{inlineReferenceText(item.title)}</SheetTitle>
        {question ? (
          <SingleQuestionCard item={question} forYou={forYou} onAnswered={onDone} onDismissed={() => onDone('Dismissed')} />
        ) : questions.isPending ? (
          <p className="px-1 py-6 text-ui text-muted-foreground">Loading the draft…</p>
        ) : (
          <p className="px-1 py-6 text-ui text-muted-foreground">
            This draft is no longer open here.{source ? <> <Link to={source} className="underline underline-offset-2">Open it in the chat</Link>.</> : null}
          </p>
        )}
      </SheetContent>
    </Sheet>
  )
}

function UpNext({ items, later }: { items: readonly ForYouItem[]; later: readonly string[] }) {
  return (
    <section data-slot="for-you-up-next" aria-labelledby="for-you-up-next" className="mt-6">
      <h3 id="for-you-up-next" className="mb-1 eyebrow text-soft-foreground">Up next</h3>
      <ul>
        {items.map((item) => (
          <li key={item.key} className="border-b border-border last:border-b-0">
            <button type="button" data-slot="for-you-next-row" onClick={() => { focusItem(item.key); globalThis.scrollTo?.({ top: 0 }) }}
              className="flex min-h-11 w-full items-center gap-2.5 py-2 text-left outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50">
              <span className="min-w-0 flex-1">
                <span className="block truncate text-body text-foreground">{inlineReferenceText(item.title)}</span>
                <span className="block truncate text-label text-soft-foreground">
                  {item.kind === 'branch' && item.branchNeed ? BRANCH_LABEL[item.branchNeed] : KIND[item.kind].label}
                  {item.goal ? ` · ${inlineReferenceText(item.goal.title)}` : item.workspace ? ` · ${item.workspace.name}` : ''}
                  {later.includes(item.key) ? ' · later' : ''}
                </span>
              </span>
              <ChevronRightIcon className="size-4 shrink-0 text-soft-foreground" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}

function Calm({ today, goalsMoving, title = 'Nothing needs you', history = NEW_VIEW_FOR_YOU_HISTORY }: { today: number; goalsMoving: number; title?: string; history?: string }) {
  return (
    <div data-slot="for-you-empty" className="px-2 pt-10 pb-4 text-center">
      <div aria-hidden="true" className="mx-auto mb-3.5 size-14 rounded-full bg-[radial-gradient(circle,#fff5d6_0,#ffe7a3_60%,#ffd56b_100%)]" />
      <p className="mb-1 text-lead font-semibold text-foreground">{title}</p>
      <p className="text-ui text-muted-foreground">
        {goalsMoving ? `${goalsMoving} ${goalsMoving === 1 ? 'goal is' : 'goals are'} moving. ` : ''}The next thing for you shows up here.
      </p>
      <p className="mt-5 text-ui">
        <Link to={history} data-slot="for-you-history-link" className="text-violet underline-offset-2 hover:underline">
          {today ? `See what you did today (${today}) ›` : 'See your history ›'}
        </Link>
      </p>
    </div>
  )
}

/** The two quiet doors under the queue: the history, and work moving on its own. */
function QuietLines({ today, running, retrying, history = NEW_VIEW_FOR_YOU_HISTORY, here = false }: { today: number; running: number; retrying: number; history?: string; here?: boolean }) {
  const parts = [running ? `${running} running` : '', retrying ? `${retrying} with the managers` : ''].filter(Boolean).join(' · ')
  if (!today && !parts) return null
  return (
    <div data-slot="for-you-moving" className="mt-6 flex flex-col gap-1.5 border-t border-border pt-2.5 text-label">
      {today ? (
        <Link to={history} data-slot="for-you-history-link" className="inline-flex items-center gap-1.5 text-soft-foreground hover:text-foreground">
          <HistoryIcon className="size-3.5" aria-hidden="true" />You did {today} {today === 1 ? 'thing' : 'things'} today{here ? ' here' : ''} ›
        </Link>
      ) : null}
      {parts ? <Link to={NEW_VIEW_TASKS} className="text-soft-foreground hover:text-foreground">Moving on its own: {parts} ›</Link> : null}
    </div>
  )
}
