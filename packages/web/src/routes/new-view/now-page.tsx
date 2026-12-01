import type { AttentionItem, ManagerSummary, ProviderId, RunIndexEntry } from '@open-mercato/cezar-api-client'
import { CheckIcon, ChevronRightIcon, FilterIcon, RepeatIcon } from 'lucide-react'
import * as React from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'

import { useAttention } from '@/api/attention'
import { useRunsIndex } from '@/api/queries'
import { ScreenLoading } from '@/components/loading-state'
import { SignInRow } from '@/components/reconnect/reconnect-row'
import { StatusDot } from '@/components/status-dot'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { signInAccountKey } from '@/lib/attention'
import { LiveNowProvider, RelativeAge } from '@/lib/live-now'
import { ActiveAgentInfo } from '@/routes/manager/manager-agent-chain'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import { AttentionRow } from '@/routes/now/now-attention'
import { ProbablyDoneGroup } from '@/routes/now/now-triage'
import { isHidden, itemTarget, shortLabel } from '@/routes/now/now-triage-model'
import { useNeedsYouActions } from '@/routes/now/use-needs-you-actions'

import { NewViewPage } from './new-view-shell'
import { routinesPath } from './paths'
import { isFailingRoutine, placeOf, placeTasks, useWorkspaceIndex, type TaskPlace } from './workspace-index'

/** `?ws=<id>`: Now narrowed to one workspace (prototype `nowScope`, "Only Delivery · all"). */
export const NOW_SCOPE_PARAM = 'ws'

interface NowEntry {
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
  const index = useWorkspaceIndex({ routines: true })
  const attention = useAttention()
  const runsIndex = useRunsIndex()
  const { attentionActions, triage, pendingQuestions, stopDialog } = useNeedsYouActions()
  const scopeId = search.get(NOW_SCOPE_PARAM) ?? undefined
  const scope = index.workspaces.find((workspace) => workspace.id === scopeId)
  const setScope = (id: string | undefined) => {
    const next = new URLSearchParams(search)
    if (id) next.set(NOW_SCOPE_PARAM, id)
    else next.delete(NOW_SCOPE_PARAM)
    setSearch(next, { replace: true })
  }

  const runs = runsIndex.data?.runs
  const places = React.useMemo(() => placeTasks(runs ?? [], index), [runs, index])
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
  const signIns = signInGroups(runs ?? [], places).filter((group) => group.workspaces.some(inScope) || (!scope && group.workspaces.length === 0))
  const onBackup = index.workspaces.filter((workspace) => workspace.activeAgent && inScope(workspace))
  const failing = index.workspaces
    .filter(inScope)
    .flatMap((workspace) => (index.routines.get(workspace.id) ?? []).filter(isFailingRoutine).map((routine) => ({ workspace, routine })))

  const countFor = (workspace: ManagerSummary) => entries.filter((entry) => entry.place.workspace?.id === workspace.id && entry.item.counted && !entry.item.settled).length
  const nothing = live.length === 0 && signIns.length === 0 && onBackup.length === 0 && failing.length === 0

  if (attention.isPending || index.loading) return <ScreenLoading label="Loading what needs you…" />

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
      <LiveNowProvider intervalMs={30_000}>
        <div className="flex flex-col gap-2" data-slot="new-view-now-list">
          {signIns.length > 0 ? (
            <ul data-slot="now-sign-in" className="overflow-hidden rounded-xl border border-border bg-card">
              {signIns.map((group, position) => (
                <SignInRow key={group.key} provider={group.provider} profileId={group.profileId} first={position === 0} blocks={group.titles.map((title) => `“${title}”`)} />
              ))}
            </ul>
          ) : null}
          {onBackup.map((workspace) => <BackupRow key={workspace.id} workspace={workspace} />)}
          {live.map((entry, position) => (
            <AttentionRow key={entry.item.key} item={entry.item} actions={attentionActions} triage={triage} source={sourceOf(entry)} hint={position === 0} />
          ))}
          {failing.map(({ workspace, routine }) => (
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
                  A routine failed · {workspace.name}
                  {routine.runs[0] ? <> · <RelativeAge at={routine.runs[0].at} /></> : null}
                  {routine.runs[0]?.summary ? ` · ${routine.runs[0].summary}` : ''}
                </span>
              </span>
              <RepeatIcon className="size-3.5 text-soft-foreground" aria-hidden="true" />
              <ChevronRightIcon className="size-3.5 text-soft-foreground" aria-hidden="true" />
            </Link>
          ))}
          {nothing ? (
            <p data-slot="now-empty" className="px-1 py-6 text-center text-ui text-muted-foreground">
              <b className="font-semibold text-foreground">Nothing needs you.</b>
              <br />
              {scope ? `${scope.name} keeps working; anything that needs you lands here.` : 'Your workspaces keep working; anything that needs you lands here.'}
            </p>
          ) : null}
          <ProbablyDoneGroup count={settled.length} onDismissAll={() => triage.dismissAll(settled.map((entry) => itemTarget(entry.item, shortLabel(entry.item.title))))}>
            {settled.map((entry) => <AttentionRow key={entry.item.key} item={entry.item} actions={attentionActions} triage={triage} source={sourceOf(entry)} />)}
          </ProbablyDoneGroup>
        </div>
      </LiveNowProvider>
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

/** Usage limits as a clickable state (prototype `limit`): the workspace answers on a backup; the ⓘ switches back. */
function BackupRow({ workspace }: { workspace: ManagerSummary }) {
  const navigate = useNavigate()
  const active = workspace.activeAgent!
  return (
    <div data-slot="now-backup" className="flex items-center gap-3 rounded-[10px] border border-pending/45 bg-card px-3.5 py-3">
      <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="size-7" sizes="28px" />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-ui font-medium">{workspace.name} answers with backup #{active.agent.slot + 1}</span>
        <span className="block truncate text-label text-muted-foreground">
          {active.reason === 'usage-limit' ? 'Out of tokens on #1' : active.reason === 'auth' ? '#1 needs a sign-in' : '#1 is unavailable'}
          {active.primaryBackAt ? <> · back <RelativeAge at={active.primaryBackAt} /></> : null}
        </span>
      </span>
      <ActiveAgentInfo manager={workspace} onOpenSettings={() => navigate(`/manager/${encodeURIComponent(workspace.id)}`)} />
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

/** Classic Now's `signInGroups`, over the cross-project index: one Reconnect per account. */
function signInGroups(runs: readonly RunIndexEntry[], places: ReturnType<typeof placeTasks>): SignInGroup[] {
  const groups = new Map<string, SignInGroup>()
  for (const run of runs) {
    const key = run.archived ? undefined : signInAccountKey(run)
    if (!key || run.parked?.kind !== 'auth') continue
    const group = groups.get(key) ?? { key, provider: run.parked.provider, profileId: run.parked.profileId, titles: [], workspaces: [] }
    group.titles.push(run.titleSummary ?? run.title)
    const workspace = placeOf(places, run.projectId, run.id).workspace
    if (workspace && !group.workspaces.includes(workspace)) group.workspaces.push(workspace)
    groups.set(key, group)
  }
  return [...groups.values()]
}
