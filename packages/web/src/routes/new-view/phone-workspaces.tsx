import { CheckIcon, ChevronDownIcon, ChevronRightIcon, LayoutDashboardIcon, MessageSquareIcon, PlusIcon, RepeatIcon, SearchIcon } from 'lucide-react'
import { GoalIcon } from './goal-icon'
import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { useGoals } from '@/api/goals'
import { useWorkspaceConfig } from '@/api/queries'
import { BrandLockup } from '@/components/brand-mark'
import { openCommandPalette } from '@/components/command-palette'
import { isInactive, managerAttention, managerRowPreview, MANAGER_ATTENTION_TEXT } from '@/lib/managers'
import { useNow } from '@/lib/use-now'
import { cn } from '@/lib/utils'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'
import type { GoalSummary, ManagerSummary } from '@open-mercato/cezar-api-client'

import { NewViewPage } from './new-view-shell'
import { NewViewPill } from './new-view-pill'
import { doneGoalsPath, goalPath, NEW_VIEW_WELCOME, rememberWorkspace, routinesPath, workspaceChatPath, workspacePath } from './paths'
import { activePhoneWorkspace } from './phone-navigation'
import { goalMenuItems, RowMenu, useRowMenu } from './row-menu'
import { denseRows, denseWorkspaces, workspaceNeedsCount } from './sidebar-density'
import { useWorkspaceMenu } from './workspace-merge-menu'
import { goalSidebarAttention, useWorkspaceGoalActions } from './goal-attention'
import { GoalAttentionDot } from './goal-attention-dot'

/** The row's time: the clock today, else the short date (prototype `.pgoal .tm`). */
export function goalRowTime(iso: string, now = new Date()): string {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return ''
  const sameDay = at.toDateString() === now.toDateString()
  return sameDay
    ? at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })
    : at.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
}

/**
 * The phone's workspace list (prototype `phone.js`): the lockup and search on top, every
 * workspace, and the open one's goals inline with their next step and time. A row opens a workspace's
 * goals here; its chat icon opens the manager conversation.
 */
export function PhoneWorkspaces({ workspaces }: { workspaces: readonly ManagerSummary[] }) {
  const branding = useWorkspaceConfig().data?.branding
  const activeWorkspaces = useMemo(() => workspaces.filter((workspace) => !workspace.closed), [workspaces])
  const closedWorkspaces = useMemo(() => workspaces.filter((workspace) => Boolean(workspace.closed)), [workspaces])
  const [open, setOpen] = useState<string | null>(() => activePhoneWorkspace(workspaces)?.id ?? null)
  const [closedOpen, setClosedOpen] = useState(false)
  return (
    <NewViewPage
      slot="new-view-workspaces"
      title={<BrandLockup name={branding?.name ?? 'cezar'} logoUrl={branding?.logoUrl ?? null} />}
      actions={
        <>
          <NewViewPill />
          <button
            type="button"
            aria-label="Search everything"
            onClick={() => openCommandPalette()}
            className="flex size-11 items-center justify-center rounded-md text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            <SearchIcon className="size-[18px]" aria-hidden="true" />
          </button>
        </>
      }
    >
      <ul className="-mx-0.5 flex flex-col gap-1">
        {activeWorkspaces.map((workspace) => (
          <li key={workspace.id}>
            <WorkspaceRow
              workspace={workspace}
              workspaces={workspaces}
              dense={denseWorkspaces(activeWorkspaces.length)}
              open={workspace.id === open}
              onToggle={() => {
                const next = workspace.id === open ? null : workspace.id
                setOpen(next)
                if (next) rememberWorkspace(next)
              }}
            />
            {workspace.id === open ? <OpenGoals workspaceId={workspace.id} /> : null}
          </li>
        ))}
      </ul>
      {closedWorkspaces.length > 0 ? (
        <div className="mt-3 border-t border-border/60 pt-2.5" data-slot="phone-closed-workspaces">
          <button
            type="button"
            aria-expanded={closedOpen}
            onClick={() => setClosedOpen((was) => !was)}
            data-slot="phone-closed-workspaces-toggle"
            className="flex min-h-12 w-full items-center gap-2 rounded-md px-2 text-left text-ui text-soft-foreground hover:text-foreground"
          >
            {closedOpen ? <ChevronDownIcon className="size-4 shrink-0" aria-hidden="true" /> : <ChevronRightIcon className="size-4 shrink-0" aria-hidden="true" />}
            <span className="flex-1">Closed workspaces</span>
            <span className="font-mono text-meta tabular-nums">{closedWorkspaces.length}</span>
          </button>
          {closedOpen ? (
            <ul className="-mx-0.5 mt-1 flex flex-col gap-1 opacity-80">
              {closedWorkspaces.map((workspace) => (
                <li key={workspace.id}>
                  <WorkspaceRow
                    workspace={workspace}
                    workspaces={workspaces}
                    dense={denseWorkspaces(closedWorkspaces.length)}
                    open={workspace.id === open}
                    onToggle={() => {
                      const next = workspace.id === open ? null : workspace.id
                      setOpen(next)
                      if (next) rememberWorkspace(next)
                    }}
                  />
                  {workspace.id === open ? <OpenGoals workspaceId={workspace.id} /> : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      <Link to={NEW_VIEW_WELCOME} className="mt-3 flex min-h-11 items-center gap-2 self-start rounded-md px-2 text-ui text-soft-foreground hover:text-foreground">
        <PlusIcon className="size-4" aria-hidden="true" />
        New workspace
      </Link>
    </NewViewPage>
  )
}

function WorkspaceRow({ workspace, workspaces, open, dense, onToggle }: { workspace: ManagerSummary; workspaces: readonly ManagerSummary[]; open: boolean; dense: boolean; onToggle: () => void }) {
  const menu = useRowMenu()
  const navigate = useNavigate()
  const { items, dialog } = useWorkspaceMenu(workspace, workspaces)
  const actions = [
    { key: 'overview', label: 'Overview', icon: LayoutDashboardIcon, onSelect: () => void navigate(workspacePath(workspace.id)) },
    { key: 'routines', label: 'Routines', icon: RepeatIcon, onSelect: () => void navigate(routinesPath(workspace.id)) },
    ...items,
  ]
  const attention = workspace.closed ? null : managerAttention(workspace)
  const needsYou = attention === 'needs-you'
  const preview = workspace.closed ? `Closed · ${workspace.closed.reason}` : managerRowPreview(workspace)
  const needsCount = workspaceNeedsCount(workspace)
  return (
    <div {...menu.press} data-slot="phone-workspace" data-open={open || undefined} data-closed={workspace.closed ? 'true' : undefined} data-dense={dense || undefined} className={cn('group/row flex items-center rounded-xl', open && 'bg-muted', menu.press.className)}>
      <button
        type="button"
        onClick={onToggle}
        title={preview}
        aria-expanded={open}
        aria-controls={open ? phoneGoalsId(workspace.id) : undefined}
        aria-label={needsCount > 0 ? `${workspace.name}, ${needsCount} waiting on you` : undefined}
        className={cn('flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50', phoneWorkspaceRowSize(dense))}
      >
        <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} inactive={Boolean(workspace.closed) || isInactive(workspace)} className={dense ? 'size-[26px]' : 'size-8'} sizes={dense ? '26px' : '32px'} />
        <span className={cn('min-w-0 flex-1 truncate text-lead leading-tight', needsYou ? 'font-bold text-foreground' : open ? 'font-medium text-foreground' : 'font-medium text-muted-foreground')}>
          {workspace.name}
          {attention ? <span className="sr-only">{MANAGER_ATTENTION_TEXT[attention]}</span> : null}
        </span>
        {needsCount > 0 ? (
          <span data-slot="ws-needs-count" aria-hidden="true" className="shrink-0 rounded-full bg-pending/15 px-1.5 font-mono text-label leading-5 font-medium text-pending-strong tabular-nums">
            {needsCount}
          </span>
        ) : null}
      </button>
      <Link to={workspaceChatPath(workspace.id)} aria-label={`Chat with ${workspace.name}`} data-slot="phone-workspace-open" className="flex size-11 shrink-0 items-center justify-center rounded-md text-soft-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <MessageSquareIcon className="size-4" aria-hidden="true" />
      </Link>
      <RowMenu label={`More for ${workspace.name}`} title={workspace.name} items={actions} open={menu.open} onOpenChange={menu.setOpen} className={PHONE_ROW_ACTION} />
      {dialog}
    </div>
  )
}

const phoneGoalsId = (workspaceId: string) => `phone-goals-${workspaceId}`

const GOAL_ROW = 'flex w-full items-start gap-3 border-b border-border px-1 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'
// Finger-sized taps: 52px goal rows, 48px past SIDEBAR_DENSE.rows — never under 44px (the desktop sidebar keeps its own density).
const goalRowSize = (dense: boolean) => (dense ? 'min-h-12 py-[14px]' : 'min-h-[52px] py-4')
const phoneWorkspaceRowSize = (dense: boolean) => (dense ? 'min-h-12 py-1.5' : 'min-h-14 py-2')
/** A row's trailing ⋯ / open: a 44px tap of its own, beside (never over) the row's link. */
const PHONE_ROW_ACTION = 'size-11 text-soft-foreground'

function OpenGoals({ workspaceId }: { workspaceId: string }) {
  const goals = useGoals(workspaceId).data?.goals
  const actions = useWorkspaceGoalActions(workspaceId, goals)
  // A minute tick, so a row's clock time turns into a date at midnight without a data update.
  const now = new Date(useNow(60_000))
  if (!goals) return null
  const open = goals.filter((goal) => goal.status !== 'done')
  const done = goals.length - open.length
  const dense = denseRows(open.length + (done > 0 ? 1 : 0))
  return (
    <div id={phoneGoalsId(workspaceId)} data-slot="phone-goals" data-dense={dense || undefined} className="mb-1.5 ml-[22px] border-l border-border pl-2">
      {open.map((goal) => (
        <PhoneGoalRow key={goal.id} goal={goal} {...goalSidebarAttention(goal.attention, actions.get(goal.id) ?? [])} workspaceId={workspaceId} dense={dense} now={now} />
      ))}
      {done > 0 ? (
        <Link to={doneGoalsPath(workspaceId)} className={cn(GOAL_ROW, goalRowSize(dense))}>
          <CheckIcon className="mt-[3px] size-3.5 shrink-0 text-soft-foreground" aria-hidden="true" />
          <span className="flex-1 text-body text-muted-foreground">Done</span>
          <span className="text-label text-soft-foreground tabular-nums">{done}</span>
        </Link>
      ) : null}
      {open.length === 0 && done === 0 ? <p className="px-1 py-2 text-ui text-soft-foreground">No goals yet.</p> : null}
    </div>
  )
}

function PhoneGoalRow({ goal, hasOpenCard, attentionReason, workspaceId, dense, now }: {
  goal: GoalSummary; workspaceId: string; dense: boolean; now: Date;
} & ReturnType<typeof goalSidebarAttention>) {
  const menu = useRowMenu()
  const navigate = useNavigate()
  const unread = goal.attention?.unread ?? false
  return (
    <div {...menu.press} className={cn('flex items-center border-b border-border', menu.press.className)}>
      <Link to={goalPath(workspaceId, goal.id)} aria-description={attentionReason ?? undefined} data-slot="phone-goal" className={cn(GOAL_ROW, 'min-w-0 flex-1 border-b-0', goalRowSize(dense))}>
        <GoalIcon kind={goal.kind} color={goal.color} className="mt-[3px] size-3.5" tone="text-soft-foreground" label={goal.kind === 'ongoing' ? 'Recurring' : 'One-off'} />
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
          <span className={cn('text-body', hasOpenCard ? 'font-bold text-foreground' : 'font-medium text-muted-foreground')}>{goal.title}</span>
          {unread || (!hasOpenCard && attentionReason) ? <GoalAttentionDot unread={unread} /> : null}
        </span>
        <span className="shrink-0 text-label whitespace-nowrap text-soft-foreground tabular-nums">{goalRowTime(goal.updatedAt, now)}</span>
      </Link>
      <RowMenu label={`More for ${goal.title}`} title={goal.title} description={attentionReason} items={goalMenuItems((path) => void navigate(path), workspaceId, goal.id)} open={menu.open} onOpenChange={menu.setOpen} className={PHONE_ROW_ACTION} />
    </div>
  )
}
