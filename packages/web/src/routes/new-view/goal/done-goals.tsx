import { CheckIcon, RepeatIcon, SearchIcon, TargetIcon } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router'

import { CenteredState } from '@/components/centered-state'
import { ScreenLoading } from '@/components/loading-state'

import { NewViewPage, useWorkspaceCrumb } from '../new-view-shell'
import { goalPath } from '../paths'
import { useGoalList, type GoalSummary } from './goal-data'

const BUCKETS = ['This week', 'Last week', 'Two to four weeks ago', 'Older'] as const

export function bucketOf(iso: string | undefined, now = Date.now()): (typeof BUCKETS)[number] {
  const days = iso ? (now - new Date(iso).getTime()) / 86_400_000 : Infinity
  return days < 7 ? 'This week' : days < 14 ? 'Last week' : days < 28 ? 'Two to four weeks ago' : 'Older'
}

const doneDay = (iso: string | undefined) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '')

/** Done goals (prototype `doneList()`): one searchable list, grouped by when they were finished. */
export function DoneGoals({ workspaceId }: { workspaceId: string }) {
  const { goals, available, loading, error } = useGoalList(workspaceId)
  const [query, setQuery] = useState('')
  if (loading) return <ScreenLoading label="Loading done goals…" />
  if (error) return <CenteredState icon={<CheckIcon />} heading="h2" tone="danger" title="Done goals could not load" subtitle={error.message} />
  if (!available) return <CenteredState icon={<CheckIcon />} heading="h2" title="Done goals" subtitle="This cezar does not keep goals yet." />
  const done = goals.filter((goal) => goal.status === 'done').sort((a, b) => (b.doneAt ?? '').localeCompare(a.doneAt ?? ''))
  const q = query.trim().toLowerCase()
  const shown = done.filter((goal) => !q || goal.title.toLowerCase().includes(q))
  const groups = BUCKETS.map((bucket) => [bucket, shown.filter((goal) => bucketOf(goal.doneAt) === bucket)] as const).filter(([, list]) => list.length > 0)
  const row = (goal: GoalSummary) => {
    const Icon = goal.kind === 'ongoing' ? RepeatIcon : TargetIcon
    return (
      <Link key={goal.id} to={goalPath(workspaceId, goal.id)} data-slot="done-goal" className="flex min-h-10 items-center gap-2.5 rounded-lg px-2 py-1.5 text-ui hover:bg-muted">
        <Icon aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">
          <b className="font-semibold">{goal.title}</b>
          {goal.purpose ? <span className="text-muted-foreground"> · {goal.purpose}</span> : null}
        </span>
        <span className="shrink-0 text-meta text-muted-foreground">{doneDay(goal.doneAt)}</span>
      </Link>
    )
  }
  return (
    <div data-slot="done-goals" className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-body font-semibold">Done <span className="font-normal text-muted-foreground tabular-nums">{done.length}</span></h2>
        <label className="ml-auto flex w-64 items-center gap-2 rounded-lg border border-border px-2.5 py-1.5 text-meta focus-within:ring-[3px] focus-within:ring-ring/50 max-md:w-full">
          <SearchIcon aria-hidden="true" className="size-3.5 text-muted-foreground" />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Find a done goal" aria-label="Find a done goal" className="min-w-0 flex-1 bg-transparent outline-none" />
        </label>
      </div>
      {done.length === 0 ? <p className="text-ui text-muted-foreground">No goal is done yet. Mark goal as done sits in every goal’s title row.</p> : null}
      {done.length > 0 && groups.length === 0 ? <p className="text-ui text-muted-foreground">No done goal matches.</p> : null}
      {groups.map(([bucket, list]) => (
        <section key={bucket} className="flex flex-col">
          <h3 className="px-2 pb-1 text-meta font-semibold text-muted-foreground">{bucket} <span className="font-normal tabular-nums">{list.length}</span></h3>
          {list.map(row)}
        </section>
      ))}
    </div>
  )
}

/** `/ws/:id/done`: the shell's sub-page header ("‹ Overview · Done goals") over the list. */
export function DoneGoalsPage({ workspaceId, back }: { workspaceId: string; back: { to: string; label: string } }) {
  const crumb = useWorkspaceCrumb(workspaceId, 'Done goals')
  return (
    <NewViewPage {...crumb} back={back} slot="new-view-done-page">
      <DoneGoals workspaceId={workspaceId} />
    </NewViewPage>
  )
}
