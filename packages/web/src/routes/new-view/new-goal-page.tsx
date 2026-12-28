import { ChevronRightIcon, PlusIcon, RepeatIcon, TargetIcon, XIcon } from 'lucide-react'
import { useMemo, useState } from 'react'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'

import { linkRoutineToGoal } from '@/api/goals'
import { useUpdateManager } from '@/api/managers'
import { useProjects } from '@/api/queries'
import { Button } from '@/components/ui/button'
import { toast } from '@/components/ui/toaster'
import { DEFAULT_BUILDER_SCHEDULE } from '@/lib/schedule-builder'
import { cn } from '@/lib/utils'
import { scheduleTimingIssue, type ManagerSummary } from '@open-mercato/cezar-api-client'

import { GoalFirstMessageRecovery, useGoalFirstMessage } from './goal-first-message'
import { useNewViewPhone } from './new-view-shell'
import { goalPath, workspaceHomePath, type NewGoalDraftState } from './paths'
import { RoutineWhen, whenText } from './routine-detail'
import { schedulesOf, type When } from './routines-model'
import { jobSchedule } from './routines-source'
import { routineName } from './say-route'

interface JobDraft {
  prompt: string
  when: When
}

const newJob = (): JobDraft => ({ prompt: '', when: { k: 'schedule', schedules: [{ ...DEFAULT_BUILDER_SCHEDULE }] } })

/**
 * The full New goal page (prototype `newGoalPage`, #uc=newgoal): what you want done, when it is
 * done, one-off or recurring, its projects and optional jobs. The say line passes the draft
 * in navigation state to keep the original message out of the URL.
 */
export function NewGoalPage({ workspace }: { workspace: ManagerSummary }) {
  return <NewGoalForm key={workspace.id} workspace={workspace} />
}

function NewGoalForm({ workspace }: { workspace: ManagerSummary }) {
  const { state } = useLocation()
  const [params] = useSearchParams()
  const draft = (state as Partial<NewGoalDraftState> | null)?.goalDraft
  const navigate = useNavigate()
  const phone = useNewViewPhone()
  const updateManager = useUpdateManager(workspace.id)
  const firstMessage = useGoalFirstMessage(workspace.id, 'new-goal')
  const { data: projectList } = useProjects()
  const projects = useMemo(() => {
    const names = new Map((projectList?.projects ?? []).map((project) => [project.id, project.name]))
    return workspace.connectedProjectIds.map((id) => ({ id, name: names.get(id) ?? id }))
  }, [projectList, workspace.connectedProjectIds])

  const [title, setTitle] = useState(typeof draft?.title === 'string' ? draft.title.replace(/\s+/g, ' ') : params.get('title') ?? '')
  const [outcome, setOutcome] = useState('')
  const [kind, setKind] = useState<'once' | 'ongoing'>((draft?.kind ?? params.get('kind')) === 'ongoing' ? 'ongoing' : 'once')
  // Empty means every project of the workspace, as the data layer reads an absent list.
  const [picked, setPicked] = useState<string[]>([])
  const [jobs, setJobs] = useState<JobDraft[]>([])
  const [error, setError] = useState<string | null>(null)
  const [deliveredGoalId, setDeliveredGoalId] = useState<string | null>(null)
  const said = typeof draft?.purpose === 'string' ? draft.purpose : params.get('purpose') ?? ''

  const allPicked = picked.length === 0
  const updateJob = (index: number, patch: Partial<JobDraft>) => {
    setJobs((current) => current.map((job, at) => at === index ? { ...job, ...patch } : job))
  }
  const toggleProject = (id: string) =>
    setPicked((current) => {
      const base = current.length === 0 ? projects.map((project) => project.id) : current
      const next = base.includes(id) ? base.filter((candidate) => candidate !== id) : [...base, id]
      return next.length === projects.length ? [] : next
    })

  const create = async () => {
    const goalTitle = title.trim()
    if (!goalTitle) {
      setError('Describe the goal in a few words first.')
      return
    }
    const ready = jobs.filter((job) => job.prompt.trim())
    for (const { when } of ready) {
      if (when.k === 'every') continue
      const schedule = schedulesOf(when)
      const issue = scheduleTimingIssue(schedule, schedule.timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
      if (issue) {
        toast(issue, { tone: 'danger' })
        return
      }
    }
    try {
      const purpose = [said, outcome.trim() ? `Done when: ${outcome.trim()}` : ''].filter(Boolean).join('\n\n')
      const delivered = await firstMessage.start({
        input: {
          title: goalTitle,
          kind,
          ...(purpose ? { purpose: purpose.trim().length > 2000 ? purpose.trim().slice(0, 2000) : purpose } : {}),
          ...(allPicked ? {} : { projects: picked }),
        },
        text: said.trim() ? said : title,
        afterCreate: async (goal) => {
          if (!ready.length) return
          try {
            const existing = workspace.jobs.map(({ lastRunAt: _last, scheduledSince: _since, ...job }) => job)
            const before = new Set(existing.map((job) => job.id))
            const added = ready.map(({ prompt, when }) => ({
              name: routineName(prompt), prompt: prompt.trim(), enabled: true,
              ...(when.k === 'every' ? { everyMinutes: when.minutes } : jobSchedule(when)),
            }))
            const manager = await updateManager.mutateAsync({ jobs: [...existing, ...added] })
            let unlinked = 0
            for (const job of manager.jobs.filter((candidate) => !before.has(candidate.id))) {
              await linkRoutineToGoal(workspace.id, goal.id, { kind: 'manager-job', jobId: job.id }).catch(() => {
                unlinked += 1
              })
            }
            if (unlinked) toast(`Created the goal and its routines, but ${unlinked === 1 ? 'one routine' : `${unlinked} routines`} could not be attached to it; they serve the workspace.`, { tone: 'danger' })
          } catch (failure) {
            const why = failure instanceof Error ? ` ${failure.message}` : ''
            toast(`Created the goal, but its routines could not be added.${why}`, { tone: 'danger' })
          }
        },
      })
      if (delivered) setDeliveredGoalId(delivered.goalId)
    } catch (failure) {
      toast(failure instanceof Error ? failure.message : 'Could not create the goal.', { tone: 'danger' })
    }
  }

  if (deliveredGoalId) return <Navigate to={goalPath(workspace.id, deliveredGoalId)} />
  if (firstMessage.pending) {
    return (
      <GoalFirstMessageRecovery
        message={firstMessage.pending}
        busy={firstMessage.busy}
        onRetry={async () => {
          const delivered = await firstMessage.retry()
          if (delivered) setDeliveredGoalId(delivered.goalId)
        }}
      />
    )
  }

  const label = 'mb-1.5 mt-4 block text-meta font-semibold text-muted-foreground'
  const input = 'w-full rounded-lg border border-border bg-card px-3 py-2 text-ui outline-none focus:border-primary/55'
  const seg = (active: boolean) => cn('inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-meta', active ? 'bg-muted font-semibold text-foreground' : 'text-muted-foreground hover:text-foreground')

  return (
    <div data-slot="new-goal-form" className="flex flex-col">
      <p className="eyebrow text-soft-foreground">New goal · in {workspace.name}</p>
      <h2 className="mt-1 text-xl font-semibold">What do you want done?</h2>
      <p className="mt-1 text-ui text-muted-foreground">A goal gets its own chat, tasks and routines. Its manager plans the work and asks you when it needs to.</p>

      <label className={label} htmlFor="ng-title">Goal</label>
      <input
        id="ng-title"
        className={cn(input, error && 'border-danger')}
        value={title}
        maxLength={160}
        autoComplete="off"
        autoFocus
        placeholder="e.g. Make search faster"
        aria-invalid={error ? true : undefined}
        onChange={(event) => {
          setTitle(event.target.value)
          setError(null)
        }}
      />
      {error ? <p className="mt-1 text-meta text-danger">{error}</p> : null}

      <label className={label} htmlFor="ng-outcome">Done when <span className="font-normal text-soft-foreground">· optional</span></label>
      <textarea id="ng-outcome" rows={2} className={cn(input, 'resize-none')} value={outcome} onChange={(event) => setOutcome(event.target.value)} placeholder="e.g. Search answers in under 300 ms at p95 for a whole day" />

      <span className={label}>Kind</span>
      <div role="radiogroup" aria-label="Kind" className="inline-flex self-start rounded-lg border border-border p-0.5">
        <button type="button" role="radio" aria-checked={kind === 'once'} className={seg(kind === 'once')} onClick={() => setKind('once')}><TargetIcon className="size-3" aria-hidden="true" />One-off</button>
        <button
          type="button"
          role="radio"
          aria-checked={kind === 'ongoing'}
          className={seg(kind === 'ongoing')}
          onClick={() => {
            setKind('ongoing')
            if (!jobs.length) setJobs([newJob()])
          }}
        >
          <RepeatIcon className="size-3" aria-hidden="true" />Recurring
        </button>
      </div>

      <span className={label}>Projects {allPicked ? <span className="font-normal text-soft-foreground">· all of the workspace’s</span> : null}</span>
      <div className="flex flex-wrap gap-1.5">
        {projects.map((project) => {
          const on = allPicked || picked.includes(project.id)
          return (
            <button key={project.id} type="button" aria-pressed={on} onClick={() => toggleProject(project.id)} className={cn('rounded-full border px-2.5 py-1 font-mono text-meta', on ? 'border-primary/55 bg-primary/10 text-foreground' : 'border-border text-muted-foreground hover:bg-muted')}>
              {project.name}
            </button>
          )
        })}
      </div>

      <span className={label}>Routines <span className="font-normal text-soft-foreground">· optional{kind === 'ongoing' && !jobs.length ? ', but a recurring goal usually has one' : ''}</span></span>
      <div className="flex flex-col gap-1.5">
        {jobs.map((job, index) => (
          <div key={index} className="flex min-w-0 flex-col gap-2 rounded-xl border border-border p-3">
            <div className="flex items-center gap-2">
              <input
                aria-label="What the manager does each time"
                className={cn(input, 'h-9 min-w-0 py-1')}
                value={job.prompt}
                placeholder="what the manager does each time, e.g. check dependencies for advisories"
                onChange={(event) => updateJob(index, { prompt: event.target.value })}
              />
              <Button variant="ghost" size="icon-sm" aria-label="Remove this routine" onClick={() => setJobs((current) => current.filter((_, at) => at !== index))}>
                <XIcon aria-hidden="true" />
              </Button>
            </div>
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-1.5 text-meta text-muted-foreground hover:text-foreground [&::-webkit-details-marker]:hidden">
                <ChevronRightIcon aria-hidden="true" className="size-3 shrink-0 group-open:rotate-90" />
                {whenText(job.when)}
              </summary>
              <div className="mt-2 border-t border-border pt-3">
                <RoutineWhen value={job.when} ask onChange={(when) => updateJob(index, { when })} />
              </div>
            </details>
          </div>
        ))}
        <button type="button" className="inline-flex items-center gap-1 self-start text-meta text-muted-foreground hover:text-foreground" onClick={() => setJobs((current) => [...current, newJob()])}>
          <PlusIcon className="size-3" aria-hidden="true" />Add a routine
        </button>
      </div>

      <div className="mt-6 flex items-center gap-2">
        <Button onClick={() => void create()} disabled={firstMessage.busy} data-slot="ng-create">Create goal</Button>
        <Button variant="ghost" onClick={() => navigate(workspaceHomePath(workspace.id, phone))}>Cancel</Button>
      </div>
    </div>
  )
}
