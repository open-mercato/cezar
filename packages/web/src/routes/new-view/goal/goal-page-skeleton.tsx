/**
 * What the goal page draws while its detail read is out: the page's own layout, never a centered
 * spinner. A goal read checks its tasks' git history and PRs, which can take seconds on a big goal.
 */
import { LinesSkeleton, LoadingState } from '@/components/loading-state'
import { Skeleton } from '@/components/ui/skeleton'

import { NewViewPage } from '../new-view-shell'

const ROW_WIDTHS = ['w-4/5', 'w-2/3', 'w-3/4', 'w-1/2', 'w-3/5', 'w-2/3']

/** The panel's checklist until the goal detail (tasks, PR states, what's left) arrives. */
export function GoalChecklistSkeleton() {
  return (
    <LoadingState label="Loading the checklist…" data-slot="goal-checklist-loading" className="flex flex-col gap-3 pr-8">
      <Skeleton className="h-4 w-24" />
      {ROW_WIDTHS.map((width, index) => (
        <div key={index} className="flex items-center gap-2.5">
          <Skeleton className="size-4 shrink-0 rounded-full" />
          <Skeleton className={`h-3.5 ${width}`} />
        </div>
      ))}
    </LoadingState>
  )
}

/** The whole page before even the workspace's goal list knows this goal: header, chat and panel. */
export function GoalPageSkeleton({ back, panel }: { back?: { to: string; label: string }; panel: boolean }) {
  return (
    <NewViewPage title={<Skeleton className="h-5 w-56" />} back={back} slot="new-view-goal-page" fill>
      <div data-slot="goal-page-skeleton" className="flex min-h-0 min-w-0 flex-1">
        <LoadingState label="Loading goal…" className="mx-auto flex w-full min-w-0 max-w-[860px] flex-1 flex-col gap-5 px-4 py-6 md:px-6">
          <LinesSkeleton lines={3} /><LinesSkeleton lines={2} className="ml-auto w-2/3" /><LinesSkeleton lines={4} />
        </LoadingState>
        {panel ? (
          <div className="w-80 shrink-0 border-l border-border px-4 py-3">
            <GoalChecklistSkeleton />
          </div>
        ) : null}
      </div>
    </NewViewPage>
  )
}
