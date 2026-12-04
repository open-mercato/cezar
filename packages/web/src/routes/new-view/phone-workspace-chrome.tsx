import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { ChevronLeftIcon, ChevronRightIcon, ClockIcon, EllipsisIcon, LayoutGridIcon, ListChecksIcon, PlusIcon, SquareCheckIcon, TargetIcon } from 'lucide-react'
import { createContext, useContext, useEffect, useMemo, useRef, type ContextType } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'

import { usePhones } from '@/api/phones'
import { useHealth, useRunsIndex } from '@/api/queries'
import { openCommandPalette } from '@/components/command-palette'
import { CONNECT_PHONE_HREF } from '@/components/phones-summary'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useKeyboardOpen } from '@/lib/keyboard-inset'
import { taskState } from '@/lib/task-state'
import { cn } from '@/lib/utils'

import { useQuestionCursor } from './goal/question-nav'
import { doneGoalsPath, NEW_VIEW_MORE, NEW_VIEW_TASKS, NEW_VIEW_WELCOME, routinesPath, workspaceChatPath, workspaceIdOf, workspaceSettingsPath } from './paths'
import { usePhoneTabs, type PhoneTabTapState } from './phone-back'
import { emptyPhoneTabs, phoneGoalContext, phoneTabHref, phoneWorkspaceContext, type PhoneTabId } from './phone-navigation'
import { usePhoneQuestions, type PhoneQuestion } from './phone-questions'
import { SAY_SOMETHING_LABEL } from './say-something'
import { goalTodoItems, openTodoCount, openTodoGroups } from './todos-model'
import { useSwitchView } from './view-preference'
import type { WorkspaceIndex } from './workspace-index'

export const PhoneWorkspacesContext = createContext<{
  active: ManagerSummary | undefined
  all: readonly ManagerSummary[]
} | null>(null)

export function PhoneWorkspaceMenu() {
  const scope = useContext(PhoneWorkspacesContext)
  return scope ? <WorkspaceMenu {...scope} /> : null
}

/**
 * The ⋯ in every phone header (prototype B `menu()`): what the More tab held, Classic first, plus
 * the workspace's own pages while one is open.
 */
function WorkspaceMenu({ active: fallback }: NonNullable<ContextType<typeof PhoneWorkspacesContext>>) {
  const switchView = useSwitchView()
  // Only a workspace's own pages offer its chat, routines and settings; the tab roots span them all.
  const active = workspaceIdOf(useLocation().pathname) === fallback?.id ? fallback : undefined
  const phonePairing = useHealth().data?.capabilities.phonePairing === true
  const paired = (usePhones(phonePairing).data?.phones.length ?? 0) > 0
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 text-muted-foreground" aria-label="More" data-slot="phone-header-more">
          <EllipsisIcon aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[65dvh] w-60 overflow-y-auto [&_[role=menuitem]]:min-h-11">
        <DropdownMenuItem onSelect={() => switchView('classic')} data-slot="phone-menu-classic">Switch to Classic view</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem asChild><Link to={NEW_VIEW_TASKS}>All tasks</Link></DropdownMenuItem>
        {active ? <>
          <DropdownMenuItem asChild><Link to={workspaceChatPath(active.id)}>Workspace chat</Link></DropdownMenuItem>
          <DropdownMenuItem asChild><Link to={doneGoalsPath(active.id)}>Done goals</Link></DropdownMenuItem>
          <DropdownMenuItem asChild><Link to={routinesPath(active.id)}>Routines</Link></DropdownMenuItem>
        </> : null}
        <DropdownMenuItem asChild><Link to="/settings/global/agents">Agents and accounts</Link></DropdownMenuItem>
        <DropdownMenuItem onSelect={() => openCommandPalette()}>Search everything</DropdownMenuItem>
        <DropdownMenuItem asChild><Link to={active ? workspaceSettingsPath(active.id) : '/settings/global'}>Settings</Link></DropdownMenuItem>
        <DropdownMenuItem asChild><Link to={NEW_VIEW_WELCOME}>New workspace</Link></DropdownMenuItem>
        {phonePairing ? <DropdownMenuItem asChild><Link to={CONNECT_PHONE_HREF}>{paired ? 'Your phone' : 'Connect a phone'}</Link></DropdownMenuItem> : null}
        <DropdownMenuItem asChild><Link to={NEW_VIEW_MORE}>Theme and this machine</Link></DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export { PhoneSay } from './phone-say'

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
  'relative flex h-[58px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded-xl text-micro font-medium text-muted-foreground outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring/50'

/**
 * The phone bottom bar (spec 2026-12-04-phone-bottom-nav, Variant B): To-dos · Tasks · Workspaces,
 * then Say something as a fixed + at the end. Inside a goal, Tasks becomes that goal's "To-do N"
 * and Workspaces carries the goal's name; each tab keeps its own back stack.
 */
export function NewViewTabBar({ index, onSay }: { index: WorkspaceIndex; onSay: () => void }) {
  const location = useLocation()
  const tabs = usePhoneTabs() ?? emptyPhoneTabs()
  const keyboardOpen = useKeyboardOpen()
  const runs = useRunsIndex().data?.runs
  const groups = useMemo(() => openTodoGroups(index), [index])
  if (keyboardOpen) return null
  const url = `${location.pathname}${location.search}${location.hash}`
  const goalAt = phoneGoalContext(tabs)
  const workspaceId = goalAt?.workspaceId ?? phoneWorkspaceContext(tabs)
  const workspace = workspaceId ? index.workspaces.find((candidate) => candidate.id === workspaceId) : undefined
  const goal = goalAt ? index.goals.get(goalAt.workspaceId)?.find((candidate) => candidate.id === goalAt.goalId) : undefined
  const todos = openTodoCount(groups)
  const needsYou = groups.some((group) => group.goals.some((entry) => entry.rows.some((row) => row.needsYou)))
  const goalOpen = goal && workspace ? goalTodoItems(workspace, goal).filter((item) => !item.done).length : 0
  const running = runs?.filter((run) => taskState(run) === 'in_progress').length ?? 0
  const item = (id: PhoneTabId, label: string, Icon: typeof ClockIcon, count: number, opts: { strong?: boolean; context?: boolean; wide?: boolean; unit: string }) => {
    const current = tabs.tab === id
    return (
      <Link
        to={phoneTabHref(id, tabs, url)}
        state={{ phoneTab: true } satisfies PhoneTabTapState}
        aria-current={current ? 'page' : undefined}
        aria-label={count ? `${label}, ${count} ${opts.unit}` : label}
        data-slot={`new-view-tab-${id}`}
        className={cn(TAB, opts.wide && 'flex-[1.7]', current && 'font-[650] text-foreground')}
      >
        <Icon aria-hidden="true" className={cn('h-7 w-[52px] rounded-full px-3.5 py-[3px]', current && 'bg-primary/15 text-primary')} />
        <span className="flex max-w-full items-center px-1">
          <span className={cn('truncate', opts.strong && 'font-bold text-foreground', opts.context && 'text-foreground')}>{label}</span>
          {count ? <span className="ml-[3px] tabular-nums text-soft-foreground" data-slot="new-view-tab-count">{count}</span> : null}
        </span>
      </Link>
    )
  }
  return (
    <nav aria-label="App" data-slot="new-view-tab-bar" className="relative z-50 flex border-t border-border bg-background/95 px-1 backdrop-blur select-none [-webkit-touch-callout:none]">
      {item('todos', 'To-dos', SquareCheckIcon, todos, { strong: needsYou, unit: 'open' })}
      {goalAt
        ? item('tasks', 'To-do', ListChecksIcon, goalOpen, { context: true, unit: 'open in this goal' })
        : item('tasks', 'Tasks', ClockIcon, running, { unit: 'running' })}
      {item('workspaces', goalAt ? goal?.title ?? 'Goal' : workspace?.name ?? 'Workspaces', goalAt ? TargetIcon : LayoutGridIcon, 0, { context: Boolean(workspaceId), wide: Boolean(goalAt), unit: '' })}
      <div className="my-2 flex w-[72px] flex-none items-center justify-center border-l border-border">
        <button
          type="button"
          onClick={onSay}
          aria-label={SAY_SOMETHING_LABEL}
          data-slot="new-view-tab-say"
          className="grid size-12 place-items-center rounded-[16px] bg-primary text-primary-foreground shadow-[0_6px_18px] shadow-primary/25 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <PlusIcon className="size-[22px]" strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>
    </nav>
  )
}
