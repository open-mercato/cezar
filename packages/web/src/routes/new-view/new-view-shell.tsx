import { BotIcon, ChevronLeftIcon, CircleDotIcon, EllipsisIcon, ListChecksIcon } from 'lucide-react'
import { createContext, useContext, useEffect, useRef, type ReactNode } from 'react'
import { Link, useLocation } from 'react-router'

import { useAttention } from '@/api/attention'
import { useDesktopShell, SidebarFrame, useSidebarWidth } from '@/components/sidebar-frame'
import { useKeyboardOpen } from '@/lib/keyboard-inset'
import { isCezarShell } from '@/lib/phone-app'
import { useCompactNavigation } from '@/lib/use-compact-navigation'
import { cn } from '@/lib/utils'

import { NewViewSidebar } from './new-view-sidebar'
import { NEW_VIEW_HOME, NEW_VIEW_MORE, NEW_VIEW_NOW, NEW_VIEW_TASKS, rememberedWorkspace, rememberWorkspace, workspaceIdOf, workspacePath } from './paths'

/** Phone layout: compact width, or the native shell at any width (as Classic decides). */
const NewViewPhoneContext = createContext(false)

export function useNewViewPhone(): boolean {
  return useContext(NewViewPhoneContext)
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
  const { pathname } = useLocation()
  const workspaceId = workspaceIdOf(pathname)
  useEffect(() => {
    if (workspaceId !== null) rememberWorkspace(workspaceId)
  }, [workspaceId])
  return (
    <div
      ref={shellRef}
      data-slot="new-view-shell"
      data-phone-nav={phone ? '' : undefined}
      className="flex h-dvh overflow-hidden bg-background text-foreground pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
    >
      {desktop === 'macos' ? <div data-tauri-drag-region="" className="fixed inset-x-0 top-0 z-[60] h-[28px] select-none" /> : null}
      {phone ? null : (
        <SidebarFrame slot="new-view-sidebar-frame" width={width} onWidthChange={setWidth} titlebarInset={desktop === 'macos'}>
          <NewViewSidebar />
        </SidebarFrame>
      )}
      <div className={cn('relative grid min-w-0 flex-1 grid-rows-[auto_1fr_auto] overflow-hidden', desktop === 'macos' ? 'pt-[28px]' : 'pt-[env(safe-area-inset-top)]')}>
        <div data-slot="banner-slot" className="row-start-1">{banner}</div>
        <NewViewPhoneContext.Provider value={phone}>
          <main data-slot="main" className="row-start-2 min-h-0 overflow-y-auto overscroll-contain">{children}</main>
        </NewViewPhoneContext.Provider>
        <div data-slot="composer" className="row-start-3 pb-[env(safe-area-inset-bottom)]">
          {footerBanner}
          {phone ? <NewViewTabBar /> : null}
        </div>
      </div>
    </div>
  )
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
}: {
  title: ReactNode
  subtitle?: ReactNode
  leading?: ReactNode
  actions?: ReactNode
  /** The phone's way up; desktop has the sidebar instead. */
  back?: { to: string; label: string }
  children?: ReactNode
  slot?: string
}) {
  const phone = useNewViewPhone()
  return (
    <div data-slot={slot ?? 'new-view-page'} className="flex min-h-full flex-col">
      <header
        data-slot="new-view-header"
        className={cn('sticky top-0 z-10 flex items-center gap-3 border-b border-border bg-background/95 backdrop-blur', phone ? 'min-h-14 px-3' : 'min-h-16 px-6')}
      >
        {phone && back ? (
          <Link to={back.to} data-slot="new-view-back" className="-ml-1 flex h-11 shrink-0 items-center gap-0.5 rounded-md pr-1 text-ui font-semibold outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
            <ChevronLeftIcon className="size-4" aria-hidden="true" />
            {back.label}
          </Link>
        ) : null}
        {leading ? <span className="flex shrink-0 items-center">{leading}</span> : null}
        <div className="min-w-0 flex-1 py-2">
          <h1 className="truncate text-body font-semibold">{title}</h1>
          {subtitle ? <p className="truncate text-meta text-muted-foreground">{subtitle}</p> : null}
        </div>
        {actions ? <div className="flex shrink-0 items-center gap-1">{actions}</div> : null}
      </header>
      <div data-slot="new-view-body" className={cn('mx-auto flex w-full max-w-3xl flex-1 flex-col', phone ? 'px-4 py-4' : 'px-6 py-6')}>
        {children}
      </div>
    </div>
  )
}

const TAB =
  'relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-meta font-medium text-muted-foreground outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50'
const TAB_CURRENT = 'font-semibold text-foreground'

type TabId = 'now' | 'tasks' | 'manager' | 'more'

export function currentTab(pathname: string): TabId {
  if (pathname === NEW_VIEW_NOW) return 'now'
  if (pathname === NEW_VIEW_TASKS) return 'tasks'
  if (pathname === NEW_VIEW_MORE) return 'more'
  return 'manager'
}

/**
 * Where the Manager tab goes (prototype `phoneTab`): from another tab, back to the workspace you
 * were in; inside a workspace, up to the list of workspaces.
 */
export function managerTabHref(pathname: string, remembered: string | null): string {
  if (workspaceIdOf(pathname) !== null) return NEW_VIEW_HOME
  if (currentTab(pathname) !== 'manager') return remembered ? workspacePath(remembered) : NEW_VIEW_HOME
  return NEW_VIEW_HOME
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
