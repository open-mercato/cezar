import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { BotIcon, ChevronLeftIcon, ChevronRightIcon, CircleDotIcon, EllipsisIcon, ListChecksIcon, PlusIcon } from 'lucide-react'
import { createContext, Suspense, useContext, useEffect, useRef, useState, type ContextType } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'

import { useAttention } from '@/api/attention'
import { openCommandPalette } from '@/components/command-palette'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useKeyboardOpen } from '@/lib/keyboard-inset'
import { cn } from '@/lib/utils'

import { briefRoute } from './cold-routes'
import { useQuestionCursor } from './goal/question-nav'
import { doneGoalsPath, NEW_VIEW_MORE, NEW_VIEW_NOW, NEW_VIEW_TASKS, NEW_VIEW_WELCOME, rememberedWorkspace, routinesPath, workspaceChatPath, workspacePath, workspaceSettingsPath } from './paths'
import { currentTab, managerTabHref, type PhoneTabId } from './phone-navigation'
import { usePhoneQuestions, type PhoneQuestion } from './phone-questions'
import { useSwitchView } from './view-preference'

export const PhoneWorkspacesContext = createContext<{
  active: ManagerSummary | undefined
  all: readonly ManagerSummary[]
} | null>(null)

export function PhoneWorkspaceMenu() {
  const scope = useContext(PhoneWorkspacesContext)
  return scope ? <WorkspaceMenu {...scope} /> : null
}

function WorkspaceMenu({ active, all }: NonNullable<ContextType<typeof PhoneWorkspacesContext>>) {
  const switchView = useSwitchView()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0" aria-label="Workspace menu">
          <EllipsisIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[65dvh] w-56 overflow-y-auto [&_[role=menuitem]]:min-h-11">
        <DropdownMenuItem asChild><Link to={NEW_VIEW_TASKS}>All tasks</Link></DropdownMenuItem>
        {active ? <>
          <DropdownMenuItem asChild><Link to={doneGoalsPath(active.id)}>Done goals</Link></DropdownMenuItem>
          <DropdownMenuItem asChild><Link to={workspaceChatPath(active.id)}>Workspace chat</Link></DropdownMenuItem>
          <DropdownMenuItem asChild><Link to={routinesPath(active.id)}>Routines</Link></DropdownMenuItem>
        </> : null}
        <DropdownMenuItem onSelect={() => openCommandPalette()}>Search everything</DropdownMenuItem>
        <DropdownMenuItem asChild><Link to={active ? workspaceSettingsPath(active.id) : '/settings/global'}>Settings</Link></DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuLabel>Switch workspace</DropdownMenuLabel>
        {all.map((workspace) => (
          <DropdownMenuItem key={workspace.id} asChild>
            <Link to={workspacePath(workspace.id)} aria-current={workspace.id === active?.id ? 'true' : undefined}>{workspace.name}{workspace.closed ? ' (closed)' : ''}</Link>
          </DropdownMenuItem>
        ))}
        <DropdownMenuItem asChild><Link to={NEW_VIEW_WELCOME}>New workspace</Link></DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => switchView('classic')}>Switch to Classic</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const Brief = briefRoute.Route

export function PhoneSay({ workspace }: { workspace: ManagerSummary }) {
  const [activated, setActivated] = useState(false)
  const keyboardOpen = useKeyboardOpen()
  return (
    <div hidden={keyboardOpen} className="border-t border-border bg-background px-4 py-2 text-center" data-slot="new-view-phone-say">
      {activated ? (
        <Suspense fallback={<Button disabled className="min-h-11 w-full max-w-64">Opening composer…</Button>}>
          <Brief workspace={workspace} inPhoneSheet />
        </Suspense>
      ) : (
        <Button className="min-h-11 w-full max-w-64" onClick={() => setActivated(true)}>
          <PlusIcon aria-hidden="true" /> Say something
        </Button>
      )}
    </div>
  )
}

export function PhoneQuestionPager({ workspace }: { workspace: ManagerSummary }) {
  const { cards } = usePhoneQuestions(workspace)
  const location = useLocation()
  const navigate = useNavigate()
  const href = `${location.pathname}${location.search}${location.hash}`
  const selected = cards.find((card) => card.href === href)
  const { index, current } = useQuestionCursor(cards, workspace.id, selected ? { id: selected.id, key: location.key } : undefined)
  const last = useRef<{ key: string; card: PhoneQuestion } | null>(null)
  useEffect(() => {
    const previous = last.current
    last.current = selected ? { key: location.key, card: selected } : null
    if (selected || !current || previous?.key !== location.key || previous.card.keepsReceipt) return
    // An ordinary closed card gives its place to the next live one. Review results stay on screen.
    void navigate(current.href, { replace: true, state: location.state })
  }, [selected, current, location.key, location.state, navigate])
  const go = (step: -1 | 1) => {
    const next = selected ? cards[(index + step + cards.length) % cards.length] : current
    if (next) void navigate(next.href, { replace: true, state: location.state })
  }
  if (cards.length === 0) return null
  return (
    <nav aria-label="Question stack" className="flex items-center justify-between border-b border-border bg-background px-3">
      <Button type="button" variant="ghost" className="size-11" aria-label="Previous question" disabled={!selected || cards.length < 2} onClick={() => go(-1)}>
        <ChevronLeftIcon aria-hidden="true" />
      </Button>
      <span className="text-label font-medium tabular-nums" aria-live="polite">
        {selected ? `Question ${index + 1} of ${cards.length}` : `${cards.length} remaining`}
      </span>
      <Button type="button" variant="ghost" className="size-11" aria-label="Next question" disabled={selected ? cards.length < 2 : !current} onClick={() => go(1)}>
        <ChevronRightIcon aria-hidden="true" />
      </Button>
    </nav>
  )
}

/** First-run pages have their own header. Keep the route to Classic reachable there. */
export function PhoneSetupMenu() {
  return (
    <div className="flex items-center justify-end px-3">
      <PhoneWorkspaceMenu />
    </div>
  )
}

const TAB =
  'relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-meta font-medium text-muted-foreground outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring/50'
const TAB_CURRENT = 'font-semibold text-foreground'

/** The phone tab bar (prototype `phoneBar()`): Now · Tasks · Manager · More. */
export function NewViewTabBar() {
  const { pathname } = useLocation()
  const keyboardOpen = useKeyboardOpen()
  const nowCount = useAttention().data?.counts.total ?? 0
  if (keyboardOpen) return null
  const tab = currentTab(pathname)
  const item = (id: PhoneTabId, to: string, label: string, Icon: typeof BotIcon, count = 0) => (
    <Link
      to={to}
      aria-current={tab === id ? 'page' : undefined}
      aria-label={count ? `${label}, ${count} ${count === 1 ? 'thing needs' : 'things need'} you` : undefined}
      className={cn(TAB, tab === id && TAB_CURRENT)}
    >
      <Icon className="size-5" aria-hidden="true" />
      {label}
      {count ? (
        <span aria-hidden="true" data-slot="new-view-tab-now-count" className="absolute top-1.5 left-[calc(50%+6px)] flex h-4 min-w-4 items-center justify-center rounded-full bg-danger px-1 text-micro font-semibold text-danger-foreground tabular-nums">
          {count > 99 ? '99+' : count}
        </span>
      ) : null}
    </Link>
  )
  return (
    <nav aria-label="App" data-slot="new-view-tab-bar" className="relative z-50 flex border-t border-border bg-background select-none [-webkit-touch-callout:none]">
      {item('now', NEW_VIEW_NOW, 'Now', CircleDotIcon, nowCount)}
      {item('tasks', NEW_VIEW_TASKS, 'Tasks', ListChecksIcon)}
      <Link
        to={managerTabHref(pathname, rememberedWorkspace())}
        aria-current={tab === 'manager' ? 'page' : undefined}
        data-slot="new-view-tab-manager"
        className={cn(TAB, tab === 'manager' && TAB_CURRENT)}
      >
        <BotIcon className="size-5" aria-hidden="true" />
        Manager
        {nowCount > 0 && tab !== 'manager' ? (
          <span data-slot="new-view-tab-manager-dot" className="absolute top-2 left-[calc(50%+8px)] size-1.5 rounded-full bg-violet" aria-hidden="true" />
        ) : null}
      </Link>
      {item('more', NEW_VIEW_MORE, 'More', EllipsisIcon)}
    </nav>
  )
}
