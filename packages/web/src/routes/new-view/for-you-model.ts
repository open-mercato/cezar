/**
 * For you (item-a18b49, spec 2026-12-10-for-you): Decide (only what the user can answer), Try it
 * (work ready to check) and Since you looked (a read-only digest). The badge is Decide + Try it.
 */
import {
  parseQuestionKey,
  type AttentionItem,
  type AttentionOverride,
  type GoalChecklistTryIt,
  type GoalChecklistUserItem,
  type GoalSummary,
  type ManagerSummary,
  type RunIndexEntry,
} from '@open-mercato/cezar-api-client'

import { taskState } from '@/lib/task-state'
import { isHidden, itemTarget } from '@/routes/now/now-triage-model'

import { goalPath, newViewTaskPath } from './paths'
import { openTodoGroups, type TodoRow } from './todos-model'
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

export interface DecideItem {
  kind: 'item'
  key: string
  row: TodoRow
  more: number
}

export type DecideRow = DecideCard | DecideItem

export interface TryRow {
  key: string
  workspace: ManagerSummary
  goal: GoalSummary
  item: GoalChecklistUserItem
  tryIt: GoalChecklistTryIt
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

/** The message a card stands for, so a checklist item raised from it is not listed twice. */
function cardMessageId(item: AttentionItem): string | undefined {
  if (item.actionId) return item.actionId
  const source = item.questionKey ? parseQuestionKey(item.questionKey) : null
  return source?.kind === 'manager' ? source.messageId : undefined
}

const itemAddedAt = (row: TodoRow) => row.goal.checklist?.mine?.find((entry) => entry.id === row.item.id)?.addedAt ?? ''
const rowTime = (row: DecideRow) => (row.kind === 'card' ? row.item.since : itemAddedAt(row.row))

function visible(attention: Attention, pendingQuestions: ReadonlySet<string>): AttentionItem[] {
  return (attention?.items ?? []).filter((item) => !isHidden(itemTarget(item), attention?.overrides, pendingQuestions))
}

interface DecideAll {
  rows: DecideRow[]
  messages: Set<string>
  runs: Set<string>
}

const runKey = (projectId: string, runId: string) => `${projectId}/${runId}`

/**
 * Routine tasks the goal's own rows speak for (item-e188be): every row settled, or a row that waits on
 * the user with no card of its own (a failed post). Their task-level card would repeat or contradict it.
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
  return new Set([...rows].flatMap(([key, items]) =>
    items.every((item) => item.state === 'done') || items.some((item) => item.needsYou && item.state !== 'done') ? [key] : []))
}

function decideAll(index: Index, attention: Attention, pendingQuestions: ReadonlySet<string>): DecideAll {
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
  const messages = new Set(items.flatMap((item) => cardMessageId(item) ?? []))
  const runs = new Set(items.flatMap((item) => (item.runId ? [item.runId] : [])))
  const covered = ({ item }: TodoRow) => {
    if (item.fromMessageId && messages.has(item.fromMessageId)) return true
    const run = item.work?.worker?.runId ?? item.task?.runId
    return run !== undefined && runs.has(run)
  }
  const rows = openTodoGroups(index)
    .flatMap((group) => group.goals.flatMap((goal) => goal.rows))
    .filter((row) => row.needsYou && !covered(row))
    .map((row): DecideItem => ({ kind: 'item', key: row.key, row, more: 0 }))
  for (const row of rows) {
    if (row.row.item.fromMessageId) messages.add(row.row.item.fromMessageId)
    const run = row.row.item.work?.worker?.runId ?? row.row.item.task?.runId
    if (run) runs.add(run)
  }
  // Oldest first, so the goal's first open ask leads its row; a row with no time keeps its place on top.
  return { rows: [...cards, ...rows].sort((a, b) => rowTime(a).localeCompare(rowTime(b))), messages, runs }
}

const goalKey = (row: DecideRow): string | undefined => {
  if (row.kind === 'item') return `${row.row.workspace.id}/${row.row.goal.id}`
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

export const tryVerdictKey = (workspaceId: string, goalId: string, itemId: string) => `${workspaceId}/${goalId}/${itemId}`

/** Answered when the server or this browser holds a verdict on the CURRENT `tryIt`. */
function answered(item: GoalChecklistUserItem, tryIt: GoalChecklistTryIt, local: LocalVerdict | undefined): boolean {
  if (item.tryVerdict && item.tryVerdict.at >= tryIt.at) return true
  return local !== undefined && local.tryAt === tryIt.at
}

function tryRows(index: Index, decide: DecideAll, local: Readonly<Record<string, LocalVerdict>>): TryRow[] {
  const decided = new Set(decide.rows.flatMap((row) => (row.kind === 'item' ? [row.key] : [])))
  return index.workspaces.flatMap((workspace) => (index.goals.get(workspace.id) ?? []).flatMap((goal) => {
    if (goal.status === 'done') return []
    return (goal.checklist?.mine ?? []).flatMap((item): TryRow[] => {
      const tryIt = item.tryIt
      if (!tryIt || item.done) return []
      const key = tryVerdictKey(workspace.id, goal.id, item.id)
      if (answered(item, tryIt, local[key])) return []
      // Never twice: a Decide card or row that covers it keeps it out while it is open.
      if (decided.has(key)) return []
      if (item.fromMessageId && decide.messages.has(item.fromMessageId)) return []
      if (item.task?.runId && decide.runs.has(item.task.runId)) return []
      return [{ key, workspace, goal, item, tryIt }]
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
  const all = decideAll(index, attention, pendingQuestions)
  return { decide: capPerGoal(all.rows), tryIt: tryRows(index, all, local) }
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
  const seenRuns = new Set<string>()
  for (const run of runs) {
    const { workspace, goal } = placeOf(places, run.projectId, run.id)
    if (!workspace) continue
    const title = run.titleSummary ?? run.title
    if (run.prEnded?.state === 'merged' && after(run.prEnded.at, since)) {
      out.push({ key: `run:${run.projectId}/${run.id}`, kind: 'merged', title: `Merged #${run.prEnded.number} · ${title}`, at: run.prEnded.at, workspace, ref: goal?.title })
    } else if (taskState(run) === 'done' && after(run.finishedAt, since)) {
      out.push({ key: `run:${run.projectId}/${run.id}`, kind: 'done', title, at: run.finishedAt, workspace, ref: goal?.title })
    } else continue
    seenRuns.add(run.id)
  }
  for (const workspace of index.workspaces) {
    for (const goal of index.goals.get(workspace.id) ?? []) {
      if (goal.status === 'done' && after(goal.doneAt, since)) {
        out.push({ key: `goal:${workspace.id}/${goal.id}`, kind: 'goal', title: `Goal done: ${goal.title}`, at: goal.doneAt, workspace, ref: undefined })
      }
      for (const item of goal.checklist?.mine ?? []) {
        if (!item.done || !after(item.doneAt, since)) continue
        // A task's own finish already says it.
        if (item.task?.runId && seenRuns.has(item.task.runId)) continue
        out.push({ key: `item:${workspace.id}/${goal.id}/${item.id}`, kind: 'done', title: item.title, at: item.doneAt, workspace, ref: goal.title })
      }
    }
  }
  return out.sort((a, b) => b.at.localeCompare(a.at))
}

/** The goal with the Try it item selected, as its checklist row opens. */
export const tryGoalHref = (row: TryRow) => `${goalPath(row.workspace.id, row.goal.id)}?item=${encodeURIComponent(row.item.id)}`

/** The one button's target: an http(s) URL opens in a new tab, anything else is an in-app path. */
export const isExternalTarget = (target: string) => /^https?:\/\//i.test(target)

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
