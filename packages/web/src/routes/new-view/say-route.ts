/**
 * The workspace page's say line (spec 2026-11-26-manager-workspace § 4): what the user typed comes
 * back as a goal, a routine or a one-off task to confirm, or goes to the workspace's manager as a
 * question. Rules first, as the prototype's `sayRoute`/`saySpec`; the manager may classify later.
 */

export type SayKind = 'goal' | 'routine' | 'task' | 'ask'

export interface GoalSpec {
  title: string
  kind: 'once' | 'ongoing'
}

export interface RoutineSpec {
  name: string
  /** What the manager does each run: the job's prompt. */
  prompt: string
  everyMinutes: number
  /** One line: "Every night", "Every 2 hours". */
  when: string
}

export interface TaskSpec {
  title: string
  projectId: string | null
  workflow: string
}

export type SaySpec =
  | { kind: 'goal'; goal: GoalSpec }
  | { kind: 'routine'; routine: RoutineSpec }
  | { kind: 'task'; task: TaskSpec }
  | { kind: 'ask' }

/** What the suggestions read from a goal: its summary's counts. */
export interface SuggestionGoal {
  title: string
  kind: 'once' | 'ongoing'
  status: 'active' | 'paused' | 'done'
  activeTaskCount: number
  waitingTaskCount: number
  routineCount: number
  projects?: readonly string[]
}

// A goal is named as the user wrote it; lowercasing "Keep the docs current" mid-sentence reads wrong.
const named = (title: string) => `“${title}”`

/**
 * The say line's chips, from the workspace's own state (prototype `SAY_EX`: a question about a goal,
 * a routine, upkeep in a repository). A workspace with no goals yet gets none: nothing to point at.
 * `skip` names goals that are not the user's own (the Quick tasks catch-all).
 */
export function saySuggestions(goals: readonly SuggestionGoal[], projects: readonly SayProject[], skip: readonly string[] = []): string[] {
  const live = goals.filter((goal) => goal.status !== 'done' && !skip.includes(goal.title))
  if (live.length === 0) return []
  const out: string[] = []
  const busiest = [...live].sort((a, b) => b.waitingTaskCount + b.activeTaskCount - (a.waitingTaskCount + a.activeTaskCount))[0]
  if (busiest && busiest.waitingTaskCount + busiest.activeTaskCount > 0) out.push(`What is blocking ${named(busiest.title)}?`)
  const unwatched = live.find((goal) => goal.kind === 'ongoing' && goal.routineCount === 0)
  if (unwatched) out.push(`Check on ${named(unwatched.title)} every morning`)
  const idle = live.find((goal) => goal.kind === 'once' && goal.activeTaskCount + goal.waitingTaskCount === 0 && goal !== busiest)
  if (idle) out.push(`How is ${named(idle.title)} going?`)
  const repoId = live.flatMap((goal) => goal.projects ?? [])[0]
  const repo = projects.find((project) => project.id === repoId) ?? projects[0]
  if (repo) out.push(`Keep dependencies up to date in ${repo.name} every night`)
  return out.slice(0, 4)
}

/** The intervals a routine's Adjust offers; a manager job runs on an interval, not a clock time. */
export const INTERVALS: readonly { minutes: number; label: string }[] = [
  { minutes: 60, label: 'Every hour' },
  { minutes: 240, label: 'Every 4 hours' },
  { minutes: 1440, label: 'Every day' },
  { minutes: 10_080, label: 'Every week' },
]

const ROUTINE = /\b(every|each|nightly|daily|weekly|hourly|weekdays?)\b/
const EVENT = /^(when|whenever)\b/

/** Which card the text comes back as. A rule ("always…", "never…") and a setup request go to the manager. */
export function sayKind(text: string): SayKind {
  const t = text.trim()
  const s = t.toLowerCase()
  if (/\?$/.test(t) || /^(what|why|how|is|are|did|does|do|can|who|where|which|any)\b/.test(s)) return 'ask'
  if (/\b(add|connect|watch|include)\b/.test(s) && /\b(repo|repository|project)\b/.test(s)) return 'ask'
  if (/^(always|never|don['’]?t|do not)\b/i.test(t)) return 'ask'
  // A manager job runs on an interval; "when a PR opens" is an automation the manager sets up.
  if (EVENT.test(s)) return 'ask'
  if (ROUTINE.test(s)) return 'routine'
  if (/^(fix|bump|rename|update|upgrade|remove|delete|add|revert|backport|rebase)\b/.test(s) && t.split(/\s+/).length <= 9) return 'task'
  return 'goal'
}

export function tidyTitle(text: string): string {
  const s = text.trim().replace(/[.!?]+$/, '')
  const title = s.charAt(0).toUpperCase() + s.slice(1)
  return title.length > 70 ? `${title.slice(0, 69)}…` : title
}

/** The interval a manager job can run on, from "every night", "hourly", "every 3 hours"… */
export function scheduleFromText(text: string): { everyMinutes: number; when: string } {
  const s = text.toLowerCase()
  const hours = /every (\d+) hours?/.exec(s)
  if (hours) {
    const n = Math.max(1, Math.min(168, Number(hours[1])))
    return { everyMinutes: n * 60, when: `Every ${n} hour${n === 1 ? '' : 's'}` }
  }
  if (/hourly|every hour/.test(s)) return { everyMinutes: 60, when: 'Every hour' }
  if (/weekly|every (week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)/.test(s)) return { everyMinutes: 10_080, when: 'Every week' }
  if (/night|nightly/.test(s)) return { everyMinutes: 1440, when: 'Every night' }
  return { everyMinutes: 1440, when: 'Every day' }
}

const SCHEDULE_WORDS = /\b(every (\d+ hours?|night|day|morning|hour|weekday|week|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|nightly|daily|hourly|weekly|on weekdays)\b/gi

/** The routine's name: the text without its schedule ("Keep dependencies up to date"). */
export function routineName(text: string): string {
  const stripped = text.replace(SCHEDULE_WORDS, '').replace(/\s+/g, ' ').trim()
  const name = tidyTitle(stripped || text)
  return name.length > 80 ? `${name.slice(0, 79)}…` : name
}

export interface SayProject {
  id: string
  name: string
}

/** A project the text names, else the first of the workspace's projects. */
export function projectIn(projects: readonly SayProject[], text: string): string | null {
  const s = text.toLowerCase()
  const named = projects.find((project) => s.includes(project.name.toLowerCase()))
  return (named ?? projects[0])?.id ?? null
}

export function saySpec(text: string, kind: SayKind, projects: readonly SayProject[]): SaySpec {
  const t = text.trim()
  if (kind === 'goal') return { kind, goal: { title: tidyTitle(t), kind: /^(keep|always)\b/i.test(t) ? 'ongoing' : 'once' } }
  if (kind === 'task') return { kind, task: { title: tidyTitle(t), projectId: projectIn(projects, t), workflow: 'quick-task' } }
  if (kind === 'routine') {
    const { everyMinutes, when } = scheduleFromText(t)
    // The prompt is what the manager runs each time, so it keeps every word; only the name is a title.
    return { kind, routine: { name: routineName(t), prompt: t.charAt(0).toUpperCase() + t.slice(1), everyMinutes, when } }
  }
  return { kind: 'ask' }
}
