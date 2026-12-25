import { useQueryClient } from '@tanstack/react-query'
import { forYouActionVerb, questionSummary, splitQuestionText, type ForYouActionKind, type ForYouHistoryEntry, type ForYouHistoryResponse, type ForYouOutcome } from '@open-mercato/cezar-api-client'
import { ChevronLeftIcon, HistoryIcon } from 'lucide-react'
import * as React from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'

import { attentionKeys } from '@/api/attention'
import { keepForYouAction, reopenForYouAction, useForYouHistory } from '@/api/for-you'
import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Sheet, SheetContent, SheetTitle } from '@/components/ui/sheet'
import { toast } from '@/components/ui/toaster'
import { inlineReferenceText } from '@/lib/managers'
import { cn } from '@/lib/utils'
import { QuestionDetails } from '@/routes/questions/question-states'

import { useForYou } from './for-you'
import { chatMessageHash } from './goal/chat-message-href'
import { NewViewPage, useNewViewPhone } from './new-view-shell'
import { FOR_YOU_WORKSPACE_PARAM, forYouWorkspacePath, goalPath, goalTaskPath, NEW_VIEW_FOR_YOU, newViewTaskPath } from './paths'

/**
 * For you history, the Timeline (spec 2026-12-18-for-you-history): what the user decided in For you,
 * newest first, grouped by day, with what came of it and whether it can still change. A row opens its
 * receipt: a bottom sheet on the phone, a side panel on desktop.
 */
export const KIND_GROUPS: ReadonlyArray<{ id: string; label: string; kinds: readonly ForYouActionKind[] }> = [
  { id: 'answers', label: 'Answers', kinds: ['ask'] },
  { id: 'approvals', label: 'Approvals', kinds: ['approve'] },
  { id: 'reviews', label: 'Reviews', kinds: ['publish', 'nopost'] },
  { id: 'tries', label: 'Tries', kinds: ['try'] },
  { id: 'hand-backs', label: 'Hand-backs', kinds: ['handback'] },
  { id: 'restarts', label: 'Restarts', kinds: ['restart'] },
]

const KIND_NAME: Record<ForYouActionKind, string> = {
  ask: 'Answer', approve: 'Approval', publish: 'Review', nopost: 'Review', try: 'Try it', restart: 'Restart', handback: 'Hand-back', reopen: 'Reopen', keep: 'Keep',
}
const KIND_TONE: Record<ForYouActionKind, string> = {
  ask: 'border-violet text-violet', approve: 'border-success text-success', publish: 'border-info text-info', nopost: 'border-border text-soft-foreground',
  try: 'border-violet text-violet', restart: 'border-info text-info', handback: 'border-warning text-warning', reopen: 'border-border', keep: 'border-border',
}
const NEED_LABEL = { 'fix-checks': 'Get the checks passing', 'resolve-conflicts': 'Resolve the merge conflicts', 'create-pr': 'Open the pull request', failed: 'Look into the failure', waiting: 'Answer the task' } as const
const STATE_LABEL = { comment: 'Comment', approve: 'Approve', 'request-changes': 'Request changes' } as const

const time = (at: string) => new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

/** "Today · Thu 18 Dec", "Yesterday · Wed 17 Dec", "Mon 15 Dec". */
export function dayLabel(at: string, now: Date = new Date()): string {
  const date = new Date(at)
  const day = date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
  if (date.toDateString() === now.toDateString()) return `Today · ${day}`
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  return date.toDateString() === yesterday.toDateString() ? `Yesterday · ${day}` : day
}

/** One line for what came of it, newest outcome first. */
export function outcomeText(outcome: ForYouOutcome, manager = 'The manager'): string {
  const label = outcome.label ? inlineReferenceText(outcome.label) : ''
  switch (outcome.type) {
    case 'message': return `${manager} replied: “${label}”`
    case 'task': return outcome.state === 'started' ? `Started ${label}` : `${label || 'The task'} ${outcome.state === 'failed' ? 'failed' : 'finished'}`
    case 'pr': return `PR ${outcome.ref} opened`
    case 'merge': return `${outcome.ref} merged`
    case 'preview': return `New Try it: ${label}`
  }
}

const goalLine = (entry: ForYouHistoryEntry) => [entry.goal?.title, entry.workspace?.name].filter(Boolean).map((part) => inlineReferenceText(part!)).join(' · ')
const chatHref = (entry: ForYouHistoryEntry, messageId?: string) =>
  entry.workspace && entry.goal ? `${goalPath(entry.workspace.id, entry.goal.id)}${messageId ? chatMessageHash(messageId) : ''}` : undefined

export function ForYouHistoryPage() {
  const phone = useNewViewPhone()
  const [params, setParams] = useSearchParams()
  const { hash, state: locationState } = useLocation()
  const navigate = useNavigate()
  const changeable = params.get('changeable') === '1'
  const goal = params.get('goal') ?? undefined
  const workspace = params.get(FOR_YOU_WORKSPACE_PARAM) ?? undefined
  const kindGroup = KIND_GROUPS.find((group) => group.id === params.get('kind'))
  const history = useForYouHistory({ ...(goal ? { goal } : {}), ...(workspace ? { workspace } : {}), changeable })
  const forYou = useForYou()
  const workspaceName = workspace ? forYou.data?.workspaces.find((entry) => entry.id === workspace)?.name ?? (workspace === '-' ? 'Elsewhere' : 'This workspace') : undefined
  const pages = history.data?.pages ?? []
  const first: ForYouHistoryResponse | undefined = pages[0]
  const all = React.useMemo(() => pages.flatMap((page) => page.entries), [pages])
  const entries = React.useMemo(() => (kindGroup ? all.filter((entry) => kindGroup.kinds.includes(entry.kind)) : all), [all, kindGroup])
  const selectedId = hash.startsWith('#act_') ? hash.slice(1) : undefined
  const selected = all.find((entry) => entry.id === selectedId)
  // On a phone a receipt is a history entry (Back closes it); closing it never adds one, so Back then leaves the page.
  const openedHere = (locationState as { receipt?: boolean } | null)?.receipt === true
  const select = React.useCallback((id: string | undefined) => {
    if (id === undefined && phone && openedHere) return void navigate(-1)
    navigate({ search: params.toString(), hash: id ?? '' }, { replace: !phone || id === undefined, ...(phone && id ? { state: { receipt: true } } : {}) })
  }, [navigate, params, phone, openedHere])
  const filtered = changeable || goal !== undefined || kindGroup !== undefined || workspace !== undefined
  const setFilter = (key: string, value: string | undefined) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    setParams(next, { replace: true })
  }

  // Desktop keys (prototype § Desktop): J / K move, Enter opens, R reopens.
  React.useEffect(() => {
    if (phone) return undefined
    const onKey = (event: KeyboardEvent) => {
      const target = event.target instanceof Element ? event.target : null
      if (event.metaKey || event.ctrlKey || event.altKey || target?.closest('input, textarea, select, button, a, [contenteditable="true"]')) return
      const index = entries.findIndex((entry) => entry.id === selectedId)
      if (event.key === 'j' || event.key === 'k') {
        const next = entries[Math.min(entries.length - 1, Math.max(0, index + (event.key === 'j' ? 1 : -1)))]
        if (next) select(next.id)
      } else if (event.key === 'r' && selected?.change.changeable && selected.change.next === 'reopen') {
        document.querySelector<HTMLButtonElement>('[data-slot="for-you-history-reopen"]')?.click()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phone, entries, selectedId, selected, select])

  if (history.isPending) return <ScreenLoading label="Loading your history…" />
  const back = (
    <Link to={forYouWorkspacePath(workspace)} data-slot="for-you-history-back" className="mb-2 inline-flex items-center gap-1 text-label text-soft-foreground hover:text-foreground">
      <ChevronLeftIcon className="size-3.5" aria-hidden="true" />For you{forYou.count ? <span className="rounded-full bg-violet/15 px-1.5 text-micro font-semibold text-violet">{forYou.count}</span> : null}
    </Link>
  )
  if (history.isError) {
    return (
      <NewViewPage title="History" slot="new-view-for-you-history">
        <CenteredState icon={<HistoryIcon />} tone="danger" heading="h2" title="The history did not load" subtitle={history.error.message}
          action={<Button type="button" variant="outline" onClick={() => void history.refetch()}>Try again</Button>} />
      </NewViewPage>
    )
  }
  const nothingEver = !filtered && all.length === 0
  const receipt = selected ? <Receipt key={selected.id} entry={selected} all={all} onSelect={select} /> : null

  return (
    <NewViewPage title="History" subtitle="What you decided, and what came of it." slot="new-view-for-you-history">
      <div data-slot="for-you-history" className={cn('mx-auto flex w-full flex-col', phone ? 'max-w-[560px]' : 'max-w-[1080px]')}>
        {back}
        {nothingEver ? <Empty /> : (
          <div className={cn(!phone && 'grid grid-cols-[minmax(0,1fr)_340px] items-start gap-6')}>
            <div className="min-w-0">
              <Filters changeableCount={first?.changeableCount ?? 0} changeable={changeable} goal={goal} kind={kindGroup?.id} workspaceName={workspaceName}
                goals={first?.goals ?? []} onChange={setFilter} onClear={() => setParams(new URLSearchParams(), { replace: true })} />
              {entries.length === 0 ? <NoMatch onClear={() => setParams(new URLSearchParams(), { replace: true })} /> : (
                <Timeline entries={entries} selectedId={selectedId} onSelect={select} />
              )}
              {history.hasNextPage ? (
                <Button type="button" variant="ghost" size="sm" className="mt-3" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>
                  {history.isFetchingNextPage ? 'Loading…' : 'Show older'}
                </Button>
              ) : null}
            </div>
            {phone ? (
              <Sheet open={selected !== undefined} onOpenChange={(open) => { if (!open) select(undefined) }}>
                <SheetContent side="bottom" aria-describedby={undefined} data-slot="for-you-receipt-sheet"
                  className="max-h-[88dvh] gap-0 overflow-y-auto rounded-t-2xl px-4 pt-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
                  <SheetTitle className="sr-only">{selected ? forYouActionVerb(selected) : 'Receipt'}</SheetTitle>
                  {receipt}
                </SheetContent>
              </Sheet>
            ) : (
              <aside data-slot="for-you-receipt-panel" className="sticky top-4 rounded-2xl border border-border bg-card p-4">
                {receipt ?? <p className="py-8 text-center text-ui text-muted-foreground">Pick a decision to see its receipt.<br /><span className="text-label text-soft-foreground">J / K move · R reopens</span></p>}
              </aside>
            )}
          </div>
        )}
      </div>
    </NewViewPage>
  )
}

function Filters({ changeableCount, changeable, goal, kind, workspaceName, goals, onChange, onClear }: {
  changeableCount: number
  /** The workspace the history was opened from; a tap widens it to every workspace. */
  workspaceName?: string | undefined
  changeable: boolean
  goal: string | undefined
  kind: string | undefined
  goals: ForYouHistoryResponse['goals']
  onChange: (key: string, value: string | undefined) => void
  onClear: () => void
}) {
  const chip = (on: boolean) => cn('h-8 w-auto max-w-36 shrink-0 truncate rounded-full border px-3 text-label outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50',
    on ? 'border-violet bg-violet/10 text-violet' : 'border-border bg-card text-muted-foreground')
  return (
    <div data-slot="for-you-history-filters" className="mb-3 flex gap-2 overflow-x-auto pb-1 md:flex-wrap md:overflow-visible">
      {workspaceName ? (
        <button type="button" aria-pressed="true" aria-label={`${workspaceName}, show every workspace`} className={chip(true)} data-slot="for-you-history-workspace"
          onClick={() => onChange(FOR_YOU_WORKSPACE_PARAM, undefined)}>
          {workspaceName} ×
        </button>
      ) : null}
      <button type="button" aria-pressed={changeable} className={chip(changeable)} data-slot="for-you-history-changeable"
        onClick={() => onChange('changeable', changeable ? undefined : '1')}>
        Still changeable · {changeableCount}
      </button>
      {goals.length > 1 || goal ? (
        <Select value={goal ?? ALL} onValueChange={(next) => onChange('goal', next === ALL ? undefined : next)}>
          <SelectTrigger size="sm" aria-label="Goal" className={chip(goal !== undefined)}><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All goals</SelectItem>
            {goals.map((entry) => <SelectItem key={`${entry.workspaceId}~${entry.goalId}`} value={`${entry.workspaceId}~${entry.goalId}`}>{inlineReferenceText(entry.title)}</SelectItem>)}
          </SelectContent>
        </Select>
      ) : null}
      <Select value={kind ?? ALL} onValueChange={(next) => onChange('kind', next === ALL ? undefined : next)}>
        <SelectTrigger size="sm" aria-label="Kind" className={chip(kind !== undefined)}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All kinds</SelectItem>
          {KIND_GROUPS.map((group) => <SelectItem key={group.id} value={group.id}>{group.label}</SelectItem>)}
        </SelectContent>
      </Select>
      {changeable || goal || kind ? <button type="button" className={chip(false)} onClick={onClear}>Clear</button> : null}
    </div>
  )
}

/** Radix Select reserves the empty string, so "all" needs a value of its own. */
const ALL = '__all__'

function Timeline({ entries, selectedId, onSelect }: { entries: readonly ForYouHistoryEntry[]; selectedId: string | undefined; onSelect: (id: string) => void }) {
  const now = new Date()
  const days: Array<{ label: string; entries: ForYouHistoryEntry[] }> = []
  for (const entry of entries) {
    const label = dayLabel(entry.at, now)
    const day = days.at(-1)
    if (day?.label === label) day.entries.push(entry)
    else days.push({ label, entries: [entry] })
  }
  return (
    <div data-slot="for-you-timeline">
      {days.map((day) => (
        <section key={day.label} aria-label={day.label} className="mb-4">
          <h3 className="mb-1 flex justify-between eyebrow text-soft-foreground">
            <span>{day.label}</span><span>{day.entries.length}</span>
          </h3>
          <ul>
            {day.entries.map((entry) => <Row key={entry.id} entry={entry} selected={entry.id === selectedId} onSelect={onSelect} />)}
          </ul>
        </section>
      ))}
    </div>
  )
}

function Row({ entry, selected, onSelect }: { entry: ForYouHistoryEntry; selected: boolean; onSelect: (id: string) => void }) {
  const latest = entry.outcomes.at(-1)
  const manager = entry.workspace?.name
  return (
    <li id={entry.id} className="border-b border-border last:border-b-0">
      <button type="button" data-slot="for-you-history-row" aria-current={selected || undefined} onClick={() => onSelect(entry.id)}
        className={cn('flex w-full gap-3 py-2.5 text-left outline-none hover:bg-muted/40 focus-visible:ring-[3px] focus-visible:ring-ring/50', selected && 'bg-muted/50')}>
        <span className="w-15 shrink-0 pt-0.5 text-label whitespace-nowrap text-soft-foreground tabular-nums">{time(entry.at)}</span>
        <span aria-hidden="true" className={cn('mt-1.5 size-2.5 shrink-0 rounded-full border-2 bg-card', KIND_TONE[entry.kind])} />
        <span className="min-w-0 flex-1">
          <span className="block text-label font-semibold text-foreground">{forYouActionVerb(entry)}</span>
          <span className="block truncate text-body text-foreground">{inlineReferenceText(entry.title)}</span>
          {goalLine(entry) ? <span className="block truncate text-label text-soft-foreground">{goalLine(entry)}</span> : null}
          {latest ? <span data-slot="for-you-history-then" className="mt-0.5 block truncate text-label text-muted-foreground">→ {outcomeText(latest, manager)}</span> : null}
          <span className="mt-1 block text-micro">
            {entry.reopened ? <span className="font-semibold text-violet">Back in For you</span>
              : entry.change.changeable ? <span className="font-semibold text-success">Changeable · {entry.change.why}</span>
                : <span className="text-soft-foreground">Settled</span>}
          </span>
        </span>
      </button>
    </li>
  )
}

function Receipt({ entry, all, onSelect }: { entry: ForYouHistoryEntry; all: readonly ForYouHistoryEntry[]; onSelect: (id: string) => void }) {
  const replaced = entry.replaces ? all.find((candidate) => candidate.id === entry.replaces) : undefined
  const replacedBy = all.find((candidate) => candidate.replaces === entry.id && candidate.kind === entry.kind)
  const source = chatHref(entry, entry.source?.messageId)
  return (
    <div data-slot="for-you-receipt" className="text-ui">
      <p className={cn('eyebrow', KIND_TONE[entry.kind].split(' ').at(-1))}>
        {KIND_NAME[entry.kind]} · {dayLabel(entry.at).split(' · ')[0]} {time(entry.at)}
      </p>
      <h2 className="mt-1 pr-8 text-lead leading-snug font-semibold wrap-anywhere text-foreground">{inlineReferenceText(entry.title)}</h2>
      {goalLine(entry) ? <p className="text-label text-soft-foreground">{goalLine(entry)}{entry.device ? ` · from your ${entry.device}` : ''}</p> : null}
      {replaced ? (
        <p className="mt-2 text-label text-violet">
          Changed your decision from {time(replaced.at)}. <button type="button" className="underline underline-offset-2" onClick={() => onSelect(replaced.id)}>See the old one</button>
        </p>
      ) : null}
      <Section title="What you decided"><Decision entry={entry} /></Section>
      {source ? (
        <Section title="Where it came from">
          <Link to={source} data-slot="for-you-receipt-source" className="text-violet underline-offset-2 hover:underline">
            Open in the {inlineReferenceText(entry.goal!.title)} chat ›
          </Link>
        </Section>
      ) : null}
      <Section title="What happened next">
        {entry.outcomes.length ? (
          <ul data-slot="for-you-receipt-outcomes" className="flex flex-col gap-1.5">
            {[...entry.outcomes].reverse().map((outcome) => (
              <li key={`${outcome.type}:${outcome.ref}:${outcome.state ?? ''}`} className="flex gap-2">
                <span className="w-15 shrink-0 text-label whitespace-nowrap text-soft-foreground tabular-nums">{time(outcome.at)}</span>
                <OutcomeLink entry={entry} outcome={outcome} />
              </li>
            ))}
          </ul>
        ) : <p className="text-muted-foreground">Nothing yet.</p>}
      </Section>
      <Section title="Change it" last><ChangePanel entry={entry} replacedBy={replacedBy} onSelect={onSelect} /></Section>
    </div>
  )
}

function Section({ title, children }: { title: string; last?: boolean; children: React.ReactNode }) {
  return (
    <section className="mt-3 border-t border-border pt-3">
      <h3 className="mb-1.5 eyebrow text-soft-foreground">{title}</h3>
      {children}
    </section>
  )
}

function OutcomeLink({ entry, outcome }: { entry: ForYouHistoryEntry; outcome: ForYouHistoryEntry['outcomes'][number] }) {
  const text = outcomeText(outcome, entry.workspace?.name)
  const href = outcome.type === 'message' ? chatHref(entry, outcome.ref)
    : outcome.task ? (entry.workspace && entry.goal ? goalTaskPath(entry.workspace.id, entry.goal.id, outcome.task.projectId, outcome.task.runId) : newViewTaskPath(outcome.task.projectId, outcome.task.runId))
      : undefined
  return href
    ? <Link to={href} className="min-w-0 text-foreground underline decoration-dotted underline-offset-2 wrap-anywhere">{text}</Link>
    : <span className="min-w-0 text-foreground wrap-anywhere">{text}</span>
}

const Quote = ({ children }: { children: React.ReactNode }) => (
  <blockquote className="my-1 rounded-md border-l-2 border-border bg-muted/40 px-2.5 py-1.5 whitespace-pre-wrap wrap-anywhere text-foreground">{children}</blockquote>
)

/** The exact decision, as it went out. */
export function Decision({ entry }: { entry: ForYouHistoryEntry }) {
  const { decision } = entry
  const questionDetails = decision.question ? splitQuestionText(decision.question).details : undefined
  switch (entry.kind) {
    case 'ask':
      return (
        <div data-slot="for-you-receipt-answer">
          {decision.question ? <p className="mb-1 font-semibold text-foreground">{inlineReferenceText(questionSummary(decision.question))}</p> : null}
          {questionDetails ? <QuestionDetails className="mb-1.5">{inlineReferenceText(questionDetails)}</QuestionDetails> : null}
          {decision.options?.length ? (
            <ul className="mb-1 flex flex-col gap-1">
              {decision.options.map((label) => (
                <li key={label} data-chosen={label === decision.chosen || undefined} className={cn('flex items-center gap-2', label === decision.chosen ? 'font-semibold text-foreground' : 'text-muted-foreground')}>
                  <span aria-hidden="true" className={cn('size-3 rounded-full border-2', label === decision.chosen ? 'border-violet bg-violet' : 'border-border')} />
                  {inlineReferenceText(label)}{label === decision.chosen ? <span className="sr-only"> (your answer)</span> : null}
                </li>
              ))}
            </ul>
          ) : null}
          {decision.text && !decision.chosen ? (
            <>
              <p className="text-label text-muted-foreground">{decision.options?.length ? 'Your own words, instead of the options:' : 'Your answer:'}</p>
              <Quote>{decision.text}</Quote>
            </>
          ) : null}
        </div>
      )
    case 'approve':
      return <p className="text-foreground">{decision.decision === 'reject' ? 'You declined it.' : decision.decision === 'dismiss' ? 'You dismissed it.' : 'You approved it, with two presses.'}</p>
    case 'publish':
    case 'nopost': {
      const review = decision.review
      if (!review) return <p className="text-muted-foreground">{entry.kind === 'nopost' ? 'Not posted.' : 'Posted.'}</p>
      const comment = (item: NonNullable<typeof review>['posted'][number], skipped: boolean) => (
        <li key={`${skipped ? 's' : 'p'}:${item.id ?? item.body}`} className={cn('rounded-md border border-border px-2.5 py-1.5', skipped && 'opacity-60')}>
          {item.file ? <code className="text-label text-soft-foreground">{item.file}{item.line ? `:${item.line}` : ''}</code> : null}
          <p className="whitespace-pre-wrap wrap-anywhere text-foreground">{item.body}</p>
        </li>
      )
      return (
        <div data-slot="for-you-receipt-review" className="flex flex-col gap-1.5">
          <p className="flex items-center gap-2">
            <span className={cn('rounded-full px-2 py-0.5 text-micro font-semibold', entry.kind === 'nopost' ? 'bg-muted text-muted-foreground' : 'bg-info/15 text-info')}>
              {entry.kind === 'nopost' ? 'Not posted' : review.state ? STATE_LABEL[review.state] : 'Posted'}
            </span>
            {review.prUrl ? <a href={review.prUrl} target="_blank" rel="noreferrer" className="text-label text-violet underline-offset-2 hover:underline">Open the pull request</a> : null}
          </p>
          {review.body ? <><p className="text-label text-muted-foreground">{entry.kind === 'nopost' ? 'Body (draft, kept)' : 'Body as posted'}</p><Quote>{review.body}</Quote></> : null}
          {entry.kind === 'publish' ? (
            <>
              <p className="text-label text-muted-foreground">Posted inline ({review.posted.length})</p>
              {review.posted.length ? <ul className="flex flex-col gap-1">{review.posted.map((item) => comment(item, false))}</ul> : <p className="text-label text-soft-foreground">None</p>}
            </>
          ) : null}
          {review.skipped.length ? (
            <>
              <p className="text-label text-muted-foreground">{entry.kind === 'publish' ? `You unticked (${review.skipped.length}), not posted` : `Drafted comments (${review.skipped.length}), not posted`}</p>
              <ul className="flex flex-col gap-1">{review.skipped.map((item) => comment(item, true))}</ul>
            </>
          ) : null}
        </div>
      )
    }
    case 'try':
      return (
        <div>
          <p className="font-semibold text-foreground">{decision.verdict === 'good' ? 'Looks good' : 'Not yet'}</p>
          {decision.note ? <Quote>{decision.note}</Quote> : null}
        </div>
      )
    case 'handback':
      return <p className="text-foreground">You asked {entry.workspace?.name ?? 'the manager'} to handle it{decision.need ? `: ${NEED_LABEL[decision.need].toLowerCase()}` : ''}.</p>
    case 'restart':
      return <p className="text-foreground">You asked {entry.workspace?.name ?? 'the manager'} to restart the preview.</p>
    case 'reopen':
    case 'keep':
      return null
  }
}

function ChangePanel({ entry, replacedBy, onSelect }: { entry: ForYouHistoryEntry; replacedBy: ForYouHistoryEntry | undefined; onSelect: (id: string) => void }) {
  const queryClient = useQueryClient()
  const [busy, setBusy] = React.useState(false)
  const act = (work: () => Promise<unknown>, said: string, failed: string, action?: { label: string; href: string }) => {
    if (busy) return
    setBusy(true)
    void work()
      .then(() => queryClient.invalidateQueries({ queryKey: attentionKeys.all }))
      .then(() => toast(said, action ? { action } : {}), (error: unknown) => toast(`${failed}: ${error instanceof Error ? error.message : String(error)}`, { tone: 'danger' }))
      .finally(() => setBusy(false))
  }
  const chat = chatHref(entry)
  if (entry.reopened) {
    return (
      <div data-slot="for-you-change" data-state="reopened" className="rounded-lg bg-violet/10 p-3">
        <p className="font-semibold text-foreground">Back in For you. Decide it again there.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <Button asChild size="sm"><Link to={forYouWorkspacePath(entry.workspace?.id)}>Open in For you</Link></Button>
          <Button size="sm" variant="ghost" disabled={busy} data-slot="for-you-history-keep"
            onClick={() => act(() => keepForYouAction(entry.id), 'Kept what you decided.', 'Could not keep it')}>Keep what I decided</Button>
        </div>
      </div>
    )
  }
  if (entry.change.changeable && entry.change.next === 'reopen') {
    return (
      <div data-slot="for-you-change" data-state="open" className="rounded-lg bg-success/10 p-3">
        <p className="text-foreground">{entry.change.why}.</p>
        <Button size="sm" className="mt-2" disabled={busy} data-slot="for-you-history-reopen"
          onClick={() => act(() => reopenForYouAction(entry.id), 'Back in For you.', 'Could not reopen it', { label: 'Open', href: forYouWorkspacePath(entry.workspace?.id) })}>
          {entry.kind === 'ask' ? 'Change answer' : 'Reopen'}
        </Button>
      </div>
    )
  }
  return (
    <div data-slot="for-you-change" data-state="settled" className="rounded-lg bg-muted/50 p-3">
      <p className="text-foreground"><b>Can’t be changed here.</b> {entry.change.why}.</p>
      {replacedBy ? (
        <Button size="sm" variant="outline" className="mt-2" onClick={() => onSelect(replacedBy.id)}>See the new decision</Button>
      ) : chat && entry.change.next ? (
        <>
          <Button asChild size="sm" variant="outline" className="mt-2">
            <Link to={chat}>{entry.change.next === 'revert-request' ? 'Ask for a revert in the chat' : 'Follow up in the chat'}</Link>
          </Button>
          <p className="mt-1.5 text-label text-muted-foreground">It goes to the goal chat as a new request. Nothing changes until the manager acts on it.</p>
        </>
      ) : null}
    </div>
  )
}

function Empty() {
  return (
    <div data-slot="for-you-history-empty" className="px-2 pt-10 pb-4 text-center">
      <div aria-hidden="true" className="mx-auto mb-3.5 size-14 rounded-full bg-[radial-gradient(circle_at_35%_35%,#eef0ff_0,#c9cdf5_60%,#9aa1e6_100%)]" />
      <p className="mb-1 text-lead font-semibold text-foreground">Nothing here yet</p>
      <p className="mx-auto max-w-[34ch] text-ui text-muted-foreground">
        When you answer, approve, publish or try something from For you, it shows up here with what came of it. You can change some decisions for a while.
      </p>
      <p className="mt-4"><Link to={NEW_VIEW_FOR_YOU} className="text-ui text-violet underline-offset-2 hover:underline">Back to For you</Link></p>
    </div>
  )
}

function NoMatch({ onClear }: { onClear: () => void }) {
  return (
    <div data-slot="for-you-history-no-match" className="px-2 pt-8 pb-4 text-center">
      <p className="mb-1 font-semibold text-foreground">Nothing matches</p>
      <p className="text-ui text-muted-foreground">No decisions for these filters.</p>
      <button type="button" className="mt-3 text-ui text-violet underline-offset-2 hover:underline" onClick={onClear}>Clear filters</button>
    </div>
  )
}
