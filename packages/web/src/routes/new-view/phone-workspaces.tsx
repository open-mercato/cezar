import { CheckIcon, MessageSquareIcon, PlusIcon, RepeatIcon, SearchIcon, TargetIcon } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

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
import { doneGoalsPath, goalPath, NEW_VIEW_WELCOME, rememberedWorkspace, rememberWorkspace, workspacePath } from './paths'

/** "Next: your answer" while a goal's tasks wait on you (the prototype names the step; the read model counts them). */
export function goalNextLine(goal: Pick<GoalSummary, 'waitingTaskCount'>): string | null {
  if (goal.waitingTaskCount <= 0) return null
  return goal.waitingTaskCount === 1 ? 'Next: your answer' : `Next: ${goal.waitingTaskCount} answers from you`
}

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
 * The phone's Manager tab (prototype `phone.js` workspace list): the lockup and search on top, every
 * workspace, and the open one's goals inline with their next step and time. A row opens a workspace's
 * goals here; its chat icon opens the workspace page.
 */
export function PhoneWorkspaces({ workspaces }: { workspaces: readonly ManagerSummary[] }) {
  const branding = useWorkspaceConfig().data?.branding
  const remembered = rememberedWorkspace()
  const [open, setOpen] = useState<string | null>(() => workspaces.find((workspace) => workspace.id === remembered)?.id ?? workspaces[0]?.id ?? null)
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
      <ul className="-mx-0.5 flex flex-col gap-0.5">
        {workspaces.map((workspace) => (
          <li key={workspace.id}>
            <WorkspaceRow
              workspace={workspace}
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
      <Link to={NEW_VIEW_WELCOME} className="mt-3 flex min-h-11 items-center gap-2 self-start rounded-md px-2 text-ui text-soft-foreground hover:text-foreground">
        <PlusIcon className="size-4" aria-hidden="true" />
        New workspace
      </Link>
    </NewViewPage>
  )
}

function WorkspaceRow({ workspace, open, onToggle }: { workspace: ManagerSummary; open: boolean; onToggle: () => void }) {
  const attention = managerAttention(workspace)
  const needsYou = attention === 'needs-you'
  return (
    <div data-slot="phone-workspace" data-open={open || undefined} className={cn('flex items-center rounded-xl', open && 'bg-muted')}>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={open ? phoneGoalsId(workspace.id) : undefined} className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-2 py-2.5 text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} inactive={isInactive(workspace)} className="size-9" sizes="36px" />
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-[15.5px] leading-tight', needsYou ? 'font-bold text-foreground' : open ? 'font-medium text-foreground' : 'font-medium text-muted-foreground')}>
            {workspace.name}
            {attention ? <span className="sr-only">{MANAGER_ATTENTION_TEXT[attention]}</span> : null}
          </span>
          <span className={cn('mt-0.5 block truncate text-ui', needsYou ? 'text-foreground' : 'text-soft-foreground')}>{managerRowPreview(workspace)}</span>
        </span>
      </button>
      <Link to={workspacePath(workspace.id)} aria-label={`Open ${workspace.name}`} data-slot="phone-workspace-open" className="flex size-11 shrink-0 items-center justify-center rounded-md text-soft-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50">
        <MessageSquareIcon className="size-4" aria-hidden="true" />
      </Link>
    </div>
  )
}

const phoneGoalsId = (workspaceId: string) => `phone-goals-${workspaceId}`

const GOAL_ROW = 'flex w-full items-start gap-3 border-b border-border px-1 py-[9px] text-left outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50'

function OpenGoals({ workspaceId }: { workspaceId: string }) {
  const goals = useGoals(workspaceId).data?.goals
  // A minute tick, so a row's clock time turns into a date at midnight without a data update.
  const now = new Date(useNow(60_000))
  if (!goals) return null
  const open = goals.filter((goal) => goal.status !== 'done')
  const done = goals.length - open.length
  return (
    <div id={phoneGoalsId(workspaceId)} data-slot="phone-goals" className="mb-1.5 ml-[22px] border-l border-border pl-2">
      {open.map((goal) => {
        const next = goalNextLine(goal)
        const Icon = goal.kind === 'ongoing' ? RepeatIcon : TargetIcon
        return (
          <Link key={goal.id} to={goalPath(workspaceId, goal.id)} data-slot="phone-goal" className={GOAL_ROW}>
            <Icon className="mt-[3px] size-3.5 shrink-0 text-soft-foreground" aria-label={goal.kind === 'ongoing' ? 'Recurring' : 'One-off'} />
            <span className="min-w-0 flex-1">
              <span className={cn('block text-body', next ? 'font-bold text-foreground' : 'font-medium text-muted-foreground')}>{goal.title}</span>
              {next ? <span className="mt-0.5 block text-[12.5px] font-semibold text-foreground">{next}</span> : null}
            </span>
            <span className="shrink-0 text-label whitespace-nowrap text-soft-foreground tabular-nums">{goalRowTime(goal.updatedAt, now)}</span>
          </Link>
        )
      })}
      {done > 0 ? (
        <Link to={doneGoalsPath(workspaceId)} className={GOAL_ROW}>
          <CheckIcon className="mt-[3px] size-3.5 shrink-0 text-soft-foreground" aria-hidden="true" />
          <span className="flex-1 text-body text-muted-foreground">Done</span>
          <span className="text-label text-soft-foreground tabular-nums">{done}</span>
        </Link>
      ) : null}
      {open.length === 0 && done === 0 ? <p className="px-1 py-2 text-ui text-soft-foreground">No goals yet.</p> : null}
    </div>
  )
}
