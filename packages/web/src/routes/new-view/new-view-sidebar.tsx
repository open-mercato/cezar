import {
  ArchiveIcon,
  BotIcon,
  CheckIcon,
  CircleDotIcon,
  ListChecksIcon,
  MonitorIcon,
  MoonIcon,
  PlusIcon,
  RefreshCwIcon,
  RepeatIcon,
  SearchIcon,
  SettingsIcon,
  StarIcon,
  SunIcon,
} from 'lucide-react'
import { GoalIcon } from './goal-icon'
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation, useNavigate } from 'react-router'

import { useQueryClient } from '@tanstack/react-query'

import { goalQueryKeys } from '@/api/goals'
import { useManagers } from '@/api/managers'
import {
  useHealth,
  useProviderStatus,
  useStarCount,
  useWorkspaceConfig,
  useWorkspaceUiState,
} from '@/api/queries'
import { BrandLockup } from '@/components/brand-mark'
import { ConnectPhoneLink, PhonesLink } from '@/components/connect-phone-link'
import { openCommandPalette } from '@/components/command-palette'
import { WhatsNewNavItem } from '@/components/first-run'
import { HostUsageWidget } from '@/components/host-usage-widget'
import { Kbd } from '@/components/kbd'
import { SelfUpdateDialog } from '@/components/self-update-dialog'
import { StatusDot } from '@/components/status-dot'
import { useTheme } from '@/components/theme-provider'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { isInactive, managerAttention, managerRowPreview, MANAGER_ATTENTION_TEXT } from '@/lib/managers'
import { whatsNewHasUnseen } from '@/lib/onboarding'
import { CEZAR_REPO_URL, formatStarCount } from '@/lib/star-promo'
import type { Theme } from '@/lib/theme'
import { cn } from '@/lib/utils'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import type { GoalListResponse, ManagerSummary, RoutinesResponse } from '@open-mercato/cezar-api-client'
import { isQuickTasksGoal } from '@open-mercato/cezar-api-client'
import { toast } from '@/components/ui/toaster'
import { useMarkGoalDone, useUndoGoalDone } from './goal/goal-data'
import { openGoalBranches } from './goal/goal-branch-list'

import { useForYou } from './for-you'
import { useWorkspaceGoals, type ShellGoal } from './goals-source'
import { Button } from '@/components/ui/button'
import { NewViewPill } from './new-view-pill'
import { routinesNavLabel, useRoutinesNavCount } from './routines-nav'
import { SaySomethingButton, useSayFlashClass } from './say-something-button'
import { DESKTOP_FOR_YOU, doneGoalsPath, goalIdOf, goalPath, NEW_VIEW_FOR_YOU, NEW_VIEW_WELCOME, routinesPath, workspaceIdOf, workspaceChatPath } from './paths'
import { RowMenu, useRowMenu } from './row-menu'
import { denseRows, denseWorkspaces, subRowSize } from './sidebar-density'
import { useSwitchView } from './view-preference'
import { useWorkspaceMenu } from './workspace-merge-menu'

/** Workspaces keep their place (prototype: a fixed order), unlike Manager's most-recent-first list. */
export function orderWorkspaces(managers: readonly ManagerSummary[]): ManagerSummary[] {
  return [...managers].sort((a, b) => Number(isInactive(a)) - Number(isInactive(b)) || a.createdAt.localeCompare(b.createdAt))
}

const closedSectionListeners = new Set<() => void>()

/** Opens the sidebar's collapsible "Closed workspaces" section (linked from the workspace brief's tidy note). */
export function openClosedWorkspacesSection(): void {
  for (const fn of closedSectionListeners) fn()
}

export function useWorkspaces(): { workspaces: ManagerSummary[]; loading: boolean; confirmedEmpty: boolean } {
  const health = useHealth().data
  const available = health?.capabilities.managers === true
  const query = useManagers(available)
  const managers = query.data?.managers
  const workspaces = useMemo(() => orderWorkspaces(managers ?? []), [managers])
  // Unknown until health answers: "no workspaces" must not flash the bare chrome on every load.
  return {
    workspaces,
    loading: health === undefined || (query.isPending && available),
    confirmedEmpty: available && query.isSuccess && workspaces.length === 0,
  }
}

// Prototype goals.css (`.mrow`, `.grow-btn`, `.lab`, `.search`): the sidebar is blended into the page.
const ROW = 'flex w-full items-center text-left outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50'
// The whole row is the target: icon, label and count sit inside the one link; hover lifts the icon too.
const SUB_ROW = cn(ROW, 'group/sub gap-2 rounded-[8px] px-2 text-ui leading-normal hover:text-foreground')
const SUB_ICON = 'flex size-3.5 shrink-0 items-center justify-center text-soft-foreground transition-colors group-hover/sub:text-foreground'

/** The new view's sidebar (prototype `sidebar()`): brand and pill, search, workspaces, and the open one's goals. */
export const NewViewSidebar = memo(function NewViewSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation()
  const branding = useWorkspaceConfig().data?.branding
  const { workspaces, loading } = useWorkspaces()
  const current = workspaceIdOf(pathname)
  const activeWorkspaces = useMemo(() => workspaces.filter((workspace) => !workspace.closed), [workspaces])
  const closedWorkspaces = useMemo(() => workspaces.filter((workspace) => Boolean(workspace.closed)), [workspaces])
  const currentIsClosed = Boolean(current && closedWorkspaces.some((workspace) => workspace.id === current))
  const [closedOpen, setClosedOpen] = useState(currentIsClosed)
  useEffect(() => {
    if (currentIsClosed) setClosedOpen(true)
  }, [currentIsClosed])
  useEffect(() => {
    const open = () => setClosedOpen(true)
    closedSectionListeners.add(open)
    return () => { closedSectionListeners.delete(open) }
  }, [])
  return (
    <div data-slot="new-view-sidebar" className="flex min-h-0 flex-1 flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="flex items-center gap-2 px-3.5 pt-4 pb-3">
        <BrandLockup name={branding?.name ?? 'cezar'} logoUrl={branding?.logoUrl ?? null} />
        <NewViewPill className="ml-auto" />
      </div>
      <div className="px-2.5 pt-0.5 pb-4">
        <SaySomethingButton />
      </div>
      <div className="px-2.5 pb-1.5">
        <button
          type="button"
          onClick={() => openCommandPalette()}
          data-slot="new-view-search"
          className="flex h-8 w-full items-center gap-2 rounded-[9px] bg-foreground/5 px-2.5 text-label text-soft-foreground outline-none transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <SearchIcon className="size-3.5" aria-hidden="true" />
          <span className="flex-1 text-left">Search everything</span>
          <Kbd>⌘K</Kbd>
        </button>
      </div>
      {DESKTOP_FOR_YOU ? <ForYouNavRow current={pathname === NEW_VIEW_FOR_YOU} onNavigate={onNavigate} /> : null}
      <nav aria-label="Workspaces" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2.5">
        <div className="flex items-center pt-2.5 pr-0.5 pb-1.5 pl-2">
          <h2 className="flex-1 text-label font-normal text-soft-foreground">Workspaces</h2>
          <IconTooltip label="New workspace" side="right">
            <Link to={NEW_VIEW_WELCOME} aria-label="New workspace" onClick={onNavigate} className="flex size-[22px] items-center justify-center rounded-md text-soft-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
              <PlusIcon className="size-3" aria-hidden="true" />
            </Link>
          </IconTooltip>
        </div>
        {activeWorkspaces.map((workspace) => (
          <WorkspaceRow key={workspace.id} workspace={workspace} workspaces={workspaces} current={workspace.id === current} pathname={pathname} dense={denseWorkspaces(activeWorkspaces.length)} onNavigate={onNavigate} />
        ))}
        {!loading && activeWorkspaces.length === 0 && closedWorkspaces.length === 0 ? <p className="px-2 py-1 text-ui text-soft-foreground">No workspaces yet.</p> : null}
        {closedWorkspaces.length > 0 ? (
          // Prototype `closedFold()`: one more row (✓ Closed workspaces n), no divider.
          <div className={cn('mt-0.5 flex flex-col', subRowSize(false).list)} data-slot="closed-workspaces">
            <button
              type="button"
              aria-expanded={closedOpen}
              onClick={() => setClosedOpen((open) => !open)}
              data-slot="closed-workspaces-toggle"
              className={cn(SUB_ROW, subRowSize(false).row, 'text-muted-foreground')}
            >
              <span className={SUB_ICON}><CheckIcon className="size-3" aria-hidden="true" /></span>
              <span className="flex-1">Closed workspaces</span>
              <span className="font-mono text-label text-soft-foreground tabular-nums">{closedWorkspaces.length}</span>
            </button>
            {closedOpen ? closedWorkspaces.map((workspace) => (
              <WorkspaceRow key={workspace.id} workspace={workspace} workspaces={workspaces} current={workspace.id === current} pathname={pathname} dense={denseWorkspaces(closedWorkspaces.length)} onNavigate={onNavigate} />
            )) : null}
          </div>
        ) : null}
      </nav>
      <NewViewSidebarFooter onNavigate={onNavigate} />
    </div>
  )
})

/** For you, first under Search (item-a18b49), with the same count as its Decide + Try it rows. */
function ForYouNavRow({ current, onNavigate }: { current: boolean; onNavigate?: (() => void) | undefined }) {
  const count = useForYou().count
  return (
    <div className="px-2.5 pb-1.5">
      <Link
        to={NEW_VIEW_FOR_YOU}
        onClick={onNavigate}
        aria-current={current ? 'page' : undefined}
        aria-label={count ? `For you, ${count} ${count === 1 ? 'thing needs' : 'things need'} you` : 'For you'}
        data-slot="new-view-for-you-nav"
        className={cn(ROW, 'h-[34px] gap-2 rounded-[9px] px-2.5 text-ui font-semibold', current ? 'bg-muted text-foreground' : 'text-foreground')}
      >
        <CircleDotIcon className="size-3.5 text-soft-foreground" aria-hidden="true" />
        <span className="flex-1">For you</span>
        {count ? <span data-slot="new-view-for-you-count" className="rounded-full bg-pending/20 px-1.5 text-label leading-[18px] text-pending-strong tabular-nums">{count}</span> : null}
      </Link>
    </div>
  )
}

// The hover ⋯ sits over the row's right edge, like Classic's manager rows (design § 02).
const ROW_MENU = 'absolute top-1/2 right-1 -translate-y-1/2 bg-muted'

export function WorkspaceRow({ workspace, workspaces, current, pathname, dense, onNavigate }: { workspace: ManagerSummary; workspaces: readonly ManagerSummary[]; current: boolean; pathname: string; dense: boolean; onNavigate?: (() => void) | undefined }) {
  const menu = useRowMenu()
  const { items, dialog } = useWorkspaceMenu(workspace, workspaces)
  const attention = workspace.closed ? null : managerAttention(workspace)
  const needsYou = attention === 'needs-you'
  const home = workspaceChatPath(workspace.id)
  const preview = workspace.closed ? `Closed · ${workspace.closed.reason}` : managerRowPreview(workspace)
  const flash = useSayFlashClass(workspace.id, undefined, current)
  return (
    <div data-slot="new-view-workspace" data-current={current || undefined} data-closed={workspace.closed ? 'true' : undefined} data-dense={dense || undefined}>
      <div {...menu.press} className={cn('group/row relative', menu.press.className)}>
      <Link
        to={home}
        onClick={onNavigate}
        title={preview}
        aria-current={current && pathname === home ? 'page' : undefined}
        className={cn(
          ROW,
          'gap-2.5 rounded-[9px] px-2',
          dense ? 'min-h-[30px] py-1' : 'min-h-[38px] py-[7px]',
          current && 'bg-muted',
          flash,
        )}
      >
        <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} inactive={Boolean(workspace.closed) || isInactive(workspace)} className="size-[22px]" sizes="22px" />
        <span className={cn('min-w-0 flex-1 truncate text-body leading-[1.25]', needsYou ? 'font-bold text-foreground' : cn('font-medium', current ? 'text-foreground' : 'text-muted-foreground'))}>
          {workspace.name}
          {attention ? <span className="sr-only">{MANAGER_ATTENTION_TEXT[attention]}</span> : null}
        </span>
      </Link>
      <RowMenu label={`More for ${workspace.name}`} title={workspace.name} items={items} open={menu.open} onOpenChange={menu.setOpen} className={ROW_MENU} />
      </div>
      {dialog}
      {current ? <WorkspaceGoalsNav workspace={workspace} pathname={pathname} onNavigate={onNavigate} /> : null}
    </div>
  )
}

function WorkspaceGoalsNav({ workspace, pathname, onNavigate }: { workspace: ManagerSummary; pathname: string; onNavigate?: (() => void) | undefined }) {
  const workspaceId = workspace.id
  const { goals } = useWorkspaceGoals(workspaceId, true, workspace.workingGoalIds)
  const routines = useRoutinesNavCount(workspace)
  const onRoutines = pathname === routinesPath(workspaceId)
  const currentGoal = goalIdOf(pathname)
  const open = goals.filter((goal) => !goal.done)
  const done = goals.length - open.length
  const dense = denseRows(open.length + (done > 0 ? 1 : 0) + 1)
  return (
    <div data-slot="new-view-goals" data-dense={dense || undefined} className={cn('mt-0.5 mb-2 ml-3.5 flex flex-col border-l border-border pl-2', subRowSize(dense).list)}>
      {open.map((goal) => (
        <GoalRow key={goal.id} goal={goal} workspace={workspace} to={goalPath(workspaceId, goal.id)} current={goal.id === currentGoal} dense={dense} onNavigate={onNavigate} />
      ))}
      {done > 0 ? (
        <SubRow to={doneGoalsPath(workspaceId)} current={pathname === doneGoalsPath(workspaceId)} icon={<CheckIcon className="size-3" aria-hidden="true" />} label="Done" count={done} dense={dense} onNavigate={onNavigate} />
      ) : null}
      <SubRow to={routinesPath(workspaceId)} current={onRoutines} icon={<RepeatIcon className="size-3" aria-hidden="true" />} label="Routines" count={routinesNavLabel(routines)} needs={!onRoutines && !!routines?.toLookAt} dense={dense} onNavigate={onNavigate} />
    </div>
  )
}

export function GoalRow({ goal, workspace, to, current, dense, onNavigate }: { goal: ShellGoal; workspace: ManagerSummary; to: string; current: boolean; dense: boolean; onNavigate?: (() => void) | undefined }) {
  const workspaceId = workspace.id
  const flash = useSayFlashClass(workspaceId, goal.id)
  const queryClient = useQueryClient()
  const archive = useMarkGoalDone(workspaceId, goal.id)
  const undo = useUndoGoalDone(workspaceId, goal.id)
  const doArchive = () => {
    // Read from the cached list at click time, as the goal page's Mark done does (open branches noted).
    const list = queryClient.getQueryData<GoalListResponse>(goalQueryKeys.list(workspaceId))
    const before = list?.goals.find((entry) => entry.id === goal.id)?.status === 'paused' ? 'paused' : 'active'
    const open = openGoalBranches(list?.checklistTasks?.[goal.id] ?? [])
    const failed = (error: unknown) => toast(error instanceof Error ? error.message : String(error), { tone: 'danger' })
    // Promises, not per-call callbacks: the row unmounts once the goal is done, and the Undo is clicked later still.
    void archive.mutateAsync(open.length ? open : undefined).then((response) => {
      const routines = queryClient.getQueryData<RoutinesResponse>(goalQueryKeys.routines(workspaceId))?.routines ?? []
      const names = new Map(routines.map((routine) => [routine.id, routine.name]))
      toast(archivedGoalToast(response.pausedRoutineIds, names), {
        action: { label: 'Undo', onClick: () => void undo.mutateAsync({ status: before, resumeRoutines: response.pausedRoutineIds.length > 0 }).catch(failed) },
      })
    }, failed)
  }
  return (
    <div className="group/row relative">
      <IconTooltip label={goal.attentionReason ?? `${goal.title} · ${goal.kind === 'recurring' ? 'recurring' : 'one-off'}`} side="right">
        <Link
          to={to}
          onClick={onNavigate}
          aria-current={current ? 'page' : undefined}
          aria-description={goal.attentionReason ?? undefined}
          data-slot="new-view-goal"
          data-working={goal.working || undefined}
          className={cn(SUB_ROW, subRowSize(dense).row, 'pr-8', current && 'bg-muted', flash, goal.hasOpenCard ? 'font-[650] text-foreground' : current ? 'text-foreground' : 'text-muted-foreground')}
        >
          <GoalIcon kind={goal.kind} color={goal.color} className="size-3" tone="text-soft-foreground" label={goal.kind === 'recurring' ? 'Recurring' : 'One-off'} />
          <span className={cn('truncate', goal.working && 'shimmer working-shimmer', goal.working && goal.hasOpenCard && 'shimmer-emphasis')}>{goal.title}</span>
        </Link>
      </IconTooltip>
      {/* Archive on hover; goals have no archived state, so it files the goal under Done (item-65663b). */}
      {isQuickTasksGoal(goal) ? null : (
        <IconTooltip label="Archive goal" side="right">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={`Archive goal ${goal.title}`}
            data-slot="goal-row-archive"
            disabled={archive.isPending}
            onClick={(event) => {
              event.preventDefault()
              event.stopPropagation()
              doArchive()
            }}
            className={cn(ROW_MENU, 'size-6 text-muted-foreground opacity-0 group-hover/row:opacity-100 group-focus-within/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100')}
          >
            <ArchiveIcon aria-hidden="true" />
          </Button>
        </IconTooltip>
      )}
    </div>
  )
}

/** The archive toast, naming the routines it paused (by count when the routine list is not cached). */
export function archivedGoalToast(pausedRoutineIds: readonly string[], routineNames: ReadonlyMap<string, string>): string {
  const base = 'Goal archived. It is under Done.'
  if (pausedRoutineIds.length === 0) return base
  const names = pausedRoutineIds.map((id) => routineNames.get(id))
  if (names.every((name): name is string => name !== undefined)) return `${base} Paused ${names.map((name) => `“${name}”`).join(', ')}.`
  return `${base} Paused ${pausedRoutineIds.length} ${pausedRoutineIds.length === 1 ? 'routine' : 'routines'}.`
}

/** `needs`: something behind the row waits on the user (prototype `.grow-btn.is-need`): the row and its count read stronger. */
export function SubRow({ to, current, icon, label, count, needs, dense, onNavigate }: { to: string; current: boolean; icon: ReactNode; label: string; count?: number | string | undefined; needs?: boolean; dense: boolean; onNavigate?: (() => void) | undefined }) {
  return (
    <Link to={to} onClick={onNavigate} aria-current={current ? 'page' : undefined} data-slot="new-view-subrow" className={cn(SUB_ROW, subRowSize(dense).row, current ? 'bg-muted text-foreground' : needs ? 'font-medium text-foreground' : 'text-muted-foreground')}>
      <span className={SUB_ICON}>{icon}</span>
      <span className="flex-1">{label}</span>
      {count !== undefined ? <span className={cn('text-label tabular-nums', typeof count === 'number' && 'font-mono', needs ? 'text-pending-strong' : 'text-soft-foreground')}>{count}</span> : null}
    </Link>
  )
}

const THEMES: ReadonlyArray<{ value: Theme; label: string; Icon: typeof MonitorIcon }> = [
  { value: 'system', label: 'System', Icon: MonitorIcon },
  { value: 'dark', label: 'Dark', Icon: MoonIcon },
  { value: 'light', label: 'Light', Icon: SunIcon },
]

/**
 * Footer (prototype `footStatus()` & `moreMenu()`):
 * - Far left: Agents and accounts icon (with a subtle dot when no agent is ready).
 * - Right: Phone icon and the Settings / More menu (NO Tools submenu).
 */
export function NewViewSidebarFooter({ onNavigate }: { onNavigate?: (() => void) | undefined }) {
  const [updaterOpen, setUpdaterOpen] = useState(false)
  const { theme, setTheme } = useTheme()
  const switchView = useSwitchView()
  const health = useHealth().data
  const workspaceConfig = useWorkspaceConfig().data
  const branding = workspaceConfig?.branding
  const brandName = branding?.name ?? 'cezar'
  const customBranding = branding !== undefined && (branding.name !== 'cezar' || branding.logoUrl !== null)
  const starCount = useStarCount(!customBranding && workspaceConfig !== undefined).data?.count ?? null
  const providers = useProviderStatus().data
  const noAgentReady =
    providers !== undefined &&
    providers.providers.length > 0 &&
    !providers.providers.some((provider) => provider.status === 'connected')

  const uiState = useWorkspaceUiState().data
  const [now] = useState(() => Date.now())
  const whatsNewUnseen = whatsNewHasUnseen(
    uiState?.onboarding,
    { designMode: health?.capabilities.designMode, automations: health?.capabilities.automations },
    now,
  )

  const version = health?.version ?? null
  const latestVersion = health?.latestVersion ?? null
  const updateAvailable = Boolean(version && latestVersion && latestVersion !== version)

  return (
    <div data-slot="new-view-sidebar-footer" className="flex items-center gap-0.5 px-3.5 pt-3 pb-2.5">
      <IconTooltip label={noAgentReady ? 'Agents and accounts (none signed in)' : 'Agents and accounts'} side="top">
        <Link
          to="/settings/global/agents"
          data-slot="new-view-agents-btn"
          aria-label={noAgentReady ? 'Agents and accounts, none signed in' : 'Agents and accounts'}
          onClick={onNavigate}
          className="relative flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <BotIcon className="size-4" aria-hidden="true" />
          {noAgentReady ? (
            <span
              aria-hidden="true"
              className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-pending"
            />
          ) : null}
        </Link>
      </IconTooltip>

      <span className="flex-1" />

      {/* Not paired: the pairing QR; paired: status dot + summary popover (Classic's own links, #uc=phone-link). */}
      <ConnectPhoneLink icon onNavigate={onNavigate} />
      <PhonesLink icon onNavigate={onNavigate} />

      <DropdownMenu>
        <IconTooltip label="Settings and more" side="top">
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-slot="new-view-more-btn"
              aria-label={updateAvailable ? 'Settings and more, an update is available' : 'Settings and more'}
              className="relative flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <SettingsIcon className="size-4" aria-hidden="true" />
              {updateAvailable || whatsNewUnseen ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute top-1.5 right-1.5 size-1.5 rounded-full',
                    updateAvailable ? 'bg-pending' : 'bg-violet',
                  )}
                />
              ) : null}
            </button>
          </DropdownMenuTrigger>
        </IconTooltip>

        <DropdownMenuContent
          side="top"
          align="end"
          data-slot="new-view-more-content"
          className="w-64 max-w-[calc(100vw-2rem)]"
        >
          <DropdownMenuItem
            data-slot="new-view-more-switch-classic"
            onSelect={() => {
              onNavigate?.()
              switchView('classic')
            }}
            className="items-start gap-2.5 py-2 text-ui"
          >
            <ListChecksIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1">
              <span className="block font-medium text-foreground">Switch to Classic view</span>
              <span className="block text-meta text-muted-foreground">You can come back any time</span>
            </span>
          </DropdownMenuItem>

          <DropdownMenuSeparator />

          <DropdownMenuLabel className="eyebrow px-2 pt-1.5 pb-1 text-meta font-semibold text-soft-foreground">
            This machine
          </DropdownMenuLabel>
          <div data-slot="new-view-more-host" className="px-1 pb-1">
            <HostUsageWidget />
          </div>

          <DropdownMenuSeparator />

          <DropdownMenuItem asChild className="text-ui">
            <NavLink to="/settings/global" onClick={onNavigate}>
              <SettingsIcon aria-hidden="true" />
              Global Settings
            </NavLink>
          </DropdownMenuItem>

          <WhatsNewNavItem menuItem />

          {starCount !== null ? (
            <DropdownMenuItem asChild className="text-ui">
              <a
                href={CEZAR_REPO_URL}
                target="_blank"
                rel="noopener noreferrer"
                title={`Star cezar on GitHub — ${starCount.toLocaleString()} stars`}
              >
                <StarIcon aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">Star cezar on GitHub</span>
                <span className="shrink-0 text-label text-soft-foreground tabular-nums">
                  {formatStarCount(starCount)}
                </span>
              </a>
            </DropdownMenuItem>
          ) : null}

          {version ? (
            <DropdownMenuItem
              data-slot="new-view-more-version"
              onSelect={() => setUpdaterOpen(true)}
              className="text-ui"
            >
              <RefreshCwIcon aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate font-mono">v{version}</span>
              {updateAvailable ? (
                <span className="inline-flex shrink-0 items-center gap-1 text-micro font-medium text-pending-strong">
                  <StatusDot tone="pending" className="size-1.5" />
                  v{latestVersion}
                </span>
              ) : (
                <span className="shrink-0 text-meta text-muted-foreground">Up to date</span>
              )}
            </DropdownMenuItem>
          ) : null}

          <DropdownMenuSeparator />

          <DropdownMenuLabel className="eyebrow px-2 pt-1.5 pb-1 text-meta font-semibold text-soft-foreground">
            Theme
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={theme}
            onValueChange={(value) => setTheme(value as Theme)}
            data-slot="theme-toggle"
            data-theme-pref={theme}
            className="grid grid-cols-3 gap-1 px-1 pb-1"
          >
            {THEMES.map(({ value, label, Icon }) => (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                data-theme={value}
                className={cn(
                  'flex-col justify-center gap-1 rounded-md px-1 py-2 text-micro text-muted-foreground [&>span:first-child]:hidden',
                  'data-[state=checked]:bg-muted data-[state=checked]:text-foreground data-[state=checked]:ring-1 data-[state=checked]:ring-border',
                )}
              >
                <Icon className="size-4" aria-hidden="true" />
                {label}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      {updaterOpen ? <SelfUpdateDialog open={updaterOpen} onOpenChange={setUpdaterOpen} brandName={brandName} /> : null}
    </div>
  )
}
