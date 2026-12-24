import type { ReferenceStatus, RunIndexEntry, RunsIndexResponse, RunsIndexTab, TaskState } from '@open-mercato/cezar-api-client'

import { runTitle } from '@/lib/task-groups'
import { taskState } from '@/lib/task-state'
import { taskReference } from '@/lib/tasks-table'

/**
 * The global All tasks view's pure half (design all-tasks-design.html, Variant A "Same list,
 * wider scope"). The server filters, pages and counts; this file folds a page back into the
 * dispatch trees the list draws, and decides which trees open on their own.
 */

export const ALL_TASKS_TABS = [
  { id: 'all', label: 'All' },
  { id: 'needs', label: 'Needs you' },
  { id: 'running', label: 'Running' },
  { id: 'queued', label: 'Queued' },
  { id: 'failed', label: 'Failed' },
  { id: 'code', label: 'Code changes' },
] as const satisfies readonly { id: RunsIndexTab; label: string }[]

export const isAllTasksTab = (value: string | null): value is RunsIndexTab =>
  ALL_TASKS_TABS.some((tab) => tab.id === value)

export const runKey = (run: Pick<RunIndexEntry, 'projectId' | 'id'>) => `${run.projectId}/${run.id}`

/** Milliseconds for an ISO time, so offsets and precision compare by instant, not by text. */
const at = (iso: string) => {
  const ms = Date.parse(iso)
  return Number.isFinite(ms) ? ms : 0
}

export interface TaskNode {
  run: RunIndexEntry
  state: TaskState
  key: string
  /** Every descendant, oldest first, each with its depth under this row (1 = direct child). */
  children: { run: RunIndexEntry; state: TaskState; depth: number }[]
  /** The newest activity across the tree, which is what the list and its days order by. */
  lastAt: string
  /** A search or a narrowing tab matched a child: the tree opens on its own. */
  forcedOpen: boolean
  /** The children that matched, shown alone when the tree opened on its own. */
  childHits: { run: RunIndexEntry; state: TaskState; depth: number }[]
}

const TAB_STATES: Record<Exclude<RunsIndexTab, 'code'>, readonly TaskState[] | null> = {
  all: null,
  needs: ['waiting_on_you', 'failed'],
  running: ['in_progress'],
  queued: ['queued'],
  failed: ['failed'],
}

export function matchesTab(state: TaskState, tab: Exclude<RunsIndexTab, 'code'>): boolean {
  const states = TAB_STATES[tab]
  return !states || states.includes(state)
}

/** The server's search rule (`runs-index-query.ts`): title, goal, project, branch and `#PR`. */
export function matchesSearch(run: RunIndexEntry, q: string, projectName?: string): boolean {
  const needle = q.trim().toLowerCase().replace(/^#/, '')
  if (!needle) return true
  const pr = taskReference(run)
  const fields = [runTitle(run), run.title, run.goal?.title, run.workspace?.name, projectName, run.projectId, run.branch, pr?.kind === 'PR' ? `#${pr.number} ${pr.number}` : run.prNumber !== undefined ? `#${run.prNumber}` : undefined]
  return fields.some((field) => field?.toLowerCase().includes(needle))
}

/**
 * A page arrives as parents each followed by their descendants. Fold it back into trees: a run
 * whose dispatch parent is on the page hangs off that parent's top-level ancestor.
 */
export function buildTaskNodes(
  runs: readonly RunIndexEntry[],
  { tab, q, projectNames }: { tab: RunsIndexTab; q: string; projectNames: ReadonlyMap<string, string> },
): TaskNode[] {
  const byKey = new Map(runs.map((run) => [runKey(run), run]))
  const ancestry = (run: RunIndexEntry): { top: string; depth: number } | undefined => {
    let current = run
    let depth = 0
    let top: string | undefined
    const seen = new Set<string>()
    for (;;) {
      const parentId = current.dispatch?.parentRunId
      const parentKey = parentId ? `${current.projectId}/${parentId}` : undefined
      const parent = parentKey ? byKey.get(parentKey) : undefined
      if (!parent || seen.has(parentKey!)) return top ? { top, depth } : undefined
      seen.add(parentKey!)
      top = parentKey
      depth += 1
      current = parent
    }
  }
  const nodes = new Map<string, TaskNode>()
  const pending: { top: string; child: TaskNode['children'][number] }[] = []
  for (const run of runs) {
    const key = runKey(run)
    if (nodes.has(key)) continue
    const lineage = ancestry(run)
    const state = taskState(run)
    if (lineage) pending.push({ top: lineage.top, child: { run, state, depth: lineage.depth } })
    else nodes.set(key, { run, state, key, children: [], lastAt: run.lastActivityAt, forcedOpen: false, childHits: [] })
  }
  for (const { top, child } of pending) {
    const node = nodes.get(top)
    if (!node || node.children.some((existing) => runKey(existing.run) === runKey(child.run))) continue
    node.children.push(child)
    if (at(child.run.lastActivityAt) > at(node.lastAt)) node.lastAt = child.run.lastActivityAt
  }
  const narrowing = tab !== 'all' && tab !== 'code'
  for (const node of nodes.values()) {
    node.children.sort((a, b) => at(a.run.lastActivityAt) - at(b.run.lastActivityAt))
    if (!narrowing && !q.trim()) continue
    const stateTab = tab === 'code' ? 'all' : tab
    node.childHits = node.children.filter((child) => matchesTab(child.state, stateTab) && matchesSearch(child.run, q, projectNames.get(child.run.projectId)))
    const selfHit = matchesTab(node.state, stateTab) && matchesSearch(node.run, q, projectNames.get(node.run.projectId))
    node.forcedOpen = node.childHits.length > 0 && (!selfHit || Boolean(q.trim()) || narrowing)
  }
  return [...nodes.values()].sort((a, b) => at(b.lastAt) - at(a.lastAt) || b.key.localeCompare(a.key))
}

/** "Needs you" rows: waiting on the user, or failed. */
export const needsYou = (state: TaskState) => state === 'waiting_on_you' || state === 'failed'

/** The strip lifts a tree when its lead or any dispatch child needs the user. */
export const treeNeedsYou = (node: Pick<TaskNode, 'state' | 'children'>) =>
  needsYou(node.state) || node.children.some((child) => needsYou(child.state))

/** Today, Yesterday, a weekday within the week, else a date (design `dayLabel`). */
export function dayLabel(at: string, now: Date = new Date()): string {
  const date = new Date(at)
  if (!Number.isFinite(date.getTime())) return 'Date unavailable'
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  const days = Math.round((start(now) - start(date)) / 86_400_000)
  if (days <= 0) return 'Today'
  if (days === 1) return 'Yesterday'
  if (days < 7) return date.toLocaleDateString('en-GB', { weekday: 'long' })
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
}

/** One day heading and its rows, in list order. */
export function groupByDay<T>(items: readonly T[], at: (item: T) => string, now?: Date): { day: string; items: T[] }[] {
  const out: { day: string; items: T[] }[] = []
  for (const item of items) {
    const day = dayLabel(at(item), now)
    const last = out.at(-1)
    if (last?.day === day) last.items.push(item)
    else out.push({ day, items: [item] })
  }
  return out
}

export type PrState = 'open' | 'review' | 'changes' | 'merged' | 'closed'
export type CiState = 'passing' | 'failing' | 'pending'

export const PR_STATE_TEXT: Record<PrState, string> = { open: 'Open', review: 'In review', changes: 'Changes requested', merged: 'Merged', closed: 'Closed' }

/** The forge's reference status, folded into the five states the Code changes tab shows. */
export function prStateOf(status: ReferenceStatus | undefined): PrState | undefined {
  switch (status) {
    case undefined:
      return undefined
    case 'merged':
      return 'merged'
    case 'closed':
      return 'closed'
    case 'review-required':
      return 'review'
    case 'changes-requested':
      return 'changes'
    case 'draft':
    case 'ready':
    case 'checks-pending':
    case 'checks-failing':
      return 'open'
    default:
      return undefined
  }
}

/** The CI rollup the index cached for a PR, else what its status already implies. */
export function ciStateOf(checks: CiState | undefined, status: ReferenceStatus | undefined): CiState | undefined {
  if (checks) return checks
  if (status === 'checks-failing') return 'failing'
  if (status === 'checks-pending') return 'pending'
  return undefined
}

export interface CodeChange {
  run: RunIndexEntry
  number?: number
  url?: string
  pr?: PrState
  ci?: CiState
}

type Statuses = RunsIndexResponse['referenceStatuses']

/**
 * One Code changes row per PR (or branch with changes); the server already deduplicated PRs.
 * `taskReference` with the project's repo applies the #854/#819 checks, so a number that names
 * another repository's PR never gets this project's status.
 */
export function codeChangeOf(run: RunIndexEntry, statuses: Statuses, repoBase?: string): CodeChange {
  const reference = taskReference(run, repoBase)
  const number = reference?.kind === 'PR' ? reference.number : undefined
  if (number === undefined) return { run }
  // Lowercased, as the server and `namesNumberElsewhere` compare repositories.
  const elsewhere = Boolean(repoBase && reference?.url && !reference.url.toLowerCase().startsWith(`${repoBase.replace(/\/+$/, '').toLowerCase()}/`))
  const known = elsewhere ? undefined : statuses[run.projectId]
  const status = known?.prs[number]
  const pr = prStateOf(status) ?? (run.prEnded ? undefined : 'open')
  const ci = pr === 'merged' || pr === 'closed' ? undefined : ciStateOf(known?.prChecks?.[number], status)
  return { run, number, ...(reference?.url ? { url: reference.url } : {}), ...(pr ? { pr } : {}), ...(ci ? { ci } : {}) }
}

/** Every page's statuses in one map. The first page is the freshest (`refreshAllTasks` refetches
 *  it first), so a later page only adds what it does not know. */
export function mergeStatuses(pages: readonly Pick<RunsIndexResponse, 'referenceStatuses'>[]): Statuses {
  const out: Statuses = {}
  for (const page of pages) {
    for (const [projectId, entry] of Object.entries(page.referenceStatuses)) {
      const into = out[projectId] ?? { prs: {}, issues: {} }
      out[projectId] = {
        prs: { ...entry.prs, ...into.prs },
        issues: { ...entry.issues, ...into.issues },
        ...(into.prChecks || entry.prChecks ? { prChecks: { ...entry.prChecks, ...into.prChecks } } : {}),
      }
    }
  }
  return out
}

/** Agent and model for a running row and the peek panel: the account's name, else the runner. */
export function agentLine(run: Pick<RunIndexEntry, 'agentProfileName' | 'runner' | 'actualModel' | 'model'>): string | undefined {
  // A server older than this cockpit may still send the legacy `claude-cli` id.
  const runner: string | undefined = (run.runner as string | undefined) === 'claude-cli' ? 'claude' : run.runner
  const agent = run.agentProfileName ?? (runner ? runner[0]!.toUpperCase() + runner.slice(1) : undefined)
  const model = run.actualModel ?? run.model
  return [agent, model].filter(Boolean).join(' · ') || undefined
}

/** The URL's list params: comma-separated ids, empty means none. */
export const csv = (value: string | null): string[] => (value ? value.split(',').filter(Boolean) : [])

/**
 * What a live row does now (prototype B `note`): its step for a running task, "Running checks" on a
 * check step; a queued task waits for a slot, with the count while every slot is taken.
 */
export function liveTaskNote(row: { run: RunIndexEntry; state: Extract<TaskState, 'in_progress' | 'queued'> }, slots?: RunsIndexResponse['slots']): string {
  if (row.state === 'queued') {
    return slots && slots.total > 0 && slots.busy >= slots.total ? `Waits for a free slot (${slots.busy} of ${slots.total} busy)` : 'Waits for a free slot'
  }
  if (row.run.activity === 'monitoring') return 'Watching checks'
  const step = row.run.currentStep
  if (step?.kind === 'check') return 'Running checks'
  const name = step && step.total > 1 ? step.name.trim() : ''
  if (name) return `${name[0]!.toUpperCase()}${name.slice(1)}`
  return 'Working'
}
