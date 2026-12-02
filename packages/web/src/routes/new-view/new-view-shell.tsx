import { BotIcon, ChevronLeftIcon, CircleDotIcon, EllipsisIcon, ListChecksIcon } from 'lucide-react'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'

import { useAttention } from '@/api/attention'
import { useProjects, useRunsIndex, useWorkspaceConfig } from '@/api/queries'
import { BrandLockup } from '@/components/brand-mark'
import { ReferenceTargetContext, type ReferenceTarget } from '@/components/reference-chip'
import { useDesktopShell, SidebarFrame, useSidebarWidth } from '@/components/sidebar-frame'
import { useKeyboardOpen } from '@/lib/keyboard-inset'
import { isCezarShell } from '@/lib/phone-app'
import { isSettingsPathname } from '@/lib/settings-path'
import { useCompactNavigation } from '@/lib/use-compact-navigation'
import { cn } from '@/lib/utils'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'

import { NewViewSidebar, NewViewSidebarFooter, useWorkspaces } from './new-view-sidebar'
import { NEW_VIEW_HOME, NEW_VIEW_MORE, NEW_VIEW_NOW, NEW_VIEW_TASKS, newViewTaskPath, rememberedWorkspace, rememberNewViewPage, rememberWorkspace, workspaceIdOf, workspacePath } from './paths'

/** True when mounted inside `NewViewShell` (including shared routes like settings or workflow graph). */
const InNewViewShellContext = createContext(false)
export function useInNewViewShell(): boolean {
  return useContext(InNewViewShellContext)
}

/** Phone layout: compact width, or the native shell at any width (as Classic decides). */
const NewViewPhoneContext = createContext(false)
/** The shell provides it; tests use it to render a page as the phone would. */
export const NewViewPhoneProvider = NewViewPhoneContext.Provider

export function useNewViewPhone(): boolean {
  return useContext(NewViewPhoneContext)
}

/**
 * The sidebar's modes (desktop; the phone keeps its tab bar in all three):
 * - `full`: the sidebar column.
 * - `bare`: the prototype's onboarding chrome (`.app.nosidebar` + `.bare-top`/`.bare-foot`): no
 *   column, just the lockup top left and the footer's agents, phone and ⚙ bottom left. The ⚙ menu
 *   keeps "Switch to Classic view".
 * - `hidden`: nothing around the page (prototype `gsettingsPage()`): the page draws its own way back.
 */
export type NewViewSidebarMode = 'full' | 'bare' | 'hidden'

const SidebarModeContext = createContext<(mode: NewViewSidebarMode | null) => void>(() => {})

/**
 * A page asks for a sidebar mode while it is mounted (F7's first run and first visit ask for
 * `bare`). Without a request the shell is `bare` while there are no workspaces, as in the prototype.
 */
export function useNewViewSidebarMode(mode: NewViewSidebarMode): void {
  const request = useContext(SidebarModeContext)
  useLayoutEffect(() => {
    request(mode)
    return () => request(null)
  }, [request, mode])
}

/** The mode the shell shows: a page's request wins; otherwise bare once it is known there are no workspaces. */
export function resolveSidebarMode(requested: NewViewSidebarMode | null, workspaces: { loading: boolean; count: number }): NewViewSidebarMode {
  if (requested) return requested
  return !workspaces.loading && workspaces.count === 0 ? 'bare' : 'full'
}

/**
 * Where a PR chip opens in the new view (prototype `openRef`): the changes of the task behind that
 * pull request, when the runs index knows one. On that task's own page the chip keeps opening
 * GitHub, so the changes view's header stays one step from the pull request.
 */
export function prTargetFor(
  runs: readonly { projectId: string; id: string; prNumber?: number | undefined }[],
  bootProject: string | null,
  pathname: string,
): ReferenceTarget {
  return ({ kind, number, projectId }) => {
    if (kind !== 'PR') return null
    const project = projectId ?? bootProject
    const run = runs.find((candidate) => candidate.prNumber === number && (project === null || candidate.projectId === project))
    if (!run) return null
    const own = `/tasks/${encodeURIComponent(run.projectId)}/${encodeURIComponent(run.id)}`
    if (pathname.includes(own)) return null
    return newViewTaskPath(run.projectId, run.id, 'changes')
  }
}

function usePrTarget(): ReferenceTarget {
  const runs = useRunsIndex().data?.runs
  const bootProject = useProjects().data?.bootProject ?? null
  const { pathname } = useLocation()
  return useMemo(() => prTargetFor(runs ?? [], bootProject, pathname), [runs, bootProject, pathname])
}

/**
 * The new view's frame (prototype `.app`): its own sidebar on desktop, the tab bar on a phone, and
 * one scrolling main region. It replaces Classic's `AppShell` on `/w` and `/ws` URLs only; the
 * banners, palettes and toasts above it are shared with Classic.
 */
export function NewViewShell({ children, banner, footerBanner }: { children: ReactNode; banner?: ReactNode; footerBanner?: ReactNode }) {
  const shellRef = useRef<HTMLDivElement>(null)
  const compact = useCompactNavigation(shellRef)
  const phone = compact || isCezarShell()
  const [width, setWidth] = useSidebarWidth()
  const desktop = useDesktopShell()
  const { pathname, search } = useLocation()
  useEffect(() => rememberNewViewPage(pathname, search), [pathname, search])
  const workspaceId = workspaceIdOf(pathname)
  const [requested, setRequested] = useState<NewViewSidebarMode | null>(null)
  const prTarget = usePrTarget()
  const { workspaces, loading } = useWorkspaces()
  // Settings supplies its own left rail, mobile drawer and Back bar — keep the outer frame chromeless
  // (as Classic's AppShell does) so there is never a double sidebar while still inside NewViewShell.
  const chromeless = isSettingsPathname(pathname)
  const mode = chromeless ? 'hidden' : resolveSidebarMode(requested, { loading, count: workspaces.length })
  const bare = mode === 'bare'
  useEffect(() => {
    if (workspaceId !== null) rememberWorkspace(workspaceId)
  }, [workspaceId])
  return (
    <InNewViewShellContext.Provider value={true}>
      <div
        ref={shellRef}
        data-slot="new-view-shell"
        data-phone-nav={phone ? '' : undefined}
        data-chromeless={chromeless ? '' : undefined}
        data-sidebar-mode={mode}
        className="flex h-dvh overflow-hidden bg-background text-foreground pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
      >
        {desktop === 'macos' ? <div data-tauri-drag-region="" className="fixed inset-x-0 top-0 z-[60] h-[28px] select-none" /> : null}
        {phone || mode !== 'full' ? null : (
          <SidebarFrame slot="new-view-sidebar-frame" width={width} onWidthChange={setWidth} titlebarInset={desktop === 'macos'} className="border-r-0 bg-background">
            <NewViewSidebar />
          </SidebarFrame>
        )}
        <div className={cn('relative grid min-w-0 flex-1 grid-rows-[auto_1fr_auto] overflow-hidden', desktop === 'macos' ? 'pt-[28px]' : 'pt-[env(safe-area-inset-top)]')}>
          <div data-slot="banner-slot" className="row-start-1">
            {banner}
            {bare && !phone ? <BareTop /> : null}
          </div>
          <SidebarModeContext.Provider value={setRequested}>
            <NewViewPhoneContext.Provider value={phone}>
              <ReferenceTargetContext.Provider value={prTarget}>
                <main data-slot="main" className="row-start-2 min-h-0 overflow-y-auto overscroll-contain">{children}</main>
              </ReferenceTargetContext.Provider>
            </NewViewPhoneContext.Provider>
          </SidebarModeContext.Provider>
          {bare && !phone ? (
            <div data-slot="new-view-bare-foot" className="absolute bottom-0 left-0 z-10 pb-[env(safe-area-inset-bottom)]" style={{ width }}>
              <NewViewSidebarFooter />
            </div>
          ) : null}
          <div data-slot="composer" className="row-start-3 pb-[env(safe-area-inset-bottom)]">
            {footerBanner}
            {phone && !chromeless ? <NewViewTabBar /> : null}
          </div>
        </div>
      </div>
    </InNewViewShellContext.Provider>
  )
}

/** The bare chrome's top (prototype `.bare-top`): only the lockup; Classic stays one step away in the ⚙ menu. */
function BareTop() {
  const branding = useWorkspaceConfig().data?.branding
  return (
    <div data-slot="new-view-bare-top" className="flex items-center px-[22px] pt-4">
      <BrandLockup name={branding?.name ?? 'cezar'} logoUrl={branding?.logoUrl ?? null} />
    </div>
  )
}

/**
 * The header of a workspace's sub-page (prototype `.mhead .whobtn`): the workspace's avatar and name,
 * then "‹ Overview · Routines". Spread it into `NewViewPage`.
 */
export function useWorkspaceCrumb(workspaceId: string, label: string): { title: ReactNode; subtitle: ReactNode; leading: ReactNode } {
  const workspace = useWorkspaces().workspaces.find((candidate) => candidate.id === workspaceId)
  const phone = useNewViewPhone()
  const home = workspacePath(workspaceId)
  // A phone's top bar already has "‹ <workspace>" as its way back (prototype `ptop`): just the page's name.
  if (phone) return { title: label, subtitle: undefined, leading: undefined }
  const link = 'rounded-md outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50'
  return {
    leading: workspace ? (
      <Link to={home} aria-hidden="true" tabIndex={-1} data-slot="new-view-crumb-avatar">
        <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="size-[30px]" sizes="30px" />
      </Link>
    ) : null,
    title: (
      <Link to={home} data-slot="new-view-crumb-workspace" className={link}>
        {workspace?.name ?? 'Workspace'}
      </Link>
    ),
    subtitle: (
      <span data-slot="new-view-crumb">
        <Link to={home} className={cn(link, 'inline-flex items-center')}>
          <ChevronLeftIcon className="size-3" aria-hidden="true" />
          Overview
        </Link>
        {' · '}
        {label}
      </span>
    ),
  }
}

/**
 * A page's frame: its header and body. The desktop header (prototype `.mhead`) names the page with
 * its leading mark and actions; on a phone the same props make the top bar (prototype `ptop`), with
 * `back` as its way up.
 */
export function NewViewPage({
  title,
  subtitle,
  leading,
  actions,
  back,
  children,
  slot,
  fill = false,
}: {
  title: ReactNode
  subtitle?: ReactNode
  leading?: ReactNode
  actions?: ReactNode
  /** The phone's way up; desktop has the sidebar instead. */
  back?: { to: string; label: string }
  children?: ReactNode
  slot?: string
  /** The body takes the whole height and width and scrolls on its own (the goal page's chat and panel). */
  fill?: boolean
}) {
  const phone = useNewViewPhone()
  return (
    <div data-slot={slot ?? 'new-view-page'} className={cn('flex flex-col', fill ? 'h-full' : 'min-h-full')}>
      <header
        data-slot="new-view-header"
        className={cn('sticky top-0 z-10 flex items-center border-b border-border bg-background', phone ? 'min-h-[58px] gap-2 px-3 pt-3 pb-2.5' : 'min-h-[62px] gap-3 px-[22px] py-3')}
      >
        {phone && back ? (
          <Link to={back.to} data-slot="new-view-back" className="-ml-1 flex h-11 shrink-0 items-center gap-0.5 rounded-md pr-1 text-ui font-semibold outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <ChevronLeftIcon className="size-4" aria-hidden="true" />
            {back.label}
          </Link>
        ) : null}
        {leading ? <span className="flex shrink-0 items-center">{leading}</span> : null}
        <div className="min-w-0 flex-1">
          <h1 className={cn('truncate leading-[1.3]', phone ? 'text-base font-[650]' : 'text-lead font-semibold')}>{title}</h1>
          {subtitle ? <p className={cn('truncate text-soft-foreground', phone ? 'text-label' : 'text-[12.5px]')}>{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </header>
      <div data-slot="new-view-body" className={cn('flex w-full flex-1 flex-col', fill ? 'min-h-0' : cn('mx-auto max-w-3xl', phone ? 'px-4 py-4' : 'px-[30px] py-[22px]'))}>
        {children}
      </div>
    </div>
  )
}

const TAB =
  'relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-[11.5px] font-medium text-muted-foreground outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50'
const TAB_CURRENT = 'font-semibold text-foreground'

type TabId = 'now' | 'tasks' | 'manager' | 'more'

export function currentTab(pathname: string): TabId {
  if (pathname === NEW_VIEW_NOW) return 'now'
  if (pathname === NEW_VIEW_TASKS || pathname.startsWith(`${NEW_VIEW_TASKS}/`)) return 'tasks'
  if (pathname === NEW_VIEW_MORE) return 'more'
  return 'manager'
}

/**
 * Where the Manager tab goes (prototype `phoneTab`): from another tab, back to the workspace you
 * were in; inside a workspace, up to the list of workspaces.
 */
export function managerTabHref(pathname: string, remembered: string | null): string {
  return currentTab(pathname) !== 'manager' && remembered ? workspacePath(remembered) : NEW_VIEW_HOME
}

/** The phone tab bar (prototype `phoneBar()`): Now · Tasks · Manager · More. */
export function NewViewTabBar() {
  const { pathname } = useLocation()
  const keyboardOpen = useKeyboardOpen()
  const nowCount = useAttention().data?.counts.total ?? 0
  if (keyboardOpen) return null
  const tab = currentTab(pathname)
  const item = (id: TabId, to: string, label: string, Icon: typeof BotIcon, count = 0) => (
    <Link
      to={to}
      aria-current={tab === id ? 'page' : undefined}
      aria-label={count ? `${label}, ${count} ${count === 1 ? 'thing needs' : 'things need'} you` : undefined}
      className={cn(TAB, tab === id && TAB_CURRENT)}
    >
      <Icon className="size-5" aria-hidden="true" />
      {label}
      {count ? (
        <span aria-hidden="true" className="absolute top-1.5 left-[calc(50%+6px)] flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-micro font-semibold text-danger-foreground tabular-nums">
          {count > 99 ? '99+' : count}
        </span>
      ) : null}
    </Link>
  )
  return (
    <nav aria-label="App" data-slot="new-view-tab-bar" className="relative z-50 flex border-t border-border bg-background select-none [-webkit-touch-callout:none]">
      {item('now', NEW_VIEW_NOW, 'Now', CircleDotIcon, nowCount)}
      {item('tasks', NEW_VIEW_TASKS, 'Tasks', ListChecksIcon)}
      {item('manager', managerTabHref(pathname, rememberedWorkspace()), 'Manager', BotIcon)}
      {item('more', NEW_VIEW_MORE, 'More', EllipsisIcon)}
    </nav>
  )
}
