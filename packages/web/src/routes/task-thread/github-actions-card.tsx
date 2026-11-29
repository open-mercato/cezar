import { useQuery } from '@tanstack/react-query'
import { CheckCircle2Icon, ChevronRightIcon, CircleDashedIcon, Clock3Icon, MinusCircleIcon, XCircleIcon } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { getGithubActionRun } from '@/api/client'
import { useProjectScope } from '@/api/project-scope-context'
import { useHealth } from '@/api/queries'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { formatDuration } from '@/lib/format'
import { cn } from '@/lib/utils'

import type { ActionResult, DisplayActionJob, ThreadActionRun } from './github-action-tools'
import { ToolCard } from './thread-items'
import { useThreadCardCache } from './thread-open-cards'

const REFRESH_MS = 30_000
const labels: Record<string, string> = {
  success: 'Succeeded',
  failure: 'Failed',
  in_progress: 'In progress',
  pending: 'Pending',
  waiting: 'Waiting',
  queued: 'Queued',
  watching: 'Watching',
  loading: 'Loading status',
  unknown: 'Status unknown',
}

function actionStatus(item: Pick<ActionResult, 'conclusion' | 'status'> | undefined, fallback = 'unknown'): string {
  return item?.conclusion || item?.status || fallback
}

function isFinished(item: Pick<ActionResult, 'conclusion' | 'status'> | undefined) {
  return item?.status === 'completed' || Boolean(item?.conclusion)
}

function Status({ state, badge = false }: { state: string; badge?: boolean }) {
  const success = state === 'success'
  const danger = ['failure', 'timed_out', 'startup_failure', 'action_required'].includes(state)
  const running = state === 'in_progress' || state === 'watching' || state === 'loading'
  const queued = state === 'queued' || state === 'pending' || state === 'waiting' || state === 'requested'
  const Icon = success ? CheckCircle2Icon : danger ? XCircleIcon : running ? CircleDashedIcon : queued ? Clock3Icon : MinusCircleIcon
  const label = labels[state] ?? state.charAt(0).toUpperCase() + state.slice(1).replaceAll('_', ' ')
  return (
    <span className={cn(
      'inline-flex shrink-0 items-center gap-1.5 text-xs font-medium',
      success ? 'text-success' : danger ? 'text-danger' : running ? 'text-pending-strong' : 'text-muted-foreground',
      badge && 'rounded-md bg-muted px-2 py-1',
    )}>
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {label}
    </span>
  )
}

function elapsed(start: string | undefined, end: string | undefined, finished: boolean) {
  if (!start || start.startsWith('0001-')) return ''
  const stop = end && !end.startsWith('0001-') ? Date.parse(end) : undefined
  if (finished && stop === undefined) return ''
  return formatDuration((stop ?? Date.now()) - Date.parse(start))
}

function JobRow({ job }: { job: DisplayActionJob }) {
  const duration = elapsed(job.startedAt, job.completedAt, isFinished(job))
  const steps = job.steps ?? []
  const row = (
    <>
      <span className="min-w-0 grow break-words">{job.name}</span>
      <Status state={actionStatus(job)} />
      {duration ? <span className="shrink-0 font-mono text-xs text-muted-foreground">{duration}</span> : null}
    </>
  )
  const rowClass = 'flex min-h-8 items-center gap-2 py-1 pr-1 text-sm'
  return (
    <li className="border-b border-border/60">
      {steps.length ? (
        <details className="group/job">
          <summary role="button" className={cn(rowClass, 'cursor-pointer list-none hover:bg-muted [&::-webkit-details-marker]:hidden')}>
            {row}
            <ChevronRightIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground group-open/job:rotate-90" />
          </summary>
          <ul className="mb-2 ml-2 border-l border-border pl-3">
            {steps.map((step, i) => (
              <li key={i} className="flex items-center justify-between gap-2 py-1 text-xs">
                <span className="min-w-0 break-words">{step.name}</span><Status state={actionStatus(step)} />
              </li>
            ))}
          </ul>
        </details>
      ) : <div className={cn(rowClass, 'pr-6')}>{row}</div>}
    </li>
  )
}

function ActionRunRow({ run, cacheKey, first, live }: {
  run: ThreadActionRun
  cacheKey: string
  first: boolean
  live: boolean
}) {
  const { projectId } = useProjectScope()
  const repo = run.url && run.repo ? 'github.com/' + run.repo : run.repo
  const cache = useThreadCardCache()
  const [open, setOpen] = useState(() => cache?.get(cacheKey) ?? first)
  const query = useQuery({
    queryKey: [projectId, 'github-action-run', run.id, repo],
    queryFn: async ({ signal }) => {
      const response = await getGithubActionRun(projectId, run.id, repo, { signal })
      if (!response.available) throw new Error(response.reason)
      return response.run
    },
    enabled: live,
    staleTime: REFRESH_MS,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: ({ state }) => state.status === 'success' && !isFinished(state.data) && !isFinished(run.result)
      ? REFRESH_MS
      : false,
  })
  const fetched = query.data
  const result = fetched
    ? isFinished(run.result) && !isFinished(fetched) ? { ...fetched, ...run.result } : { ...run.result, ...fetched }
    : run.result
  const state = actionStatus(result, query.isFetching ? 'loading' : run.watching ? 'watching' : 'unknown')
  const title = result?.workflowName || run.workflow || 'Workflow run'
  const jobs = result?.jobs ?? []
  const finished = isFinished(result)
  const duration = elapsed(result?.startedAt, finished ? result?.updatedAt : undefined, finished)
  const url = fetched?.url ?? run.url
  return (
    <Collapsible open={open} onOpenChange={(next) => {
      cache?.set(cacheKey, next)
      setOpen(next)
    }}>
      <CollapsibleTrigger className="group flex min-h-11 w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-muted sm:px-4">
        <span className="min-w-0 grow break-words text-ui">
          <span className="font-semibold">{title}</span>{' '}
          <span className="font-mono text-xs text-muted-foreground">#{result?.number ?? run.id}</span>
        </span>{' '}
        <span aria-live="polite"><Status state={state} badge /></span>
        <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground group-data-[state=open]:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent className="px-3 pb-3 sm:px-4">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span>Run ID <code>{run.id}</code></span>
          {duration ? <span>{duration} elapsed</span> : null}
          {url ? <a href={url} target="_blank" rel="noreferrer" className="underline underline-offset-2">Open in GitHub</a> : null}
        </div>
        {query.isError ? (
          <div role="status" className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <span>{query.error.message}{result ? ' Showing the last known result.' : ''}</span>
            <button type="button" className="underline underline-offset-2" onClick={() => void query.refetch()}>Retry status</button>
          </div>
        ) : null}
        {jobs.length ? (
          <div className="mt-3">
            <div className="flex justify-between gap-2 text-xs">
              <span className="font-medium">Jobs</span>
              <span className="text-muted-foreground">{jobs.filter(isFinished).length} of {jobs.length} finished</span>
            </div>
            <div aria-hidden className="mt-1 flex gap-0.5">
              {jobs.map((job, i) => {
                const state = actionStatus(job)
                return <span key={i} className={cn(
                  'h-0.5 min-w-0 flex-1 rounded-full',
                  state === 'success' ? 'bg-success' : state === 'failure' ? 'bg-danger' :
                    state === 'in_progress' ? 'bg-pending-strong' : 'bg-border',
                )} />
              })}
            </div>
            <ul className="mt-1">{jobs.map((job, i) => <JobRow key={i} job={job} />)}</ul>
          </div>
        ) : null}
        <details className="group/commands mt-2">
          <summary role="button" className="flex min-h-7 w-fit cursor-pointer list-none items-center gap-1 text-xs text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
            <ChevronRightIcon aria-hidden className="size-3 shrink-0 group-open/commands:rotate-90" />
            Agent commands
          </summary>
          <div className="mt-1 flex flex-col gap-1.5">
            {run.tools.map((item) => <ToolCard key={item.id} item={item} cacheKey={cacheKey + ':' + item.id} />)}
          </div>
        </details>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function GithubActionsCard({ runs, cacheKey }: { runs: ThreadActionRun[]; cacheKey: string }) {
  const { data: health } = useHealth()
  const live = health?.capabilities?.githubActionsWatch === true
  const card = useRef<HTMLElement>(null)
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    if (!live || !card.current) return
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true)
      return
    }
    const observer = new IntersectionObserver(([entry]) => setVisible(entry?.isIntersecting === true))
    observer.observe(card.current)
    return () => observer.disconnect()
  }, [live])
  return (
    <section ref={card} aria-label="Workflow runs" className="min-w-0 divide-y divide-border rounded-lg border border-border bg-card">
      {runs.map((run, i) => {
        const key = run.id + ':' + (run.repo ?? '')
        return <ActionRunRow key={key} cacheKey={cacheKey + ':' + key} run={run} first={i === 0} live={live && visible} />
      })}
    </section>
  )
}
