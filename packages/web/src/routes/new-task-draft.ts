import {
  DISPATCH_MAX_IN_FLIGHT,
  DISPATCH_MAX_SUBTASKS,
  RUN_TAGS_MAX,
  TASK_TAG_ID_RE,
  type DispatchIntent,
  harnessRolesSchema,
  type HarnessRoles,
  type HarnessSkillProfile,
  type RunTag,
  type Runner,
} from '@open-mercato/cezar-api-client'
import type { PendingAttachment } from '@/components/composer/composer-attachments'
import { HARNESS_CONFIGURE_PROMPT, HARNESS_CHECK_PROMPT, harnessSetupPrefill, RUNNERS, type TaskSource } from './new-task-form'

/**
 * The new-task draft store (spec: "Queued form state survives navigation (draft store)").
 *
 * localStorage-backed so the form is refresh-resilient: stepping away to check a thread — or
 * accidentally reloading the tab — loses nothing. Nulls mean "the user has not chosen" — the
 * form falls back to persisted/last-used/default values, so an untouched draft never shadows a
 * fresher `lastTask` from the server. Images are deliberately NOT persisted (multi-MB base64
 * would blow the ~5 MB localStorage quota); everything the pickers hold is.
 *
 * Every entry point takes the project the draft belongs to (multi-project spec, step 3.4) —
 * see `storageKey` below for what scopes what.
 */
export interface NewTaskDraft {
  text: string
  source: TaskSource | null
  runner: Runner | null
  /** Per-task agent account (spec 2026-07-29-agent-profiles). `null` = follow the project's own
   *  selection, which is what every draft that never touched the control means. Sticky like the
   *  other pickers — which login a repo's work runs under is a way of working, not a whim. */
  agentProfile: string | null
  model: string | null
  /** Per-task Codex effort. `null` means leave the native default untouched. */
  reasoningEffort: string | null
  variants: number
  /** Worktree opt-out (#worktree-toggle): false runs in the repo working tree. null → the
   *  remembered `lastWorktree` / default (isolated worktree). */
  worktree: boolean | null
  /** The project's `taskWorkspace` when `worktree` was chosen (spec 2026-10-20-trunk-based-projects):
   *  changing the project setting retires the remembered choice. Absent on older drafts. */
  worktreeBasis?: string
  /** With the worktree off: fork the checkout onto a new branch from base first (spec
   *  2026-10-19-repo-git-sync). Sticky; ignored while the worktree is on. */
  newBranch?: boolean
  /** The branch `newBranch` creates; empty → the namer's answer, else `cez/<id8>`. */
  branchName?: string
  /** Autonomous (#autonomous): true never pauses for the user. null → remembered
   *  `lastAutonomous` / default (off). */
  autonomous: boolean | null
  /** Follow-up generation is default-on. null → remembered value / on. */
  generateFollowups: boolean | null
  /** Which composer tab is active: the ordinary Task surface or the Multi-model
   *  one (user feedback 2026-07-23). null → derived (a harness lastTask lands
   *  on 'multi', everything else on 'task'). */
  composerMode: 'task' | 'multi' | null
  harnessMode: 'fix-issue' | 'implement-feature' | null
  /** Per-task issue binding. Absent follows an explicit issue reference in the brief. */
  harnessIssueId?: string
  /** Which complete phase playbooks the structured graph uses. */
  harnessSkillProfile: HarnessSkillProfile | null
  /** The role-based model selection (2026-07-24). null → derived defaults from
   *  the available catalog. Kept as picked even while momentarily invalid —
   *  the panel shows the rule, the submit enforces it. */
  harnessRoles: HarnessRoles | null
  /** The Dispatch toggle (spec 2026-09-10-dispatch): this task fans work out to subtasks.
   *  `null` = off; `{}` = on with the engine's defaults; the keys are the limits the settings
   *  surface (long-press) set. Sticky like the other pills — it is a way of working. */
  dispatch: DispatchIntent | null
  /** The Ask chip (spec 2026-10-20-trunk-based-projects): a read-only task. Absent = the
   *  project decides (a trunk-based project asks when the message is a question). Per task, never sticky. */
  readOnly?: boolean
  /** Task tags (spec 2026-11-23-task-tags § 7.2): kept across a reload, never across tasks — a
   *  started task clears them, and they are not a remembered option. */
  tags?: RunTag[]
  /** The unsent brief "Configure models" set aside for the setup prompt. It
   *  comes back once setup starts, or on Restore. */
  setupStash?: SetupStash
}

export interface SetupStash {
  text: string
  source: TaskSource | null
  composerMode: 'task' | 'multi' | null
}

/** "Configure models" takes the composer for the setup prompt without losing what was typed. */
export function harnessSetupPatch(draft: NewTaskDraft, text?: string): Partial<NewTaskDraft> {
  const prefill = harnessSetupPrefill(text)
  const alreadyInSetup = draft.source?.source === 'skill' && draft.source.ref === prefill.source.ref
    && [HARNESS_CONFIGURE_PROMPT, HARNESS_CHECK_PROMPT, prefill.text].includes(draft.text)
  const unsent = draft.text.trim() !== '' && !alreadyInSetup && !draft.setupStash
  return unsent
    ? { ...prefill, setupStash: { text: draft.text, source: draft.source, composerMode: draft.composerMode } }
    : prefill
}

export interface ComposerRunModeInput {
  hasGit: boolean
  variants: number
  explicitAutonomous: boolean | null
  explicitWorktree: boolean | null
  interactive?: boolean
  configuredAutonomous: boolean | 'source-dependent'
  configuredWorktree: boolean
  source: TaskSource['source']
  /** The Dispatch toggle is on. Forces a worktree (the server does too — subtasks fork off
   *  the parent's committed branch) and defaults Autonomous ON: a task that parks on its
   *  children must not also park on the user, unless they explicitly asked it to. */
  dispatch?: boolean
}

/** Resolve run-mode values once, in precedence order: hard constraints, explicit draft
 * choices, an interactive-skill recommendation, then the configured (or source-dependent)
 * default. Parallel variants are the only hard Worktree constraint; ordinary workflows can
 * run in place when the user or workspace policy opts out. `configuredAutonomous`/
 * `configuredWorktree` carry the workspace run defaults; `'source-dependent'` autonomy means
 * skills default on and everything else off. */
/**
 * The autonomy default in an auto-land project (spec 2026-10-20-trunk-based-projects): an
 * autonomous task lands without review, so "skills default autonomous" does not apply there. An
 * explicit workspace default and the composer's own toggle still do.
 */
export function autoLandsUnreviewed(
  configured: boolean | 'source-dependent',
  autoLand: boolean,
): boolean | 'source-dependent' {
  return autoLand && configured === 'source-dependent' ? false : configured
}

/**
 * The draft's remembered Worktree choice, if it still applies: one made under a different project
 * `taskWorkspace` (or, for an older draft, before the project set one) yields to the project.
 */
export function explicitWorktreeFor(
  draft: Pick<NewTaskDraft, 'worktree' | 'worktreeBasis'>,
  taskWorkspace: string | null | undefined,
): boolean | null {
  if (draft.worktree === null) return null
  const basis = draft.worktreeBasis ?? 'default'
  return basis === (taskWorkspace ?? 'default') ? draft.worktree : null
}

export function resolveComposerRunMode(input: ComposerRunModeInput): {
  autonomous: boolean
  worktree: boolean
} {
  const dispatch = input.dispatch === true
  const autonomousFallback = input.configuredAutonomous === 'source-dependent'
    ? input.source === 'skill'
    : input.configuredAutonomous
  const recommended = input.interactive === true ? false : undefined
  // Dispatch sits between the explicit choice and the recommendation: only an explicit OFF
  // beats it, because an interactive skill's advice is about the parent pausing for the user,
  // and a dispatching parent is expected to keep going while its children work.
  const autonomous = input.explicitAutonomous
    ?? (dispatch ? true : undefined)
    ?? recommended
    ?? autonomousFallback
  const worktree = !input.hasGit
    ? false
    : input.variants > 1 || dispatch
      ? true
      : (input.explicitWorktree ?? recommended ?? input.configuredWorktree)
  return { autonomous, worktree }
}

/**
 * The `/new` header's one-line answer to "where will this run land?" (#793).
 *
 * Derived from the RESOLVED run mode, never assumed. The header used to print the isolation
 * line unconditionally, so it was simply false whenever the Worktree chip was unchecked — or,
 * as in #791, not rendered at all — and it is the first thing a user reads when trying to work
 * out where their run went. Three states, because they send the user to three different places
 * to find their changes.
 *
 * Takes the resolved `worktree` rather than the draft so it cannot disagree with the chip:
 * `resolveComposerRunMode` already folds in the variants constraint, the explicit opt-out, the
 * interactive-skill recommendation and the workspace default. `hasGit` only distinguishes
 * "opted out" from "there is no repository here", which is the difference between a warning
 * and an explanation.
 */
export function composerRunModeNote(input: {
  worktree: boolean
  hasGit: boolean
  /** The Dispatch toggle is on — the line says so, because fanning out is the bigger fact about
   *  where the work happens than which tree the parent sits in. */
  dispatch?: boolean
  autonomous?: boolean
  /** In-place on a fresh branch from base (spec 2026-10-19-repo-git-sync). */
  newBranch?: boolean
  /** A read-only Ask task (spec 2026-10-20-trunk-based-projects). */
  readOnly?: boolean
  /** The project lands finished in-place work on its base branch itself. */
  autoLand?: boolean
  /** Parallel variants (×2, ×3): several competing runs, the biggest fact about this start. */
  variants?: number
}): string {
  if (input.readOnly === true && input.hasGit) {
    return 'Asks a read-only question about the current checkout — no branch, nothing to clean up.'
  }
  if (input.dispatch === true) {
    return input.autonomous === true
      ? 'Runs on its own and fans work out to subtasks — it will not pause for you.'
      : 'Fans work out to subtasks in isolated worktrees.'
  }
  if (input.variants !== undefined && input.variants > 1 && input.hasGit) {
    return input.autonomous === true
      ? `Runs ${input.variants} competing variants on their own, each in its own worktree — pick the diff you keep.`
      : `Runs ${input.variants} competing variants, each in its own worktree — pick the diff you keep.`
  }
  if (input.worktree) {
    return input.autonomous === true
      ? 'Runs on its own in an isolated worktree — it will not pause for you; review everything before it lands.'
      : 'Runs in an isolated worktree — review everything before it lands.'
  }
  if (input.hasGit && input.newBranch) {
    return 'Runs in the repo working tree on a new branch from base — your checkout switches to it.'
  }
  if (input.hasGit && input.autoLand) {
    return input.autonomous === true
      ? 'Runs in the repo working tree, one write task at a time — finished work is checked and lands on the base branch.'
      : 'Runs in the repo working tree, one write task at a time — review the changes, then Commit lands them on the base branch.'
  }
  if (input.hasGit) return 'Runs in the repo working tree — your checkout is modified directly.'
  return 'Runs in place — no git repository detected, so there is no worktree to isolate in.'
}

/**
 * The non-default choices the composer carries, as the short labels shown beside its Options
 * button — a ×3 or an autonomous left over from the last task must not relaunch silently behind a
 * closed popover. "Default" is what the same composer resolves with no explicit choice; base
 * branch and start time are not here because the project chip and the schedule line show them.
 */
export function composerOptionsSummary(input: {
  variants: number
  autonomous: boolean
  defaultAutonomous: boolean
  worktree: boolean
  defaultWorktree: boolean
  /** The isolation choice is the user's to make (git, not forced by variants or dispatch, not Ask). */
  isolationChoosable: boolean
  dispatch: boolean
  /** An explicitly picked reasoning effort the model offers; null when left on the default. */
  effort: string | null
}): { id: string; label: string }[] {
  const summary: { id: string; label: string }[] = []
  if (input.variants > 1) summary.push({ id: 'variants', label: `×${input.variants} variants` })
  if (input.autonomous !== input.defaultAutonomous) {
    summary.push({ id: 'mode', label: input.autonomous ? 'autonomous' : 'supervised' })
  }
  if (input.isolationChoosable && input.worktree !== input.defaultWorktree) {
    summary.push({ id: 'isolation', label: input.worktree ? 'worktree' : 'in place' })
  }
  if (input.dispatch) summary.push({ id: 'dispatch', label: 'dispatch' })
  if (input.effort) summary.push({ id: 'effort', label: `effort ${input.effort}` })
  return summary
}

const EMPTY: NewTaskDraft = {
  text: '',
  source: null,
  runner: null,
  agentProfile: null,
  model: null,
  reasoningEffort: null,
  variants: 1,
  worktree: null,
  autonomous: null,
  generateFollowups: null,
  composerMode: null,
  harnessMode: null,
  harnessSkillProfile: null,
  harnessRoles: null,
  dispatch: null,
}

const STORAGE_KEY = 'cez-new-task-draft'

/**
 * The per-project storage key (multi-project spec, "New task": `cez-new-task-draft:<projectId>`).
 *
 * Drafts are project state — a half-typed task for the shop frontend must not surface in the
 * cezar composer when the project pill swaps scope — so each project gets its own key.
 *
 * `null` (the argument's default) keeps the BARE legacy key. That is the same "unscoped means
 * byte-identical" invariant the rest of step 3.1 keeps (`apiPath`, `queryScope`): the boot
 * project mounts unscoped, so its draft stays exactly where it has always been and a task typed
 * before this upgrade is still there after it. Only non-boot projects pay the suffix.
 */
function storageKey(projectId: string | null): string {
  return projectId === null ? STORAGE_KEY : `${STORAGE_KEY}:${projectId}`
}

/** Coerce arbitrary parsed JSON back into a NewTaskDraft, defaulting anything malformed — the
 *  store must survive a hand-edited or older-shape localStorage value without throwing. */
function normalize(raw: unknown): NewTaskDraft {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return {
    text: typeof obj.text === 'string' ? obj.text : '',
    source: isSource(obj.source) ? obj.source : null,
    runner: typeof obj.runner === 'string' ? (obj.runner as Runner) : null,
    agentProfile: typeof obj.agentProfile === 'string' ? obj.agentProfile : null,
    model: typeof obj.model === 'string' ? obj.model : null,
    reasoningEffort: typeof obj.reasoningEffort === 'string' ? obj.reasoningEffort : null,
    variants: obj.variants === 2 || obj.variants === 3 ? obj.variants : 1,
    worktree: typeof obj.worktree === 'boolean' ? obj.worktree : null,
    ...(typeof obj.worktreeBasis === 'string' ? { worktreeBasis: obj.worktreeBasis } : {}),
    ...(obj.newBranch === true ? { newBranch: true } : {}),
    ...(typeof obj.branchName === 'string' && obj.branchName ? { branchName: obj.branchName } : {}),
    autonomous: typeof obj.autonomous === 'boolean' ? obj.autonomous : null,
    generateFollowups:
      typeof obj.generateFollowups === 'boolean' ? obj.generateFollowups : null,
    composerMode: obj.composerMode === 'task' || obj.composerMode === 'multi' ? obj.composerMode : null,
    harnessMode:
      obj.harnessMode === 'fix-issue' || obj.harnessMode === 'implement-feature' ? obj.harnessMode : null,
    ...(typeof obj.harnessIssueId === 'string' ? { harnessIssueId: obj.harnessIssueId } : {}),
    harnessSkillProfile:
      obj.harnessSkillProfile === 'generic' || obj.harnessSkillProfile === 'open-mercato'
        ? obj.harnessSkillProfile
        : null,
    harnessRoles: isHarnessRoles(obj.harnessRoles) ? obj.harnessRoles : null,
    dispatch: normalizeDispatchIntent(obj.dispatch),
    ...(typeof obj.readOnly === 'boolean' ? { readOnly: obj.readOnly } : {}),
    ...normalizeDraftTags(obj.tags),
    ...(isSetupStash(obj.setupStash) ? { setupStash: obj.setupStash } : {}),
  }
}

function isSetupStash(raw: unknown): raw is SetupStash {
  if (!raw || typeof raw !== 'object') return false
  const stash = raw as SetupStash
  return (
    typeof stash.text === 'string' &&
    (stash.source === null || isSource(stash.source)) &&
    (stash.composerMode === null || stash.composerMode === 'task' || stash.composerMode === 'multi')
  )
}

function normalizeDraftTags(raw: unknown): { tags?: RunTag[] } {
  if (!Array.isArray(raw)) return {}
  const tags = raw.flatMap((entry): RunTag[] => {
    if (!entry || typeof entry !== 'object') return []
    const { id, name } = entry as { id?: unknown; name?: unknown }
    return typeof id === 'string' && TASK_TAG_ID_RE.test(id) && typeof name === 'string' ? [{ id, name }] : []
  })
  return tags.length > 0 ? { tags: tags.slice(0, RUN_TAGS_MAX) } : {}
}

/**
 * Coerce a stored (or hand-edited) dispatch value into one `POST /runs` will accept: `null`
 * unless it is a plain object, and then only the contract's keys within the contract's ranges
 * (`dispatchIntentSchema` is strict). Out-of-range values are dropped, not clamped — a limit
 * the user never set is the engine's default, which is the safe one.
 */
export function normalizeDispatchIntent(raw: unknown): DispatchIntent | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const intent: DispatchIntent = {}
  const int = (value: unknown, max: number): number | undefined =>
    typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= max
      ? value
      : undefined
  const maxSubtasks = int(obj.maxSubtasks, DISPATCH_MAX_SUBTASKS)
  if (maxSubtasks !== undefined) intent.maxSubtasks = maxSubtasks
  const inFlight = int(obj.inFlight, DISPATCH_MAX_IN_FLIGHT)
  if (inFlight !== undefined) intent.inFlight = inFlight
  if (typeof obj.runner === 'string' && RUNNERS.some((known) => known.id === obj.runner)) {
    intent.runner = obj.runner as Runner
  }
  if (typeof obj.model === 'string' && obj.model !== '' && obj.model.length <= 120) {
    intent.model = obj.model
  }
  if (
    typeof obj.budgetUsd === 'number'
    && Number.isFinite(obj.budgetUsd)
    && obj.budgetUsd > 0
    && obj.budgetUsd <= 10_000
  ) {
    intent.budgetUsd = obj.budgetUsd
  }
  return intent
}

function isHarnessRoles(raw: unknown): raw is HarnessRoles {
  return harnessRolesSchema.safeParse(raw).success
}

function isSource(raw: unknown): raw is TaskSource {
  return (
    !!raw &&
    typeof raw === 'object' &&
    ((raw as TaskSource).source === 'skill' || (raw as TaskSource).source === 'workflow') &&
    typeof (raw as TaskSource).ref === 'string'
  )
}

// In-memory cache mirrors storage so reads stay synchronous and cheap; storage is the source of
// truth across reloads. Keyed by storage key, so one open cockpit holds every project's draft
// independently — swapping the pill back and forth never round-trips through a stale singleton.
const cache = new Map<string, NewTaskDraft>()

export function readDraft(projectId: string | null = null): NewTaskDraft {
  const key = storageKey(projectId)
  const cached = cache.get(key)
  if (cached) return { ...cached }
  let draft: NewTaskDraft
  try {
    const stored = localStorage.getItem(key)
    draft = stored ? normalize(JSON.parse(stored)) : { ...EMPTY }
  } catch {
    draft = { ...EMPTY } // private mode / bad JSON — start clean, still works this session
  }
  cache.set(key, draft)
  return { ...draft }
}

export function writeDraft(next: NewTaskDraft, projectId: string | null = null): void {
  const key = storageKey(projectId)
  cache.set(key, { ...next })
  try {
    localStorage.setItem(key, JSON.stringify(next))
  } catch {
    // Storage disabled/full — the in-memory cache still survives navigation this session.
  }
}

/** After a successful submit: the text is spent AND the source resets to nothing.
 *
 *  The runner/model/variants/plan-first pills stay — those are a way of working, and the next
 *  task usually runs the same way (legacy keeps its pills too). A SKILL is not: it is a
 *  decision about the task that just started, and carrying it into the next one is how a skill
 *  picked once ended up silently running every task after it. A fresh `/new` starts with no
 *  skill; picking one again is one click. A brief set aside for harness setup comes back instead. */
export function clearStartedDraft(projectId: string | null = null): void {
  // A branch name is per-task — two tasks cannot both create it — while the toggle stays sticky.
  const { branchName: _spent, readOnly: _asked, tags: _tagged, setupStash, ...kept } = readDraft(projectId)
  writeDraft(setupStash ? { ...kept, ...setupStash } : { ...kept, text: '', source: null, harnessIssueId: undefined }, projectId)
}

/** Options → "Reset to defaults": every remembered way-of-working value back to "never chosen",
 *  so the project's and workspace's own defaults show through again. The text is not an option
 *  and stays; the source goes too — it is a row of the same panel. */
export function resetDraftOptions(projectId: string | null = null): void {
  const { text } = readDraft(projectId)
  writeDraft({ ...EMPTY, text }, projectId)
}

/**
 * The composer's attachments, per project — IN MEMORY, deliberately.
 *
 * The draft above is localStorage-backed and says, in so many words, why the images are not:
 * four 5 MB attachments encoded as base64 is ~27 MB against a ~5 MB quota, so persisting them
 * would break the whole draft rather than enrich it. What they DO need is to survive the one
 * navigation that was losing them: `/p/:projectId/new` remounts per project (`routes.tsx`
 * `NewTaskProjectRoute` keys on the id), so swapping the project pill unmounted the composer and
 * took its uncontrolled `images` state with it. A module-level map outlives that remount at no
 * storage cost, and — like every other module store here — starts empty on a real page load,
 * which is exactly the promise `/new` attachments have always made.
 *
 * Keyed by the same `storageKey` the draft uses, so the boot project's bare key and the suffixed
 * key of every other project cannot drift apart.
 */
const attachments = new Map<string, PendingAttachment[]>()

export function readAttachments(projectId: string | null = null): PendingAttachment[] {
  return [...(attachments.get(storageKey(projectId)) ?? [])]
}

export function writeAttachments(
  next: readonly PendingAttachment[],
  projectId: string | null = null,
): void {
  const key = storageKey(projectId)
  if (next.length === 0) attachments.delete(key)
  else attachments.set(key, [...next])
}

/**
 * Switching project while composing takes the composition with you (#1018).
 *
 * The per-project draft keys exist so a half-typed task for the shop frontend does not surface
 * in the cezar composer — and they should. But that rule was being applied to the one case it
 * was never about: the user did not NAVIGATE away, they changed their mind about where this
 * task belongs, mid-sentence, with a screenshot already pasted. The prompt and its attachments
 * are the thing being moved, so they move with it.
 *
 * A MOVE, never a copy: the composition ends up in exactly one project, which is what keeps the
 * isolation invariant true. And never a clobber — when the arriving project already holds its
 * own unsent text, that is somebody's work in progress and it wins; nothing moves, and the
 * departing draft stays where it was (switching back restores it, attachments included, from
 * the map above).
 *
 * The pickers deliberately stay behind. A skill ref is resolved against the project's own
 * catalog, so carrying `om-fix` into a project that has no such skill would replace a lost
 * prompt with a silently wrong one.
 */
export function handOffComposition(
  from: string | null,
  to: string | null,
): { moved: boolean; reason?: 'same-project' | 'nothing-to-move' | 'destination-busy' } {
  if (from === to) return { moved: false, reason: 'same-project' }
  const departing = readDraft(from)
  const carried = readAttachments(from)
  if (departing.text === '' && !departing.harnessIssueId?.trim() && carried.length === 0) {
    return { moved: false, reason: 'nothing-to-move' }
  }
  const arriving = readDraft(to)
  // Attachments are unsent work too. A destination with only a pasted image must win just like
  // one with typed text; otherwise the write below replaces its attachment array and silently
  // destroys the image when the project pill navigates away.
  if (arriving.text !== '' || arriving.harnessIssueId?.trim() || readAttachments(to).length > 0) {
    return { moved: false, reason: 'destination-busy' }
  }
  writeDraft({ ...arriving, text: departing.text, harnessIssueId: departing.harnessIssueId }, to)
  writeDraft({ ...departing, text: '', harnessIssueId: undefined }, from)
  writeAttachments(carried, to)
  writeAttachments([], from)
  return { moved: true }
}

/** Test isolation — drop EVERY project's cache and stored draft, so the next read re-consults
 *  storage (a fresh page). */
export function resetDraft(): void {
  cache.clear()
  attachments.clear()
  try {
    for (const key of Object.keys(localStorage)) {
      if (key === STORAGE_KEY || key.startsWith(`${STORAGE_KEY}:`)) localStorage.removeItem(key)
    }
  } catch {
    // ignore
  }
}
