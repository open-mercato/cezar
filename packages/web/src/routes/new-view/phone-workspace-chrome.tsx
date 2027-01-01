import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { ChevronLeftIcon, CircleDotIcon, ChevronRightIcon, ClockIcon, EllipsisIcon, GitBranchIcon, LayoutGridIcon, PlusIcon, SearchIcon } from 'lucide-react'
import { createContext, useContext, useEffect, useRef } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'

import { useRunsIndex } from '@/api/queries'
import { openCommandPalette } from '@/components/command-palette'
import { Button } from '@/components/ui/button'
import { useKeyboardOpen } from '@/lib/keyboard-inset'
import { taskState } from '@/lib/task-state'
import { cn } from '@/lib/utils'

import { useQuestionCursor } from './goal/question-nav'
import type { PhoneGoalList } from './goal/goal-panel'
import { goalPath, NEW_VIEW_MORE } from './paths'
import { usePhoneTabs, type PhoneTabTapState } from './phone-back'
import { emptyPhoneTabs, phoneGoalContext, type PhoneMoreState, phonePlaceTab, phoneTabHref, phoneWorkspaceContext, type PhoneTabId } from './phone-navigation'
import { usePhoneQuestions, type PhoneQuestion } from './phone-questions'
import { SAY_SOMETHING_LABEL } from './say-something'
import { useForYou } from './for-you'
import { goalTasksOf, openBranchCount } from './goal-branch-needs'
import { placeTasks, type WorkspaceIndex } from './workspace-index'

export const PhoneWorkspacesContext = createContext<{
  active: ManagerSummary | undefined
  all: readonly ManagerSummary[]
} | null>(null)

export function PhoneWorkspaceMenu() {
  const scope = useContext(PhoneWorkspacesContext)
  return scope ? (
    <>
      <PhoneSearchButton />
      <WorkspaceMenu />
    </>
  ) : null
}

/** A visible search entry on every phone screen: opens the ⌘K palette (#3023). */
export function PhoneSearchButton() {
  return (
    <Button type="button" variant="ghost" size="icon" className="size-11 shrink-0 text-muted-foreground" aria-label="Search" data-slot="phone-header-search" onClick={() => openCommandPalette()}>
      <SearchIcon aria-hidden="true" />
    </Button>
  )
}

/**
 * The ⋯ in every phone header opens the full More page (item-5cbbfd), carrying the screen it was
 * opened from so More can lead with that screen's own actions and Back returns there.
 */
function WorkspaceMenu() {
  const location = useLocation()
  if (location.pathname === NEW_VIEW_MORE) return null
  const from = `${location.pathname}${location.search}${location.hash}`
  return (
    <Button asChild variant="ghost" size="icon" className="size-11 shrink-0 text-muted-foreground">
      <Link to={NEW_VIEW_MORE} state={{ phoneMoreFrom: from } satisfies PhoneMoreState} aria-label="More" data-slot="phone-header-more">
        <EllipsisIcon aria-hidden="true" />
      </Link>
    </Button>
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

/** The current tab's icon pill: prototype B's neutral pill, a neutral grey in the light theme. */
export const TAB_PILL = 'bg-tab-pill text-tab-pill-foreground'

// Equal fixed slots (flex: 1 1 0): a longer label truncates inside its slot, so no tab moves (item-0f5839).
const TAB =
  'relative flex h-[58px] min-w-0 flex-[1_1_0] flex-col items-center justify-center gap-0.5 rounded-xl text-micro font-medium text-muted-foreground outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring/50'

/**
 * The phone bottom bar (spec 2026-12-04-phone-bottom-nav, Variant B): For you · Tasks · Workspaces,
 * then Do something as a fixed + at the end. Inside a goal, Tasks becomes that goal's "Branches N"
 * and Workspaces carries the goal's name; each tab keeps its own back stack.
 */
export function NewViewTabBar({ index, onSay }: { index: WorkspaceIndex; onSay: () => void }) {
  const location = useLocation()
  const tabs = usePhoneTabs() ?? emptyPhoneTabs()
  const keyboardOpen = useKeyboardOpen()
  const runs = useRunsIndex().data?.runs
  // The badge is For you's queue (spec 2026-12-18-for-you-next-up), from the page's own hook.
  const forYou = useForYou().count
  if (keyboardOpen) return null
  const url = `${location.pathname}${location.search}${location.hash}`
  const goalAt = phoneGoalContext(tabs)
  const workspaceId = goalAt?.workspaceId ?? phoneWorkspaceContext(tabs)
  const workspace = workspaceId ? index.workspaces.find((candidate) => candidate.id === workspaceId) : undefined
  const goal = goalAt ? index.goals.get(goalAt.workspaceId)?.find((candidate) => candidate.id === goalAt.goalId) : undefined
  // The goal's branches (item-879fef).
  const goalOpen = goal && workspace ? openBranchCount(goalTasksOf(index, workspace.id, goal.id)) : 0
  const running = runs?.filter((run) => taskState(run) === 'in_progress').length ?? 0
  const place = phonePlaceTab(tabs, url, {
    workspace: (id) => index.workspaces.find((candidate) => candidate.id === id)?.name,
    goal: (wsId, goalId) => index.goals.get(wsId)?.find((candidate) => candidate.id === goalId)?.title,
  }, (projectId, runId) => {
    const found = placeTasks([{ projectId, id: runId }], index).get(`${projectId}/${runId}`)
    return found?.workspace ? { workspaceId: found.workspace.id, ...(found.goal ? { goalId: found.goal.id } : {}) } : undefined
  })
  // The goal's branches sheet is open: the Branches slot is where you are, not the page under it.
  const branchesOpen = (location.state as { phoneGoalList?: PhoneGoalList | null } | null)?.phoneGoalList?.kind === 'rail'
  const item = (id: PhoneTabId, label: string, Icon: typeof ClockIcon, count: number, opts: { strong?: boolean; context?: boolean; unit: string; to?: string; state?: object; current?: boolean }) => {
    const current = opts.current ?? (tabs.tab === id && !(branchesOpen && goalAt))
    return (
      <Link
        to={opts.to ?? phoneTabHref(id, tabs, url)}
        state={opts.state ?? ({ phoneTab: true } satisfies PhoneTabTapState)}
        // A Link to the current URL replaces by default; the Branches sheet must push, or closing it
        // (navigate(-1)) or Back skips the goal page under it.
        {...(opts.state ? { replace: false } : {})}
        aria-current={current ? 'page' : undefined}
        aria-label={count ? `${label}, ${count} ${opts.unit}` : label}
        data-slot={`new-view-tab-${id}`}
        className={cn(TAB, current && 'font-[650] text-foreground')}
      >
        <Icon aria-hidden="true" className={cn('h-7 w-[52px] rounded-full px-3.5 py-[3px]', current && TAB_PILL)} />
        <span className="flex max-w-full items-center px-1">
          <span className={cn('truncate', opts.strong && 'font-bold text-foreground', opts.context && 'text-foreground')}>{label}</span>
          {count ? <span className={cn('ml-[3px] tabular-nums', current ? 'text-muted-foreground' : 'text-soft-foreground')} data-slot="new-view-tab-count">{count}</span> : null}
        </span>
      </Link>
    )
  }
  return (
    <nav aria-label="App" data-slot="new-view-tab-bar" className="relative z-50 flex border-t border-border bg-background/95 px-1 backdrop-blur select-none [-webkit-touch-callout:none]">
      {item('todos', 'For you', CircleDotIcon, forYou, { strong: forYou > 0, unit: forYou === 1 ? 'thing needs you' : 'things need you' })}
      {goalAt
        // In a goal the Tasks slot is that goal's Branches (item-0f5839): it opens the goal's branches sheet.
        ? item('tasks', 'Branches', GitBranchIcon, goalOpen, {
            context: true, unit: goalOpen === 1 ? 'branch in this goal' : 'branches in this goal', current: branchesOpen,
            to: goalPath(goalAt.workspaceId, goalAt.goalId),
            state: { phoneGoalList: { kind: 'rail' } satisfies PhoneGoalList, phoneBranchesFrom: true },
          })
        : item('tasks', 'Tasks', ClockIcon, running, { unit: 'running' })}
      {/* Names where a tap goes, one level up from here (item-4beeca); one icon on every screen. */}
      {item('workspaces', place.label, LayoutGridIcon, 0, { context: place.label !== 'Workspaces', unit: '', to: place.href })}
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
