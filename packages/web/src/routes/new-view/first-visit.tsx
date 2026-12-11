import { CheckCircle2Icon, CheckIcon, ChevronDownIcon, ChevronUpIcon, GitPullRequestIcon, RepeatIcon, TargetIcon, TriangleAlertIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router'

import { useCreateManager } from '@/api/managers'
import { ReferenceChip } from '@/components/reference-chip'
import { ReferenceStatusProvider } from '@/components/reference-status'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  useApplySort,
  useDropSort,
  useSaveSort,
  useSetupAvailability,
  useSetupPlan,
  useSortJobEvents,
  useSortState,
  useStartSort,
  useUndoSetup,
  type MigrationProposal,
  type SetupPlanResponse,
  type SortItem,
  type SortJob,
} from '@/api/new-view-setup'
import type { SortFallback, TaskState } from '@open-mercato/cezar-api-client'

import { useNewViewPhone } from './new-view-shell'
import { OnboardingScreen, Spinner, StepRail } from './onboarding/frame'
import { goalPath, NEW_VIEW_HOME, NEW_VIEW_WELCOME, workspaceChatPath } from './paths'
import { SortAccountSelect, SortProgressStream } from './sort-progress'
import './sort-review.css'

/**
 * First visit of an existing user, in the bare layout: the migration sort (AI-SORTING.md § 1) puts
 * every task and routine in a goal for the user to review, then a finished state opens the
 * workspace. Nothing is deleted, moved or re-run; Classic keeps showing everything; `/w/setup` undoes it.
 */
export function NewViewFirstVisit() {
  const plan = useSetupPlan()
  const availability = useSetupAvailability()
  // Held here: applying flips the plan to `applied`, which would otherwise swap the finished state out.
  const [made, setMade] = useState<Made | null>(null)
  // Held here too: undo flips the plan back, which unmounts the screen that asked for it.
  const [undoNote, setUndoNote] = useState<string | null>(null)
  if (made) return <Applied made={made} />
  if (availability === 'off') {
    return (
      <OnboardingScreen slot="new-view-first-visit-off">
        <h2>Managers are off</h2>
        <p className="lead">First-visit setup arranges your work into workspaces, and workspaces are managers. This cezar runs with managers turned off, so there is nothing to set up here.</p>
        <div className="ob-acts">
          <Link className="btn btn-primary" to={NEW_VIEW_HOME}>Open my workspaces</Link>
        </div>
      </OnboardingScreen>
    )
  }
  if (plan.isPending) {
    return (
      <OnboardingScreen slot="new-view-first-visit">
        <p className="si-now" role="status"><Spinner />Looking at what is here…</p>
      </OnboardingScreen>
    )
  }
  if (!plan.data) {
    return (
      <OnboardingScreen slot="new-view-first-visit">
        <h2>Could not read what is here</h2>
        <p className="lead">{plan.error instanceof Error ? plan.error.message : 'The server did not answer.'}</p>
        <div className="ob-acts">
          <button type="button" className="btn btn-primary" onClick={() => void plan.refetch()}>Try again</button>
        </div>
      </OnboardingScreen>
    )
  }
  if (plan.data.status !== 'pending') return <SetupDone plan={plan.data} note={undoNote} onUndone={setUndoNote} />
  return <Sort plan={plan.data} note={undoNote} onApplied={setMade} />
}

const DOT: Record<TaskState, string> = {
  queued: 'd-off',
  in_progress: 'd-run',
  waiting_on_you: 'd-wait',
  done: 'd-done',
  failed: 'd-fail',
  cancelled: 'd-off',
  closed_after_inactivity: 'd-off',
}

const STATE_WORD: Record<TaskState, string> = {
  queued: 'queued',
  in_progress: 'running',
  waiting_on_you: 'waiting on you',
  done: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
  closed_after_inactivity: 'closed after inactivity',
}

const WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve']
const word = (n: number) => WORDS[n] ?? String(n)

function count(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

/** Honest rough time for the AI sort on the main model: four batches in parallel, plus one merge call. */
export function sortDurationLabel(itemCount: number): string {
  if (itemCount <= 100) return 'About 1–2 minutes'
  const calls = Math.ceil(itemCount / 100) + 1
  const low = Math.max(2, Math.floor(calls * 0.45))
  const high = Math.max(low + 1, Math.ceil(calls * 0.7))
  return `About ${low}–${high} minutes`
}

interface Made {
  workspaces: Array<{ managerId: string; name: string; goals: Array<{ key: string; title: string; kind: 'once' | 'ongoing'; tasks: number; routines: number }> }>
}

type Draft = Array<{ id: string; title: string; itemIds: string[] }>

const draftOf = (proposal: MigrationProposal): Draft => proposal.goals.map((g) => ({ id: g.id, title: g.title, itemIds: [...g.itemIds] }))

/** Moves one item into a goal (prototype `sort-move`). */
export function moveItem(draft: Draft, itemId: string, goalId: string): Draft {
  return draft.map((g) => ({ ...g, itemIds: g.id === goalId ? [...g.itemIds.filter((id) => id !== itemId), itemId] : g.itemIds.filter((id) => id !== itemId) }))
}

/** Folds one goal into another (prototype `sort-merge`). */
export function mergeGoal(draft: Draft, fromId: string, intoId: string): Draft {
  const from = draft.find((g) => g.id === fromId)
  if (!from || fromId === intoId) return draft
  return draft.filter((g) => g.id !== fromId).map((g) => (g.id === intoId ? { ...g, itemIds: [...g.itemIds, ...from.itemIds] } : g))
}

const FALLBACK_NOTE: Record<SortFallback, string> = {
  manual: 'A first guess by project. Rename, merge and move items into real goals; nothing is left out.',
  'no-agent': 'No agent is signed in, so cezar can’t propose goals with AI. This is a guess by project: rename, merge and move items into real goals; nothing is left out.',
  'no-answer': 'No AI answer is available here, so this is a guess by project. Rename, merge and move items into real goals; nothing is left out.',
  failed: 'The AI could not sort your work this time, so this is a guess by project. Rename, merge and move items into real goals; nothing is left out.',
  'below-threshold': 'The AI was not confident about any goal, so this is a guess by project. Rename, merge and move items into real goals; nothing is left out.',
}

/**
 * Migration sort (prototype `sortPage`, scenarios `sort-list`, `sort-unsure`, `sort-noai`): every
 * task and routine lands in a goal, the server keeps the review until it is applied, and "not sure"
 * marks what the AI guessed.
 */
function Sort({ plan, note, onApplied }: { plan: SetupPlanResponse; note: string | null; onApplied: (made: Made) => void }) {
  const state = useSortState()
  const startSort = useStartSort()
  const [error, setError] = useState('')
  const [pickedAccountId, setPickedAccountId] = useState<string | undefined>(undefined)
  const job = state.data?.job
  const isRunning = startSort.isPending || job?.status === 'running'
  useSortJobEvents(job?.status === 'running')

  async function start(mode: 'ai' | 'project', accountId?: string) {
    if (isRunning) return
    setError('')
    try {
      await startSort.mutateAsync(mode === 'ai' && accountId ? { mode, accountId } : mode)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not sort your work. Try again.')
    }
  }

  if (state.isPending) {
    return (
      <OnboardingScreen slot="new-view-first-visit">
        <p className="si-now" role="status"><Spinner />Looking at what is here…</p>
      </OnboardingScreen>
    )
  }
  if (!state.data) {
    return (
      <OnboardingScreen slot="new-view-first-visit">
        <h2>Could not read your work</h2>
        <p className="lead">{state.error instanceof Error ? state.error.message : 'The server did not answer.'}</p>
        <div className="ob-acts"><button type="button" className="btn btn-primary" onClick={() => void state.refetch()}>Try again</button></div>
      </OnboardingScreen>
    )
  }
  const { proposal, count: n, earlier, managers, ai } = state.data
  const accounts = ai.accounts ?? []
  const effectiveAccountId =
    (pickedAccountId && accounts.some((a) => a.id === pickedAccountId && a.available) ? pickedAccountId : undefined)
    ?? ai.selectedAccountId
    ?? accounts.find((a) => a.available)?.id
  const canTryAi = ai.available || Boolean(effectiveAccountId)

  if (isRunning) {
    const activeJob: SortJob = job ?? {
      status: 'running',
      startedAt: new Date().toISOString(),
      readUpto: 0,
      readTotal: n,
      parallel: 4,
      goals: [],
      recentTitles: [],
      notes: [],
    }
    return (
      <OnboardingScreen slot="new-view-first-visit">
        <div className="srt">
          <p className="kick">New view · your first visit</p>
          <h2>Reading your work…</h2>
          <SortProgressStream job={activeJob} footerNote="Nothing changes until you apply." />
        </div>
      </OnboardingScreen>
    )
  }

  // A failed AI sort never presents the by-project guess as the result: name the account and why, and offer retry.
  if (job?.status === 'failed' || (proposal && proposal.source === 'project' && proposal.fallback === 'failed')) {
    const failure = job?.failure ?? proposal?.failure
    const failedLabel = failure?.accountLabel
    const failedReason = failure?.reason ?? 'A previous sort attempt did not finish. Pick an account and try again.'
    return (
      <OnboardingScreen slot="sort-failed">
        <div className="srt">
          <p className="kick">New view · your first visit</p>
          <h2>Couldn’t sort your work with AI</h2>
          <p className="srt-note" data-slot="sort-failed-reason">
            <TriangleAlertIcon className="size-3.5" aria-hidden="true" />
            <span>
              {failedLabel ? <><strong>{failedLabel}</strong>: </> : null}
              {failedReason}
            </span>
          </p>
          {accounts.length > 0 ? (
            <SortAccountSelect
              accounts={accounts}
              selectedId={effectiveAccountId}
              onSelect={setPickedAccountId}
              disabled={isRunning}
            />
          ) : null}
          {error ? <p className="err" role="alert">{error}</p> : null}
          <div className="ob-acts">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void start('ai', effectiveAccountId)}
              disabled={isRunning || !canTryAi}
              data-slot="sort-retry"
            >
              Try again
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void start('project')}
              disabled={isRunning}
              data-slot="sort-manual"
            >
              Sort them myself (by project)
            </button>
          </div>
        </div>
      </OnboardingScreen>
    )
  }

  if (proposal) {
    return <SortReview key={proposal.createdAt} proposal={proposal} plan={plan} onApplied={onApplied} />
  }

  const history = managers ? `, plus ${managers === 1 ? 'one manager’s' : `${word(managers).toLowerCase()} managers’`} history` : ''
  const duration = sortDurationLabel(n)
  const blockedNote = !ai.available && accounts.some((a) => !a.available && a.unavailableReason)
    ? accounts.filter((a) => !a.available && a.unavailableReason).map((a) => `${a.label}: ${a.unavailableReason}`).join(' · ')
    : undefined
  return (
    <OnboardingScreen slot="new-view-first-visit">
      <div className="srt">
        <p className="kick">New view · your first visit</p>
        <h2>Sort your work into goals</h2>
        <p className="lead">
          {n
            ? `${count(n, 'task and routine', 'tasks and routines')} from before${history}. ${ai.available ? 'cezar can read them and propose goals, with each one in a goal.' : 'Each one goes into a goal.'} Nothing changes until you apply.`
            : `Nothing open or recent to sort${history}. Nothing changes until you apply.`}
        </p>
        {note ? <p className="fr-note" data-slot="setup-undo-note">{note}</p> : null}
        {!ai.available ? (
          <p className="srt-note" data-slot="sort-noai-note">
            <TriangleAlertIcon className="size-3.5" aria-hidden="true" />
            <span>
              {blockedNote
                ? `No agent account has capacity right now (${blockedNote}). `
                : `${ai.reason === 'no-answer' ? 'No AI answer is available here' : 'No agent is signed in'}, so cezar can’t propose goals with AI. `}
              It can start from a guess by project; rename, merge and move from there.
            </span>
          </p>
        ) : null}
        {error ? <p className="err" role="alert">{error}</p> : null}
        <div className="ob-acts">
          {ai.available ? (
            <>
              <button type="button" className="btn btn-primary" onClick={() => void start('ai', effectiveAccountId)} disabled={isRunning} data-slot="sort-go">Propose goals</button>
              <button type="button" className="btn btn-ghost" onClick={() => void start('project')} disabled={isRunning} data-slot="sort-manual">Sort them myself</button>
            </>
          ) : (
            <button type="button" className="btn btn-primary" onClick={() => void start('project')} disabled={isRunning} data-slot="sort-manual">Sort them myself</button>
          )}
        </div>
        {accounts.length > 0 ? (
          <SortAccountSelect
            accounts={accounts}
            selectedId={effectiveAccountId}
            onSelect={setPickedAccountId}
            disabled={isRunning}
          />
        ) : null}
        <p className="soft small">
          {ai.available ? `${duration}, using your main model so the goals reflect real outcomes. ` : ''}
          {earlier ? `The ${count(earlier, 'task')} finished more than a month ago go to Earlier work without being read.` : ''}
        </p>
      </div>
    </OnboardingScreen>
  )
}

function SortReview({ proposal, plan, onApplied }: { proposal: MigrationProposal; plan: SetupPlanResponse; onApplied: (made: Made) => void }) {
  const phone = useNewViewPhone()
  const save = useSaveSort()
  const drop = useDropSort()
  const apply = useApplySort()
  const createManager = useCreateManager()
  const [draft, setDraft] = useState<Draft>(() => draftOf(proposal))
  // "not sure" as the server last saw it; a move clears it at once, before the save answers.
  const [cleared, setCleared] = useState<ReadonlySet<string>>(new Set())
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(proposal.goals.length <= 2 ? proposal.goals.map((g) => g.id) : []))
  const [renaming, setRenaming] = useState<{ id: string; title: string } | null>(null)
  const [newGoal, setNewGoal] = useState('')
  const [error, setError] = useState('')
  const madeWorkspace = useRef<string | null>(null)
  const inFlight = useRef(false)
  const busy = apply.isPending || createManager.isPending || drop.isPending

  const items = useMemo(() => new Map(proposal.items.map((item) => [item.id, item])), [proposal.items])
  const goalMeta = new Map(proposal.goals.map((g) => [g.id, g]))
  const notSure = (id: string) => Boolean(items.get(id)?.notSure) && !cleared.has(id)
  const workspaceName = (managerId: string | null) => plan.workspaces.find((w) => w.managerId === managerId)?.name ?? 'All projects'
  const workspaces = new Set(proposal.goals.map((g) => g.managerId))

  function commit(next: Draft) {
    setDraft(next)
    setError('')
    save.mutate({ goals: next.map((g) => ({ id: g.id, title: g.title, itemIds: g.itemIds })) }, {
      onError: (cause) => setError(cause instanceof Error ? `Could not save that change: ${cause.message}` : 'Could not save that change.'),
    })
  }
  function move(itemId: string, goalId: string) {
    setCleared(new Set(cleared).add(itemId))
    setOpen(new Set(open).add(goalId))
    commit(moveItem(draft, itemId, goalId))
  }
  function rename() {
    if (!renaming) return
    const title = renaming.title.trim()
    setRenaming(null)
    if (title) commit(draft.map((g) => (g.id === renaming.id ? { ...g, title } : g)))
  }
  function addGoal() {
    const title = newGoal.trim()
    if (!title) return
    let n = draft.length + 1
    while (draft.some((g) => g.id === `n${n}`)) n++
    setNewGoal('')
    commit([...draft, { id: `n${n}`, title, itemIds: [] }])
  }
  const toggle = (id: string) => {
    const next = new Set(open)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setOpen(next)
  }

  async function accept() {
    if (inFlight.current) return
    inFlight.current = true
    setError('')
    try {
      // Apply reads the server's copy: save the latest edits first, and learn each goal's workspace.
      const saved = await save.mutateAsync({ goals: draft.map((g) => ({ id: g.id, title: g.title, itemIds: g.itemIds })) })
      // Work no workspace sees (and its older finished tasks) goes to a new "All projects" workspace.
      const seen = (projectId: string) => plan.workspaces.some((w) => w.managerId && (w.projects === 'all' || w.projects.includes(projectId)))
      const needsWorkspace = Boolean(saved?.items.some((i) => i.managerId === null)) || (proposal.earlier > 0 && plan.found.projects.some((p) => p.tasks > 0 && !seen(p.id)))
      let newWorkspaceId: string | undefined
      if (needsWorkspace) {
        // No manager yet (prototype `ob-tasks`): the one "All projects" workspace is made first, once.
        madeWorkspace.current ??= (await createManager.mutateAsync({ name: 'All projects', instructions: '', projects: 'all' })).id
        newWorkspaceId = madeWorkspace.current
      }
      const result = await apply.mutateAsync(newWorkspaceId)
      const byWorkspace = new Map<string, Made['workspaces'][number]>()
      for (const c of result.created) {
        const ws = byWorkspace.get(c.managerId) ?? { managerId: c.managerId, name: c.managerId === newWorkspaceId ? 'All projects' : workspaceName(c.managerId), goals: [] }
        ws.goals.push({ key: c.goalId, title: c.title, kind: c.kind, tasks: c.tasks, routines: c.routines })
        byWorkspace.set(c.managerId, ws)
      }
      onApplied({ workspaces: [...byWorkspace.values()] })
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not apply it. Try again.')
    } finally {
      inFlight.current = false
    }
  }

  const total = proposal.items.length
  const filled = draft.filter((g) => g.itemIds.length > 0)
  const nsCount = proposal.items.filter((i) => notSure(i.id)).length
  const sureGoals = proposal.goals.filter((g) => g.sure).length
  const fromAi = proposal.source === 'ai'
  const banner = !fromAi
    ? FALLBACK_NOTE[proposal.fallback ?? 'manual']
    : proposal.unsure
      ? `Only ${word(sureGoals).toLowerCase()} ${sureGoals === 1 ? 'goal was' : 'goals were'} clear. The rest are best guesses, marked “not sure”: move what doesn’t fit before you apply.`
      : ''

  return (
    <OnboardingScreen slot="new-view-first-visit">
      <div className="srt" data-slot="sort-review">
        <p className="kick">New view · your first visit</p>
        <h2>{fromAi ? `${word(filled.length)} goals from your work` : 'Sort your work into goals'}</h2>
        <p className="lead">
          All {total} sorted into {word(filled.length).toLowerCase()} {filled.length === 1 ? 'goal' : 'goals'}
          {nsCount ? ` · ${nsCount} marked not sure` : ''}
          {proposal.earlier ? ` · ${count(proposal.earlier, 'older one')} go${proposal.earlier === 1 ? 'es' : ''} to Earlier work` : ''}. Rename or merge a goal, or move an item.
        </p>
        {banner ? (
          <p className="srt-note" data-slot={fromAi ? 'sort-unsure-note' : 'sort-noai-note'}>
            <TriangleAlertIcon className="size-3.5" aria-hidden="true" />
            <span>{banner}</span>
          </p>
        ) : null}
        <div className="srt-add">
          <input
            className="inp"
            placeholder="New goal, e.g. Make search faster"
            value={newGoal}
            onChange={(e) => setNewGoal(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') addGoal()
            }}
            aria-label="New goal"
            data-slot="sort-new"
          />
          <button type="button" className="btn btn-ghost btn-sm" onClick={addGoal} data-slot="sort-new-add">Add goal</button>
        </div>
        {draft.map((g) => {
          const meta = goalMeta.get(g.id)
          const isOpen = open.has(g.id)
          const ns = g.itemIds.filter(notSure).length
          const isRenaming = renaming?.id === g.id
          return (
            <div key={g.id} className={`srt-g${isOpen ? ' open' : ''}`} data-slot={`sort-goal-${g.id}`}>
              <div className="srt-gr">
                {isRenaming ? (
                  <>
                    <span className="grow">
                      <input
                        className="inp"
                        autoFocus
                        value={renaming.title}
                        onChange={(e) => setRenaming({ id: g.id, title: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') rename()
                          if (e.key === 'Escape') setRenaming(null)
                        }}
                        aria-label="Goal name"
                        data-slot="sort-name"
                      />
                    </span>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={rename} data-slot="sort-ren-ok">Save</button>
                  </>
                ) : (
                  <>
                    <button type="button" className="srt-gh" onClick={() => toggle(g.id)} aria-expanded={isOpen} data-slot={`sort-open-${g.id}`}>
                      <TargetIcon className="size-3.5 soft" aria-hidden="true" />
                      <span className="grow">
                        <b>{g.title}</b>
                        <span className="soft small"> · {count(g.itemIds.length, 'item')}{ns ? ` · ${ns} not sure` : ''}{workspaces.size > 1 ? ` · in ${workspaceName(meta?.managerId ?? null)}` : ''}</span>
                        <span className="srt-why">{meta?.why ?? 'Added by you.'}</span>
                      </span>
                      {meta && !meta.sure ? <span className="rflag warn">Check this</span> : null}
                      {isOpen ? <ChevronUpIcon className="size-3.5 soft" aria-hidden="true" /> : <ChevronDownIcon className="size-3.5 soft" aria-hidden="true" />}
                    </button>
                    <span className="srt-tools">
                      <button type="button" className="tbtn" onClick={() => setRenaming({ id: g.id, title: g.title })} data-slot={`sort-ren-${g.id}`}>Rename</button>
                      {draft.length > 1 ? (
                        <Select
                          value=""
                          onValueChange={(to) => {
                            setOpen(new Set(open).add(to))
                            commit(mergeGoal(draft, g.id, to))
                          }}
                        >
                          <SelectTrigger size="sm" className="max-w-[140px] text-label" aria-label={`Merge ${g.title} into`} data-slot={`sort-merge-${g.id}`}>
                            <SelectValue placeholder="Merge into…" />
                          </SelectTrigger>
                          <SelectContent>
                            {draft.filter((x) => x.id !== g.id).map((x) => <SelectItem key={x.id} value={x.id}>{x.title}</SelectItem>)}
                          </SelectContent>
                        </Select>
                      ) : null}
                    </span>
                  </>
                )}
              </div>
              {isOpen ? (
                <div className="srt-b">
                  <ReferenceStatusProvider requests={g.itemIds.flatMap((id) => {
                    const item = items.get(id)
                    return item?.prNumber && item.projectId ? [{ projectId: item.projectId, kind: 'PR' as const, number: item.prNumber }] : []
                  })}>
                  {g.itemIds.map((id) => {
                    const item = items.get(id)
                    if (!item) return null
                    return <SortRow key={id} item={item} notSure={notSure(id)} goalId={g.id} goals={draft} onMove={(to) => move(id, to)} phone={phone} />
                  })}
                  </ReferenceStatusProvider>
                  {g.itemIds.length === 0 ? <p className="soft small">Nothing here yet: move items in from the other goals.</p> : null}
                </div>
              ) : null}
            </div>
          )
        })}
        {error ? <p className="err" role="alert">{error}</p> : null}
        <div className="ob-acts srt-acts">
          <button type="button" className="btn btn-primary" onClick={() => void accept()} disabled={busy} data-slot="sort-apply">
            {apply.isPending || createManager.isPending ? <Spinner /> : null}
            {fromAi ? 'Accept and apply' : 'Apply'}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => drop.mutate(undefined, { onError: (cause) => setError(cause instanceof Error ? cause.message : 'Could not start over.') })} disabled={busy} data-slot="sort-restart">
            Start over
          </button>
        </div>
        <p className="soft small">Applying creates the goals and puts each task and routine in its goal. Nothing is re-run, moved off your disk or deleted; undo it any time from More › First-visit setup.</p>
      </div>
    </OnboardingScreen>
  )
}

/** One task or routine: its state, where it is from, a quiet "not sure", and where to move it. */
function SortRow({ item, notSure, goalId, goals, onMove, phone }: { item: SortItem; notSure: boolean; goalId: string; goals: Draft; onMove: (goalId: string) => void; phone: boolean }) {
  const Icon = item.kind === 'routine' ? RepeatIcon : item.prNumber ? GitPullRequestIcon : CheckIcon
  return (
    <div className="srt-i" data-slot={`sort-item-${item.id}`}>
      {item.taskState ? <span className={`dot ${DOT[item.taskState]}`} title={STATE_WORD[item.taskState]} /> : <span className="dot d-off" title="routine" />}
      <Icon className="size-3 soft" aria-hidden="true" />
      <span className="grow srt-t">
        {item.title} <span className="soft small mono">{item.where}</span>
        {item.prNumber ? <> <ReferenceChip reference={{ kind: 'PR', number: item.prNumber }} taskTitle={item.title} compact {...(item.projectId ? { projectId: item.projectId } : {})} className="align-middle" /></> : null}
        {notSure ? <span className="srt-ns" title="The AI is not sure this belongs here; move it if it does not">not sure</span> : null}
      </span>
      <Select value={goalId} onValueChange={onMove}>
        <SelectTrigger size="sm" className={phone ? 'max-w-[140px] text-label' : 'max-w-[210px] text-label'} aria-label={`Move ${item.title}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {goals.map((g) => <SelectItem key={g.id} value={g.id}>{g.title}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )
}

const AUTO_OPEN_MS = 5_000

/** Finished state of the review: what was made, per workspace, then the first workspace opens. */
function Applied({ made }: { made: Made }) {
  const navigate = useNavigate()
  const [paused, setPaused] = useState(false)
  const first = made.workspaces[0]
  const openFirst = () => navigate(first ? workspaceChatPath(first.managerId) : NEW_VIEW_HOME, { replace: true })
  // The latest opener in a ref, so a parent render does not restart the countdown.
  const openRef = useRef(openFirst)
  openRef.current = openFirst
  const hasFirst = Boolean(first)
  useEffect(() => {
    if (paused || !hasFirst) return
    const timer = window.setTimeout(() => openRef.current(), AUTO_OPEN_MS)
    return () => window.clearTimeout(timer)
  }, [paused, hasFirst])
  const tick = <CheckCircle2Icon className="ic size-4" aria-hidden="true" />
  const goals = made.workspaces.reduce((n, w) => n + w.goals.length, 0)
  return (
    <OnboardingScreen slot="new-view-first-visit-done">
      <div onPointerDown={() => setPaused(true)}>
        <StepRail steps={[{ id: 'review', label: 'Review what cezar found', state: 'done' }, { id: 'ready', label: 'Ready', state: 'current' }]} />
        <h2>Set up from what was here</h2>
        <p className="lead">{count(made.workspaces.length, 'workspace')} with {count(goals, 'goal')}. Tasks, managers and automations were not changed; each routine runs exactly as before.</p>
        <div className="fr-done" data-slot="ob-made">
          {made.workspaces.map((w) => (
            <p key={w.managerId}>
              {tick}
              <span>
                <b>{w.name}</b>{w.goals.length ? ': ' : ' (no new goals)'}
                {w.goals.map((g, i) => <span key={g.key}>{i ? ', ' : ''}{g.title} <span className="soft">({[g.tasks ? count(g.tasks, 'task') : '', g.routines ? count(g.routines, 'routine') : ''].filter(Boolean).join(', ')})</span></span>)}
              </span>
            </p>
          ))}
        </div>
        <div className="ob-acts">
          <button type="button" className="btn btn-primary" onClick={openFirst} data-slot="ob-open">Open {first?.name ?? 'my workspaces'}</button>
        </div>
        <p className="soft small">{paused ? 'Take your time.' : 'Opening it in a moment…'} Undo it any time from More › First-visit setup.</p>
      </div>
    </OnboardingScreen>
  )
}

/** `/w/setup` after the answer: what setup made, and the way back (undo removes only those goals). */
function SetupDone({ plan, note, onUndone }: { plan: SetupPlanResponse; note: string | null; onUndone: (note: string) => void }) {
  const navigate = useNavigate()
  const undo = useUndoSetup()
  const [error, setError] = useState('')
  const when = useMemo(() => (plan.at ? new Date(plan.at).toLocaleString() : ''), [plan.at])
  const applied = plan.status === 'applied'
  const fresh = plan.status === 'fresh'
  async function runUndo() {
    setError('')
    try {
      onUndone(undoNoteFor(await undo.mutateAsync()))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not undo it. Try again.')
    }
  }
  const byWorkspace = plan.workspaces.filter((w) => w.managerId && plan.created.some((c) => c.managerId === w.managerId))
  return (
    <OnboardingScreen slot="new-view-setup-done">
      <p className="kick">New view · first-visit setup</p>
      <h2>{applied ? 'Set up from what was here' : fresh ? 'Started fresh' : 'Nothing to set up'}</h2>
      <p className="lead">
        {applied
          ? `${when ? `On ${when}, ` : ''}cezar made ${count(plan.created.length, 'goal')} from your open tasks and routines. Your tasks, managers and automations were not changed.`
          : fresh
            ? 'You started your first workspace from nothing, so cezar did not sort earlier work into goals.'
            : plan.status === 'new'
              ? 'There is no work here yet to arrange. Start your first workspace, and its goals and tasks gather there.'
              : 'Every open task and routine already belongs to a goal.'}
      </p>
      {applied && byWorkspace.length ? (
        <div className="fr-done">
          {byWorkspace.map((w) => (
            <p key={w.managerId}>
              <CheckCircle2Icon className="ic size-4" aria-hidden="true" />
              <span><b>{w.name}</b>: {plan.created.filter((c) => c.managerId === w.managerId).map((c, i) => (
                <span key={c.goalId}>{i ? ', ' : ''}<button type="button" className="linkbtn" onClick={() => navigate(goalPath(w.managerId!, c.goalId))}>{c.title ?? c.goalId}</button></span>
              ))}</span>
            </p>
          ))}
        </div>
      ) : null}
      {note ? <p className="fr-note" data-slot="setup-undo-note">{note}</p> : null}
      {error ? <p className="err" role="alert">{error}</p> : null}
      <div className="ob-acts">
        {plan.status === 'new' ? (
          <button type="button" className="btn btn-primary" onClick={() => navigate(NEW_VIEW_WELCOME)}>Start your first workspace</button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={() => navigate(NEW_VIEW_HOME)}>Open my workspaces</button>
        )}
        {applied || fresh ? (
          <button type="button" className="btn btn-ghost" disabled={undo.isPending} onClick={() => void runUndo()} data-slot="setup-undo">
            {undo.isPending ? <Spinner /> : null}
            {applied ? 'Undo the setup' : 'Sort my work into goals'}
          </button>
        ) : null}
      </div>
      {applied ? <p className="soft small">Undo removes only the goals setup made, and their links. Goals you made yourself or worked in since stay, and so does every workspace, including one setup made.</p> : null}
    </OnboardingScreen>
  )
}

/** What undo did, said on whichever screen the recomputed plan shows next. */
export function undoNoteFor(result: { status: string; removed: number; kept: number }): string {
  const again = result.status === 'pending' ? 'The review shows again.' : ''
  if (result.removed === 0 && result.kept === 0) return again || 'There was nothing to remove.'
  const parts = [`Removed ${count(result.removed, 'goal')}`]
  if (result.kept) parts.push(`kept ${result.kept} you had worked in`)
  return [`${parts.join('; ')}.`, again].filter(Boolean).join(' ')
}
