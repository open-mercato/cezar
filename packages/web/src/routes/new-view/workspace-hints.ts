/**
 * Hints under the workspace page's say line (prototype `hint-say`, AI-SORTING.md § 2): loose work
 * that clusters, a goal that grew a second topic, and an "Other work" goal whose items cluster.
 * The candidates come from a cheap pass with no AI: shared title words within a project. Naming
 * is heuristic too (the shared words); the prototype's AI naming step is a later refinement.
 */
import type { TaskState } from '@/lib/task-state'

export type HintKind = 'loose' | 'split' | 'other'

export interface HintItem {
  /** `projectId/runId`. */
  key: string
  projectId: string
  runId: string
  title: string
  projectName: string
  createdAt: string
  state: TaskState
  /** The goal it sits in now; `undefined` = no goal. */
  goalId?: string
  /** Pull request number this task is tied to, when known from run metadata. */
  prNumber?: number
}

export interface HintGoal {
  id: string
  title: string
}

export interface Hint {
  /** `kind:from:keys`, stable while the item set is. */
  id: string
  kind: HintKind
  /** The goal the items leave (Quick tasks, the split goal, Other work); `undefined` = no goal. */
  from?: HintGoal
  /** The new goal's name. */
  title: string
  text: string
  why: string[]
  items: HintItem[]
}

export const QUICK_TASKS = 'Quick tasks'
export const OTHER_WORK = 'Other work'
/** AI-SORTING § 2: only clusters of 3+ items are proposed. */
const MIN_CLUSTER = 3
/** A split leaves at least this much work behind, or it is a rename, not a second topic. */
const MIN_LEFT = 2

// Words that say what was done (activity verbs & review/fix boilerplate), never what a topic is about.
const STOP = new Set(
  ('a an and or but the of to in on for from with by at as is are be it its into onto our my your this that these those ' +
    'when after before then than so not no all any some via per vs out up off over under about again more less ' +
    'add adds added fix fixes fixed fixing make makes update updates updating updated use try improve support handle allow change changes move remove ' +
    'refactor implement implementing implemented create write rewrite draft bump new get set run running check checks checking look task tasks work pr prs pull issue ' +
    'review reviews reviewed reviewing rereview follow followup test tests testing tested qa retry retrying retried rebase rebasing rebased ' +
    'merge merging merged address addressing addressed finding findings post posted posting approve approved approval request requested ' +
    'comment comments autofix autofixing auto rerun rerunning assess assessing verify verifying polish polishing repost reposting ping ' +
    'resolve resolving conflict conflicts clean cleanup continue continuing commit commits branch self re').split(' '),
)

/** Matches a PR number explicitly referenced in a task title (`PR #2463`, `#2463`, `/pull/2463`, or leading `2463: …`). */
const TITLE_PR_RE = /(?:\/pull\/\d+|\bpr\s*#?\s*\d+\b|#\d{2,}\b|^\s*\d{3,6}\s*[:\-–—])/i

/** True when a task is tied to a pull request (either via metadata or its title). */
export function isPrTiedItem(item: Pick<HintItem, 'title' | 'prNumber'>): boolean {
  return item.prNumber !== undefined || TITLE_PR_RE.test(item.title)
}

/**
 * Strip commit hashes (`at c07881ab8`, hex SHAs), PR numbers (`#2463`, `PR 2463`, `2463:`), and
 * hyphenated activity compounds before comparing topic words.
 */
function stripNonTopicNoise(title: string): string {
  return title
    // Commit hashes: `at c07881ab8` or any standalone 7–40 char hex hash containing both a digit and a–f letter.
    .replace(/\bat\s+[0-9a-f]{7,40}\b/gi, ' ')
    .replace(/\b(?=[0-9a-f]{7,40}\b)(?=.*\d)(?=.*[a-f])[0-9a-f]{7,40}\b/gi, ' ')
    // Pull request references and leading PR numbers.
    .replace(/\/pull\/\d+/gi, ' ')
    .replace(/\bpr\s*#?\s*\d+\b/gi, ' ')
    .replace(/#\d+\b/g, ' ')
    .replace(/^\s*\d{2,6}\s*[:\-–—]\s*/, ' ')
    // Hyphenated activity phrases (never a topic).
    .replace(/\b(?:re-?review(?:s|ed|ing)?|follow-?ups?|re-?runs?|request-changes|self-?review|auto-?review|auto-?fix(?:ing|ed)?)\b/gi, ' ')
}

/** The topic words of a title, lower-cased and lightly stemmed, with how each was written first. */
export function titleWords(title: string): Map<string, string> {
  const words = new Map<string, string>()
  for (const raw of stripNonTopicNoise(title).split(/[^\p{L}\p{N}]+/u)) {
    if (!raw || /^\d+$/.test(raw)) continue
    const low = raw.toLowerCase()
    if (low.length < 2 || STOP.has(low)) continue
    const stem = low.length > 3 && low.endsWith('s') && !low.endsWith('ss') ? low.slice(0, -1) : low
    if (STOP.has(stem)) continue
    if (!words.has(stem)) words.set(stem, raw)
  }
  return words
}

interface Cluster {
  items: HintItem[]
  /** Stems every item shares, in the order the first title has them. */
  shared: string[]
}

/**
 * Greedy clusters of 3+ items sharing title words. One shared word is enough within one project
 * ("search" across three storefront tasks); across projects it takes two.
 */
export function clusterItems(items: readonly HintItem[], min = MIN_CLUSTER): Array<Cluster & { topic: string }> {
  const words = new Map(items.map((item) => [item.key, titleWords(item.title)]))
  const byWord = new Map<string, HintItem[]>()
  for (const item of items) for (const stem of words.get(item.key)!.keys()) byWord.set(stem, [...(byWord.get(stem) ?? []), item])

  const sharedOf = (members: readonly HintItem[]) => {
    const [first, ...rest] = members
    if (!first) return []
    return [...words.get(first.key)!.keys()].filter((stem) => rest.every((item) => words.get(item.key)!.has(stem)))
  }
  const fits = (members: readonly HintItem[], shared: readonly string[]) =>
    members.length >= min && (shared.length >= 2 || (shared.length === 1 && new Set(members.map((item) => item.projectId)).size === 1))

  const candidates = [...byWord.values()]
    // In a long list, a word nearly every item has is the list's own theme, not a cluster.
    .filter((members) => members.length >= min && (items.length < 8 || members.length <= items.length * 0.8))
    .map((members) => ({ members, shared: sharedOf(members) }))
    .sort((a, b) => b.members.length * b.shared.length - a.members.length * a.shared.length || b.members.length - a.members.length)

  const used = new Set<string>()
  const out: Array<Cluster & { topic: string }> = []
  for (const candidate of candidates) {
    const members = candidate.members.filter((item) => !used.has(item.key))
    const shared = sharedOf(members)
    if (!fits(members, shared)) continue
    for (const item of members) used.add(item.key)
    const first = words.get(members[0]!.key)!
    const topic = shared.map((stem) => {
      const written = first.get(stem)!
      return written.length > 1 && written === written.toUpperCase() ? written : written.toLowerCase()
    }).join(' ')
    out.push({ items: members, shared, topic })
  }
  return out
}

const WORDS = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten']
const word = (n: number) => WORDS[n] ?? String(n)
const Word = (n: number) => {
  const w = word(n)
  return w.charAt(0).toUpperCase() + w.slice(1)
}
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

export const hintKey = (kind: HintKind, from: string | undefined, keys: readonly string[]) => `${kind}:${from ?? ''}:${[...keys].sort().join(',')}`

function reasons(cluster: Cluster & { topic: string }, kind: HintKind, from: HintGoal | undefined): string[] {
  const { items, topic } = cluster
  const n = items.length
  const out = [`All ${word(n)} titles mention “${topic}”.`]
  const projects = [...new Set(items.map((item) => item.projectName))]
  out.push(projects.length === 1 ? `All ${word(n)} are in ${projects[0]}.` : `They are in ${projects.join(' and ')}.`)
  const days = new Set(items.map((item) => item.createdAt.slice(0, 10))).size
  out.push(days > 1 ? `You started them on ${word(days)} different days: the topic keeps coming back.` : 'You started them on the same day.')
  const failed = items.filter((item) => item.state === 'failed').length
  const running = items.filter((item) => item.state === 'in_progress' || item.state === 'queued').length
  if (failed || running) {
    out.push(capital([failed ? `${word(failed)} failed` : '', running ? `${word(running)} ${running === 1 ? 'is' : 'are'} still going` : ''].filter(Boolean).join(' and ')) + '.')
  }
  if (kind === 'loose') out.push(from ? `They sit in ${from.title}, which is for small one-off work.` : 'None of them belongs to a goal yet.')
  else if (kind === 'split') out.push(`None of their titles shares a word with “${from?.title ?? ''}”, so they read as a second topic.`)
  else out.push(`They landed in “${from?.title ?? OTHER_WORK}” because no goal fit; together they look like one.`)
  return out
}

function hintOf(cluster: Cluster & { topic: string }, kind: HintKind, from: HintGoal | undefined): Hint {
  const n = cluster.items.length
  const text = kind === 'loose'
    ? from ? `${Word(n)} quick tasks are about “${cluster.topic}”.` : `${Word(n)} tasks without a goal are about “${cluster.topic}”.`
    : kind === 'split'
      ? `“${from?.title ?? ''}” has grown a second topic: ${cluster.topic}.`
      : `“${from?.title ?? OTHER_WORK}” has ${word(n)} tasks about ${cluster.topic}.`
  return {
    id: hintKey(kind, from?.id, cluster.items.map((item) => item.key)),
    kind,
    ...(from ? { from } : {}),
    title: capital(cluster.topic),
    text,
    why: reasons(cluster, kind, from),
    items: cluster.items,
  }
}

/**
 * Every hint for a workspace: loose work first (no goal, then Quick tasks), then second topics,
 * then "Other work". `goals` are the workspace's open goals with their items.
 */
export function findHints(loose: readonly HintItem[], goals: ReadonlyArray<{ goal: HintGoal; items: readonly HintItem[] }>): Hint[] {
  const hints: Hint[] = []
  for (const cluster of clusterItems(loose)) hints.push(hintOf(cluster, 'loose', undefined))
  for (const { goal, items } of goals) {
    const name = goal.title.trim().toLowerCase()
    if (name === QUICK_TASKS.toLowerCase()) {
      for (const cluster of clusterItems(items)) hints.push(hintOf(cluster, 'loose', goal))
    } else if (name === OTHER_WORK.toLowerCase()) {
      for (const cluster of clusterItems(items)) hints.push(hintOf(cluster, 'other', goal))
    } else if (items.length >= MIN_CLUSTER + MIN_LEFT) {
      const own = titleWords(goal.title)
      // Tasks tied to a PR stay with the goal that owns that PR and are never proposed for a split away from it.
      const splittable = items.filter((item) => !isPrTiedItem(item))
      for (const cluster of clusterItems(splittable)) {
        if (items.length - cluster.items.length < MIN_LEFT) continue
        if (cluster.shared.some((stem) => own.has(stem))) continue
        hints.push(hintOf(cluster, 'split', goal))
      }
    }
  }
  return hints
}

// ---- dismissals --------------------------------------------------------------------------------

/**
 * A dismissed hint never comes back for the same items: its item set is kept on the workspace
 * record (`hints.dismissed`, #2599), and a later candidate that is the same set or part of it stays
 * hidden. This browser's older localStorage copy is read once, moved to the record, then removed.
 */
const LEGACY_KEY = (workspaceId: string) => `cez-new-view-hints-dismissed:${workspaceId}`
export const DISMISSED_MAX = 200

const isKeySet = (set: unknown): set is string[] => Array.isArray(set) && set.every((key) => typeof key === 'string')

/** The dismissals an earlier build kept in this browser; `[]` when none or unreadable. */
export function readLegacyDismissed(workspaceId: string): string[][] {
  try {
    const raw = localStorage.getItem(LEGACY_KEY(workspaceId))
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter(isKeySet) : []
  } catch {
    return []
  }
}

export function hasLegacyDismissed(workspaceId: string): boolean {
  try {
    return localStorage.getItem(LEGACY_KEY(workspaceId)) !== null
  } catch {
    return false
  }
}

export function clearLegacyDismissed(workspaceId: string): void {
  try {
    localStorage.removeItem(LEGACY_KEY(workspaceId))
  } catch {
    // Private mode: nothing was kept either.
  }
}

/** Every set once, oldest first, capped at the record's limit (the newest kept). */
export function mergeDismissed(...lists: ReadonlyArray<readonly string[][]>): string[][] {
  const seen = new Set<string>()
  const out: string[][] = []
  for (const set of lists.flat()) {
    const id = JSON.stringify([...set].sort())
    if (seen.has(id)) continue
    seen.add(id)
    out.push([...set])
  }
  return out.slice(-DISMISSED_MAX)
}

export function isDismissed(hint: Pick<Hint, 'items'>, dismissed: readonly string[][]): boolean {
  return dismissed.some((set) => hint.items.every((item) => set.includes(item.key)))
}
