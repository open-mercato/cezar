import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { CheckIcon, ChevronRightIcon, MessageSquareIcon, PlusIcon, RepeatIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { ScreenLoading } from '@/components/loading-state'
import { RelativeAge } from '@/lib/live-now'
import { ManagerAvatar } from '@/routes/manager/manager-avatar'

import { GoalIcon } from './goal-icon'
import { NewViewPage } from './new-view-shell'
import { doneGoalsPath, goalPath, newGoalPath, routinesPath, workspaceChatPath } from './paths'
import { NEW_VIEW_WORKSPACES, type PhoneQuestionState } from './phone-navigation'
import { phoneGoals, usePhoneQuestions } from './phone-questions'

const ROW = 'flex min-h-14 items-center gap-3 rounded-md py-2 hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-primary'

/** A workspace on the phone (prototype B `scrWs`): its open goals, then the chat, done goals and routines. */
export function PhoneWorkspaceGoals({ workspace }: { workspace: ManagerSummary }) {
  const { goals, cards, loading } = usePhoneQuestions(workspace)
  if (loading) return <ScreenLoading label="Loading goals…" />
  const open = phoneGoals(goals, cards, Date.now(), true)
  const done = goals.filter((goal) => goal.status === 'done').length
  return (
    <NewViewPage
      title={workspace.name}
      leading={<ManagerAvatar avatar={workspace.avatar} mascot={workspace.mascot} className="size-6" sizes="24px" />}
      back={{ to: NEW_VIEW_WORKSPACES, label: 'Workspaces' }}
      slot="new-view-phone-workspace-goals"
    >
      {cards[0] ? (
        <Link
          to={cards[0].href}
          state={{ phoneQuestions: workspace.id } satisfies PhoneQuestionState}
          className="mb-6 flex min-h-14 items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2.5 text-foreground hover:bg-primary/15 focus-visible:outline-2 focus-visible:outline-primary"
        >
          <span className="font-semibold">Questions <span className="ml-1 tabular-nums text-primary">{cards.length}</span></span>
          <ChevronRightIcon className="size-4 text-primary" aria-hidden="true" />
        </Link>
      ) : null}
      <section aria-labelledby="phone-open-goals">
        <h2 id="phone-open-goals" className="mb-1 text-label font-medium text-muted-foreground">Open goals</h2>
        {open.length === 0 ? <p className="py-2 text-ui text-muted-foreground">No open goal yet.</p> : null}
        <ul className="divide-y divide-border">
          {open.map(({ goal, left, working, hasQuestion }) => (
            <li key={goal.id}>
              <Link to={goalPath(workspace.id, goal.id)} className={ROW} data-slot="phone-workspace-goal">
                <GoalIcon kind={goal.kind} color={goal.color} className="size-4 shrink-0" />
                <span className="min-w-0 flex-1">
                  <span className={hasQuestion ? 'block font-[650]' : 'block font-medium'}>{goal.title}</span>
                  <span className="block text-label text-muted-foreground">
                    {left ? 'Checklist open' : working ? 'Work in progress' : <>Updated <RelativeAge at={goal.updatedAt} /></>}
                  </span>
                </span>
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
              </Link>
            </li>
          ))}
        </ul>
      </section>
      <ul className="mt-4 divide-y divide-border border-t border-border">
        <LinkRow to={workspaceChatPath(workspace.id)} icon={<MessageSquareIcon className="size-4" aria-hidden="true" />} label="Workspace chat" slot="phone-workspace-chat" />
        {done > 0 ? <LinkRow to={doneGoalsPath(workspace.id)} icon={<CheckIcon className="size-4" aria-hidden="true" />} label="Done goals" count={done} /> : null}
        <LinkRow to={routinesPath(workspace.id)} icon={<RepeatIcon className="size-4" aria-hidden="true" />} label="Routines" />
        <LinkRow to={newGoalPath(workspace.id)} icon={<PlusIcon className="size-4" aria-hidden="true" />} label="New goal" />
      </ul>
    </NewViewPage>
  )
}

function LinkRow({ to, icon, label, count, slot }: { to: string; icon: ReactNode; label: string; count?: number; slot?: string }) {
  return (
    <li>
      <Link to={to} className={ROW} data-slot={slot}>
        <span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground">{icon}</span>
        <span className="flex-1 font-medium">{label}</span>
        {count !== undefined ? <span className="text-label tabular-nums text-muted-foreground">{count}</span> : null}
        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </Link>
    </li>
  )
}
