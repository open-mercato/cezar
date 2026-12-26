import { useQueryClient } from '@tanstack/react-query'
import { CheckIcon, ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, ClockIcon, EllipsisIcon, ExternalLinkIcon, FileTextIcon, GitMergeIcon, GitPullRequestIcon, LoaderCircleIcon, ReplyIcon, SettingsIcon, TriangleAlertIcon, XIcon } from 'lucide-react'
import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { GithubMergeMethod, GithubPrCheck, GithubPrMergeState } from '@open-mercato/cezar-api-client'

import { prefetchMergeCard, useMergeCardHead, useMergeCardState } from '@/api/queries'
import { ChatMessageBody } from '@/components/chat/chat-message-body'
import { ReferenceChip } from '@/components/reference-chip'
import { useReferenceStatus, useReferenceStatusLookup } from '@/components/reference-status'
import { Button } from '@/components/ui/button'
import { Dialog, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { toast } from '@/components/ui/toaster'
import { inlineReferenceText } from '@/lib/managers'
import { preselectMergeMethod, useRememberedMergeMethod } from '@/lib/merge-method-memory'
import { PHONE_QUERY, useMediaQuery } from '@/lib/use-media-query'
import { cn } from '@/lib/utils'
import { compareUrl, DismissWhenPrCloses, mergeChoice, MovedHeadWarning, SheetContent, type DecideAction } from '@/routes/manager/manager-approval'

import type { GoalTask } from '../new-view/goal/goal-data'
import { ResolveTaskLink, resolveTaskPath, useConflictPhase, useResolveConflicts } from '../new-view/goal/goal-merge-conflicts'
import { GoalScopeContext, taskHref } from '../new-view/goal/goal-panel'
import { useCardFoldDrag, useCardFoldKey, useQuestionFold } from '../new-view/goal/question-fold'
import { useNewViewPhone } from '../new-view/new-view-shell'
import { checkCounts, mergeLabel, mergeNeighbour, primaryOf, QUEUE_DOTS, queueGroupOf, statusRows, verdictOf, waitingReason, type HeadMove, type MergeCardMessage, type MergePhase, type MergeTone, type Primary, type QueueGroup, type StackEntry, type StatusRow, type StatusRowKey } from './merge-card-model'
import { AuthorLine } from './merge-card-people'

/** While checks run the card re-reads GitHub this often, so the lines and the pill follow CI. */
const CHECKS_POLL_MS = 30_000

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error))

const TONE_TEXT: Record<MergeTone, string> = {
  success: 'text-success-strong',
  danger: 'text-danger-strong',
  pending: 'text-pending-strong',
  conflict: 'text-conflict',
  info: 'text-info',
  neutral: 'text-muted-foreground',
  merged: 'text-merged',
  violet: 'text-violet',
}
const TONE_PILL: Record<MergeTone, string> = {
  success: 'bg-success/12 text-success-strong',
  danger: 'bg-danger/12 text-danger-strong',
  pending: 'bg-pending-strong/14 text-pending-strong',
  conflict: 'bg-conflict/14 text-conflict',
  info: 'bg-info/14 text-info',
  neutral: 'bg-muted text-muted-foreground',
  merged: 'bg-merged/14 text-merged',
  violet: 'bg-violet/14 text-violet',
}
const TONE_DOT: Record<MergeTone, string> = {
  success: 'bg-success-strong',
  danger: 'bg-danger-strong',
  pending: 'bg-pending-strong',
  conflict: 'bg-conflict',
  info: 'bg-info',
  neutral: 'bg-muted-foreground',
  merged: 'bg-merged',
  violet: 'bg-violet',
}
const PRIMARY_CLASS: Record<Primary['tone'], string> = {
  primary: 'bg-primary text-primary-foreground hover:brightness-[0.96]',
  warn: 'border border-danger/45 bg-danger/8 text-danger-strong hover:bg-danger/14',
  pending: 'border border-pending-strong/55 bg-pending-strong/16 text-pending-strong hover:bg-pending-strong/24',
  conflict: 'bg-conflict text-contrast-foreground hover:brightness-[1.04]',
  outline: 'border border-border bg-card text-foreground hover:bg-muted',
  merged: 'border border-merged/35 bg-merged/14 text-merged',
  muted: 'border border-border bg-muted text-muted-foreground',
}

/** A spinning arc for anything still running; still for reduced motion. */
function Running({ className }: { className?: string }) {
  return <LoaderCircleIcon aria-hidden="true" className={cn('size-3.5 shrink-0 animate-[spin_1.4s_linear_infinite] motion-reduce:animate-none', className)} />
}

function Pill({ tone, label, busy }: { tone: MergeTone; label: string; busy?: boolean | undefined }) {
  return (
    <span data-slot="merge-card-pill" data-tone={tone} className={cn('inline-flex h-6 max-w-[14rem] shrink-0 items-center gap-1.5 rounded-full px-2.5 text-label font-semibold', TONE_PILL[tone])}>
      {busy ? <Running className="size-3" /> : <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', TONE_DOT[tone])} />}
      <span className="truncate">{label}</span>
    </span>
  )
}

function RowIcon({ row }: { row: StatusRow }) {
  if (row.running) return <Running className={TONE_TEXT[row.tone]} />
  if (row.tone === 'success') return <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-success-strong opacity-75" />
  if (row.tone === 'danger') return <XIcon aria-hidden="true" className="size-3.5 shrink-0 text-danger-strong" />
  if (row.tone === 'conflict') return <TriangleAlertIcon aria-hidden="true" className="size-3.5 shrink-0 text-conflict" />
  if (row.tone === 'pending' || row.tone === 'info') return <ClockIcon aria-hidden="true" className={cn('size-3.5 shrink-0', TONE_TEXT[row.tone])} />
  return <span aria-hidden="true" className="size-3.5 shrink-0 text-center leading-none text-soft-foreground">·</span>
}

/** The four quiet lines; only "Details ›" is a button, and it opens at the first problem. */
function StatusList({ rows, onDetails, corner }: { rows: readonly StatusRow[]; onDetails: (focus: StatusRowKey | undefined) => void; /** At the end of the last line, under Details. */ corner?: ReactNode }) {
  const first = rows.find((row) => row.tone !== 'success' && row.tone !== 'neutral')
  return (
    <div data-slot="merge-card-status" className="relative flex h-[84px] min-w-0 flex-col justify-center gap-px">
      {rows.map((row, index) => (
        <div key={row.key} data-slot="merge-card-row" data-row={row.key} data-tone={row.tone} className="flex h-5 min-w-0 items-center gap-2 text-label">
          <RowIcon row={row} />
          <span className="w-[6.75rem] shrink-0 truncate text-soft-foreground" title={row.label}>{row.label}</span>
          <span className={cn('min-w-0 truncate', row.tone === 'success' || row.tone === 'neutral' ? 'text-muted-foreground' : cn('font-semibold', TONE_TEXT[row.tone]))} title={row.value}>{row.value}</span>
          {corner && index === rows.length - 1 ? <span className="ml-auto inline-flex min-w-0 shrink-[4] pl-3">{corner}</span> : null}
        </div>
      ))}
      <button type="button" data-slot="merge-card-details" onClick={() => onDetails(first?.key)}
        className="absolute -top-1 right-0 inline-flex h-7 items-center gap-0.5 rounded-md px-2 text-label text-soft-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:-top-2 pointer-coarse:h-9">
        Details<ChevronRightIcon aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  )
}

const CHECK_WORD: Record<GithubPrCheck['state'], string> = { passing: '', failing: 'failing', pending: 'running', unknown: 'unknown' }

function CheckLine({ check }: { check: GithubPrCheck }) {
  const icon = check.state === 'passing' ? <CheckIcon aria-hidden="true" className="size-3.5 shrink-0 text-success-strong" />
    : check.state === 'failing' ? <XIcon aria-hidden="true" className="size-3.5 shrink-0 text-danger-strong" />
      : check.state === 'pending' ? <Running className="text-pending-strong" />
        : <span aria-hidden="true" className="size-3.5 shrink-0 text-center text-soft-foreground">·</span>
  const name = check.url ? <a href={check.url} target="_blank" rel="noreferrer" className="min-w-0 truncate underline-offset-2 hover:underline">{check.name}</a> : <span className="min-w-0 truncate">{check.name}</span>
  return (
    <li data-slot="merge-card-check" data-state={check.state} className="flex min-h-7 items-center gap-2 text-ui">
      {icon}{name}
      <span className="ml-auto shrink-0 text-label text-soft-foreground">{[CHECK_WORD[check.state], check.required ? 'required' : ''].filter(Boolean).join(' · ')}</span>
    </li>
  )
}

/** Everything one step away: the check list, review, base, new commits, the reason and the tasks. Over the chat, so the card never grows. */
function DetailsLayer({ open, onOpenChange, focus, problem, message, live, rows, phase, prUrl, changesHref, resolveLink, extra }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  focus: StatusRowKey | undefined
  /** What the card's one line cuts short: GitHub's refusal, or why a decision failed. */
  problem: string | undefined
  message: MergeCardMessage
  live: GithubPrMergeState | undefined
  rows: readonly StatusRow[]
  phase: MergePhase
  prUrl: string | undefined
  changesHref: string | undefined
  resolveLink: ReactNode
  extra?: ReactNode
}) {
  const { action } = message
  const body = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open || !focus) return
    const frame = requestAnimationFrame(() => body.current?.querySelector(`[data-section="${focus}"]`)?.scrollIntoView?.({ block: 'start' }))
    return () => cancelAnimationFrame(frame)
  }, [open, focus])
  const row = (key: StatusRowKey) => rows.find((entry) => entry.key === key)
  const section = (key: StatusRowKey, children: ReactNode) => {
    const entry = row(key)
    return (
      <section data-section={key} className="flex flex-col gap-1.5 border-b border-border/60 py-3 last:border-b-0">
        <h3 className="flex items-center gap-2 text-label font-semibold text-soft-foreground">
          {entry ? <RowIcon row={entry} /> : null}{entry?.label ?? key}
          {entry ? <span className={cn('ml-auto font-semibold', TONE_TEXT[entry.tone])}>{entry.value}</span> : null}
        </h3>
        {children}
      </section>
    )
  }
  const counts = live ? checkCounts(live.checks) : undefined
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <SheetContent data-slot="merge-card-details-layer" showCloseButton>
        <DialogHeader className="pr-8 text-left">
          <DialogTitle className="line-clamp-3 wrap-anywhere">{action.title ?? `Pull request #${action.number}`}</DialogTitle>
          <DialogDescription>#{action.number}{live?.headRef ? ` · ${live.headRef} → ${live.baseRef}` : ''}</DialogDescription>
        </DialogHeader>
        <div ref={body} className="min-h-0 overflow-y-auto overscroll-contain">
          {problem ? <p data-slot="merge-card-problem" className="border-b border-border/60 pb-3 text-ui wrap-anywhere text-danger-strong">{problem}</p> : null}
          {section('checks', live && (live.checks ?? []).length > 0 ? (
            <ul className="flex flex-col">{[...live.checks].sort((a, b) => order(a) - order(b)).map((check, index) => <CheckLine key={`${check.name}:${index}`} check={check} />)}</ul>
          ) : <p className="text-ui text-muted-foreground">{live?.checksReason ?? (counts ? 'No checks reported for this pull request.' : 'Reading the checks from GitHub…')}</p>)}
          {section('review', <p className="text-ui text-muted-foreground">{reviewSentence(live)}</p>)}
          {section('base', (
            <div className="flex flex-col gap-1 text-ui text-muted-foreground">
              <p>{baseSentence(phase, live, message)}</p>
              {resolveLink ? <p>{resolveLink}</p> : null}
            </div>
          ))}
          {section('since', (
            <div className="text-ui">
              {message.status === 'pending' ? <MovedHeadWarning action={action} className="text-ui" /> : null}
              <p className="text-muted-foreground">{action.headSha ? <>Proposed at <code className="font-mono text-label">{action.headSha.slice(0, 7)}</code>; merging takes the pull request as it is then.</> : 'No head was pinned: merging takes the latest commit.'}</p>
            </div>
          ))}
          {message.reason ? (
            <section className="border-b border-border/60 py-3 text-ui text-muted-foreground last:border-b-0">
              <h3 className="mb-1 text-label font-semibold text-soft-foreground">Why it was proposed</h3>
              <ChatMessageBody text={message.reason} taskCards={false} />
            </section>
          ) : null}
          {extra ? <section className="py-3">{extra}</section> : null}
        </div>
        <div className="flex flex-wrap gap-2 pt-1">
          {changesHref ? <Button variant="outline" size="sm" asChild><Link to={changesHref}><FileTextIcon aria-hidden="true" />See the changes</Link></Button> : null}
          {prUrl ? <Button variant="ghost" size="sm" asChild><a href={prUrl} target="_blank" rel="noreferrer"><ExternalLinkIcon aria-hidden="true" />Open on GitHub</a></Button> : null}
        </div>
      </SheetContent>
    </Dialog>
  )
}

const order = (check: GithubPrCheck) => (check.state === 'failing' ? 0 : check.state === 'pending' ? 1 : check.state === 'unknown' ? 2 : 3)

function reviewSentence(live: GithubPrMergeState | undefined): string {
  switch (live?.reviewDecision) {
    case 'approved': return 'Approved.'
    case 'changes-requested': return 'A reviewer asked for changes before it merges.'
    case 'review-required': return 'A required review is still missing. Merging now needs your rights to bypass it.'
    case 'not-required': return 'This repository needs no review to merge.'
    case undefined: return 'Reading the review from GitHub…'
    default: return 'GitHub did not say whether it was reviewed.'
  }
}

function baseSentence(phase: MergePhase, live: GithubPrMergeState | undefined, message: MergeCardMessage): string {
  const base = live?.baseRef ?? message.action.baseRef ?? 'its base'
  if (phase === 'fork') return `Conflicts with ${base}. This pull request comes from a fork cezar can’t push to, so its author must resolve them.`
  if (phase === 'conflict') return `Conflicts with ${base}. Resolve conflicts starts a task that fixes them; merging comes back once the branch merges cleanly.`
  if (phase === 'resolving') return `A task is resolving the conflicts with ${base}.`
  if (phase === 'failed') return `Couldn’t resolve the conflicts with ${base}: ${message.resolveConflicts?.failed?.reason ?? 'the task stopped'}.`
  if (phase === 'resolved' || phase === 'resolved-auto') return `Conflicts resolved: the branch merges cleanly into ${base}.`
  if (live?.mergeable === 'mergeable') return `Merges cleanly into ${base}.`
  return `GitHub is still working out whether it merges cleanly into ${base}.`
}

/** ‹ 2 of 5 ›: the stepper every card shares with an optional list at the count. */
function Stepper({ position, total, onPrev, onNext, onWarmPrev, onWarmNext, list, small = false, question }: {
  position: number
  total: number
  onPrev: () => void
  onNext: () => void
  onWarmPrev?: (() => void) | undefined
  onWarmNext?: (() => void) | undefined
  list?: ReactNode
  small?: boolean
  question?: boolean | undefined
}) {
  const count = <span className="font-mono text-label">{position} of {total}</span>
  const arrow = question ? 'size-9 rounded-xl max-md:size-11 pointer-coarse:size-11' : undefined
  return (
    <span data-slot="merge-card-stepper" className={cn('inline-flex shrink-0 items-center', question && 'rounded-xl bg-muted')}>
      <Button type="button" variant="ghost" size={small ? 'icon-xs' : 'icon-sm'} data-slot="question-prev" aria-label={question ? 'Previous question' : 'Previous card (←)'} title="Previous (←)" className={cn(arrow, question && small && 'max-md:hidden')} onClick={onPrev} onMouseEnter={onWarmPrev} onFocus={onWarmPrev}><ChevronLeftIcon aria-hidden="true" /></Button>
      {list ?? <span className="inline-flex min-w-[3.25rem] items-center justify-center text-soft-foreground">{count}</span>}
      <Button type="button" variant="ghost" size={small ? 'icon-xs' : 'icon-sm'} data-slot="question-next" aria-label={question ? 'Next question' : 'Next card (→)'} title="Next (→)" className={cn(arrow, question && small && 'max-md:hidden')} onClick={onNext} onMouseEnter={onWarmNext} onFocus={onWarmNext}><ChevronRightIcon aria-hidden="true" /></Button>
    </span>
  )
}

type StackStatus = { tone: MergeTone; group: QueueGroup; label: string }

function useStackStatuses(): (entry: StackEntry) => StackStatus {
  const { lookup } = useReferenceStatusLookup()
  return (entry) => {
    if (entry.kind === 'review') return { tone: 'neutral', group: 'review', label: entry.status }
    if (entry.kind !== 'merge') return { tone: 'neutral', group: 'other', label: entry.label }
    const read = lookup({ projectId: entry.projectId, kind: 'PR', number: entry.number })
    const conflicting = read.conflicting === true
    const group = queueGroupOf(read.status, conflicting)
    const tone: MergeTone = conflicting ? 'conflict' : read.status === 'ready' ? 'success' : read.status === 'checks-failing' || read.status === 'changes-requested' ? 'danger'
      : read.status === 'checks-pending' || read.status === 'review-required' ? 'pending' : read.status === 'merged' ? 'merged' : 'neutral'
    return { tone, group, label: conflicting ? 'Conflicts' : read.status ? STATUS_WORD[read.status] ?? read.status : 'Checking…' }
  }
}

const STATUS_WORD: Record<string, string> = { ready: 'Ready to merge', 'checks-failing': 'Checks failing', 'checks-pending': 'CI running', 'review-required': 'Review required', 'changes-requested': 'Changes requested', draft: 'Draft', merged: 'Merged', closed: 'Closed' }
const GROUPS: { key: QueueGroup; label: string }[] = [{ key: 'ready', label: 'Ready to merge' }, { key: 'needs-you', label: 'Needs you' }, { key: 'waiting', label: 'Waiting' }, { key: 'review', label: 'Reviews' }, { key: 'other', label: 'Other questions' }]

/** Up to QUEUE_DOTS cards: one dot per card in its status colour; click to jump. */
function Dots({ stack, currentId, statusOf, onJump }: { stack: readonly StackEntry[]; currentId: string; statusOf: (entry: StackEntry) => StackStatus; onJump: (id: string) => void }) {
  return (
    <span data-slot="merge-card-dots" className={cn('inline-flex h-6 min-w-0 flex-wrap overflow-hidden', stack.length > 3 && 'max-md:hidden')}>
      {/* On a narrow phone the whole row wraps out of sight, never some of its dots. */}
      <span aria-hidden="true" className="h-6 w-px" />
      <span className="inline-flex shrink-0 items-center">
      {stack.map((entry) => {
        const status = statusOf(entry)
        const current = entry.id === currentId
        const name = entry.kind === 'merge' ? `#${entry.number}` : entry.label
        return (
          <button key={entry.id} type="button" data-slot="merge-card-dot" aria-label={`${name}: ${status.label}`} aria-current={current || undefined} title={`${name} · ${status.label}`} onClick={() => onJump(entry.id)}
            className="grid h-6 w-4 place-items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <span aria-hidden="true" className={cn('rounded-full', TONE_DOT[status.tone], current ? 'size-2 ring-2 ring-card ring-offset-1 ring-offset-current outline-1 outline-current' : 'size-[7px] opacity-60')} />
          </button>
        )
      })}
      </span>
    </span>
  )
}

/** "n of N ▾" opens the grouped list of waiting cards. */
function QueueList({ stack, position, total, currentId, statusOf, onJump, question }: { stack: readonly StackEntry[]; position: number; total: number; currentId: string; statusOf: (entry: StackEntry) => StackStatus; onJump: (id: string) => void; question?: boolean | undefined }) {
  const [open, setOpen] = useState(false)
  const list = useRef<HTMLDivElement>(null)
  const phone = useMediaQuery(PHONE_QUERY)
  const rows = stack.map((entry) => ({ entry, status: statusOf(entry) }))
  const counts = Object.fromEntries(GROUPS.map((group) => [group.key, rows.filter((row) => row.status.group === group.key).length])) as Record<QueueGroup, number>
  const trigger = (
    <button type="button" data-slot="merge-card-queue" aria-label={`All ${stack.length} waiting cards`} className={cn('inline-flex h-7 items-center gap-0.5 rounded-md px-1.5 font-mono text-label text-foreground outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11',
      question && 'h-9 gap-1 rounded-xl px-2 font-sans font-semibold whitespace-nowrap tabular-nums hover:bg-foreground/8 pointer-coarse:min-h-11')}>
      {position} of {total}<ChevronDownIcon aria-hidden="true" className="size-3 opacity-70" />
    </button>
  )
  const focusCurrent = (event: Event) => {
    // Open on the shown card, not at the top of fifty.
    const current = list.current?.querySelector<HTMLElement>('[aria-current]')
    if (!current) return
    event.preventDefault()
    current.focus({ preventScroll: true })
    current.scrollIntoView?.({ block: 'center' })
  }
  const waiting = (
    <>
      <p className="shrink-0 border-b px-3 py-2.5 text-label text-muted-foreground">
        {stack.length} waiting{stack.some((entry) => entry.kind === 'merge') ? <> · <b className="text-success-strong">{counts.ready}</b> ready · {counts['needs-you']} need you · {counts.waiting} waiting</> : null}
      </p>
      <div ref={list} data-slot="merge-card-queue-list" className="min-h-0 overflow-y-auto p-1">
        {GROUPS.map((group) => {
          const members = rows.filter((row) => row.status.group === group.key)
          if (members.length === 0) return null
          return (
            <div key={group.key} role="group" aria-label={group.label}>
              <p className="sticky top-0 z-10 bg-popover px-2 pt-2 pb-1 eyebrow text-soft-foreground">{group.label} <span className="font-normal">{members.length}</span></p>
              {members.map(({ entry, status }) => (
                <button key={entry.id} type="button" data-slot="merge-card-queue-row" aria-current={entry.id === currentId || undefined}
                  onClick={() => {
                    setOpen(false)
                    if (entry.id !== currentId) onJump(entry.id)
                  }}
                  className={cn('flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui outline-none hover:bg-muted focus-visible:bg-muted max-md:min-h-11', entry.id === currentId && 'bg-violet/12')}>
                  {entry.kind === 'merge' ? <ReferenceChip reference={{ kind: 'PR', number: entry.number, url: '' }} taskTitle={entry.title ?? ''} projectId={entry.projectId} className="shrink-0" /> : <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', TONE_DOT[status.tone])} />}
                  {entry.kind === 'review' && entry.number ? <span className="shrink-0 font-mono text-label text-soft-foreground">#{entry.number}</span> : null}
                  <span className={cn('flex min-w-0 flex-1 items-baseline gap-2', entry.kind === 'review' && 'max-md:flex-col max-md:gap-0')}>
                    <span className="min-w-0 max-w-full flex-1 truncate">{entry.kind === 'merge' ? entry.title ?? `Pull request #${entry.number}` : entry.label}</span>
                    {entry.kind === 'review' ? <span className="shrink-0 text-label text-muted-foreground">{status.label}</span> : null}
                    {group.key !== 'ready' && entry.kind === 'merge' ? <span className={cn('shrink-0 text-label max-md:hidden', TONE_TEXT[status.tone])}>{status.label}</span> : null}
                  </span>
                </button>
              ))}
            </div>
          )
        })}
      </div>
    </>
  )
  if (question && phone) {
    return (
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>{trigger}</DialogTrigger>
        <SheetContent aria-label="Waiting cards" onOpenAutoFocus={focusCurrent} className="flex flex-col gap-0 px-2 pt-2">
          <DialogTitle className="sr-only">Waiting cards</DialogTitle>
          <DialogDescription className="sr-only">Pick a card to open it</DialogDescription>
          {waiting}
        </SheetContent>
      </Dialog>
    )
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent side={question ? 'bottom' : 'top'} align="start" collisionPadding={12} aria-label="Waiting cards" onOpenAutoFocus={focusCurrent} className="flex max-h-[min(26rem,70dvh)] w-[min(28rem,calc(100vw-1.5rem))] flex-col p-0">
        {waiting}
      </PopoverContent>
    </Popover>
  )
}

export type MergeCardQueue = {
  stack: readonly StackEntry[]
  position: number
  total: number
  onPrev: () => void
  onNext: () => void
  onJump: (id: string) => void
}

/**
 * Prefetch the immediate next merge card once the current card has settled so paging renders its
 * status rows from cache immediately, without competing with the first card's initial load.
 */
export function usePrefetchNextMergeCard(stack: readonly StackEntry[] | undefined, currentId: string, ready: boolean): void {
  const client = useQueryClient()
  const next = mergeNeighbour(stack, currentId, 1)
  useEffect(() => {
    if (!ready || !next) return
    void prefetchMergeCard(client, next.projectId, next.number, next.headSha)
  }, [client, ready, next?.projectId, next?.number, next?.headSha])
}

export function DecisionQueueNav({ queue, currentId, small = false, question }: { queue: MergeCardQueue; currentId: string; small?: boolean; question?: boolean }) {
  const { stack, position, total, onPrev, onNext, onJump } = queue
  const client = useQueryClient()
  const statusOf = useStackStatuses()
  const canPick = stack.length > QUEUE_DOTS || (stack.length > 1 && (question || stack.some((entry) => entry.kind === 'review')))
  const warm = (step: 1 | -1) => () => {
    const neighbour = mergeNeighbour(stack, currentId, step)
    if (neighbour) void prefetchMergeCard(client, neighbour.projectId, neighbour.number, neighbour.headSha)
  }
  return <>
    <Stepper position={position} total={total} onPrev={onPrev} onNext={onNext} onWarmPrev={warm(-1)} onWarmNext={warm(1)} small={small} question={question}
      list={canPick ? <QueueList stack={stack} position={position} total={total} currentId={currentId} statusOf={statusOf} onJump={onJump} question={question} /> : undefined} />
    {!question && !small && stack.length > 1 && stack.length <= QUEUE_DOTS ? <Dots stack={stack} currentId={currentId} statusOf={statusOf} onJump={onJump} /> : null}
  </>
}

/** The review box's place in a short queue: one segment per card, a click jumps to it. A phone only looks. */
export function QueueRail({ stack, currentId, phone, onJump }: { stack: readonly StackEntry[]; currentId: string; /** Too thin to tap: there it only shows progress. */ phone: boolean; onJump: (id: string) => void }) {
  const statusOf = useStackStatuses()
  if (stack.length < 2 || stack.length > QUEUE_DOTS) return null
  return (
    <div data-slot="merge-card-dots" className="flex shrink-0 gap-1 px-5 max-md:px-4">
      {stack.map((entry) => {
        const current = entry.id === currentId
        const name = `${entry.kind === 'merge' ? `#${entry.number}` : entry.label}: ${statusOf(entry).label}`
        const bar = <span aria-hidden="true" className={cn('h-[3px] flex-1 rounded-full', current ? 'bg-violet' : 'bg-foreground/14 group-hover:bg-foreground/35')} />
        if (phone) return <span key={entry.id} aria-hidden="true" className="flex h-3 min-w-0 flex-1 items-center">{bar}</span>
        return (
          <button key={entry.id} type="button" data-slot="merge-card-dot" aria-label={name} aria-current={current || undefined} title={name} onClick={() => onJump(entry.id)}
            className="group flex h-8 min-w-0 flex-1 items-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {bar}
          </button>
        )
      })}
    </div>
  )
}

/**
 * The merge card (design v-b), shared by the goal's reply line and the manager chat: the same height
 * in every state with the primary button in one place, a chevron (or F) that folds it, the PR's chip
 * and a status pill, four quiet status lines with Details one step away, and Don't merge and Skip
 * always in sight. Use ‹ › (←/→) to step, dots to jump in short queues, or the grouped list
 * in queues with reviews or more than seven cards.
 */
/** The server's 403/409 on a decision: a refusal of this click (conflict, changed card, unreachable forge), never a cockpit failure. */
export const isDecisionRefusal = (error: unknown) => {
  const status = (error as { status?: unknown } | null)?.status
  return status === 403 || status === 409
}

export function MergeCard({ message, managerId, tasks = [], onDecide, onSkip, onReply, queue, foldable = true, inheritedFold, hotkeys = false, publicationPaused = false, settingsHref, details, className, ...rest }: {
  message: MergeCardMessage
  managerId: string
  tasks?: readonly GoalTask[]
  onDecide: DecideAction
  /** Not now: the card leaves the stack until reopened. */
  onSkip?: (() => void | Promise<unknown>) | undefined
  /** Reply about this merge on purpose: the composer under the card switches to Reply mode. */
  onReply?: (() => void) | undefined
  queue?: MergeCardQueue | undefined
  foldable?: boolean
  /** The fold taken over from the card this one replaced; absent, the card's own stored one. */
  inheritedFold?: boolean | undefined
  /** F folds and unfolds; only for the one card a page docks, never for a chat of cards. */
  hotkeys?: boolean
  /** While this card takes the place of a review's Next button, ignore a second tap. */
  publicationPaused?: boolean
  /** Where "Stop proposing merges…" leads. */
  settingsHref?: string | undefined
  /** More for the details layer (where the card came from). */
  details?: ReactNode
  className?: string
  id?: string
  'data-slot'?: string
  'data-action-id'?: string
  'aria-label'?: string
}) {
  const { action } = message
  const scope = useContext(GoalScopeContext)
  const task = tasks.find((candidate) => candidate.projectId === action.projectId && candidate.prNumber === action.number)
  const conflicts = useConflictPhase(message)
  const resolver = useResolveConflicts(message, managerId)
  const pinned = action.headSha && /^[0-9a-f]{40}$/i.test(action.headSha) ? action.headSha : undefined
  const head = useMergeCardHead(action.projectId, action.number, pinned, message.status === 'pending').data
  const chip = useReferenceStatus('PR', action.number, action.projectId)
  const [checksRunning, setChecksRunning] = useState(false)
  const query = useMergeCardState(action.projectId, action.number, checksRunning && message.status === 'pending' ? CHECKS_POLL_MS : false)
  usePrefetchNextMergeCard(queue?.stack, message.id, !query.isPending)
  const live = query.data?.available && query.data.mergeState.state === 'open' ? query.data.mergeState : undefined
  const people = query.data?.available ? query.data.people : undefined
  const phone = useMediaQuery(PHONE_QUERY)
  const pendingChecks = live ? checkCounts(live.checks).pending > 0 : false
  useEffect(() => setChecksRunning(pendingChecks), [pendingChecks])
  const prUrl = task?.prUrl ?? action.prUrl ?? live?.url

  // The method: the user's pick, else the proposal's, a remembered one the repository allows, or its default.
  const [picked, setPicked] = useState<GithubMergeMethod>()
  const [remembered, remember] = useRememberedMergeMethod()
  const method = picked ?? preselectMergeMethod({ proposed: action.method, remembered, allowed: conflicts.methods, defaultMethod: conflicts.defaultMethod })
  const checking = !picked && !action.method && remembered !== undefined && conflicts.statePending
  const pick = (next: GithubMergeMethod) => { setPicked(next); remember(next) }

  const [deciding, setDeciding] = useState<'approve' | 'reject' | 'dismiss' | false>(false)
  const [failed, setFailed] = useState<{ verdict: 'approve' | 'reject' | 'dismiss'; reason: string }>()
  const inFlight = useRef(false)
  const card = useRef<HTMLElement>(null)
  // GitHub's refusal is the server's: it wins over a local error, which only covers what the card never stored (#2763).
  const error = message.mergeError?.reason ?? (failed?.verdict === 'approve' ? failed.reason : undefined)
  const decide = (verdict: 'approve' | 'reject' | 'dismiss') => {
    if (publicationPaused || inFlight.current) return
    if (verdict === 'approve' && (!method || checking)) return
    // Only the user's own pick is a preference: a proposal's method or a fallback is not.
    if (verdict === 'approve' && picked && picked !== remembered) remember(picked)
    inFlight.current = true
    setDeciding(verdict)
    setFailed(undefined)
    const owned = card.current?.contains(document.activeElement) === true
    void onDecide(message.id, verdict, verdict === 'approve' && method ? mergeChoice(action, method) : undefined)
      .then(() => {
        // Its buttons go away: keep a keyboard user on the card, unless they already moved on.
        const active = document.activeElement
        if (owned && card.current && (!active || active === document.body || card.current.contains(active))) card.current.focus({ preventScroll: true })
      })
      .catch((failure: unknown) => {
        const reason = errorText(failure)
        // "Already running": another tab started this merge, which may well succeed; it is no refusal.
        if (!/already running/i.test(reason)) setFailed({ verdict, reason })
        // The refusal also shows on the card, so the toast is told, not reported.
        toast(reason, { tone: 'danger', expected: isDecisionRefusal(failure) })
      })
      .finally(() => { inFlight.current = false; setDeciding(false) })
  }

  // Merges by itself once resolved, while nothing holds it: a refusal or a moved head (#2769) gives the merge back.
  const autoResolved = conflicts.phase === 'resolved' && message.resolveConflicts?.mergeWhenResolved === true && !message.autoMergeHeld && !error
  const phase: MergePhase = autoResolved ? 'resolved-auto' : conflicts.phase
  const headMove: HeadMove | undefined = !pinned ? undefined : head?.available !== true || head.mergeState.state !== 'open' ? undefined
    : head.mergeState.headSha.toLowerCase() === pinned.toLowerCase() ? { moved: false } : { moved: true, newCommits: head.newCommits, rewritten: head.rewritten }
  const rows = statusRows({ live, phase, head: headMove, pinned: pinned !== undefined })
  const verdict = verdictOf({ message, phase, live, chip: chip.status, head: headMove })
  const primary = primaryOf({ message, phase, live, chip: chip.status, method, deciding: deciding === 'approve' })
  const pending = message.status === 'pending'
  const decided = !pending
  const { verb } = mergeLabel(method)

  const [folded, setFoldedNow] = useQuestionFold(message.id, foldable, inheritedFold)
  // Folding swaps the bar for the card: a focused chevron (or button) hands its focus to the new chevron.
  const refocus = useRef(false)
  const setFolded = (next: boolean) => {
    refocus.current = card.current?.contains(document.activeElement) === true
    setFoldedNow(next)
  }
  const phoneLayout = useNewViewPhone()
  const narrow = useMediaQuery(PHONE_QUERY)
  useCardFoldDrag(card, foldable && (phoneLayout || narrow), folded, setFolded)
  useLayoutEffect(() => {
    if (!refocus.current) return
    refocus.current = false
    card.current?.querySelector<HTMLElement>('[data-fold-toggle]')?.focus({ preventScroll: true })
  }, [folded])
  const [detailsOpen, setDetailsOpen] = useState(false)
  const [focus, setFocus] = useState<StatusRowKey>()
  const openDetails = (at?: StatusRowKey) => { setFocus(at); setDetailsOpen(true) }
  const [confirming, setConfirming] = useState(false)
  useCardFoldKey(hotkeys && foldable, () => setFolded(!folded))

  const resolveLink = message.resolveConflicts ? <ResolveTaskLink resolve={message.resolveConflicts} tasks={tasks} scope={scope} /> : null
  const changesHref = task ? taskHref(task, scope) : undefined
  const title = action.title ?? `Pull request #${action.number}`
  const sub = subLine({ message, phase, error, failed, reason: message.reason, resolveLink, deciding: deciding === 'approve', noMethod: !method && primary.kind.startsWith('merge'), settledLabel: verdict.label })

  // While a resolve runs or waits to merge, the card stores the method its auto-merge will use.
  const pickMethod = (next: GithubMergeMethod) => {
    pick(next)
    if ((phase === 'resolving' || phase === 'resolved-auto') && resolver.autoMerge) resolver.setAutoMerge(true, next, true)
  }
  const runPrimary = () => {
    if (publicationPaused) return
    switch (primary.kind) {
      case 'merge': case 'merge-anyway': return decide('approve')
      case 'merge-now': return setConfirming(true)
      case 'resolve': case 'retry-resolve': return void resolver.start(method)
      case 'cancel-auto': return resolver.setAutoMerge(false, method, true)
      default: return undefined
    }
  }
  const resolveOptions = primary.kind === 'resolve' || primary.kind === 'retry-resolve' || primary.kind === 'cancel-auto' || phase === 'resolving'
  const primarySlot = (compact: boolean) => (
    <PrimarySplit
      primary={primary}
      compact={compact}
      prUrl={prUrl}
      method={method}
      disabled={publicationPaused || Boolean(deciding) || resolver.busy || (primary.kind.startsWith('merge') && (!method || checking))}
      onRun={runPrimary}
      onPick={pickMethod}
      confirming={confirming}
      onConfirming={setConfirming}
      waiting={waitingReason(live)}
      onMergeNow={() => { setConfirming(false); decide('approve') }}
      verb={verb}
      number={action.number}
      autoMerge={resolveOptions ? { on: resolver.autoMerge, set: (on) => resolver.setAutoMerge(on, method, phase === 'resolving' || phase === 'resolved-auto') } : undefined}
    />
  )

  const chipNode = <ReferenceChip reference={{ kind: 'PR', number: action.number, ...(prUrl ? { url: prUrl } : {}) }} taskTitle={title} projectId={action.projectId} />
  const stack = queue && queue.total > 1 ? queue : undefined
  const stepper = (small: boolean) => stack ? (
    <DecisionQueueNav queue={stack} currentId={message.id} small={small} />
  ) : null
  const toggle = foldable ? (
    <Button type="button" variant="ghost" size="icon" data-slot={folded ? 'goal-reply-unfold' : 'goal-reply-fold'} data-fold-toggle="" aria-expanded={!folded}
      aria-label={folded ? 'Show the merge card' : 'Hide the merge card'} title={`${folded ? 'Show' : 'Hide'}${hotkeys ? ' (F)' : ''}`}
      onClick={() => setFolded(!folded)} className="shrink-0 text-muted-foreground">
      <ChevronDownIcon aria-hidden="true" className={cn('size-5 transition-transform', folded && 'rotate-180')} />
    </Button>
  ) : null

  const menu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" data-slot="merge-card-more" aria-label="More for this merge" className="max-md:h-11 max-md:w-10"><EllipsisIcon aria-hidden="true" /></Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-56">
        <DropdownMenuItem onSelect={() => openDetails()}><FileTextIcon aria-hidden="true" />Details and checks</DropdownMenuItem>
        {changesHref ? <DropdownMenuItem asChild><Link to={changesHref}><GitPullRequestIcon aria-hidden="true" />See the changes</Link></DropdownMenuItem> : null}
        {prUrl ? <DropdownMenuItem asChild><a href={prUrl} target="_blank" rel="noreferrer" data-slot="goal-merge-github"><ExternalLinkIcon aria-hidden="true" />Open on GitHub</a></DropdownMenuItem> : null}
        {headMove?.moved && pinned && live ? (() => {
          const href = compareUrl(prUrl, pinned, live.headSha)
          return href ? <DropdownMenuItem asChild><a href={href} target="_blank" rel="noreferrer"><ExternalLinkIcon aria-hidden="true" />Compare new commits</a></DropdownMenuItem> : null
        })() : null}
        {message.resolveConflicts ? <DropdownMenuItem asChild><Link to={resolveTaskPath(message.resolveConflicts, scope)} data-slot="goal-merge-resolve-task">Open the resolving task</Link></DropdownMenuItem> : null}
        {pending && !onSkip ? <DropdownMenuItem onSelect={() => decide('dismiss')} detail="Neither yes nor no: it was merged or closed elsewhere">Dismiss</DropdownMenuItem> : null}
        {settingsHref ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild><Link to={settingsHref} data-slot="goal-reply-merge-settings"><SettingsIcon aria-hidden="true" />Stop proposing merges…</Link></DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const hidden = decided || deciding === 'approve' || message.status === 'running'
  const secondary = (
    <>
      <Button type="button" variant="outline" disabled={publicationPaused || Boolean(deciding)} data-slot="goal-merge-reject" onClick={() => decide('reject')}
        className={cn(PHONE_ACTION, hidden && 'invisible')} aria-hidden={hidden || undefined} tabIndex={hidden ? -1 : undefined}>Don’t merge</Button>
      {onSkip ? (
        <SkipButton onSkip={onSkip} className={cn(PHONE_ACTION, hidden && 'invisible')} hidden={hidden} />
      ) : null}
    </>
  )

  return (
    <section
      {...rest}
      ref={card}
      tabIndex={-1}
      data-slot={rest['data-slot'] ?? 'merge-card'}
      data-decision={message.id}
      data-status={message.status}
      data-folded={folded || undefined}
      data-primary={primary.kind}
      className={cn('flex w-full min-w-0 flex-col overflow-hidden rounded-[14px] border outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 border-[color-mix(in_srgb,var(--foreground)_22%,var(--border))] bg-card max-md:max-w-[100vw]', className)}
    >
      {pending ? <DismissWhenPrCloses message={message} onDecide={onDecide} /> : null}
      {/* Always there, so a screen reader hears what it became (merging, merged, declined). */}
      <span role="status" data-slot="merge-card-outcome" className="sr-only">{sub.status ? (typeof sub.node === 'string' ? sub.node : 'Resolving conflicts') : ''}</span>
      {folded ? (
        <div data-slot="merge-card-folded" className="flex h-[52px] min-w-0 items-center gap-2.5 pr-2 pl-3.5">
          <GitMergeIcon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground max-md:hidden" />
          {chipNode}
          <span className="contents max-md:hidden">{stepper(true)}</span>
          <span className="min-w-0 flex-1 truncate text-ui font-semibold" title={title}>{title}</span>
          <span className={cn('inline-flex shrink-0', !decided && 'max-md:hidden')}><Pill {...verdict} /></span>
          {decided ? null : <span className="w-[12.5rem] shrink-0 max-md:w-[6.5rem]">{primarySlot(true)}</span>}
          {toggle}
        </div>
      ) : (
        <>
          <div data-slot="merge-card-head" className="flex h-12 min-w-0 items-center gap-2.5 pr-2 pl-3.5 max-md:gap-1.5">
            {/* A queue's stepper needs the icon's room on a phone. */}
            <GitMergeIcon aria-hidden="true" className={cn('size-4 shrink-0 text-muted-foreground', stack && 'max-md:hidden')} />
            <span className="shrink-0 text-ui text-muted-foreground max-md:hidden">Merge</span>
            {chipNode}
            {stepper(false)}
            <span className="ml-auto flex min-w-0 items-center gap-1.5">
              <span className="inline-flex min-w-0 max-md:hidden"><Pill {...verdict} /></span>
              {toggle}
            </span>
          </div>
          <div data-slot="merge-card-body" className="flex min-w-0 flex-col gap-2.5 border-t border-border/60 px-4 pt-3 pb-3.5">
            <div className="flex min-w-0 flex-col gap-0.5">
              <p data-slot="goal-reply-question" className="truncate text-body font-[650] tracking-[-0.01em]" title={title}>{title}</p>
              <p data-slot="merge-card-sub" className={cn('flex h-5 min-w-0 items-center gap-1.5 text-label', sub.tone ? TONE_TEXT[sub.tone] : 'text-muted-foreground')} role={sub.alert ? 'alert' : undefined}>
                {phone && people ? <AuthorLine people={people} number={action.number} phone brief={!sub.reason} disabled={publicationPaused} /> : null}
                {phone && people && !sub.reason ? <span aria-hidden="true">·</span> : null}
                {phone && people && sub.reason ? null : (
                  <>
                    {sub.running ? <Running /> : null}
                    <span className="min-w-0 truncate" title={sub.title}>{sub.node}</span>
                  </>
                )}
              </p>
            </div>
            <StatusList rows={rows} onDetails={openDetails} corner={!phone && people ? <AuthorLine people={people} number={action.number} phone={false} disabled={publicationPaused} /> : undefined} />
            <div data-slot="goal-merge-actions" className="flex min-w-0 items-center gap-2 max-md:flex-wrap">
              <div className="w-[13.25rem] shrink-0 max-md:w-full">{primarySlot(false)}</div>
              {/* One row on a phone: Don't merge, Skip for now, Reply and ⋯. */}
              <div className="contents max-md:flex max-md:w-full max-md:min-w-0 max-md:items-center max-md:gap-1.5">
              {secondary}
              <span className="ml-auto flex shrink-0 items-center gap-1 max-md:ml-0 max-md:gap-0">
                {onReply ? (
                  <Button type="button" variant="ghost" data-slot="merge-card-reply" onClick={onReply} title="Reply about this merge in the composer"
                    className={cn('max-md:h-11 max-md:w-10 max-md:px-0', hidden && 'invisible')} aria-hidden={hidden || undefined} tabIndex={hidden ? -1 : undefined}>
                    <ReplyIcon aria-hidden="true" /><span className="max-md:sr-only">Reply</span>
                  </Button>
                ) : null}
                {menu}
              </span>
              </div>
            </div>
          </div>
        </>
      )}
      <DetailsLayer open={detailsOpen} onOpenChange={setDetailsOpen} focus={focus} problem={sub.alert ? sub.title : undefined} message={message} live={live} rows={rows} phase={phase} prUrl={prUrl} changesHref={changesHref} resolveLink={resolveLink} extra={details} />
    </section>
  )
}

// On a phone the two answers share one row with Reply and ⋯, and shrink before they push it out.
const PHONE_ACTION = 'max-md:h-11 max-md:min-w-0 max-md:flex-1 max-md:px-2'

function SkipButton({ onSkip, className, hidden }: { onSkip: () => void | Promise<unknown>; className?: string; hidden?: boolean }) {
  const [busy, setBusy] = useState(false)
  return (
    <Button type="button" variant="outline" disabled={busy} data-slot="goal-ask-skip" title="Not now: it waits under Skipped until you reopen it" className={className}
      aria-hidden={hidden || undefined} tabIndex={hidden ? -1 : undefined}
      onClick={() => {
        setBusy(true)
        void Promise.resolve(onSkip()).catch((error: unknown) => toast(errorText(error), { tone: 'danger' })).finally(() => setBusy(false))
      }}>
      Skip for now
    </Button>
  )
}

const PRIMARY_SLOT: Partial<Record<Primary['kind'], string>> = {
  merge: 'goal-merge-approve',
  'merge-anyway': 'goal-merge-approve',
  'merge-now': 'goal-merge-approve',
  busy: 'goal-merge-running',
  resolve: 'goal-merge-resolve',
  'retry-resolve': 'goal-merge-resolve-retry',
  'cancel-auto': 'goal-merge-cancel-auto',
  github: 'goal-merge-github',
  result: 'merge-card-result',
}

/** The primary button and its caret: the merge method, and "merge when resolved" for a conflict. "Squash now" asks first. */
function PrimarySplit({ primary, compact, prUrl, method, disabled, onRun, onPick, confirming, onConfirming, waiting, onMergeNow, verb, number, autoMerge }: {
  primary: Primary
  compact: boolean
  prUrl: string | undefined
  method: GithubMergeMethod | undefined
  disabled: boolean
  onRun: () => void
  onPick: (method: GithubMergeMethod) => void
  confirming: boolean
  onConfirming: (open: boolean) => void
  waiting: string | undefined
  onMergeNow: () => void
  verb: string
  number: number
  autoMerge: { on: boolean; set: (on: boolean) => void } | undefined
}) {
  const confirmId = useId()
  const height = compact ? 'h-[30px] text-label' : 'h-9 text-ui max-md:h-11'
  const base = cn('inline-flex min-w-0 flex-1 items-center justify-center gap-[7px] rounded-l-md px-3 font-semibold whitespace-nowrap outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60', height, PRIMARY_CLASS[primary.tone], !primary.methodable ? 'rounded-r-md' : compact && 'max-md:rounded-r-md', compact && 'max-md:px-2')
  const icon = primary.kind === 'busy' ? <Running className="size-4" />
    : primary.kind === 'resolve' || primary.kind === 'retry-resolve' ? <TriangleAlertIcon aria-hidden="true" className="size-4 shrink-0" />
      : primary.kind === 'github' ? <ExternalLinkIcon aria-hidden="true" className="size-4 shrink-0" />
        : primary.kind === 'cancel-auto' ? <XIcon aria-hidden="true" className="size-4 shrink-0" />
          : <GitMergeIcon aria-hidden="true" className="size-4 shrink-0" />
  const label = compact && primary.short
    ? <><span className="min-w-0 truncate max-md:hidden">{primary.label}</span><span aria-hidden="true" className="min-w-0 truncate md:hidden">{primary.short}</span></>
    : <span className="min-w-0 truncate">{primary.label}</span>
  const named = compact && primary.short ? { 'aria-label': primary.label } : {}
  const slot = PRIMARY_SLOT[primary.kind]
  const button = primary.kind === 'github' && prUrl ? (
    <a href={prUrl} target="_blank" rel="noreferrer" data-slot={slot} {...named} className={base}>{icon}{label}</a>
  ) : primary.kind === 'result' ? (
    <span data-slot={slot} className={base}>{icon}{label}</span>
  ) : primary.kind === 'merge-now' ? (
    <Popover open={confirming} onOpenChange={onConfirming}>
      <PopoverTrigger asChild>
        <button type="button" data-slot={slot} data-primary="merge-now" disabled={disabled} aria-haspopup="dialog" aria-controls={confirming ? confirmId : undefined} className={base}>{icon}{label}</button>
      </PopoverTrigger>
      <PopoverContent id={confirmId} side="top" align="start" aria-label={`#${number} isn’t ready yet`} className="w-[min(20rem,calc(100vw-1.5rem))] p-1.5" data-slot="merge-card-confirm">
        <div className="flex items-start gap-2.5 border-b px-2.5 pt-1.5 pb-2.5">
          <TriangleAlertIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-pending-strong" />
          <span className="flex min-w-0 flex-col gap-0.5 text-ui">
            <b className="font-semibold">#{number} isn’t ready yet</b>
            <span className="text-label text-soft-foreground">{waiting ? `${waiting.charAt(0).toUpperCase()}${waiting.slice(1)}` : 'It is still waiting on GitHub'}</span>
          </span>
        </div>
        <button type="button" data-slot="merge-card-merge-now" onClick={onMergeNow} className="mt-1 flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left outline-none hover:bg-muted focus-visible:bg-muted">
          <GitMergeIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-pending-strong" />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-ui font-semibold text-pending-strong">{verb} now</span>
            <span className="text-label text-soft-foreground">Merges as you right away; GitHub decides what your rights may bypass</span>
          </span>
        </button>
        <button type="button" onClick={() => onConfirming(false)} className="flex w-full items-start gap-2.5 rounded-md px-2.5 py-2 text-left outline-none hover:bg-muted focus-visible:bg-muted">
          <ClockIcon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="text-ui font-semibold">Keep waiting</span>
            <span className="text-label text-soft-foreground">Come back when checks and review pass</span>
          </span>
        </button>
      </PopoverContent>
    </Popover>
  ) : (
    <button type="button" data-slot={slot} disabled={disabled || primary.kind === 'busy' || primary.kind === 'github'} {...named}
      onClick={onRun} className={cn(base, primary.kind === 'busy' && 'disabled:opacity-100')}>{icon}{label}</button>
  )
  if (!primary.methodable) return <span className="flex w-full min-w-0">{button}</span>
  return (
    <span className="flex w-full min-w-0">
      {button}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button type="button" data-slot="goal-merge-method" aria-label={`Merge method: ${method ?? 'not chosen'}`} title="Merge method" disabled={disabled}
            className={cn('inline-flex shrink-0 items-center justify-center rounded-r-md border-l border-black/15 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:opacity-60', compact ? 'h-[30px] w-7 max-md:hidden' : 'h-9 w-8 max-md:h-11 max-md:w-11', PRIMARY_CLASS[primary.tone],
              // An outlined button already draws the line between the two.
              (primary.tone === 'warn' || primary.tone === 'pending' || primary.tone === 'outline') && 'border-l-0')}>
            <ChevronDownIcon aria-hidden="true" className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-56">
          <DropdownMenuLabel className="text-label text-soft-foreground">Merge method</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={method} onValueChange={(value) => onPick(value as GithubMergeMethod)}>
            <DropdownMenuRadioItem value="squash">Squash and merge</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="merge">Create a merge commit</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="rebase">Rebase and merge</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          {autoMerge ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuCheckboxItem data-slot="goal-merge-when-resolved" checked={autoMerge.on} onCheckedChange={(on) => autoMerge.set(on === true)} onSelect={(event) => event.preventDefault()}>
                Merge when resolved
              </DropdownMenuCheckboxItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}

/** The line under the title: the reason, or what the card is doing or why it stopped. One line; Details has it all. */
function subLine({ message, phase, error, failed, reason, resolveLink, deciding, noMethod, settledLabel }: {
  message: MergeCardMessage
  phase: MergePhase
  error: string | undefined
  failed: { verdict: string; reason: string } | undefined
  reason: string | undefined
  resolveLink: ReactNode
  deciding: boolean
  noMethod: boolean
  settledLabel: string
}): { node: ReactNode; title?: string; tone?: MergeTone; running?: boolean; alert?: boolean; status?: boolean; /** Only why it was proposed: Details has it too, so a phone gives the line to the author. */ reason?: boolean } {
  if (message.status === 'running' || deciding) return { node: 'Merging on GitHub as you…', tone: 'violet', running: true, status: true }
  if (message.status !== 'pending') return { node: message.result ?? settledLabel, title: message.result ?? settledLabel, status: true }
  if (error) return { node: `Not merged: ${error}`, title: error, tone: 'danger', alert: true }
  if (failed?.verdict === 'reject') return { node: `Couldn’t close the card: ${failed.reason}`, title: failed.reason, tone: 'danger', alert: true }
  if (phase === 'failed') return { node: `Couldn’t resolve: ${message.resolveConflicts?.failed?.reason ?? 'the task stopped'}`, title: message.resolveConflicts?.failed?.reason ?? 'the task stopped', tone: 'danger', alert: true }
  if (phase === 'resolving') return { node: <>Resolving conflicts{resolveLink ? <> · {resolveLink}</> : '…'}</>, tone: 'pending', running: true, status: true }
  if (phase === 'resolved-auto') return { node: 'Conflicts resolved. Merges as you once its checks pass.', tone: 'success', status: true }
  if (phase === 'resolved') return { node: 'Conflicts resolved — the branch merges cleanly.', tone: 'success' }
  if (phase === 'fork') return { node: 'From a fork cezar can’t push to — its author must resolve the conflicts.', tone: 'conflict' }
  if (noMethod) return { node: 'Choose a merge method first.', tone: 'pending' }
  const text = reason ? inlineReferenceText(reason).replace(/\s+/g, ' ').trim() : ''
  return { node: text || 'Proposed for merge.', reason: true, ...(text ? { title: text } : {}) }
}
