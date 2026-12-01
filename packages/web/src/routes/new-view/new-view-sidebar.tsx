import {
  BotIcon,
  CheckIcon,
  ListChecksIcon,
  MonitorIcon,
  MoonIcon,
  PlusIcon,
  RefreshCwIcon,
  RepeatIcon,
  SearchIcon,
  SettingsIcon,
  SmartphoneIcon,
  StarIcon,
  SunIcon,
  TargetIcon,
} from 'lucide-react'
import { memo, useMemo, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router'

import { useManagers } from '@/api/managers'
import {
  useHealth,
  useProviderStatus,
  useStarCount,
  useWorkspaceConfig,
  useWorkspaceUiState,
} from '@/api/queries'
import { BrandLockup } from '@/components/brand-mark'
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
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { useWorkspaceGoals, type ShellGoal } from './goals-source'
import { NewViewPill } from './new-view-pill'
import { routinesNavLabel, useRoutinesNavCount } from './routines-nav'
import { doneGoalsPath, goalIdOf, goalPath, routinesPath, workspaceIdOf, workspacePath } from './paths'
import { useSwitchView } from './view-preference'

/** Workspaces keep their place (prototype: a fixed order), unlike Manager's most-recent-first list. */
export function orderWorkspaces(managers: readonly ManagerSummary[]): ManagerSummary[] {
  return [...managers].sort((a, b) => Number(isInactive(a)) - Number(isInactive(b)) || a.createdAt.localeCompare(b.createdAt))
}

export function useWorkspaces(): { workspaces: ManagerSummary[]; loading: boolean } {
  const health = useHealth().data
  const available = health?.capabilities.managers === true
  const query = useManagers(available)
  const managers = query.data?.managers
  const workspaces = useMemo(() => orderWorkspaces(managers ?? []), [managers])
  // Unknown until health answers: "no workspaces" must not flash the bare chrome on every load.
  return { workspaces, loading: health === undefined || (query.isPending && available) }
}

// Prototype goals.css (`.mrow`, `.grow-btn`, `.lab`, `.search`): the sidebar is blended into the page.
const ROW = 'flex w-full items-center text-left outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50'
const SUB_ROW = cn(ROW, 'gap-2 rounded-lg px-2 py-[5px] text-ui leading-normal hover:text-foreground')

/** The new view's sidebar (prototype `sidebar()`): brand and pill, search, workspaces, and the open one's goals. */
export const NewViewSidebar = memo(function NewViewSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation()
  const branding = useWorkspaceConfig().data?.branding
  const { workspaces, loading } = useWorkspaces()
  const current = workspaceIdOf(pathname)
  return (
    <div data-slot="new-view-sidebar" className="flex min-h-0 flex-1 flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="flex items-center gap-2 px-3.5 pt-4 pb-3">
        <BrandLockup name={branding?.name ?? 'cezar'} logoUrl={branding?.logoUrl ?? null} />
        <NewViewPill className="ml-auto" />
      </div>
      <div className="px-2.5 pt-1 pb-2.5">
        <button
          type="button"
          onClick={() => openCommandPalette()}
          data-slot="new-view-search"
          className="flex h-8 w-full items-center gap-2 rounded-[9px] bg-foreground/5 px-2.5 text-[12.5px] text-soft-foreground outline-none transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <SearchIcon className="size-3.5" aria-hidden="true" />
          <span className="flex-1 text-left">Search everything</span>
          <Kbd>⌘K</Kbd>
        </button>
      </div>
      <nav aria-label="Workspaces" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2.5">
        <div className="flex items-center pt-2.5 pr-0.5 pb-1.5 pl-2">
          <h2 className="flex-1 text-[11.5px] font-normal text-soft-foreground">Workspaces</h2>
          <IconTooltip label="New workspace" side="right">
            <Link to="/manager/new" aria-label="New workspace" onClick={onNavigate} className="flex size-[22px] items-center justify-center rounded-md text-soft-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
              <PlusIcon className="size-3" aria-hidden="true" />
            </Link>
          </IconTooltip>
        </div>
        {workspaces.map((workspace) => (
          <WorkspaceRow key={workspace.id} workspace={workspace} current={workspace.id === current} pathname={pathname} onNavigate={onNavigate} />
        ))}
        {!loading && workspaces.length === 0 ? <p className="px-2 py-1 text-ui text-soft-foreground">No workspaces yet.</p> : null}
      </nav>
      <NewViewSidebarFooter onNavigate={onNavigate} />
    </div>
  )
})

function WorkspaceRow({ workspace, current, pathname, onNavigate }: { workspace: ManagerSummary; current: boolean; pathname: string; onNavigate?: (() => void) | undefined }) {
  const attention = managerAttention(workspace)
  const needsYou = attention === 'needs-you'
  const home = workspacePath(workspace.id)
  return (
    <div data-slot="new-view-workspace" data-current={current || undefined}>
      <Link
        to={home}
        onClick={onNavigate}
        aria-current={current && pathname === home ? 'page' : undefined}
        className={cn(ROW, 'gap-2.5 rounded-[9px] px-2 py-[7px]', current && 'bg-muted')}
      >
        <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} inactive={isInactive(workspace)} className="size-7" sizes="28px" />
        <span className="min-w-0 flex-1">
          {/* Needs you = bold white, the open one = white, the rest muted (prototype review 6: no dots). */}
          <span className={cn('block truncate text-[13.5px] leading-[1.25]', needsYou ? 'font-bold text-foreground' : cn('font-medium', current ? 'text-foreground' : 'text-muted-foreground'))}>
            {workspace.name}
            {attention ? <span className="sr-only">{MANAGER_ATTENTION_TEXT[attention]}</span> : null}
          </span>
          <span className={cn('block truncate text-label leading-[1.35]', needsYou ? 'text-foreground' : 'text-soft-foreground')}>{managerRowPreview(workspace)}</span>
        </span>
      </Link>
      {current ? <WorkspaceGoalsNav workspace={workspace} pathname={pathname} onNavigate={onNavigate} /> : null}
    </div>
  )
}

function WorkspaceGoalsNav({ workspace, pathname, onNavigate }: { workspace: ManagerSummary; pathname: string; onNavigate?: (() => void) | undefined }) {
  const workspaceId = workspace.id
  const { goals } = useWorkspaceGoals(workspaceId)
  const routines = useRoutinesNavCount(workspace)
  const onRoutines = pathname === routinesPath(workspaceId)
  const currentGoal = goalIdOf(pathname)
  const open = goals.filter((goal) => !goal.done)
  const done = goals.length - open.length
  return (
    <div data-slot="new-view-goals" className="mt-0.5 mb-2 ml-3.5 flex flex-col gap-px border-l border-border pl-2">
      {open.map((goal) => (
        <GoalRow key={goal.id} goal={goal} to={goalPath(workspaceId, goal.id)} current={goal.id === currentGoal} onNavigate={onNavigate} />
      ))}
      {done > 0 ? (
        <SubRow to={doneGoalsPath(workspaceId)} current={pathname === doneGoalsPath(workspaceId)} icon={<CheckIcon className="size-3" aria-hidden="true" />} label="Done" count={done} onNavigate={onNavigate} />
      ) : null}
      <SubRow to={routinesPath(workspaceId)} current={onRoutines} icon={<RepeatIcon className="size-3" aria-hidden="true" />} label="Routines" count={routinesNavLabel(routines)} needs={!onRoutines && !!routines?.toLookAt} onNavigate={onNavigate} />
    </div>
  )
}

function GoalRow({ goal, to, current, onNavigate }: { goal: ShellGoal; to: string; current: boolean; onNavigate?: (() => void) | undefined }) {
  const Icon = goal.kind === 'recurring' ? RepeatIcon : TargetIcon
  return (
    <Link
      to={to}
      onClick={onNavigate}
      aria-current={current ? 'page' : undefined}
      title={`${goal.title} · ${goal.kind === 'recurring' ? 'recurring' : 'one-off'}`}
      data-slot="new-view-goal"
      className={cn(SUB_ROW, current && 'bg-muted', goal.needsYou ? 'font-[650] text-foreground' : current ? 'text-foreground' : 'text-muted-foreground')}
    >
      <Icon className="size-3 shrink-0 text-soft-foreground" aria-label={goal.kind === 'recurring' ? 'Recurring' : 'One-off'} />
      <span className="min-w-0 flex-1 truncate">{goal.title}</span>
    </Link>
  )
}

/** `needs`: something behind the row waits on the user (prototype `.grow-btn.is-need`): the row and its count read stronger. */
function SubRow({ to, current, icon, label, count, needs, onNavigate }: { to: string; current: boolean; icon: ReactNode; label: string; count?: number | string | undefined; needs?: boolean; onNavigate?: (() => void) | undefined }) {
  return (
    <Link to={to} onClick={onNavigate} aria-current={current ? 'page' : undefined} className={cn(SUB_ROW, current ? 'bg-muted text-foreground' : needs ? 'font-medium text-foreground' : 'text-muted-foreground')}>
      <span className="text-soft-foreground">{icon}</span>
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
  const phonePairing = health?.capabilities.phonePairing !== false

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

      {phonePairing ? (
        <IconTooltip label="Your phone" side="top">
          <Link
            to="/settings/global/phones"
            data-slot="new-view-phone-btn"
            aria-label="Your phone"
            onClick={onNavigate}
            className="flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <SmartphoneIcon className="size-4" aria-hidden="true" />
          </Link>
        </IconTooltip>
      ) : null}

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
