import { BotIcon, CheckIcon, PlusIcon, RepeatIcon, SearchIcon, SettingsIcon, SmartphoneIcon, TargetIcon } from 'lucide-react'
import { memo, useMemo } from 'react'
import { Link, useLocation } from 'react-router'

import { useManagers } from '@/api/managers'
import { useHealth, useWorkspaceConfig } from '@/api/queries'
import { BrandLockup } from '@/components/brand-mark'
import { openCommandPalette } from '@/components/command-palette'
import { Kbd } from '@/components/kbd'
import { IconTooltip } from '@/components/ui/icon-tooltip'
import { isInactive, managerAttention, managerRowPreview, MANAGER_ATTENTION_TEXT } from '@/lib/managers'
import { cn } from '@/lib/utils'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import type { ManagerSummary } from '@open-mercato/cezar-api-client'

import { useWorkspaceGoals, type ShellGoal } from './goals-source'
import { NewViewPill } from './new-view-pill'
import { doneGoalsPath, goalIdOf, goalPath, routinesPath, workspaceIdOf, workspacePath } from './paths'

/** Workspaces keep their place (prototype: a fixed order), unlike Manager's most-recent-first list. */
export function orderWorkspaces(managers: readonly ManagerSummary[]): ManagerSummary[] {
  return [...managers].sort((a, b) => Number(isInactive(a)) - Number(isInactive(b)) || a.createdAt.localeCompare(b.createdAt))
}

export function useWorkspaces(): { workspaces: ManagerSummary[]; loading: boolean } {
  const available = useHealth().data?.capabilities.managers === true
  const query = useManagers(available)
  const managers = query.data?.managers
  const workspaces = useMemo(() => orderWorkspaces(managers ?? []), [managers])
  return { workspaces, loading: query.isPending && available }
}

const ROW = 'flex w-full items-center gap-2 rounded-md px-2 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50'

/** The new view's sidebar (prototype `sidebar()`): brand and pill, search, workspaces, and the open one's goals. */
export const NewViewSidebar = memo(function NewViewSidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation()
  const branding = useWorkspaceConfig().data?.branding
  const { workspaces, loading } = useWorkspaces()
  const current = workspaceIdOf(pathname)
  return (
    <div data-slot="new-view-sidebar" className="flex min-h-0 flex-1 flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <div className="flex items-center gap-2 px-3.5 pt-3.5 pb-2">
        <BrandLockup name={branding?.name ?? 'cezar'} logoUrl={branding?.logoUrl ?? null} />
        <NewViewPill className="ml-auto" />
      </div>
      <div className="px-3 pb-2">
        <button
          type="button"
          onClick={() => openCommandPalette()}
          data-slot="new-view-search"
          className="flex h-9 w-full items-center gap-2 rounded-md bg-muted px-2.5 text-ui text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <SearchIcon className="size-3.5" aria-hidden="true" />
          <span className="flex-1 text-left">Search everything</span>
          <Kbd>⌘K</Kbd>
        </button>
      </div>
      <nav aria-label="Workspaces" className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pb-2">
        <div className="flex items-center px-2 pt-2 pb-1">
          <h2 className="flex-1 eyebrow text-soft-foreground">Workspaces</h2>
          <IconTooltip label="New workspace" side="right">
            <Link to="/manager/new" aria-label="New workspace" onClick={onNavigate} className="flex size-6 items-center justify-center rounded-sm text-muted-foreground hover:bg-muted hover:text-foreground">
              <PlusIcon className="size-3.5" aria-hidden="true" />
            </Link>
          </IconTooltip>
        </div>
        {workspaces.map((workspace) => (
          <WorkspaceRow key={workspace.id} workspace={workspace} current={workspace.id === current} pathname={pathname} onNavigate={onNavigate} />
        ))}
        {!loading && workspaces.length === 0 ? <p className="px-2 py-1.5 text-meta text-muted-foreground">No workspaces yet.</p> : null}
      </nav>
      <NewViewSidebarFooter onNavigate={onNavigate} />
    </div>
  )
})

function WorkspaceRow({ workspace, current, pathname, onNavigate }: { workspace: ManagerSummary; current: boolean; pathname: string; onNavigate?: (() => void) | undefined }) {
  const attention = managerAttention(workspace)
  const home = workspacePath(workspace.id)
  return (
    <div data-slot="new-view-workspace" data-current={current || undefined}>
      <Link
        to={home}
        onClick={onNavigate}
        aria-current={current && pathname === home ? 'page' : undefined}
        className={cn(ROW, 'min-h-12 py-1.5', current && 'bg-muted')}
      >
        <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} inactive={isInactive(workspace)} className="size-7" sizes="28px" />
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-ui', attention === 'needs-you' ? 'font-semibold text-foreground' : 'font-medium')}>
            {workspace.name}
            {attention ? <span className="sr-only">{MANAGER_ATTENTION_TEXT[attention]}</span> : null}
          </span>
          <span className="block truncate text-meta text-muted-foreground">{managerRowPreview(workspace)}</span>
        </span>
      </Link>
      {current ? <WorkspaceGoalsNav workspaceId={workspace.id} pathname={pathname} onNavigate={onNavigate} /> : null}
    </div>
  )
}

function WorkspaceGoalsNav({ workspaceId, pathname, onNavigate }: { workspaceId: string; pathname: string; onNavigate?: (() => void) | undefined }) {
  const { goals } = useWorkspaceGoals(workspaceId)
  const currentGoal = goalIdOf(pathname)
  const open = goals.filter((goal) => !goal.done)
  const done = goals.length - open.length
  return (
    <div data-slot="new-view-goals" className="ml-4 border-l border-border pl-2 pb-1">
      {open.map((goal) => (
        <GoalRow key={goal.id} goal={goal} to={goalPath(workspaceId, goal.id)} current={goal.id === currentGoal} onNavigate={onNavigate} />
      ))}
      {done > 0 ? (
        <SubRow to={doneGoalsPath(workspaceId)} current={pathname === doneGoalsPath(workspaceId)} icon={<CheckIcon className="size-3" aria-hidden="true" />} label="Done" count={done} onNavigate={onNavigate} />
      ) : null}
      <SubRow to={routinesPath(workspaceId)} current={pathname === routinesPath(workspaceId)} icon={<RepeatIcon className="size-3" aria-hidden="true" />} label="Routines" onNavigate={onNavigate} />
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
      className={cn(ROW, 'h-11 md:h-[30px]', current && 'bg-muted text-foreground', goal.needsYou ? 'font-semibold text-foreground' : 'text-muted-foreground')}
    >
      <Icon className="size-3 shrink-0 text-soft-foreground" aria-label={goal.kind === 'recurring' ? 'Recurring' : 'One-off'} />
      <span className="min-w-0 flex-1 truncate text-ui">{goal.title}</span>
    </Link>
  )
}

function SubRow({ to, current, icon, label, count, onNavigate }: { to: string; current: boolean; icon: React.ReactNode; label: string; count?: number; onNavigate?: (() => void) | undefined }) {
  return (
    <Link to={to} onClick={onNavigate} aria-current={current ? 'page' : undefined} className={cn(ROW, 'h-11 text-muted-foreground md:h-[30px]', current && 'bg-muted text-foreground')}>
      <span className="text-soft-foreground">{icon}</span>
      <span className="flex-1 text-ui">{label}</span>
      {count !== undefined ? <span className="text-meta tabular-nums">{count}</span> : null}
    </Link>
  )
}

/** Footer (prototype `footStatus()`): agents, phone, settings. Global settings are Classic's own pages. */
function NewViewSidebarFooter({ onNavigate }: { onNavigate?: (() => void) | undefined }) {
  const item = (to: string, label: string, Icon: typeof SettingsIcon) => (
    <IconTooltip label={label} side="top">
      <Link to={to} aria-label={label} onClick={onNavigate} className="flex size-8 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <Icon className="size-4" aria-hidden="true" />
      </Link>
    </IconTooltip>
  )
  return (
    <div data-slot="new-view-sidebar-footer" className="flex items-center gap-1 border-t border-border px-3 py-2">
      {item('/settings/global/agents', 'Agents and accounts', BotIcon)}
      <span className="flex-1" />
      {item('/settings/global/phones', 'Your phone', SmartphoneIcon)}
      {item('/settings/global', 'Settings', SettingsIcon)}
    </div>
  )
}
