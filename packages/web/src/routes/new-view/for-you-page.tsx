import { useQueryClient } from '@tanstack/react-query'
import type { AttentionItem, ManagerSummary } from '@open-mercato/cezar-api-client'
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, ChevronUpIcon, ExternalLinkIcon, GitMergeIcon, InboxIcon, TargetIcon } from 'lucide-react'
import * as React from 'react'
import { Link } from 'react-router'

import { useAttention } from '@/api/attention'
import { goalQueryKeys, sendGoalTaskTryVerdict } from '@/api/goals'
import { useRunsIndex } from '@/api/queries'
import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { LiveNowProvider, RelativeAge } from '@/lib/live-now'
import { inlineReferenceText } from '@/lib/managers'
import { cn } from '@/lib/utils'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import { ManagerProjectsContext, ManagerReferenceText } from '@/routes/manager/manager-reference'
import type { AttentionActions } from '@/routes/now/now-attention'
import { optionAnswer } from '@/routes/now/now-attention-model'
import { OptionChips } from '@/routes/now/option-chips'
import { useNeedsYouActions } from '@/routes/now/use-needs-you-actions'

import { usePendingQuestionKeys, useForYou } from './for-you'
import { branchTitle } from './goal/goal-branch-list'
import {
  branchHref,
  digestRows,
  handledRows,
  handledSummary,
  tryHref,
  word,
  type DecideBranch,
  type DecideCard,
  type DecideRow,
  type DigestRow,
  type HandledRow,
  type TryRow,
} from './for-you-model'
import { ForYouSkipped } from './for-you-skipped'
import { digestSince, updateForYou, useForYouState, useForYouVisit } from './for-you-store'
import { NewViewPage, useNewViewPhone } from './new-view-shell'
import { goalPath } from './paths'
import { nowItemHref } from './now-decision-target'
import type { PhoneQuestionState } from './phone-navigation'
import { useWorkspaceIndex } from './workspace-index'

/** The digest shows this many lines; the rest fold behind "Show N more" (spec § Since you looked). */
export const DIGEST_SHOWN = 4

/**
 * For you (item-a18b49, spec 2026-12-10-for-you): Decide, Try it, Since you looked, stacked in that
 * order, each hidden when empty, and one quiet line for what the manager handles without you.
 */
export function ForYouPage() {
  useForYouVisit()
  const index = useWorkspaceIndex()
  const forYou = useForYou(index)
  const state = useForYouState()
  const runs = useRunsIndex().data?.runs
  const attention = useAttention()
  const pendingQuestions = usePendingQuestionKeys()
  const { attentionActions, referenceProjects, stopDialog } = useNeedsYouActions()
  const since = digestSince(state)
  const digest = React.useMemo(() => digestRows(index, runs ?? [], since), [index, runs, since])
  const handled = React.useMemo(() => handledRows(index, attention.data, runs ?? [], pendingQuestions), [index, attention.data, runs, pendingQuestions])
  const n = forYou.count
  const subtitle = n ? `${word(n)} ${n === 1 ? 'thing needs' : 'things need'} you, across your workspaces.` : 'Across your workspaces.'

  if (forYou.loading) return <ScreenLoading label="Loading what is for you…" />
  if (forYou.error && n === 0) {
    return (
      <NewViewPage title="For you" slot="new-view-for-you">
        <CenteredState
          icon={<InboxIcon />}
          tone="danger"
          heading="h2"
          title="For you did not load"
          subtitle={forYou.error.message}
          action={<Button type="button" variant="outline" onClick={() => void attention.refetch()}>Try again</Button>}
        />
      </NewViewPage>
    )
  }
  return (
    <NewViewPage title="For you" subtitle={subtitle} slot="new-view-for-you">
      <ManagerProjectsContext.Provider value={referenceProjects}>
        <LiveNowProvider intervalMs={30_000}>
          <div data-slot="for-you" className="flex flex-col">
            {n === 0 ? <ForYouEmpty digest={digest.length > 0} /> : null}
            {forYou.decide.length > 0 ? (
              <Section slot="for-you-decide" title="Decide" count={forYou.decide.length} hint="Only you can answer these">
                {forYou.decide.map((row) => <DecideRowView key={row.key} row={row} actions={attentionActions} />)}
              </Section>
            ) : null}
            <ForYouSkipped />
            {forYou.tryIt.length > 0 ? (
              <Section slot="for-you-try" title="Try it" count={forYou.tryIt.length} hint="Ready for you to check">
                {forYou.tryIt.map((row) => <TryRowView key={row.key} row={row} />)}
              </Section>
            ) : null}
            {digest.length > 0 ? <Digest rows={digest} since={since} fold={state.fold} /> : null}
            {handled.length > 0 ? <HandledLine rows={handled} open={state.handled} /> : null}
          </div>
        </LiveNowProvider>
      </ManagerProjectsContext.Provider>
      {stopDialog}
    </NewViewPage>
  )
}

function Section({ slot, title, count, hint, aside, children }: { slot: string; title: string; count: number; hint: string; aside?: React.ReactNode; children: React.ReactNode }) {
  const id = `${slot}-heading`
  return (
    <section data-slot={slot} aria-labelledby={id} className="mt-6 first:mt-1">
      <div className="mb-1 flex items-baseline gap-2.5">
        <h2 id={id} className="text-ui font-semibold text-foreground">
          {title} <span className="ml-0.5 font-normal text-soft-foreground tabular-nums">{count}</span>
        </h2>
        <span className="flex-1 text-label text-soft-foreground">{hint}</span>
        {aside}
      </div>
      {children}
    </section>
  )
}

function Avatar({ workspace }: { workspace: ManagerSummary | undefined }) {
  return workspace
    ? <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="mt-0.5 size-7 shrink-0" sizes="28px" />
    : <span className="mt-0.5 size-7 shrink-0 rounded-full bg-muted" aria-hidden="true" />
}

function Tag({ children, tone = 'neutral' }: { children: React.ReactNode; tone?: 'neutral' | 'violet' }) {
  return (
    <span className={cn('ml-1 rounded-full border px-1.5 text-label leading-[1.4]', tone === 'violet' ? 'border-violet/45 text-foreground' : 'border-border text-muted-foreground')}>
      {children}
    </span>
  )
}

/** One row (prototype `.fy-row`): the whole row opens the exact place; its buttons sit above that link. */
function Row({ slot, to, state, label, workspace, kicker, title, why, children }: {
  slot: string
  to: string
  state?: object | undefined
  label: string
  workspace: ManagerSummary | undefined
  kicker: React.ReactNode
  title: React.ReactNode
  why?: React.ReactNode
  children?: React.ReactNode
}) {
  return (
    <article data-slot={slot} className="relative flex items-start gap-3 border-t border-border px-1 py-3">
      <Link to={to} state={state} aria-label={label} data-slot="for-you-row-link" className="absolute inset-0 rounded-md outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
      <Avatar workspace={workspace} />
      <div className="pointer-events-none relative min-w-0 flex-1 [&_a]:pointer-events-auto [&_button]:pointer-events-auto [&_input]:pointer-events-auto">
        <p className="flex flex-wrap items-baseline gap-x-1 text-label text-muted-foreground [&_b]:font-semibold [&_b]:text-foreground">{kicker}</p>
        <p data-slot="for-you-title" className="mt-0.5 min-w-40 text-body leading-snug font-semibold wrap-anywhere text-foreground">{title}</p>
        {why ? <p className="mt-0.5 line-clamp-2 text-ui leading-normal text-muted-foreground">{why}</p> : null}
        {children ? <div data-slot="for-you-actions" className="mt-2 flex flex-wrap items-center gap-2">{children}</div> : null}
      </div>
    </article>
  )
}

const CARD_TAG: Record<AttentionItem['kind'], string> = {
  question: 'Answer',
  approval: 'Approve',
  task: 'Your call',
  review: 'Read and accept',
  failed: 'A failure needs you',
  message: 'Needs you',
}

/** The rest of a goal's asks: a quiet link to its answer stack. */
function More({ more, workspaceId, goal }: { more: number; workspaceId: string | undefined; goal: { id: string; title: string } | undefined }) {
  if (more <= 0 || !workspaceId || !goal) return null
  return (
    <Link data-slot="for-you-more" to={goalPath(workspaceId, goal.id)} state={{ phoneQuestions: workspaceId } satisfies PhoneQuestionState} className="text-soft-foreground underline decoration-dotted underline-offset-2 hover:text-foreground">
      {` · +${more} more in ${inlineReferenceText(goal.title)}`}
    </Link>
  )
}

function DecideRowView({ row, actions }: { row: DecideRow; actions: AttentionActions }) {
  return row.kind === 'card' ? <DecideCardRow row={row} actions={actions} /> : <DecideBranchRow row={row} />
}

function DecideCardRow({ row, actions }: { row: DecideCard; actions: AttentionActions }) {
  const { item, place } = row
  const phone = useNewViewPhone()
  const [busy, setBusy] = React.useState(false)
  const [armed, setArmed] = React.useState(false)
  const href = nowItemHref(item, phone)
  const where = place.goal?.title ?? item.goalTitle ?? (item.managerId ? 'Workspace chat' : 'A task')
  const workspaceName = place.workspace?.name ?? item.managerName
  const run = (work: () => Promise<unknown>, failed: string) => {
    if (busy) return
    setBusy(true)
    void work().catch((error: unknown) => {
      toast(`${failed}: ${error instanceof Error ? error.message : String(error)}`, { tone: 'danger' })
    }).finally(() => setBusy(false))
  }
  const why = item.kind === 'failed' ? item.failureCall?.why ?? item.detail : item.detail
  const open = (primary: boolean, text = 'Open') => (
    <Button asChild size="sm" variant={primary ? 'primary' : 'ghost'}>
      <Link to={href} data-slot="for-you-open">{text}{primary ? null : <ChevronRightIcon className="size-3.5" aria-hidden="true" />}</Link>
    </Button>
  )
  let buttons: React.ReactNode
  if (item.kind === 'question' && item.options?.length) {
    buttons = (
      <>
        {/* The answers wrap on their own line, capped with "+N more" (item-3b15c6). */}
        <OptionChips options={item.options} href={href} busy={busy} slot="for-you-answer" primaryFirst className="basis-full"
          onPick={(label) => run(() => actions.answer(item, optionAnswer(item, label)), 'Could not send the answer')} />
        {open(false)}
      </>
    )
  } else if (item.kind === 'approval') {
    // A yes that merges or turns something on takes a second press, as everywhere (spec § Rules).
    buttons = (
      <>
        <Button size="sm" disabled={busy} data-slot="for-you-approve" data-armed={armed || undefined}
          onClick={() => {
            if (!armed) { setArmed(true); return }
            setArmed(false)
            run(() => actions.decide(item, 'approve'), 'Could not approve')
          }}
          onBlur={() => setArmed(false)}>
          {armed ? 'Press again to approve' : 'Approve'}
        </Button>
        {open(false)}
      </>
    )
  } else if (item.kind === 'question') buttons = open(true, 'Answer')
  else if (item.kind === 'task') buttons = open(true, 'Reply')
  else if (item.kind === 'review') buttons = open(true, 'Open it')
  else buttons = open(true)
  return (
    <Row
      slot="for-you-decide-row"
      to={href}
      label={inlineReferenceText(item.title)}
      workspace={place.workspace}
      kicker={(
        <>
          <b>{inlineReferenceText(where)}</b>{workspaceName ? ` · ${workspaceName}` : ''}
          <Tag>{CARD_TAG[item.kind]}</Tag>
          <More more={row.more} workspaceId={place.workspace?.id} goal={place.goal} />
          <span className="ml-auto text-soft-foreground tabular-nums"><RelativeAge at={item.since} /></span>
        </>
      )}
      title={<ManagerReferenceText text={item.title} origin={item.managerId ? { id: item.managerId, name: item.managerName ?? '' } : undefined} />}
      why={why ? inlineReferenceText(why) : undefined}
    >
      {buttons}
    </Row>
  )
}

const BRANCH_TAG: Record<DecideBranch['need'], string> = {
  waiting: 'Your call',
  'resolve-conflicts': 'Resolve conflicts',
  'fix-checks': 'Fix CI',
  'create-pr': 'Create PR',
}

/** A goal's branch whose next step is the user's; it opens the branch beside the goal chat. */
function DecideBranchRow({ row }: { row: DecideBranch }) {
  const href = branchHref(row)
  const title = inlineReferenceText(branchTitle(row.task))
  return (
    <Row
      slot="for-you-decide-row"
      to={href}
      label={title}
      workspace={row.workspace}
      kicker={(
        <>
          <b>{inlineReferenceText(row.goal.title)}</b> · {row.workspace.name}
          <Tag>{BRANCH_TAG[row.need]}</Tag>
          <More more={row.more} workspaceId={row.workspace.id} goal={row.goal} />
        </>
      )}
      title={title}
    >
      <Button asChild size="sm"><Link to={href} data-slot="for-you-open">Open</Link></Button>
    </Row>
  )
}

function TryRowView({ row }: { row: TryRow }) {
  const queryClient = useQueryClient()
  const [noting, setNoting] = React.useState(false)
  const [note, setNote] = React.useState('')
  const [busy, setBusy] = React.useState(false)
  const noteRef = React.useRef<HTMLInputElement>(null)
  const { tryIt } = row
  React.useEffect(() => { if (noting) noteRef.current?.focus() }, [noting])
  const send = (verdict: 'good' | 'not-yet') => {
    if (busy) return
    setBusy(true)
    const text = note.trim()
    void sendGoalTaskTryVerdict(row.workspace.id, row.goal.id, { projectId: row.task.projectId, runId: row.task.runId }, { verdict, ...(verdict === 'not-yet' && text ? { note: text } : {}) })
      .then(() => {
        updateForYou((current) => ({ verdicts: { ...current.verdicts, [row.key]: { verdict, tryAt: tryIt.at } } }))
        toast(verdict === 'good' ? `Thanks. ${row.workspace.name} carries on with it.` : 'Sent back. It comes back here when it is ready again.')
        void queryClient.invalidateQueries({ queryKey: goalQueryKeys.list(row.workspace.id) })
      }, (error: unknown) => {
        toast(`Could not send it: ${error instanceof Error ? error.message : String(error)}`, { tone: 'danger' })
        setBusy(false)
      })
  }
  const label = tryIt.label ?? 'Open'
  const target = tryHref(row)
  const title = inlineReferenceText(branchTitle(row.task))
  return (
    <Row
      slot="for-you-try-row"
      // An external target opens from its button; the row itself opens the branch.
      to={target.external ? branchHref(row) : target.to}
      label={title}
      workspace={row.workspace}
      kicker={(
        <>
          <b>{inlineReferenceText(row.goal.title)}</b> · {row.workspace.name}
          <Tag tone="violet">Ready to try</Tag>
          <span className="ml-auto text-soft-foreground tabular-nums"><RelativeAge at={tryIt.at} /></span>
        </>
      )}
      title={title}
      why={tryIt.note ? inlineReferenceText(tryIt.note) : undefined}
    >
      {target.external ? (
        <Button asChild size="sm">
          <a href={target.to} target="_blank" rel="noreferrer" data-slot="for-you-try-open"><ExternalLinkIcon className="size-3.5" aria-hidden="true" />{label}</a>
        </Button>
      ) : (
        <Button asChild size="sm">
          <Link to={target.to} data-slot="for-you-try-open"><ExternalLinkIcon className="size-3.5" aria-hidden="true" />{label}</Link>
        </Button>
      )}
      <Button size="sm" variant="outline" disabled={busy} data-slot="for-you-good" onClick={() => send('good')}>Looks good</Button>
      <Button size="sm" variant="ghost" disabled={busy} aria-expanded={noting} data-slot="for-you-not-yet" onClick={() => setNoting((value) => !value)}>Not yet</Button>
      {noting ? (
        <form
          data-slot="for-you-note"
          className="flex w-full max-w-[520px] items-center gap-2"
          onSubmit={(event) => { event.preventDefault(); send('not-yet') }}
        >
          <input
            ref={noteRef}
            value={note}
            maxLength={1000}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') setNoting(false) }}
            placeholder="What is not right yet? (optional)"
            aria-label="What is not right yet? (optional)"
            autoComplete="off"
            className="h-[30px] min-w-0 flex-1 rounded-md border border-border bg-card px-2.5 text-ui outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          />
          <Button type="submit" size="sm" variant="outline" disabled={busy} data-slot="for-you-send-back">Send back</Button>
        </form>
      ) : null}
    </Row>
  )
}

/** "10:30" today, "9 Dec, 10:30" before. */
export function clockLabel(at: string, now: Date = new Date()): string {
  const date = new Date(at)
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return date.toDateString() === now.toDateString() ? time : `${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${time}`
}

const DIGEST_ICON: Record<DigestRow['kind'], { Icon: typeof CheckIcon; className: string; label: string }> = {
  merged: { Icon: GitMergeIcon, className: 'text-violet', label: 'Merged' },
  done: { Icon: CheckIcon, className: 'text-success', label: 'Finished' },
  goal: { Icon: TargetIcon, className: 'text-success', label: 'Goal done' },
}

function Digest({ rows, since, fold }: { rows: readonly DigestRow[]; since: string; fold: boolean }) {
  const shown = fold ? rows.slice(0, DIGEST_SHOWN) : rows
  const rest = rows.length - shown.length
  const toggle = () => updateForYou((current) => ({ fold: !current.fold }))
  return (
    <Section slot="for-you-digest" title="Since you looked" count={rows.length} hint={`Since ${clockLabel(since)}`}>
      <ul className="border-t border-border">
        {shown.map((row) => {
          const { Icon, className, label } = DIGEST_ICON[row.kind]
          return (
            <li key={row.key} data-slot="for-you-digest-row" className="flex items-center gap-2.5 px-1 py-[7px] text-body">
              <span title={label} className={cn('grid size-5 shrink-0 place-items-center rounded-md bg-foreground/5', className)}>
                <Icon className="size-3" aria-label={label} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-foreground">{inlineReferenceText(row.title)}</span>
                <span className="block truncate text-label text-soft-foreground">{row.workspace.name}{row.ref ? ` · ${inlineReferenceText(row.ref)}` : ''}</span>
              </span>
              <span className="text-label text-soft-foreground tabular-nums">{clockLabel(row.at)}</span>
            </li>
          )
        })}
      </ul>
      {rest > 0 || (!fold && rows.length > DIGEST_SHOWN) ? (
        <button type="button" data-slot="for-you-digest-toggle" aria-expanded={!fold} onClick={toggle}
          className="mx-1 mt-1 rounded-sm text-ui text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
          {rest > 0 ? `Show ${word(rest, true)} more` : 'Show less'}
        </button>
      ) : null}
    </Section>
  )
}

function HandledLine({ rows, open }: { rows: readonly HandledRow[]; open: boolean }) {
  const shown = rows.slice(0, 12)
  return (
    <div data-slot="for-you-handled" className="mt-8 text-label">
      <button type="button" aria-expanded={open} data-slot="for-you-handled-toggle" onClick={() => updateForYou((current) => ({ handled: !current.handled }))}
        className="inline-flex items-center gap-1.5 rounded-sm text-left text-soft-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
        {open ? <ChevronUpIcon className="size-3 shrink-0" aria-hidden="true" /> : <ChevronDownIcon className="size-3 shrink-0" aria-hidden="true" />}
        Not here, handled without you: {handledSummary(rows)}
      </button>
      {open ? (
        <ul data-slot="for-you-handled-list" className="mt-2 border-t border-border">
          {shown.map((row) => {
            const body = (
              <>
                <StatusDot tone={row.kind === 'failure' ? (row.retrying ? 'pending' : 'danger') : 'violet'} />
                <span className="min-w-0 flex-1 truncate text-ui text-foreground">{inlineReferenceText(row.title)}</span>
                <span className="shrink-0 text-soft-foreground">{row.workspace ? `${row.workspace.name} · ` : ''}{row.label}</span>
              </>
            )
            const rowClass = 'flex w-full items-center gap-2.5 px-1 py-[7px] text-left'
            return (
              <li key={row.key}>
                {row.href
                  ? <Link to={row.href} data-slot="for-you-handled-row" className={cn(rowClass, 'rounded-sm outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50')}>{body}</Link>
                  : <div data-slot="for-you-handled-row" className={rowClass}>{body}</div>}
              </li>
            )
          })}
          {rows.length > shown.length ? <li className="px-1 py-1 text-soft-foreground">and {rows.length - shown.length} more in Tasks</li> : null}
        </ul>
      ) : null}
    </div>
  )
}

function ForYouEmpty({ digest }: { digest: boolean }) {
  return (
    <div data-slot="for-you-empty" className="mt-2 rounded-xl border border-border px-5 py-6 text-center">
      <p className="mb-1 text-lead font-semibold text-foreground">Nothing needs you.</p>
      <p className="text-ui text-muted-foreground">
        Your workspaces keep working. Questions and things to check show up here{digest ? '; below is what finished meanwhile' : ''}.
      </p>
    </div>
  )
}
