import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { CheckIcon, ChevronRightIcon, MessageSquareIcon, PlusIcon, RepeatIcon, TriangleAlertIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'
import { Button } from '@/components/ui/button'
import { RelativeAge } from '@/lib/live-now'
import { cn } from '@/lib/utils'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'

import { GoalIcon } from './goal-icon'
import { goalIsWorking } from './goals-source'
import { NewViewPage } from './new-view-shell'
import { doneGoalsPath, goalPath, newGoalPath, routinesPath, workspaceChatPath } from './paths'
import { NEW_VIEW_WORKSPACES, type PhoneQuestionState } from './phone-navigation'
import { phoneGoals, usePhoneQuestions } from './phone-questions'
import { needYouLabel } from './goal-branch-needs'

const ROW = 'flex min-h-14 items-center gap-3 rounded-md py-2 hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-primary'

/** A workspace on the phone (prototype B `scrWs`, #2794): questions, open goals and New goal, then the chat, done goals and routines. */
export function PhoneWorkspaceGoals({ workspace }: { workspace: ManagerSummary }) {
  const { goals, tasks, cards, loading, error, retry } = usePhoneQuestions(workspace)
  const closed = Boolean(workspace.closed)
  const page = (children: ReactNode) => (
    <NewViewPage
      title={workspace.name}
      leading={<ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} inactive={closed} className="size-6" sizes="24px" />}
      back={{ to: NEW_VIEW_WORKSPACES, label: 'Workspaces' }}
      slot="new-view-phone-workspace-goals"
    >
      {children}
    </NewViewPage>
  )
  if (loading) return <ScreenLoading label="Loading goals…" />
  if (error) {
    return page(
      <CenteredState
        icon={<TriangleAlertIcon />}
        heading="h2"
        tone="danger"
        title="Goals could not load"
        cause={error.message}
        action={<Button variant="outline" onClick={retry}>Try again</Button>}
      />,
    )
  }
  const open = phoneGoals(goals, cards, Date.now(), true, tasks)
  const done = goals.filter((goal) => goal.status === 'done').length
  return page(
    <>
      {cards[0] ? (
        <Link
          to={cards[0].href}
          state={{ phoneQuestions: workspace.id } satisfies PhoneQuestionState}
          data-slot="phone-workspace-questions"
          className="mb-6 flex min-h-14 items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2.5 text-foreground hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-primary"
        >
          <span className="font-semibold">Questions <span className="ml-1 tabular-nums text-primary">{cards.length}</span></span>
          <ChevronRightIcon className="size-4 text-primary" aria-hidden="true" />
        </Link>
      ) : null}
      <section aria-labelledby="phone-open-goals">
        <h2 id="phone-open-goals" className="mb-1 text-label font-medium text-muted-foreground">Open goals</h2>
        {open.length === 0 ? <p data-slot="phone-workspace-goals-empty" className="py-2 text-ui text-muted-foreground">No open goals.</p> : null}
        <ul className="divide-y divide-border">
          {open.map(({ goal, needYou, hasQuestion }) => {
            const active = goalIsWorking(goal, workspace.workingGoalIds)
            return (
              <li key={goal.id}>
                <Link to={goalPath(workspace.id, goal.id)} className={ROW} data-slot="phone-workspace-goal" data-working={active || undefined}>
                  <GoalIcon kind={goal.kind} color={goal.color} className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className={cn('block', hasQuestion ? 'font-[650]' : 'font-medium', active && 'shimmer checklist-shimmer')}>{goal.title}</span>
                    <span className="block text-label text-muted-foreground">
                      {needYou ? needYouLabel(needYou) : active ? 'Work in progress' : goal.waitingTaskCount > 0 ? 'Waiting on you' : <>Updated <RelativeAge at={goal.updatedAt} /></>}
                    </span>
                  </span>
                  <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                </Link>
              </li>
            )
          })}
        </ul>
        {/* The page's one action sits right under the list it adds to; a closed workspace takes no new goal. */}
        {closed ? null : (
          <Button asChild variant="outline" className="mt-3 w-full">
            <Link to={newGoalPath(workspace.id)} data-slot="phone-workspace-new-goal"><PlusIcon aria-hidden="true" />New goal</Link>
          </Button>
        )}
      </section>
      <ul className="mt-8 divide-y divide-border">
        <LinkRow to={workspaceChatPath(workspace.id)} icon={<MessageSquareIcon className="size-4" aria-hidden="true" />} label="Workspace chat" slot="phone-workspace-chat" />
        {done > 0 ? <LinkRow to={doneGoalsPath(workspace.id)} icon={<CheckIcon className="size-4" aria-hidden="true" />} label="Done goals" count={done} /> : null}
        <LinkRow to={routinesPath(workspace.id)} icon={<RepeatIcon className="size-4" aria-hidden="true" />} label="Routines" />
      </ul>
    </>,
  )
}

function LinkRow({ to, icon, label, count, slot }: { to: string; icon: ReactNode; label: string; count?: number; slot?: string }) {
  return (
    <li>
      <Link to={to} className={cn(ROW, 'min-h-12 py-1.5 text-ui')} data-slot={slot}>
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">{icon}</span>
        <span className="flex-1 text-muted-foreground">{label}</span>
        {count !== undefined ? <span className="text-label tabular-nums text-muted-foreground">{count}</span> : null}
        <ChevronRightIcon className="size-4 shrink-0 text-soft-foreground" aria-hidden="true" />
      </Link>
    </li>
  )
}
