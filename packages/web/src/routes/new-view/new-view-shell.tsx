import { ChevronLeftIcon } from 'lucide-react'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'

import { ScopedRunReferences } from '@/api/new-view-runs'
import { useWorkspaceConfig } from '@/api/queries'
import { BrandLockup } from '@/components/brand-mark'
import { useDesktopShell, SidebarFrame, useSidebarWidth } from '@/components/sidebar-frame'
import { DEFAULT_SIDEBAR_WIDTH } from '@/lib/sidebar-width'
import { isCezarShell } from '@/lib/phone-app'
import { isSettingsPathname } from '@/lib/settings-path'
import { useCompactNavigation } from '@/lib/use-compact-navigation'
import { cn } from '@/lib/utils'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'

import { NewViewSidebar, NewViewSidebarFooter, useWorkspaces } from './new-view-sidebar'
import { NEW_VIEW_MORE, NEW_VIEW_SETUP, NEW_VIEW_WELCOME, rememberNewViewPage, rememberWorkspace, workspaceIdOf, workspaceChatPath } from './paths'
import { PhoneHistory, PhoneNamesContext, usePhoneBack, type PhoneNames } from './phone-back'
import { activePhoneWorkspace, questionStackWorkspace } from './phone-navigation'
import { NewViewTabBar, PhoneQuestionPager, PhoneSay, PhoneSetupMenu, PhoneWorkspaceMenu, PhoneWorkspacesContext } from './phone-workspace-chrome'
import { SaySomethingHost } from './say-something-button'
import { useWorkspaceIndex } from './workspace-index'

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
/** The prototype's column (`.app{grid-template-columns:268px …}`), used while the shared width is still its default. */
export const NEW_VIEW_SIDEBAR_WIDTH = 268

/** Classic's default 264px reads as the new view's 268px; a width the user dragged is kept. */
export function newViewSidebarWidth(width: number): number {
  return width === DEFAULT_SIDEBAR_WIDTH ? NEW_VIEW_SIDEBAR_WIDTH : width
}

export function resolveSidebarMode(requested: NewViewSidebarMode | null, workspaces: { loading: boolean; count: number }): NewViewSidebarMode {
  if (requested) return requested
  return !workspaces.loading && workspaces.count === 0 ? 'bare' : 'full'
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
  const [storedWidth, setWidth] = useSidebarWidth()
  const width = newViewSidebarWidth(storedWidth)
  const desktop = useDesktopShell()
  const { pathname, search, state } = useLocation()
  useEffect(() => rememberNewViewPage(pathname, search), [pathname, search])
  const workspaceId = workspaceIdOf(pathname)
  const [requested, setRequested] = useState<NewViewSidebarMode | null>(null)
  const { workspaces, loading } = useWorkspaces()
  // Settings supplies its own left rail, mobile drawer and Back bar — keep the outer frame chromeless
  // (as Classic's AppShell does) so there is never a double sidebar while still inside NewViewShell.
  const chromeless = isSettingsPathname(pathname)
  const mode = chromeless ? 'hidden' : resolveSidebarMode(requested, { loading, count: workspaces.length })
  const bare = mode === 'bare'
  const stackId = questionStackWorkspace(state)
  const active = workspaces.find((workspace) => workspace.id === (stackId ?? workspaceId)) ?? activePhoneWorkspace(workspaces)
  const setup = pathname === NEW_VIEW_WELCOME || pathname === NEW_VIEW_SETUP
  const phoneChrome = phone && !chromeless
  // The bar's counts and labels and the stack's Back names (spec 2026-12-04-phone-bottom-nav).
  const index = useWorkspaceIndex()
  const names = useMemo<PhoneNames>(() => ({
    workspace: (id) => index.workspaces.find((workspace) => workspace.id === id)?.name,
    goal: (workspaceId, goalId) => index.goals.get(workspaceId)?.find((goal) => goal.id === goalId)?.title,
  }), [index])
  const [sayOpen, setSayOpen] = useState(false)
  const sidebarShown = !phone && mode === 'full'
  useEffect(() => {
    if (workspaceId !== null) rememberWorkspace(workspaceId)
  }, [workspaceId])
  return (
    <ScopedRunReferences.Provider value={true}>
    <InNewViewShellContext.Provider value={true}>
    <PhoneHistory>
    <PhoneNamesContext.Provider value={phoneChrome ? names : null}>
    <PhoneWorkspacesContext.Provider value={phoneChrome ? { active, all: workspaces } : null}>
      {/* overflow-clip, not hidden: a hidden box is still a scroll container that script can move (item-fd376e). */}
      <div
        ref={shellRef}
        data-slot="new-view-shell"
        data-phone-nav={phone ? '' : undefined}
        data-chromeless={chromeless ? '' : undefined}
        data-sidebar-mode={mode}
        style={phoneChrome ? ({ '--phone-bar': '3.5rem' } as CSSProperties) : undefined}
        className="flex h-dvh overflow-clip bg-background text-foreground pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
      >
        {/* The title-bar strip covers the sidebar (the traffic lights' column) only, so the page
            beside it reaches the window's top; its headers are drag regions themselves. */}
        {desktop === 'macos' ? <div data-tauri-drag-region="" className="fixed top-0 left-0 z-[60] h-[28px] select-none" style={sidebarShown ? { width } : { right: 0 }} /> : null}
        {!sidebarShown ? null : (
          <SidebarFrame slot="new-view-sidebar-frame" width={width} onWidthChange={setWidth} titlebarInset={desktop === 'macos'} className="bg-background">
            <NewViewSidebar />
          </SidebarFrame>
        )}
        <div className={cn('relative grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_1fr_auto] overflow-clip', desktop === 'macos' && !sidebarShown ? 'pt-[28px]' : 'pt-[env(safe-area-inset-top)]')}>
          <div data-slot="banner-slot" className="row-start-1">
            {banner}
            {bare && !phone ? <BareTop /> : null}
            {phoneChrome && setup ? <PhoneSetupMenu /> : null}
            {phoneChrome && stackId && active?.id === stackId ? <PhoneQuestionPager key={stackId} workspace={active} /> : null}
          </div>
          <SidebarModeContext.Provider value={setRequested}>
            <NewViewPhoneContext.Provider value={phone}>
              {/* A fill page owns its scrolling: main clips instead of scrolling, so it can never be a third scroll owner.
                  clip is not a scroll container, so min-w-0 keeps a wide brief from growing the column (item-975a90). */}
              <main data-slot="main" className="row-start-2 min-h-0 min-w-0 overflow-x-hidden overflow-y-auto overscroll-contain has-[[data-fill-page]]:overflow-clip">{children}</main>
            </NewViewPhoneContext.Provider>
          </SidebarModeContext.Provider>
          {bare && !phone ? (
            <div data-slot="new-view-bare-foot" className="absolute bottom-0 left-0 z-10 pb-[env(safe-area-inset-bottom)]" style={{ width }}>
              <NewViewSidebarFooter />
            </div>
          ) : null}
          <div data-slot="composer" className="row-start-3 pb-[env(safe-area-inset-bottom)]">
            {footerBanner}
            {/* + is on every phone screen, first run included: the sheet works without a workspace. */}
            {phoneChrome ? <PhoneSay workspace={active} open={sayOpen} onOpenChange={setSayOpen} /> : null}
            {phoneChrome ? <NewViewTabBar index={index} onSay={() => setSayOpen(true)} /> : null}
          </div>
        </div>
        {phone ? null : <SaySomethingHost />}
      </div>
    </PhoneWorkspacesContext.Provider>
    </PhoneNamesContext.Provider>
    </PhoneHistory>
    </InNewViewShellContext.Provider>
    </ScopedRunReferences.Provider>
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
 * then "‹ Chat · Routines". Spread it into `NewViewPage`.
 */
export function useWorkspaceCrumb(workspaceId: string, label: string): { title: ReactNode; subtitle: ReactNode; leading: ReactNode } {
  const workspace = useWorkspaces().workspaces.find((candidate) => candidate.id === workspaceId)
  const phone = useNewViewPhone()
  const home = workspaceChatPath(workspaceId)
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
          Chat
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
  hideHeader = false,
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
  /** An embedded task supplies its own header. */
  hideHeader?: boolean
}) {
  const phone = useNewViewPhone()
  const { pathname } = useLocation()
  const phoneBack = usePhoneBack(back?.to)
  const stacked = phoneBack.fromStack === true
  // The phone header is the title and ⋯ only: the bar's place tab is the way up (item-a85792). More,
  // reached from ⋯ and outside every tab, keeps its Back.
  const showBack = phone && pathname === NEW_VIEW_MORE
  const backClass = cn('-ml-1 inline-flex h-11 min-w-0 shrink-0 items-center gap-0.5 rounded-md pr-1.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50', stacked ? 'max-w-[150px] text-base text-muted-foreground' : 'text-ui font-semibold')
  return (
    <div data-slot={slot ?? 'new-view-page'} data-fill-page={fill || undefined} className={cn('flex min-w-0 flex-col', fill ? 'h-full' : 'min-h-full')}>
      {hideHeader ? null : <header
        data-slot="new-view-header"
        data-tauri-drag-region=""
        className={cn('sticky top-0 z-20 flex items-center border-b border-border bg-background', phone ? 'min-h-[58px] gap-2 px-3 pt-3 pb-2.5' : 'min-h-[62px] gap-3 px-[22px] py-3')}
      >
        {showBack ? (
          phoneBack.action
            ? <button type="button" onClick={phoneBack.action} aria-label={phoneBack.label} data-slot="new-view-back" className={backClass}>
                <ChevronLeftIcon className={stacked ? 'size-5 shrink-0' : 'size-4'} aria-hidden="true" /><span className="truncate">{phoneBack.text}</span>
              </button>
            : <Link to={phoneBack.to} replace aria-label={phoneBack.label} data-slot="new-view-back" className={backClass}>
                <ChevronLeftIcon className={stacked ? 'size-5 shrink-0' : 'size-4'} aria-hidden="true" /><span className="truncate">{phoneBack.text}</span>
              </Link>
        ) : null}
        {leading ? <span className="flex shrink-0 items-center">{leading}</span> : null}
        <div className="min-w-0 flex-1">
          <h1 className={cn('truncate leading-[1.3]', phone ? 'text-base font-[650]' : 'text-lead font-semibold')}>{title}</h1>
          {subtitle ? <p className={cn('truncate text-soft-foreground', phone ? 'text-label' : 'text-label')}>{subtitle}</p> : null}
        </div>
        {actions ? <div data-slot="new-view-header-actions" className="flex shrink-0 items-center gap-1">{actions}</div> : null}
        {phone ? <PhoneWorkspaceMenu /> : null}
      </header>}
      <div data-slot="new-view-body" className={cn('flex w-full min-w-0 flex-1 flex-col', fill ? 'min-h-0' : cn('mx-auto max-w-3xl', phone ? 'px-4 py-4' : 'px-[30px] py-[22px]'))}>
        {children}
      </div>
    </div>
  )
}
