import type { AttentionItem, ManagerSummary, NowSignInRun, ProviderId } from '@open-mercato/cezar-api-client'
import { CheckIcon, ChevronRightIcon, FilterIcon, InboxIcon, PlusIcon, RepeatIcon, SparklesIcon } from 'lucide-react'
import * as React from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router'

import { useAttention } from '@/api/attention'
import { useNowRuns } from '@/api/new-view-runs'
import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { SignInRow } from '@/components/reconnect/reconnect-row'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { LiveNowProvider, RelativeAge } from '@/lib/live-now'
import { inlineReferenceText } from '@/lib/managers'
import { cn } from '@/lib/utils'
import { ActiveAgentInfo } from '@/routes/manager/manager-agent-chain'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import { ManagerProjectsContext, ManagerReferenceText } from '@/routes/manager/manager-reference'
import { AttentionRow } from '@/routes/now/now-attention'
import { ProbablyDoneGroup, SwipeRow } from '@/routes/now/now-triage'
import { isHidden, itemTarget, shortLabel } from '@/routes/now/now-triage-model'
import { useNeedsYouActions } from '@/routes/now/use-needs-you-actions'

import { NewViewPage, useNewViewPhone } from './new-view-shell'
import { NowDecisionRow } from './now-decision-row'
import { isNowManagerDecision, nowDecisionFocusKey, nowItemHref } from './now-decision-target'
import { NEW_VIEW_WELCOME, NOW_SCOPE_PARAM, routinesPath, workspaceSettingsPath } from './paths'
import { placeOf, placeTasks, useWorkspaceIndex, type TaskPlace } from './workspace-index'

export interface NowEntry {
  item: AttentionItem
  place: TaskPlace
}

/**
 * Now (prototype `phoneNow`, the desktop's Needs you): one calm list of what needs you across every
 * workspace. Sign-ins and backup accounts first (they block everything behind them), then the
 * attention list's questions, merges and failed tasks, then routines whose last run failed.
 */
export function NowPage() {
  const [search, setSearch] = useSearchParams()
  const location = useLocation()
  const index = useWorkspaceIndex()
  const attention = useAttention()
  const nowRuns = useNowRuns()
  const { attentionActions, triage, pendingQuestions, referenceProjects, stopDialog } = useNeedsYouActions()
  const phone = useNewViewPhone()
  const scopeId = search.get(NOW_SCOPE_PARAM) ?? undefined
  const focusKey = nowDecisionFocusKey(location.hash)
  const scope = index.workspaces.find((workspace) => workspace.id === scopeId)
  const setScope = (id: string | undefined) => {
    const next = new URLSearchParams(search)
    if (id) next.set(NOW_SCOPE_PARAM, id)
    else next.delete(NOW_SCOPE_PARAM)
    setSearch(next, { replace: true })
  }

  const signInRuns = nowRuns.data?.signIns
  const places = React.useMemo(() => {
    const subjects = (attention.data?.items ?? []).flatMap((item) =>
      item.projectId && item.runId ? [{ projectId: item.projectId, id: item.runId }] : [])
    return placeTasks([...subjects, ...(signInRuns ?? [])], index)
  }, [attention.data?.items, signInRuns, index])
  const inScope = (workspace: ManagerSummary | undefined) => !scope || workspace?.id === scope.id

  const entries = React.useMemo<NowEntry[]>(() => {
    const items = attention.data?.items ?? []
    const byId = new Map(index.workspaces.map((workspace) => [workspace.id, workspace]))
    return items
      .filter((item) => !isHidden(itemTarget(item), attention.data?.overrides, pendingQuestions))
      .map((item) => ({
        item,
        place: item.managerId
          ? { workspace: byId.get(item.managerId), goal: undefined }
          : item.projectId && item.runId ? placeOf(places, item.projectId, item.runId) : { workspace: undefined, goal: undefined },
      }))
  }, [attention.data, index.workspaces, places, pendingQuestions])

  const shown = entries.filter((entry) => inScope(entry.place.workspace))
  const live = shown.filter((entry) => !entry.item.settled)
  const settled = shown.filter((entry) => entry.item.settled)
  const renderAttention = (entry: NowEntry, hint = false) => {
    const { item } = entry
    const row = phone
      ? <SwipeRow key={item.key} grip={false} target={itemTarget(item)} actions={triage} hint={hint}><PhoneAttentionRow entry={entry} /></SwipeRow>
      : <AttentionRow key={item.key} item={item} href={nowItemHref(item)} actions={attentionActions} triage={triage} source={sourceOf(entry)} hint={hint} />
    return isNowManagerDecision(item)
      ? <NowDecisionRow key={item.key} itemKey={item.key} focusNavigation={scopeId === item.managerId && focusKey === item.key ? location.key : null}>{row}</NowDecisionRow>
      : row
  }
  const signIns = signInGroups(signInRuns ?? [], places).filter((group) => group.workspaces.some(inScope) || (!scope && group.workspaces.length === 0))
  const onBackup = index.workspaces.filter((workspace) => workspace.activeAgent && inScope(workspace))
  const failing = index.workspaces
    .filter(inScope)
    .flatMap((workspace) => (nowRuns.data?.failingRoutines ?? [])
      .filter((routine) => routine.managerId === workspace.id)
      .map((routine) => ({ workspace, routine })))

  const countFor = (workspace: ManagerSummary) => entries.filter((entry) => entry.place.workspace?.id === workspace.id && entry.item.counted && !entry.item.settled).length
  const nothing = live.length === 0 && signIns.length === 0 && onBackup.length === 0 && failing.length === 0

  const failed = [attention, nowRuns].find((query) => query.isError && !query.data)
  if (!failed && (attention.isPending || nowRuns.isPending || index.loading)) return <ScreenLoading label="Loading what needs you…" />
  // A failed load says so and can retry, instead of a green "Nothing needs you" over an empty list.
  if (failed) {
    return (
      <NewViewPage title="Now" slot="new-view-now-tab">
        <CenteredState
          icon={<InboxIcon />}
          tone="danger"
          heading="h2"
          title="What needs you did not load"
          subtitle={failed.error?.message}
          action={
            <Button type="button" variant="outline" data-action="retry-new-view-now" onClick={() => void failed.refetch()}>
              Try again
            </Button>
          }
        />
      </NewViewPage>
    )
  }

  if (nothing && settled.length === 0 && scopeId === undefined && index.confirmedEmpty) {
    return (
      <NewViewPage title="Now" slot="new-view-now-tab">
        <CenteredState
          icon={<SparklesIcon />}
          tone="primary"
          backdrop
          heading="h2"
          title="Start your first workspace"
          subtitle="See questions, approvals, and updates from your workspaces here."
          action={
            <Button asChild>
              <Link to={NEW_VIEW_WELCOME}><PlusIcon aria-hidden="true" />New workspace</Link>
            </Button>
          }
        />
      </NewViewPage>
    )
  }

  const subtitle = scope ? (
    <>
      Only {scope.name} ·{' '}
      <button type="button" className="underline underline-offset-2 hover:text-foreground" data-slot="now-scope-all" onClick={() => setScope(undefined)}>all</button>
    </>
  ) : 'What needs you, across your workspaces'

  return (
    <NewViewPage
      title="Now"
      subtitle={subtitle}
      slot="new-view-now-tab"
      actions={index.workspaces.length > 1 ? <ScopeMenu workspaces={index.workspaces} scope={scope} countFor={countFor} onScope={setScope} /> : null}
    >
      {/* A row's `storefront#212` paints as cezar's chip only for a project on this computer (Classic's Now). */}
      <ManagerProjectsContext.Provider value={referenceProjects}>
      <LiveNowProvider intervalMs={30_000}>
        <div className={cn('flex flex-col', phone ? '-mx-1' : 'gap-2')} data-slot="new-view-now-list" data-layout={phone ? 'rows' : 'cards'}>
          {signIns.length > 0 ? (
            <ul data-slot="now-sign-in" className={phone ? 'border-b border-border' : 'overflow-hidden rounded-xl border border-border bg-card'}>
              {signIns.map((group, position) => (
                <SignInRow key={group.key} provider={group.provider} profileId={group.profileId} first={position === 0} blocks={group.titles.map((title) => `“${title}”`)} />
              ))}
            </ul>
          ) : null}
          {onBackup.map((workspace) => <BackupRow key={workspace.id} workspace={workspace} phone={phone} />)}
          {live.map((entry, position) => renderAttention(entry, position === 0))}
          {failing.map(({ workspace, routine }) => phone ? (
            <PhoneRow
              key={`${workspace.id}:${routine.id}`}
              slot="now-failing-routine"
              to={routinesPath(workspace.id)}
              workspace={workspace}
              kicker={<><b>{routine.name}</b> · {workspace.name}</>}
              title={routine.summary ? inlineReferenceText(routine.summary) : 'Its last run failed'}
              status={<>A routine failed · <RelativeAge at={routine.at} /></>}
            />
          ) : (
            <Link
              key={`${workspace.id}:${routine.id}`}
              to={routinesPath(workspace.id)}
              data-slot="now-failing-routine"
              className="flex items-center gap-3 rounded-[10px] border border-danger/45 bg-card px-3.5 py-3 outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <StatusDot tone="danger" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-ui font-medium">{routine.name}</span>
                <span className="block truncate text-label text-muted-foreground">
                  A routine failed · {workspace.name} · <RelativeAge at={routine.at} />
                  {routine.summary ? ` · ${inlineReferenceText(routine.summary)}` : ''}
                </span>
              </span>
              <RepeatIcon className="size-3.5 text-soft-foreground" aria-hidden="true" />
              <ChevronRightIcon className="size-3.5 text-soft-foreground" aria-hidden="true" />
            </Link>
          ))}
          {nothing ? (
            <p data-slot="now-empty" className={cn('text-muted-foreground', phone ? 'mx-1.5 my-7 text-body leading-relaxed' : 'px-1 py-6 text-center text-ui')}>
              <b className="font-semibold text-success-strong">Nothing needs you.</b>
              <br />
              {scope ? `${scope.name} keeps working; anything that needs you lands here.` : 'Your workspaces keep working; anything that needs you lands here.'}
            </p>
          ) : null}
          <ProbablyDoneGroup
            count={settled.length}
            reveal={settled.some(({ item }) => item.key === focusKey && item.managerId === scopeId) ? location.key : undefined}
            onDismissAll={() => triage.dismissAll(settled.map((entry) => itemTarget(entry.item, shortLabel(entry.item.title))))}
          >
            {settled.map((entry) => renderAttention(entry))}
          </ProbablyDoneGroup>
        </div>
      </LiveNowProvider>
      </ManagerProjectsContext.Provider>
      {stopDialog}
    </NewViewPage>
  )
}

/** "Search speed · Delivery": the goal when the task has one, always the workspace. */
function sourceOf({ item, place }: NowEntry): string | undefined {
  if (item.managerId) return place.workspace?.name ?? item.managerName
  const parts = [place.goal?.title, place.workspace?.name].filter(Boolean)
  return parts.length > 0 ? parts.join(' · ') : undefined
}

/** The prototype phone's wording for why a row is here (`KLABEL`). */
const PHONE_LABEL: Record<AttentionItem['kind'], string> = {
  question: 'Needs your answer',
  approval: 'Needs your approval',
  task: 'Needs you',
  review: 'Ready for you to read',
  failed: 'A task failed',
  message: 'Needs you',
}

/** One phone Now row (prototype `.pnow`): workspace avatar, “Goal asks · Workspace”, the ask, why and when. */
function PhoneRow({ slot, to, label, workspace, kicker, title, status, trailing, muted = false }: {
  slot: string
  to?: string
  /** The row link's name when the title holds links of its own (reference chips): the link then
   *  covers the row from behind, as on desktop, instead of wrapping links it may not nest. */
  label?: string
  workspace: ManagerSummary | undefined
  kicker: React.ReactNode
  title: React.ReactNode
  status: React.ReactNode
  trailing?: React.ReactNode
  muted?: boolean
}) {
  const body = (
    <>
      {workspace
        ? <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="size-7 shrink-0" sizes="28px" />
        : <span className="size-7 shrink-0 rounded-full bg-muted" aria-hidden="true" />}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-label text-soft-foreground [&_b]:font-semibold [&_b]:text-foreground">{kicker}</span>
        <span className={cn('my-0.5 block text-body leading-snug font-semibold wrap-anywhere line-clamp-3', muted ? 'text-muted-foreground' : 'text-foreground')}>{title}</span>
        <span className="block truncate text-label text-soft-foreground">{status}</span>
      </span>
    </>
  )
  const row = 'flex w-full items-start gap-3 border-b border-border bg-background px-1 py-3 text-left'
  if (!to) return <div data-slot={slot} className={row}>{body}{trailing}</div>
  if (label) {
    return (
      <div data-slot={slot} className={cn(row, 'relative')}>
        <Link to={to} aria-label={label} data-slot="now-row-link" className="absolute inset-0 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50" />
        <div className="pointer-events-none flex min-w-0 flex-1 items-start gap-3 [&_a]:pointer-events-auto">
          {body}
          {trailing ? null : <ChevronRightIcon className="mt-1 size-3.5 shrink-0 text-soft-foreground" aria-hidden="true" />}
        </div>
        {trailing}
      </div>
    )
  }
  return (
    <div data-slot={slot} className={cn(row, 'relative')}>
      <Link to={to} className="flex min-w-0 flex-1 items-start gap-3 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        {body}
        {trailing ? null : <ChevronRightIcon className="mt-1 size-3.5 shrink-0 text-soft-foreground" aria-hidden="true" />}
      </Link>
      {trailing}
    </div>
  )
}

export function PhoneAttentionRow({ entry }: { entry: NowEntry }) {
  const { item, place } = entry
  // A goal's card names its goal (Needs you, item-3f6bbf); the workspace's own chat otherwise.
  const who = place.goal?.title ?? (item.managerId ? 'Workspace chat' : 'A task')
  const workspaceName = place.workspace?.name ?? item.managerName
  return (
    <PhoneRow
      slot="now-attention-row"
      to={nowItemHref(item)}
      workspace={place.workspace}
      muted={item.settled !== undefined}
      kicker={<><b>{who}</b> {item.kind === 'failed' ? 'failed' : 'asks'}{workspaceName ? ` · ${workspaceName}` : ''}</>}
      label={inlineReferenceText(item.title)}
      title={<ManagerReferenceText text={item.title} origin={item.managerId ? { id: item.managerId, name: item.managerName ?? '' } : undefined} />}
      status={<>{item.settled ? item.settled.detail : PHONE_LABEL[item.kind]} · <RelativeAge at={item.since} /></>}
    />
  )
}

/** Usage limits as a clickable state (prototype `limit`): the workspace answers on a backup; the ⓘ switches back. */
function BackupRow({ workspace, phone }: { workspace: ManagerSummary; phone: boolean }) {
  const navigate = useNavigate()
  const active = workspace.activeAgent!
  const reason = active.reason === 'usage-limit' ? 'Out of tokens on #1' : active.reason === 'auth' ? '#1 needs a sign-in' : '#1 is unavailable'
  const info = <ActiveAgentInfo manager={workspace} onOpenSettings={() => navigate(`${workspaceSettingsPath(workspace.id)}#agent`)} />
  if (phone) {
    return (
      <PhoneRow
        slot="now-backup"
        workspace={workspace}
        kicker={<><b>Agent</b> · {workspace.name}</>}
        title={`Answering with backup #${active.agent.slot + 1}`}
        status={<>{reason}{active.primaryBackAt ? <> · back <RelativeAge at={active.primaryBackAt} /></> : null}</>}
        trailing={info}
      />
    )
  }
  return (
    <div data-slot="now-backup" className="flex items-center gap-3 rounded-[10px] border border-pending/45 bg-card px-3.5 py-3">
      <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="size-7" sizes="28px" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui font-medium">{workspace.name} answers with backup #{active.agent.slot + 1}</span>
        <span className="block truncate text-label text-muted-foreground">
          {reason}
          {active.primaryBackAt ? <> · back <RelativeAge at={active.primaryBackAt} /></> : null}
        </span>
      </span>
      {info}
    </div>
  )
}

function ScopeMenu({ workspaces, scope, countFor, onScope }: {
  workspaces: readonly ManagerSummary[]
  scope: ManagerSummary | undefined
  countFor: (workspace: ManagerSummary) => number
  onScope: (id: string | undefined) => void
}) {
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="sm" data-slot="now-scope" aria-label={scope ? `Only ${scope.name}` : 'Every workspace'}>
          <FilterIcon className="size-3.5" aria-hidden="true" />
          <span className="hidden sm:inline">{scope ? scope.name : 'Every workspace'}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64">
        <DropdownMenuItem onSelect={() => onScope(undefined)}>
          <span className="flex-1">Every workspace</span>
          {scope === undefined ? <CheckIcon aria-hidden="true" /> : <span className="size-4" />}
        </DropdownMenuItem>
        <DropdownMenuSeparator />
        {workspaces.map((workspace) => (
          <DropdownMenuItem key={workspace.id} onSelect={() => onScope(workspace.id)}>
            <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="size-5 rounded-md" sizes="20px" />
            <span className="min-w-0 flex-1 truncate">Only {workspace.name}</span>
            <span className="font-mono text-meta text-muted-foreground tabular-nums">{countFor(workspace) || ''}</span>
            {scope?.id === workspace.id ? <CheckIcon aria-hidden="true" /> : <span className="size-4" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface SignInGroup {
  key: string
  provider: ProviderId
  profileId: string
  titles: string[]
  workspaces: ManagerSummary[]
}

/** One Reconnect per account, even when it blocks tasks across several workspaces. */
export function signInGroups(runs: readonly NowSignInRun[], places: ReturnType<typeof placeTasks>): SignInGroup[] {
  const groups = new Map<string, SignInGroup>()
  for (const run of runs) {
    const key = `${run.provider}:${run.profileId}`
    const group = groups.get(key) ?? { key, provider: run.provider, profileId: run.profileId, titles: [], workspaces: [] }
    group.titles.push(run.title)
    const workspace = placeOf(places, run.projectId, run.id).workspace
    if (workspace && !group.workspaces.includes(workspace)) group.workspaces.push(workspace)
    groups.set(key, group)
  }
  return [...groups.values()]
}
