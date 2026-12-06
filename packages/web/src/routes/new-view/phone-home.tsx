import type { ManagerSummary } from '@open-mercato/cezar-api-client'
import { ChevronRightIcon } from 'lucide-react'
import { Link, useSearchParams } from 'react-router'

import { RelativeAge } from '@/lib/live-now'

import { GoalIcon } from './goal-icon'
import { NewViewPage } from './new-view-shell'
import { goalPath, workspacePath } from './paths'
import { phoneGoals, usePhoneQuestions } from './phone-questions'
import { WorkspaceBrief } from './workspace-brief'

export function PhoneHome({ workspace }: { workspace: ManagerSummary }) {
  const { goals, cards, loading } = usePhoneQuestions(workspace)
  const [search] = useSearchParams()
  const all = search.get('goals') === 'all'
  const recent = phoneGoals(goals, cards, Date.now(), all)
  const hasMore = !all && goals.filter((goal) => goal.status !== 'done').length > recent.length
  const home = workspacePath(workspace.id)
  return (
    <NewViewPage title={workspace.name} {...(all ? { back: { to: home, label: 'Back' } } : {})} slot="new-view-phone-home">
      {/* Workspace home V1: waiting questions live under the Now tab, never here (workspace-home/DECISIONS.md). */}
      {!all ? <div className="mb-6"><WorkspaceBrief workspace={workspace} /></div> : null}
      {!loading && recent.length > 0 ? (
        <section aria-labelledby="phone-recent-goals">
          <h2 id="phone-recent-goals" className="mb-1 text-label font-medium text-muted-foreground">{all ? 'Open goals' : 'Active and recent goals'}</h2>
          <ul className="divide-y divide-border">
            {recent.map(({ goal, left, working }) => (
              <li key={goal.id}>
                <Link to={goalPath(workspace.id, goal.id)} className="flex min-h-14 items-center gap-3 rounded-md py-2 hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-primary">
                  <GoalIcon kind={goal.kind} color={goal.color} className="size-4 shrink-0" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{goal.title}</span>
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
      ) : null}
      {hasMore ? (
        <Link to={`${home}?goals=all`} className="mt-2 inline-flex min-h-11 items-center self-start rounded-md text-label text-muted-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-primary">
          See all open goals
        </Link>
      ) : null}
    </NewViewPage>
  )
}
