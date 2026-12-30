import {
  normalizeSchedule,
  runnerSchema,
  type AutomationDefinition,
  type AutomationDraftFilter,
  type AutomationEvent,
  type AutomationFilters,
  type AutomationKind,
  type AutomationSchedule,
  type AutomationTaskTag,
  type AutomationTemplate,
  type CreateAutomationInput,
  type PrepareInput,
  type Runner,
  type ScheduleEvery,
} from '@open-mercato/cezar-api-client'

import type { CliDefinition } from '@/lib/automation-cli'
import { DEFAULT_BUILDER_SCHEDULE } from '@/lib/schedule-builder'
import { QUICK_TASK, type TaskSource } from '@/lib/task-source'
import type { AutomationTemplateDraft } from '@/lib/automation-templates'

/**
 * The editor's form state (spec 2026-09-14-automations-redesign § UI/UX 4), typed on the
 * contract and kept FLAT so every field is one `setDraft` away. Two directions, both pure:
 * `fromDefinition` reads a stored automation into the form, `toBody` writes the form into the
 * request body `POST`/`PUT /automations` take — and `toBody(fromDefinition(x))` is `x` minus
 * what the server owns, which the tests pin.
 *
 * Both kinds' fields live side by side rather than in a union: flipping the segment keeps what
 * the user typed on the other side, so a mis-click costs nothing. `toBody` sends only the
 * active kind's keys (the server refuses a schedule with filters, spec § Data Model).
 */
export interface DraftFilters {
  /** Comma-separated as typed; split on the way out. */
  authors: string
  assignees: string
  anyLabels: string
  allLabels: string
  excludeLabels: string
  /** Required by the server for the four label events (`issue.*` and `pull_request.*`). */
  changedLabels: string
  /** GitHub logins the three review events narrow to — the reviewer, or the requested one. */
  reviewers: string
  /** Three-state draft PR filter (`include` is omitted on the wire for compatibility). */
  drafts: AutomationDraftFilter
  lookbackDays: number
  maxRecords: number
}

/** Shared editor kinds; each serializes only its own trigger. */
export type EditableAutomationKind = AutomationKind

export interface EditorDraft {
  name: string
  kind: EditableAutomationKind
  trackerTrigger?: AutomationDefinition['trackerTrigger']
  schedule: AutomationSchedule
  /** Additional triggers; the first retains the legacy draft field. */
  schedules?: AutomationSchedule[]
  /** A pinned IANA zone; absent = the machine's clock (spec 2026-12-15-cron-schedules). */
  timeZone?: string
  events: AutomationEvent[]
  intervalSeconds: number
  filters: DraftFilters
  prompt: string
  workflow: string
  /** A skill the runs execute, as `/new` sends one: a one-step inline chain. Wins over `workflow`. */
  skill: string | null
  /** Inline steps that are not a single skill (a stored plan, a CLI definition), carried through
   *  untouched until the picker replaces them. */
  customSteps: TaskSteps | null
  /** `null` = never touched: the project's default runner shows through the pill. */
  runner: Runner | null
  /** `null` = follow the project's account selection; otherwise an agent account id of `runner`. */
  account: string | null
  /** `null` = never touched; `''` = auto, explicitly. */
  model: string | null
  /** `null` = the selected Codex model's native default; omitted on the wire. */
  reasoningEffort: string | null
  autonomous: boolean
  dispatch: boolean
  maxSubtasks: number
  reviewChild: boolean
  /** `task.tags`: `{id, name}`, resolved at launch by id, then name (spec 2026-11-23-automation-task-tags). */
  tags: AutomationTaskTag[]
  enabled: boolean
  /** The prepare script (spec 2026-12-15-automation-prepare-scripts); `null` = agent only.
   *  Schedules only; `pins` are the server's and never travel back. */
  prepare: PrepareInput | null
  /** `task.checkout`/`task.allowForkHeads` (spec 2026-10-06-agentic-e2e-checks Phase 3). The editor
   *  has no control for them yet; they are carried so saving a PR-head verifier from the cockpit
   *  never silently turns it back into a base-branch one. */
  checkout?: 'base' | 'pr-head'
  allowForkHeads?: boolean
}

/** The twelve events the poller reconstructs (Q6: nothing else is offered). */
export const GITHUB_EVENTS: readonly AutomationEvent[] = [
  'pull_request.opened',
  'pull_request.ready_for_review',
  'issue.opened',
  'issue.labeled',
  'issue.unlabeled',
  'pull_request.labeled',
  'pull_request.unlabeled',
  'pull_request.reviewed',
  'pull_request.review_requested',
  'pull_request.rereview_requested',
  'pull_request.closed',
  'pull_request.merged',
]

type TaskSteps = NonNullable<AutomationDefinition['task']['steps']>

/** The one-step chain a picked skill runs as — `buildCreateRunBody`'s shape, verbatim. */
function skillSteps(skill: string): TaskSteps {
  return [{ id: 'task', name: skill, skill, prompt: '{{task}}' }]
}

/** A stored `steps` that IS a picked skill reads back as that skill; anything else stays custom. */
function skillOfSteps(steps: TaskSteps | undefined): string | null {
  const [only, ...rest] = steps ?? []
  // Only the shape a skill pick saves: a named step (a routine's own step) stays custom.
  if (!only || rest.length || !('skill' in only) || !only.skill || only.prompt !== '{{task}}' || only.skills?.length) return null
  return only.id === 'task' && (only.name === undefined || only.name === only.skill) ? only.skill : null
}

/** What the source pill shows: the skill, a non-default workflow, or nothing (quick-task). */
export function sourceOf(draft: Pick<EditorDraft, 'skill' | 'workflow'>): TaskSource | null {
  if (draft.skill) return { source: 'skill', ref: draft.skill }
  return draft.workflow && draft.workflow !== QUICK_TASK ? { source: 'workflow', ref: draft.workflow } : null
}

/** The draft keys a source-pill pick sets. */
export function pickSource(source: TaskSource | null): Pick<EditorDraft, 'skill' | 'workflow' | 'customSteps'> {
  if (source?.source === 'skill') return { skill: source.ref, workflow: QUICK_TASK, customSteps: null }
  return { skill: null, workflow: source?.ref ?? QUICK_TASK, customSteps: null }
}

export const POLL_MINUTES = [2, 5, 10, 15, 30, 60] as const
export const DISPATCH_SUBTASK_OPTIONS = [1, 2, 4, 6, 8] as const

export const DEFAULT_FILTERS: DraftFilters = {
  authors: '',
  assignees: '',
  anyLabels: '',
  allLabels: '',
  excludeLabels: '',
  changedLabels: '',
  reviewers: '',
  drafts: 'include',
  lookbackDays: 7,
  maxRecords: 25,
}

/** A fresh form starts paused with a schedule of every day at 09:00. */
export function newDraft(): EditorDraft {
  return {
    name: '',
    kind: 'schedule',
    schedule: { ...DEFAULT_BUILDER_SCHEDULE },
    events: ['issue.opened'],
    intervalSeconds: 300,
    filters: { ...DEFAULT_FILTERS },
    prompt: '',
    workflow: QUICK_TASK,
    skill: null,
    customSteps: null,
    runner: null,
    account: null,
    model: null,
    reasoningEffort: null,
    autonomous: true,
    dispatch: false,
    maxSubtasks: 4,
    reviewChild: true,
    tags: [],
    enabled: false,
    prepare: null,
  }
}

const joinList = (values: readonly string[] | undefined): string => (values ?? []).join(', ')

/** `a, b ,,c` → `['a', 'b', 'c']`. */
export function splitList(text: string): string[] {
  return text.split(',').map((item) => item.trim()).filter((item) => item.length > 0)
}

function draftFiltersOf(filters: AutomationFilters): DraftFilters {
  return {
    authors: joinList(filters.authors),
    assignees: joinList(filters.assignees),
    anyLabels: joinList(filters.anyLabels),
    allLabels: joinList(filters.allLabels),
    excludeLabels: joinList(filters.excludeLabels),
    changedLabels: joinList(filters.changedLabels),
    reviewers: joinList(filters.reviewers),
    drafts: filters.drafts ?? 'include',
    lookbackDays: filters.lookbackDays,
    maxRecords: filters.maxRecords,
  }
}

function withoutPins(prepare: NonNullable<AutomationDefinition['prepare']>): PrepareInput {
  const { pins: _, ...rest } = prepare
  return rest
}

export function fromDefinition(definition: AutomationDefinition): EditorDraft {
  const base = newDraft()
  const { task, filters } = definition
  const skill = skillOfSteps(task.steps)
  return {
    ...base,
    name: definition.name,
    kind: definition.kind,
    trackerTrigger: definition.trackerTrigger,
    schedule: definition.schedule ? { ...definition.schedule } : base.schedule,
    schedules: definition.schedules?.map(schedule => ({ ...schedule })),
    ...(definition.timeZone ? { timeZone: definition.timeZone } : {}),
    events: definition.events?.length ? [...definition.events] : base.events,
    intervalSeconds: definition.intervalSeconds ?? base.intervalSeconds,
    filters: filters ? draftFiltersOf(filters) : base.filters,
    prompt: task.prompt,
    workflow: task.workflow ?? base.workflow,
    skill,
    customSteps: task.steps && !skill ? task.steps : null,
    runner: task.runner ?? null,
    account: task.agentProfile ?? null,
    model: task.model ?? null,
    reasoningEffort: task.reasoningEffort ?? null,
    autonomous: task.autonomous ?? false,
    dispatch: task.dispatch !== undefined,
    maxSubtasks: task.dispatch?.maxSubtasks ?? base.maxSubtasks,
    reviewChild: task.dispatch?.reviewChild ?? base.reviewChild,
    tags: task.tags?.map((tag) => ({ ...tag })) ?? [],
    enabled: definition.enabled,
    prepare: definition.prepare ? withoutPins(definition.prepare) : null,
    ...(task.checkout !== undefined ? { checkout: task.checkout } : {}),
    ...(task.allowForkHeads !== undefined ? { allowForkHeads: task.allowForkHeads } : {}),
  }
}

/** What the palette hands over: a built-in template or another project's automation. */
export type TemplatePick = Pick<AutomationTemplateDraft, 'name' | 'kind' | 'schedule' | 'events' | 'intervalSeconds' | 'prompt' | 'workflow' | 'dispatch'> & {
  schedules?: AutomationSchedule[]
  timeZone?: string
  filters?: AutomationFilters
  steps?: TaskSteps
  runner?: string
  model?: string
  reasoningEffort?: string
  autonomous?: boolean
  checkout?: 'base' | 'pr-head'
  allowForkHeads?: boolean
  tags?: AutomationTaskTag[]
}

export function templatePick(template: AutomationTemplate): TemplatePick {
  return {
    name: template.name,
    kind: template.kind,
    ...(template.schedule ? { schedule: template.schedule } : {}),
    ...(template.schedules ? { schedules: template.schedules } : {}),
    ...(template.timeZone ? { timeZone: template.timeZone } : {}),
    ...(template.events ? { events: template.events } : {}),
    ...(template.intervalSeconds !== undefined ? { intervalSeconds: template.intervalSeconds } : {}),
    ...(template.filters ? { filters: template.filters } : {}),
    prompt: template.task.prompt,
    ...(template.task.workflow ? { workflow: template.task.workflow } : {}),
    ...(template.task.steps ? { steps: template.task.steps } : {}),
    ...(template.task.runner ? { runner: template.task.runner } : {}),
    ...(template.task.model !== undefined ? { model: template.task.model } : {}),
    ...(template.task.reasoningEffort ? { reasoningEffort: template.task.reasoningEffort } : {}),
    ...(template.task.autonomous !== undefined ? { autonomous: template.task.autonomous } : {}),
    ...(template.task.dispatch ? { dispatch: template.task.dispatch } : {}),
    ...(template.task.checkout ? { checkout: template.task.checkout } : {}),
    ...(template.task.allowForkHeads !== undefined ? { allowForkHeads: template.task.allowForkHeads } : {}),
    ...(template.task.tags?.length ? { tags: template.task.tags } : {}),
  }
}

// Derived from the contract's enum, so a runner added later cannot be dropped here by omission.
const isRunner = (value: string): value is Runner => runnerSchema.safeParse(value).success

/** "Use this": the template fills name, kind, trigger (filters too), prompt and task source; the rest stays. */
export function applyTemplate(draft: EditorDraft, template: TemplatePick): EditorDraft {
  const skill = skillOfSteps(template.steps)
  return {
    ...draft,
    name: template.name,
    kind: template.kind,
    schedule: template.schedule ? { ...template.schedule } : draft.schedule,
    schedules: template.schedules?.map(schedule => ({ ...schedule })),
    timeZone: template.timeZone,
    events: template.events?.length ? [...template.events] : draft.events,
    intervalSeconds: template.intervalSeconds ?? draft.intervalSeconds,
    // The trigger and the task source are the template's, or the default: a second pick must never
    // inherit the first one's filters, skill or (control-less) fork-head admission.
    filters: template.filters ? draftFiltersOf(template.filters) : { ...DEFAULT_FILTERS },
    prompt: template.prompt,
    ...(template.steps
      ? { skill, customSteps: skill ? null : template.steps, workflow: QUICK_TASK }
      : pickSource(template.workflow ? { source: 'workflow', ref: template.workflow } : null)),
    checkout: template.checkout,
    allowForkHeads: template.allowForkHeads,
    runner: template.runner !== undefined && isRunner(template.runner) ? template.runner : draft.runner,
    // An account belongs to one runner; a template that names a runner must not inherit it.
    account: template.runner !== undefined && isRunner(template.runner) ? null : draft.account,
    model: template.model ?? draft.model,
    reasoningEffort: template.reasoningEffort ?? (template.runner !== undefined || template.model !== undefined ? null : draft.reasoningEffort),
    autonomous: template.autonomous ?? draft.autonomous,
    dispatch: template.dispatch !== undefined,
    maxSubtasks: template.dispatch?.maxSubtasks ?? draft.maxSubtasks,
    reviewChild: template.dispatch?.reviewChild ?? draft.reviewChild,
    tags: template.tags?.map((tag) => ({ ...tag })) ?? draft.tags,
  }
}

/** The stored shape of the schedule: only the keys the type reads, so a round trip is exact. */
export function scheduleBody(schedule: AutomationSchedule): AutomationSchedule {
  const s = normalizeSchedule(schedule)
  switch (s.type) {
    case 'cron': return { type: 'cron', expr: schedule.expr?.trim() ?? '' }
    case 'hours': return { type: 'hours', every: s.every }
    case 'weekly': return { type: 'weekly', hour: s.hour, minute: s.minute, day: s.day }
    case 'once': return { type: 'once', hour: s.hour, minute: s.minute, ...(s.date ? { date: s.date } : {}) }
    default: return { type: s.type, hour: s.hour, minute: s.minute }
  }
}

export type AutomationBody = Omit<CreateAutomationInput, 'enable'>

/** The request body — the active kind's trigger, and only the task keys that carry a value. */
export function toBody(draft: EditorDraft): AutomationBody {
  const task: AutomationBody['task'] = {
    prompt: draft.prompt,
    ...(draft.skill
      ? { steps: skillSteps(draft.skill) }
      : draft.customSteps
        ? { steps: draft.customSteps }
        : draft.workflow ? { workflow: draft.workflow } : {}),
    ...(draft.runner ? { runner: draft.runner } : {}),
    ...(draft.account ? { agentProfile: draft.account } : {}),
    ...(draft.model ? { model: draft.model } : {}),
    ...(draft.reasoningEffort ? { reasoningEffort: draft.reasoningEffort } : {}),
    autonomous: draft.autonomous,
    ...(draft.dispatch ? { dispatch: { maxSubtasks: draft.maxSubtasks, reviewChild: draft.reviewChild } } : {}),
    ...(draft.tags.length > 0 ? { tags: draft.tags.map((tag) => ({ ...tag })) } : {}),
  }
  if (draft.kind === 'schedule') {
    return { name: draft.name.trim(), kind: 'schedule', schedule: scheduleBody(draft.schedule),
      ...(draft.schedules ? { schedules: [draft.schedule, ...draft.schedules.slice(1)].map(scheduleBody) } : {}),
      ...(draft.timeZone ? { timeZone: draft.timeZone } : {}),
      ...(draft.prepare ? { prepare: draft.prepare } : {}), task }
  }
  if (draft.kind === 'tracker') {
    return { name: draft.name.trim(), kind: 'tracker', trackerTrigger: draft.trackerTrigger,
      intervalSeconds: draft.intervalSeconds, filters: { lookbackDays: clamp(draft.filters.lookbackDays, 1, 90), maxRecords: clamp(draft.filters.maxRecords, 1, 100) }, task }
  }
  const f = draft.filters
  const list = (text: string, key: keyof AutomationBodyFilters) => {
    const values = splitList(text)
    return values.length > 0 ? { [key]: values } : {}
  }
  return {
    name: draft.name.trim(),
    kind: 'github',
    events: [...draft.events],
    intervalSeconds: draft.intervalSeconds,
    filters: {
      ...list(f.authors, 'authors'),
      ...list(f.assignees, 'assignees'),
      ...list(f.anyLabels, 'anyLabels'),
      ...list(f.allLabels, 'allLabels'),
      ...list(f.excludeLabels, 'excludeLabels'),
      ...list(f.changedLabels, 'changedLabels'),
      ...list(f.reviewers, 'reviewers'),
      ...(f.drafts !== 'include' ? { drafts: f.drafts } : {}),
      lookbackDays: clamp(f.lookbackDays, 1, 90),
      maxRecords: clamp(f.maxRecords, 1, 100),
    },
    task: {
      ...task,
      ...(draft.checkout !== undefined ? { checkout: draft.checkout } : {}),
      ...(draft.allowForkHeads !== undefined ? { allowForkHeads: draft.allowForkHeads } : {}),
    },
  }
}

type AutomationBodyFilters = NonNullable<AutomationBody['filters']>

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, Math.round(value)))
}

/** The "Copy as CLI" card's input, straight from the form. */
export function cliDefinitionOf(draft: EditorDraft): CliDefinition {
  const body = toBody(draft)
  return {
    name: body.name,
    kind: draft.kind,
    ...(body.trackerTrigger ? { trackerTrigger: body.trackerTrigger } : {}),
    ...(body.schedule ? { schedule: body.schedule } : {}),
    ...(body.schedules ? { schedules: body.schedules } : {}),
    ...(body.timeZone ? { timeZone: body.timeZone } : {}),
    ...(body.events ? { events: body.events } : {}),
    ...(body.intervalSeconds !== undefined ? { intervalSeconds: body.intervalSeconds } : {}),
    ...(body.filters ? { filters: body.filters } : {}),
    ...(body.prepare ? { prepare: body.prepare } : {}),
    task: body.task,
    ...(draft.enabled ? { enable: true } : {}),
  }
}

// A login right after user/author/by, as `login`, `@login` or @login (not an npm scope):
// a bare @word elsewhere ("cc @x", "@ts-ignore") is not a launch condition.
const LOGIN = '([a-z\\d](?:[a-z\\d]|-(?=[a-z\\d])){0,38})'
const PROMPT_LOGIN = new RegExp(`\\b(?:user|author|by)\\s+(?:\`@?${LOGIN}\`|@${LOGIN}(?![\\w/-]))`, 'gi')

const REVIEW_EVENTS: readonly AutomationEvent[] = ['pull_request.reviewed', 'pull_request.review_requested', 'pull_request.rereview_requested']
// Words that follow "review requested for/from" in ordinary prose and are not a login.
const NOT_LOGINS = new Set(
  'a an the this that these those any all each every some me my you your it its them their us our we he she they who whom which what someone anyone everyone others other pull pr prs issue issues review reviews reviewer reviewers request requests team teams user users human humans changes code now approval merge'.split(' '),
)
const QUOTED_OR_AT = `(?:\`@?${LOGIN}\`|@${LOGIN}(?![\\w/-]))`
// "review(s) requested for/from X", "review request(s) for/from X": X may be bare (prose words are filtered).
const REVIEW_REQUEST_LOGIN = new RegExp(
  `\\breview(?:s|\\s+requests?)?\\s+(?:(?:is|are)\\s+)?(?:requested\\s+)?(?:for|from|of)\\s+(?:${QUOTED_OR_AT}|${LOGIN}\\b(?![/@-]))`,
  'gi',
)
const REQUESTED_REVIEWER_LOGIN = new RegExp(`\\b(?:requested\\s+)?reviewer\\s+${QUOTED_OR_AT}`, 'gi')
const LOGIN_REQUESTED_AS_REVIEWER = new RegExp(`${QUOTED_OR_AT}\\s+(?:(?:is|are|gets?)\\s+)?requested\\s+as\\s+(?:a\\s+)?reviewer\\b`, 'gi')

export type PromptLogin = { login: string; field: 'authors' | 'reviewers' }

/**
 * GitHub logins the prompt names that no people filter enforces. Prompt text never decides which
 * items launch — "when user `x` opens a PR" with empty Authors launches for everyone. Review-request
 * phrasing belongs to Reviewers, and only when a review event is selected.
 */
export function unenforcedPromptLogins(draft: Pick<EditorDraft, 'kind' | 'prompt' | 'filters'> & { events?: readonly AutomationEvent[] }): PromptLogin[] {
  if (draft.kind !== 'github') return []
  const enforced = new Set(
    [draft.filters.authors, draft.filters.assignees, draft.filters.reviewers]
      .flatMap(splitList)
      .map((login) => login.replace(/^@/, '').toLowerCase()),
  )
  const found = new Map<string, PromptLogin>()
  const add = (login: string | undefined, field: PromptLogin['field']) => {
    const key = login?.toLowerCase()
    if (!login || !key || enforced.has(key) || found.has(key)) return
    found.set(key, { login, field })
  }
  if (draft.events?.some((event) => REVIEW_EVENTS.includes(event))) {
    for (const pattern of [REVIEW_REQUEST_LOGIN, REQUESTED_REVIEWER_LOGIN, LOGIN_REQUESTED_AS_REVIEWER]) {
      for (const match of draft.prompt.matchAll(pattern)) {
        const login = match[1] ?? match[2] ?? match[3]
        if (login && !NOT_LOGINS.has(login.toLowerCase())) add(login, 'reviewers')
      }
    }
  }
  for (const match of draft.prompt.matchAll(PROMPT_LOGIN)) add(match[1] ?? match[2], 'authors')
  return [...found.values()]
}

/** A label event needs `changedLabels` — the server's rule, surfaced before the 400. */
export function needsChangedLabels(events: readonly AutomationEvent[]): boolean {
  return events.some(event => event === 'issue.labeled' || event === 'issue.unlabeled' || event === 'pull_request.labeled' || event === 'pull_request.unlabeled')
}

export const isScheduleEvery = (value: number): value is ScheduleEvery =>
  [1, 2, 3, 4, 6, 8, 12].includes(value)
