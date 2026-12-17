/**
 * For you (item-a18b49, spec 2026-12-10-for-you): Decide (only what the user can answer), Try it
 * (work ready to check) and Since you looked (a read-only digest). The badge is Decide + Try it.
 */
import {
  type AttentionItem,
  type AttentionOverride,
  type GoalSummary,
  type GoalTaskEntry,
  type ManagerSummary,
  type RunIndexEntry,
} from '@open-mercato/cezar-api-client'

import { taskState } from '@/lib/task-state'
import { isHidden, itemTarget } from '@/routes/now/now-triage-model'

import type { BranchNeed } from './goal/goal-branch-action'
import { branchesNeedingYou, goalTasksOf } from './goal-branch-needs'
import { goalTaskPath, newViewTaskPath } from './paths'
import { placeOf, placeTasks, type TaskPlace, type WorkspaceIndex } from './workspace-index'

type Index = Pick<WorkspaceIndex, 'workspaces' | 'goals' | 'checklistTasks'>
type Attention = { items: readonly AttentionItem[]; overrides?: readonly AttentionOverride[] } | undefined

export interface DecideCard {
  kind: 'card'
  key: string
  item: AttentionItem
  place: TaskPlace
  /** Open asks of the same goal past the first three, behind "+N more in <goal>" on the last shown row. */
  more: number
}

/** A branch of a goal whose next step is the user's (`branchNeed`, or a task waiting on them). */
export interface DecideBranch {
  kind: 'branch'
  key: string
  workspace: ManagerSummary
  goal: GoalSummary
  /** The task the row opens: a review waiting on the user, else the branch's own task. */
  task: GoalTaskEntry
  need: BranchNeed | 'waiting'
  more: number
}

export type DecideRow = DecideCard | DecideBranch

export type GoalTryIt = NonNullable<GoalTaskEntry['tryIt']>

/** A goal task the manager asked the user to try (R3: `taskRefs[].tryIt`). */
export interface TryRow {
  key: string
  workspace: ManagerSummary
  goal: GoalSummary
  task: GoalTaskEntry
  tryIt: GoalTryIt
}

export interface HandledRow {
  key: string
  kind: 'failure' | 'running'
  title: string
  workspace: ManagerSummary | undefined
  href: string | undefined
  /** One line: "Retrying on its own", "Running", "Queued". */
  label: string
  retrying: boolean
}

export interface DigestRow {
  key: string
  kind: 'merged' | 'done' | 'goal'
  title: string
  at: string
  workspace: ManagerSummary
  /** The goal it belongs to, when not the workspace itself. */
  ref: string | undefined
}

/** A local Looks good / Not yet, kept until the server's own verdict arrives. */
export interface LocalVerdict {
  verdict: 'good' | 'not-yet'
  /** The `tryIt.at` it answered: a newer `tryIt` asks again. */
  tryAt: string
}

/** Only these kinds are the user's to answer; `message` is news, and a failure needs the manager's say-so. */
export function isDecideItem(item: AttentionItem): boolean {
  if (item.settled) return false
  if (item.kind === 'message') return false
  if (item.kind === 'failed') return item.failureCall?.call === 'needs-you'
  return true
}

const branchTime = (task: GoalTaskEntry) => task.awaitingAnswerSince ?? task.lastActivityAt
const rowTime = (row: DecideRow) => (row.kind === 'card' ? row.item.since : branchTime(row.task))

function visible(attention: Attention, pendingQuestions: ReadonlySet<string>): AttentionItem[] {
  return (attention?.items ?? []).filter((item) => !isHidden(itemTarget(item), attention?.overrides, pendingQuestions))
}

const runKey = (projectId: string, runId: string) => `${projectId}/${runId}`

/**
 * Routine tasks whose goal rows are all settled (item-e188be): their task-level card would contradict
 * them. A row still waiting (a failed post) keeps the task's card, now that no checklist row shows it.
 */
function routineSpokenRuns(index: Index): Set<string> {
  const rows = new Map<string, NonNullable<GoalSummary['routineItems']>>()
  for (const goals of index.goals.values()) {
    for (const goal of goals) {
      if (goal.status === 'done') continue
      for (const item of goal.routineItems ?? []) {
        if (!item.task) continue
        const key = runKey(item.task.projectId, item.task.runId)
        rows.set(key, [...rows.get(key) ?? [], item])
      }
    }
  }
  return new Set([...rows].flatMap(([key, items]) => (items.every((item) => item.state === 'done') ? [key] : [])))
}

/** Decide's cards, and the runs they already ask about. */
function decideCards(index: Index, attention: Attention, pendingQuestions: ReadonlySet<string>): { cards: DecideCard[]; runs: Set<string> } {
  const spoken = routineSpokenRuns(index)
  const items = visible(attention, pendingQuestions).filter(isDecideItem)
    .filter((item) => item.managerId || !item.projectId || !item.runId || !spoken.has(runKey(item.projectId, item.runId)))
  const places = placeTasks(items.flatMap((item) => (item.projectId && item.runId ? [{ projectId: item.projectId, id: item.runId }] : [])), index)
  const byId = new Map(index.workspaces.map((workspace) => [workspace.id, workspace]))
  const cards = items.map((item): DecideCard => {
    if (item.managerId) {
      const goal = item.goalId ? index.goals.get(item.managerId)?.find((entry) => entry.id === item.goalId) : undefined
      return { kind: 'card', key: item.key, item, place: { workspace: byId.get(item.managerId), goal }, more: 0 }
    }
    const place = item.projectId && item.runId ? placeOf(places, item.projectId, item.runId) : { workspace: undefined, goal: undefined }
    return { kind: 'card', key: item.key, item, place, more: 0 }
  })
  return { cards, runs: new Set(items.flatMap((item) => (item.runId ? [item.runId] : []))) }
}

/**
 * The goals' branches that need the user. A run a card or a Try it row already asks about stays
 * out: its question, approval, review or try is the one ask.
 */
function decideBranches(index: Index, asked: ReadonlySet<string>): DecideBranch[] {
  return index.workspaces.flatMap((workspace) => (index.goals.get(workspace.id) ?? []).flatMap((goal) => {
    if (goal.status === 'done') return []
    return branchesNeedingYou(goalTasksOf(index, workspace.id, goal.id))
      .filter(({ row, task }) => !asked.has(task.runId) && !asked.has(row.task.runId))
      // A branch the manager asked the user to try is the manager's to carry on, PR included.
      .filter(({ task, need }) => !(need === 'create-pr' && task.tryIt))
      .map(({ task, need }): DecideBranch => ({
        kind: 'branch', key: `${workspace.id}/${goal.id}/${task.projectId}/${task.runId}`, workspace, goal, task, need, more: 0,
      }))
  }))
}

const goalKey = (row: DecideRow): string | undefined => {
  if (row.kind === 'branch') return `${row.workspace.id}/${row.goal.id}`
  return row.place.workspace && row.place.goal ? `${row.place.workspace.id}/${row.place.goal.id}` : undefined
}

/** Per goal, Decide shows this many rows; the rest sit behind "+N more in <goal>". */
export const DECIDE_PER_GOAL = 3

/** Every open ask is its own row (answer in place); past three per goal, the third row carries the rest. */
export function capPerGoal(rows: readonly DecideRow[]): DecideRow[] {
  const shown = new Map<string, DecideRow[]>()
  const out: DecideRow[] = []
  for (const row of rows) {
    const key = goalKey(row)
    const kept = key ? shown.get(key) ?? [] : []
    if (key && kept.length >= DECIDE_PER_GOAL) {
      kept[kept.length - 1]!.more += 1
      continue
    }
    const copy = { ...row, more: 0 }
    if (key) shown.set(key, [...kept, copy])
    out.push(copy)
  }
  return out
}

export const tryVerdictKey = (workspaceId: string, goalId: string, projectId: string, runId: string) => `${workspaceId}/${goalId}/${projectId}/${runId}`

/** Answered when the server or this browser holds a verdict on the CURRENT `tryIt`. */
function answered(task: GoalTaskEntry, tryIt: GoalTryIt, local: LocalVerdict | undefined): boolean {
  if (task.tryVerdict && task.tryVerdict.at >= tryIt.at) return true
  return local !== undefined && local.tryAt === tryIt.at
}

function tryRows(index: Index, carded: ReadonlySet<string>, local: Readonly<Record<string, LocalVerdict>>): TryRow[] {
  return index.workspaces.flatMap((workspace) => (index.goals.get(workspace.id) ?? []).flatMap((goal) => {
    if (goal.status === 'done') return []
    return goalTasksOf(index, workspace.id, goal.id).flatMap((task): TryRow[] => {
      const tryIt = task.tryIt
      if (!tryIt || task.archived) return []
      const key = tryVerdictKey(workspace.id, goal.id, task.projectId, task.runId)
      if (answered(task, tryIt, local[key])) return []
      // Never twice: a Decide card on the same task keeps it out while it is open.
      if (carded.has(task.runId)) return []
      return [{ key, workspace, goal, task, tryIt }]
    })
  })).sort((a, b) => a.tryIt.at.localeCompare(b.tryIt.at))
}

export interface ForYouRows {
  decide: DecideRow[]
  tryIt: TryRow[]
}

/** The two acting sections; the badge is their length, so it always equals the rows. */
export function forYouRows(
  index: Index,
  attention: Attention,
  pendingQuestions: ReadonlySet<string> = new Set(),
  local: Readonly<Record<string, LocalVerdict>> = {},
): ForYouRows {
  const { cards, runs } = decideCards(index, attention, pendingQuestions)
  const tryIt = tryRows(index, runs, local)
  const branches = decideBranches(index, new Set([...runs, ...tryIt.map((row) => row.task.runId)]))
  // Oldest first, so the goal's first open ask leads its row.
  const decide = [...cards, ...branches].sort((a, b) => rowTime(a).localeCompare(rowTime(b)))
  return { decide: capPerGoal(decide), tryIt }
}

export const forYouCount = (rows: ForYouRows): number => rows.decide.length + rows.tryIt.length

const LIVE = new Set(['in_progress', 'queued'])

/** Not here on purpose, one step away: failures the manager handles and work still running. */
export function handledRows(
  index: Index,
  attention: Attention,
  runs: readonly RunIndexEntry[],
  pendingQuestions: ReadonlySet<string> = new Set(),
): HandledRow[] {
  const failures = visible(attention, pendingQuestions).filter((item) => item.kind === 'failed' && !item.settled && item.failureCall?.call !== 'needs-you')
  const live = runs.filter((run) => !run.archived && LIVE.has(taskState(run)))
  const places = placeTasks([
    ...failures.flatMap((item) => (item.projectId && item.runId ? [{ projectId: item.projectId, id: item.runId }] : [])),
    ...live,
  ], index)
  const byId = new Map(index.workspaces.map((workspace) => [workspace.id, workspace]))
  const failed = failures.map((item): HandledRow => {
    const retrying = item.failureCall?.call === 'retrying'
    const workspace = item.managerId ? byId.get(item.managerId) : item.projectId && item.runId ? placeOf(places, item.projectId, item.runId).workspace : undefined
    return {
      key: item.key, kind: 'failure', title: item.title, workspace, retrying,
      href: item.projectId && item.runId ? newViewTaskPath(item.projectId, item.runId) : undefined,
      label: retrying ? 'Retrying on its own' : 'Failed · the manager has it',
    }
  })
  const running = live.flatMap((run): HandledRow[] => {
    const { workspace } = placeOf(places, run.projectId, run.id)
    if (!workspace) return []
    return [{
      key: `${run.projectId}/${run.id}`, kind: 'running', title: run.titleSummary ?? run.title, workspace, retrying: false,
      href: newViewTaskPath(run.projectId, run.id), label: taskState(run) === 'queued' ? 'Queued' : 'Running',
    }]
  })
  return [...failed, ...running]
}

const after = (at: string | undefined, since: string): at is string => Boolean(at) && Date.parse(at!) > Date.parse(since)

/** Since you looked: what finished or merged after `since`, newest first. Read only; never counted. */
export function digestRows(index: Index, runs: readonly RunIndexEntry[], since: string): DigestRow[] {
  const out: DigestRow[] = []
  const places = placeTasks(runs, index)
  for (const run of runs) {
    const { workspace, goal } = placeOf(places, run.projectId, run.id)
    if (!workspace) continue
    const title = run.titleSummary ?? run.title
    if (run.prEnded?.state === 'merged' && after(run.prEnded.at, since)) {
      out.push({ key: `run:${run.projectId}/${run.id}`, kind: 'merged', title: `Merged #${run.prEnded.number} · ${title}`, at: run.prEnded.at, workspace, ref: goal?.title })
    } else if (taskState(run) === 'done' && after(run.finishedAt, since)) {
      out.push({ key: `run:${run.projectId}/${run.id}`, kind: 'done', title, at: run.finishedAt, workspace, ref: goal?.title })
    } else continue
  }
  for (const workspace of index.workspaces) {
    for (const goal of index.goals.get(workspace.id) ?? []) {
      if (goal.status === 'done' && after(goal.doneAt, since)) {
        out.push({ key: `goal:${workspace.id}/${goal.id}`, kind: 'goal', title: `Goal done: ${goal.title}`, at: goal.doneAt, workspace, ref: undefined })
      }
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at))
}

/** The one button's target: an http(s) URL opens in a new tab. */
export const isExternalTarget = (target: string) => /^https?:\/\//i.test(target)

/** The branch beside its goal's chat: on its Preview tab for anything but an external URL (R3). */
export function tryHref(row: Pick<TryRow, 'workspace' | 'goal' | 'task' | 'tryIt'>): { external: boolean; to: string } {
  const { workspace, goal, task, tryIt } = row
  return isExternalTarget(tryIt.target)
    ? { external: true, to: tryIt.target }
    : { external: false, to: goalTaskPath(workspace.id, goal.id, task.projectId, task.runId, 'preview') }
}

/** Where a Decide branch row opens: the task beside its goal's chat. */
export const branchHref = (row: Pick<DecideBranch, 'workspace' | 'goal' | 'task'>) =>
  goalTaskPath(row.workspace.id, row.goal.id, row.task.projectId, row.task.runId)

const WORDS = ['', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve']
/** The prototype's `word()`: numbers up to twelve read as words. */
export const word = (n: number, lower = false): string => {
  const text = WORDS[n] ?? String(n)
  return lower ? text.toLowerCase() : text
}

/** "Not here, handled without you: one failure the manager is retrying · ten tasks running or queued". */
export function handledSummary(rows: readonly HandledRow[]): string {
  const retrying = rows.filter((row) => row.kind === 'failure' && row.retrying).length
  const failing = rows.filter((row) => row.kind === 'failure' && !row.retrying).length
  const running = rows.filter((row) => row.kind === 'running').length
  const parts = [
    retrying ? `${word(retrying, true)} ${retrying === 1 ? 'failure' : 'failures'} the manager is retrying` : '',
    failing ? `${word(failing, true)} ${failing === 1 ? 'failure' : 'failures'} the manager is looking into` : '',
    running ? `${word(running, true)} ${running === 1 ? 'task' : 'tasks'} running or queued` : '',
  ].filter(Boolean)
  return parts.join(' · ')
}
