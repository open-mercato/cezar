// A contract VALUE, not a type: which runners cezar can interrogate for a live catalog is decided
// once, by the schema `GET /api/v1/models` validates with, so the picker and the route cannot
// disagree about who has discovery. It narrows `Runner` to `ModelDiscoveryRunner`.
import { runnerDiscoversModels, runnerSupportsReasoningEffort } from '@open-mercato/cezar-api-client'
import type {
  BackendCheck,
  CreateRunInput,
  CreateRunResponse,
  HarnessRoles,
  HarnessSkillProfile,
  AttachmentEntry,
  DispatchIntent,
  ModelDiscoveryRunner,
  Runner,
  RunnerModelCatalogResponse,
  Skill,
  WorkflowDef,
} from '@open-mercato/cezar-api-client'
import type { ReasoningEffortOption } from '@/components/reasoning-effort-pill'

/**
 * The new-task form's picker rules and its POST body, as pure functions — the exact semantics
 * of the legacy form (web/app.js: `RUNNERS`, `MODELS_BY_RUNNER`, `renderChrome`,
 * `defaultTaskSource`, the submit handler), kept apart from the component so every rule is
 * table-testable and so drift from legacy is a diff in ONE file, not a scavenger hunt.
 */

// Both live in `@/lib/task-source` — the shared picker and the automations editor read them, and
// a `components/` module must not import from `routes/`. Re-exported so every existing caller of
// this module keeps working.
import { QUICK_TASK, type TaskSource } from '@/lib/task-source'

export { QUICK_TASK, type TaskSource }

/** Prepend `source` to the recency list (newest first), dropping any earlier occurrence of the
 *  same source+ref, and cap the length. Pure so the picker's recency sort is table-testable. */
export function pushRecentSource(
  recent: readonly TaskSource[] | undefined,
  source: TaskSource,
  cap = 24,
): TaskSource[] {
  const rest = (recent ?? []).filter((s) => !(s.source === source.source && s.ref === source.ref))
  return [source, ...rest].slice(0, cap)
}

export interface RunnerOption {
  id: Runner
  label: string
  desc: string
}

/** The agent-backend catalog (legacy `RUNNERS`). Installation-only compatibility surfaces use
 *  `availableRunners`; the new-task composer filters this catalog by connected provider status. */
export const RUNNERS: readonly RunnerOption[] = [
  { id: 'claude', label: 'claude', desc: 'Claude Code CLI' },
  { id: 'codex', label: 'codex', desc: 'OpenAI Codex (app-server)' },
  { id: 'junie', label: 'junie', desc: 'JetBrains Junie CLI' },
  { id: 'opencode', label: 'opencode', desc: 'OpenCode (serve)' },
  { id: 'cursor', label: 'cursor', desc: 'Cursor Agent CLI' },
  { id: 'pi', label: 'pi', desc: 'pi CLI (provider/model)' },
  { id: 'copilot', label: 'copilot', desc: 'GitHub Copilot CLI (ACP)' },
  { id: 'omp', label: 'omp', desc: 'OMP (RPC)' },
  { id: 'antigravity', label: 'antigravity', desc: 'Google Antigravity CLI (agy)' },
  { id: 'gemini', label: 'gemini', desc: 'Gemini CLI (ACP)' },
  { id: 'kimi', label: 'kimi', desc: 'Kimi Code (ACP)' },
]

export interface ModelPreset {
  id: string
  label: string
  desc: string
}

/**
 * Static model presets per runner. `id: ''` is always "auto" — no model flag, the runner decides.
 *
 * For a runner that discovers (`MODEL_DISCOVERY_RUNNERS` — claude, codex, opencode, cursor) this list is
 * only the FALLBACK, used when the host catalog has nothing to offer; a live catalog replaces it.
 * Nothing dated may be listed for those — pinned ids (`claude-opus-4-8`, `gpt-5.1-codex`) are
 * exactly the drift discovery exists to end (#794 for OpenCode, #784 for Claude). Claude
 * therefore keeps only its tier aliases, which stay true across every rollout because the CLI
 * resolves them itself; Codex, OpenCode and Cursor list `auto` alone. pi has no host catalog yet, so its
 * entries are the real picker contents rather than a fallback.
 */
export const MODELS_BY_RUNNER: Record<Runner, readonly ModelPreset[]> = {
  claude: [
    { id: '', label: 'auto', desc: 'Pick the best model per step' },
    { id: 'fable', label: 'fable', desc: 'Most capable, for the hardest tasks' },
    { id: 'opus', label: 'opus', desc: 'Deep reasoning for hard tasks' },
    { id: 'sonnet', label: 'sonnet', desc: 'Fast and cheap' },
    { id: 'haiku', label: 'haiku', desc: 'Fastest — simple, scoped tasks' },
  ],
  codex: [
    { id: '', label: 'auto', desc: 'Use your Codex default model' },
  ],
  opencode: [
    { id: '', label: 'auto', desc: 'Use your OpenCode default model' },
  ],
  junie: [
    { id: '', label: 'auto', desc: 'Use your Junie default model' },
  ],
  cursor: [
    { id: '', label: 'auto', desc: 'Use your Cursor default model' },
  ],
  // pi selects a model with the same `provider/model` convention as opencode.
  pi: [
    { id: '', label: 'auto', desc: 'Use your pi default model' },
    { id: 'anthropic/claude-opus-4-8', label: 'claude-opus-4.8', desc: 'via Anthropic' },
    { id: 'anthropic/claude-sonnet-5', label: 'claude-sonnet-5', desc: 'via Anthropic' },
    { id: 'openai/gpt-5.1', label: 'gpt-5.1', desc: 'via OpenAI' },
  ],
  // Copilot has no host catalog here (it stays out of `MODEL_DISCOVERY_RUNNERS`), and its own
  // catalog is fetched from GitHub per account, so nothing dated can be listed truthfully. `auto`
  // is Copilot's own documented value for "let Copilot pick" (`copilot --help`), and the field
  // stays free text for anything the account is entitled to.
  copilot: [
    { id: '', label: 'auto', desc: 'Let Copilot pick the model' },
  ],
  // omp is pi's successor: the same `provider/model` convention, no host catalog in cezar yet.
  // Presets are answered by the host's configured providers, so anything dated here would be one
  // release away from a model the user's provider does not serve — the shared `provider/model`
  // ids are not EXCLUSIVE to omp, exactly like pi's.
  omp: [
    { id: '', label: 'auto', desc: 'Use your omp default model' },
  ],
  // Antigravity's slugs (`gemini-3.8-flash-high`, …) come from `agy models` for the signed-in
  // account; nothing dated is listed here, and the field stays free text for any slug it prints.
  antigravity: [
    { id: '', label: 'auto', desc: 'Use your Antigravity default model' },
  ],
  // Gemini CLI has no host catalog in cezar: the ids its ACP `session/new` answer lists (0.60), the
  // server's `KNOWN_PRESETS_BY_RUNNER.gemini`. A free API key serves the Flash models only.
  gemini: [
    { id: '', label: 'auto', desc: 'Use your Gemini CLI default model' },
    { id: 'gemini-3.5-flash', label: 'gemini-3.5-flash', desc: 'Fast; available on a free API key' },
    { id: 'gemini-3-flash-preview', label: 'gemini-3-flash-preview', desc: 'Preview Flash model' },
    { id: 'gemini-3.1-flash-lite', label: 'gemini-3.1-flash-lite', desc: 'Fastest, cheapest' },
    { id: 'gemini-2.5-pro', label: 'gemini-2.5-pro', desc: 'Deeper reasoning (paid tiers)' },
  ],
  kimi: [
    { id: '', label: 'auto', desc: 'Use your Kimi default model' },
  ],
}

/**
 * Bare id shapes that name a backend's OWN vendor. Structural rather than dated, which is the
 * point: once the preset lists stopped naming releases (#784, and Codex before it) a
 * list-membership test could no longer tell that `claude-opus-4-8` is Anthropic's, so the check
 * moved to the shape every such id shares — including ones that do not exist yet.
 *
 * Anchored on a BARE id on purpose. A gateway id names its provider explicitly
 * (`anthropic/claude-…`, `openai/gpt-…`) and is a legitimate custom model on a backend that
 * accepts one, so it is left alone here.
 */
const NATIVE_MODEL_ID_PREFIX: Partial<Record<Runner, RegExp>> = {
  claude: /^claude[-.]/,
  codex: /^gpt[-.]/,
  gemini: /^gemini[-.]/,
}

/** Runners that pick with the canonical `provider/model` convention and span every provider the
 *  host has configured, so an id they list is never EXCLUSIVE to them: pi offers
 *  `openai/gpt-5.1` as a preset and OpenCode serves the very same model from the very same
 *  provider. Their presets are therefore skipped when judging another runner's id.
 *
 *  This is the cockpit's half of the rule the server states structurally — a runner with no
 *  default provider cannot be contradicted, which is why `KNOWN_PRESETS_BY_RUNNER.pi` is empty
 *  in `packages/cezar/src/core/model-presets.ts`. Without it, adding pi's presets here would
 *  silently strip a pinned OpenCode model from the OpenCode picker.
 *
 *  It exempts a runner's PRESET LIST, never the vendor shapes above: those name a vendor's own
 *  native id space (`claude-…`, `gpt-…`), which a `provider/model` runner cannot claim either
 *  way, so a bare vendor id stays a cross-runner mismatch on pi and OpenCode as much as it is
 *  on the other backends. */
const PROVIDER_SPANNING_RUNNERS: readonly Runner[] = ['opencode', 'pi']

/** Runners whose own catalog ids ARE other vendors' bare ids (Copilot's `claude-sonnet-4`,
 *  Cursor's `gpt-5`) — mirrors `VENDOR_ID_HOSTING_RUNNERS` in `core/model-presets.ts`. */
const VENDOR_ID_HOSTING_RUNNERS: readonly Runner[] = ['copilot', 'cursor']

/** Keep recognized presets from another backend out of a runner's custom-model escape hatch
 * (#480).
 * Unknown ids remain valid custom models; only a known cross-runner mismatch is discarded. */
export function modelConflictsWithRunner(model: string, runner: Runner): boolean {
  if (!model || MODELS_BY_RUNNER[runner].some((preset) => preset.id === model)) return false
  if (NATIVE_MODEL_ID_PREFIX[runner]?.test(model)) return false
  // Before the preset lists: `gpt-5.1-codex` is codex's preset AND a Copilot id.
  if (VENDOR_ID_HOSTING_RUNNERS.includes(runner) && Object.values(NATIVE_MODEL_ID_PREFIX).some((p) => p.test(model))) return false
  return Object.entries(MODELS_BY_RUNNER).some(
    ([other, presets]) =>
      other !== runner &&
      !PROVIDER_SPANNING_RUNNERS.includes(other as Runner) &&
      presets.some((preset) => preset.id !== '' && preset.id === model),
  ) || Object.entries(NATIVE_MODEL_ID_PREFIX).some(
    ([other, prefix]) => other !== runner && prefix.test(model),
  )
}

export function modelsForRunner(
  runner: Runner,
  catalog?: RunnerModelCatalogResponse,
  customIds: readonly (string | null | undefined)[] = [],
): readonly ModelPreset[] {
  const presets = MODELS_BY_RUNNER[runner] ?? MODELS_BY_RUNNER.claude
  const discovered = runnerDiscoversModels(runner) ? (catalog?.models ?? []) : []
  // A live catalog REPLACES the presets rather than extending them: the whole point is that the
  // host CLI, not this file, decides which models exist. The presets come back the moment
  // discovery has nothing — a missing, old or logged-out CLI leaves a usable picker, never an
  // `auto`-only one (#784).
  const base = discovered.length > 0 ? [autoPreset(presets)] : [...presets]
  const seen = new Set(base.map((model) => model.id))
  // `discovered` is already empty for a runner without discovery, so no second gate is needed.
  for (const model of discovered) {
    if (!model.id || seen.has(model.id)) continue
    seen.add(model.id)
    base.push({ id: model.id, label: model.label || model.id, desc: model.description })
  }
  // Native settings may contain a provider-specific/custom id that is not in
  // cezar's static catalog. Keep it representable so the initial selection
  // matches the agent's own configured default on every backend.
  for (const id of customIds) {
    if (!id || seen.has(id) || modelConflictsWithRunner(id, runner)) continue
    seen.add(id)
    base.push({ id, label: id, desc: 'Custom or legacy model' })
  }
  return base
}

/** `auto` survives every discovery outcome — it is cezar's own entry (no `--model` at all), not
 *  something a CLI can stop offering. */
function autoPreset(presets: readonly ModelPreset[]): ModelPreset {
  return presets.find((preset) => preset.id === '') ?? { id: '', label: 'auto', desc: '' }
}

/** How each discovery runner is named in the picker's status line. Keyed by
 *  `ModelDiscoveryRunner` on purpose: a runner gaining discovery cannot forget its label here. */
const DISCOVERY_RUNNER_LABEL: Record<ModelDiscoveryRunner, string> = {
  claude: 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode',
  junie: 'Junie',
  cursor: 'Cursor',
  antigravity: 'Antigravity',
  kimi: 'Kimi',
}

/** Display name for runner-native wording ("Claude default"); every effort runner discovers models. */
export function discoveryRunnerLabel(runner: Runner): string {
  return runnerDiscoversModels(runner) ? DISCOVERY_RUNNER_LABEL[runner] : runner
}

export function modelCatalogStatus(
  runner: Runner,
  catalog?: RunnerModelCatalogResponse,
  failed = false,
): string | undefined {
  if (!runnerDiscoversModels(runner)) return undefined
  const name = DISCOVERY_RUNNER_LABEL[runner]
  if (catalog?.stale) return `Using cached ${name} model list`
  if (failed || catalog?.source === 'unavailable') return `Latest ${name} models unavailable`
  return undefined
}

/** Effort levels are advertised per discovered model (Codex `model/list`, Claude `list_models`), never per runner. */
export function reasoningEffortsForModel(
  runner: Runner,
  model: string,
  catalog: RunnerModelCatalogResponse | undefined,
): readonly ReasoningEffortOption[] {
  if (!runnerSupportsReasoningEffort(runner) || model === '' || catalog?.runner !== runner) return []
  return catalog.models.find((candidate) => candidate.id === model)?.reasoningEfforts ?? []
}

/** A stale draft effort is never sent after its runner/model capability disappears. */
export function resolveReasoningEffort(
  picked: string | null,
  runner: Runner,
  model: string,
  catalog: RunnerModelCatalogResponse | undefined,
): string {
  const options = reasoningEffortsForModel(runner, model, catalog)
  return picked !== null && options.some((option) => option.id === picked) ? picked : ''
}

/** Which runners the pill offers, from the health checks (legacy `renderChrome`). The `claude`
 *  fallback when nothing is detected is deliberate legacy behavior: the form must always have
 *  a runner, and claude is the default engine. */
export function availableRunners(checks: readonly BackendCheck[]): Runner[] {
  const available = RUNNERS.map((r) => r.id).filter((id) =>
    checks.some((c) => c.name === id && c.available),
  )
  return available.length > 0 ? available : ['claude']
}

/** The effective runner: the user's pick when still installed, else the configured default
 *  when installed, else the first available (legacy preselection order). */
export function resolveRunner(
  picked: Runner | null,
  available: readonly Runner[],
  preferred: Runner,
): Runner {
  if (picked !== null && available.includes(picked)) return picked
  if (available.includes(preferred)) return preferred
  return available[0] ?? 'claude'
}

/** The runner field shared by every NEW-run surface. Explicit/sticky intent always rides the
 * request; only an untouched pick matching the active project's known default may be omitted. */
export function runnerOverride(
  runner: Runner,
  defaultRunner: Runner | undefined,
  explicit = false,
): Runner | undefined {
  return !explicit && runner === defaultRunner ? undefined : runner
}

/** The effective model: the user's pick when it exists in the selected runner's presets, else
 *  the configured per-runner default (Settings → Agents `defaultModels`, R6 1.5) when IT is a
 *  known preset, else auto (`''`). An explicit pick — including picking auto — always beats
 *  the configured default (`picked: ''` is a pick; only `null` means "never touched").
 *  Deliberately STRICTER than legacy, which kept a stale `taskModel` in state while displaying
 *  auto — here what is displayed is what is sent. */
export function resolveModel(
  picked: string | null,
  runner: Runner,
  defaults?: Partial<Record<Runner, string>>,
  catalog?: RunnerModelCatalogResponse,
): string {
  const models = modelsForRunner(runner, catalog, [picked, defaults?.[runner]])
  if (picked !== null && models.some((m) => m.id === picked)) return picked
  const preset = defaults?.[runner]
  if (preset !== undefined && models.some((m) => m.id === preset)) return preset
  return ''
}

export function sourceExists(
  source: TaskSource,
  skills: readonly Skill[],
  workflows: readonly WorkflowDef[],
): boolean {
  return source.source === 'skill'
    ? skills.some((s) => s.name === source.ref)
    : workflows.some((w) => w.name === source.ref)
}

/**
 * The effective source: the draft's own pick when the catalog still has it, else NOTHING.
 *
 * `null` is the composer's empty state — no skill and no workflow — and it is what `/new` now
 * opens on. Two mechanisms were removed here, both deliberately:
 *
 *  - the persisted `lastTask` no longer preselects. It was load-bearing for one thing: the
 *    picker remembering a way of working across visits. It also meant a skill picked once sat
 *    in the pill for every task afterwards, with no way out that reads as one (the composer
 *    offered no deselect at all — the only exit was picking the `quick-task` WORKFLOW, which
 *    is what this change is a fix for). `lastTask` is still WRITTEN, so an older cockpit reading
 *    the same `ui-state.json` behaves exactly as it always did.
 *  - the cold quick-task/first-skill fallback chain is gone with it: `null` says "nothing is
 *    selected" honestly, and `buildCreateRunBody` is the one place that turns that into the
 *    plain built-in run the server performs.
 *
 * The existence check stays: a skill deleted since it was drafted must not stay in the pill.
 */
export function resolveSource(
  candidate: TaskSource | null | undefined,
  skills: readonly Skill[],
  workflows: readonly WorkflowDef[],
): TaskSource | null {
  return candidate && sourceExists(candidate, skills, workflows) ? candidate : null
}

// ---- cez-harness (spec 2026-07-23-harness-orchestration) -------------------------------------

/** The built-in staged multi-model workflows. Mirrors `src/harness/workflows.ts` — the server
 *  is authoritative; these names gate only which composer shows the harness panel. */
export const HARNESS_WORKFLOWS = ['harness-fix-issue', 'harness-implement-feature'] as const

export const HARNESS_SETUP_SKILL = 'cez-setup-harness'
export const HARNESS_CONFIGURE_PROMPT = 'Configure the multi-model agent harness for this repository — detect and bind the reviewer and worker models I actually have access to.'
export const HARNESS_CHECK_PROMPT = 'Run cez-setup-harness --check and report the current model readiness table without changing anything.'

/** The Configure-models prefill (the harness dialog's primary action): the interactive
 *  `cez-setup-harness` task, staged **in the repo working tree** — setup writes
 *  `.ai/agentic.config.json` + hooks for the human to review, and a throwaway worktree
 *  would strand them on a `cez/` branch (a stale worktree base once hid the config
 *  entirely: run 9788d87f). */
export function harnessSetupPrefill(text = HARNESS_CONFIGURE_PROMPT): {
  composerMode: 'task'
  source: TaskSource
  text: string
} {
  return {
    composerMode: 'task',
    source: { source: 'skill', ref: HARNESS_SETUP_SKILL },
    text,
  }
}

/** The setup task runs in the checkout as a property of its SOURCE, never as a Worktree choice
 *  written into the sticky draft: that choice outlived setup and put every later ordinary task in
 *  place. */
export function runsInPlace(skill: Pick<Skill, 'name' | 'source'> | undefined): boolean {
  // The bundled skill only: a user's own skill under that name keeps the worktree.
  return skill?.name === HARNESS_SETUP_SKILL && skill.source === 'bundled'
}

/** The harness workflow a source selects, or null — the switch that shows the harness panel,
 *  sends the `harness` body field, and swaps the suggestion row. Resolved against the catalog
 *  when there is one: the server keys the harness on `source: 'built-in'` and 400s a `harness`
 *  body on a repo's own workflow file under the same name (review round 2). Without a catalog
 *  (its fetch failed) the name alone decides, and the server judges. */
export function harnessWorkflowName(
  source: TaskSource | null | undefined,
  workflows?: readonly WorkflowDef[],
): string | null {
  if (source?.source !== 'workflow' || !(HARNESS_WORKFLOWS as readonly string[]).includes(source.ref)) return null
  if (workflows && !workflows.some((w) => w.name === source.ref && w.source === 'built-in')) return null
  return source.ref
}

/** The Task tab's workflow catalog: harness workflows live in the Multi-model tab only, so
 *  the ordinary picker never shows them (user feedback 2026-07-23: two entry points confuse). */
export function withoutHarnessWorkflows(workflows: readonly WorkflowDef[]): WorkflowDef[] {
  // Only the built-ins: a user's file under the same name is an ordinary workflow.
  return workflows.filter((w) => !(w.source === 'built-in' && (HARNESS_WORKFLOWS as readonly string[]).includes(w.name)))
}

/**
 * The exact `POST /api/runs` body the legacy form sends:
 *  - a skill runs as a one-step inline chain (spec 008's API — the same shape the inbox and
 *    the bookmarklet auto-start use): `steps: [{ id: 'task', name, skill, prompt: '{{task}}' }]`;
 *  - a workflow goes by name;
 *  - NO source (`null` — the composer's empty state) goes by the built-in `quick-task` name,
 *    because `POST /runs` requires exactly one of `workflow`/`steps`. That name is also what
 *    the server resolves an inbox/bookmarklet run to, so "nothing selected" and "quick-task
 *    selected" are the same run, which is exactly why the picker offers only one of them;
 *  - an explicit/sticky `runner` always rides the request; an untouched runner is omitted only
 *    when it equals the active project's known default (unknown defaults and connected fallbacks
 *    stay explicit);
 *  - `model`/`variants`/`images` only when they say something (`''`/1/empty mean "default").
 */
export function buildCreateRunBody(opts: {
  task: string
  /** `null` — nothing picked — runs the built-in `quick-task`. */
  source: TaskSource | null
  model: string
  /** Empty means the selected Codex model's native default; it is omitted on the wire. */
  reasoningEffort?: string
  /** Native coding-agent settings stay visible, but a locked model is never a request override. */
  modelsLocked?: boolean
  runner: Runner
  /** True when the draft contains a sticky/user runner choice rather than an untouched default. */
  runnerExplicit?: boolean
  defaultRunner?: Runner
  /** Per-task agent account (spec 2026-07-29-agent-profiles) — the composer's override of the
   *  project's own selection, applying to `runner`. Absent/empty follows the project. */
  agentProfile?: string | null
  variants: number
  images: readonly AttachmentEntry[]
  /** false → run in the repo working tree, no worktree (single runs only). Sent only when
   *  explicitly off; the default (isolated worktree) stays implicit. */
  worktree?: boolean
  /** With the worktree off: fork the checkout onto a new branch first, named `branch` when
   *  given (spec 2026-10-19-repo-git-sync). Ignored with the worktree on or for variants. */
  newBranch?: boolean
  branch?: string
  /** true → autonomous run (never pauses for the user). Sent only when on. */
  autonomous?: boolean
  /** false → do not ask the agent for follow-up todos. Sent only when off. */
  generateFollowups?: boolean
  /** The inbox entry this composer was prefilled from (`/new?…&todo=`, #374) — sent back so
   *  the server records the started run on it. Empty/absent for every other launch.
   *  Independent of `generateFollowups`: starting a task FROM a follow-up still marks that
   *  entry started, even when the new task itself won't generate follow-ups of its own. */
  todoId?: string
  /** The role lineup the panel composed. Sent only when `source` IS a harness workflow —
   *  the server 400s a `harness` field anywhere else, so the rule lives here, once.
   *  (The named `profile` alternative was dropped from the composer 2026-07-27; the server
   *  still accepts it from scripted callers.) */
  harnessRoles?: HarnessRoles
  harnessIssueId?: string
  harnessSkillProfile?: HarnessSkillProfile
  harnessBaseAcknowledgement?: {
    configuredBase: string
    remoteDefault: string
    reason: string
  }
  /** The loaded workflow catalog, so a harness NAME is sent as a harness only when it is the
   *  built-in (see `harnessWorkflowName`). Absent when the catalog never loaded. */
  workflows?: readonly WorkflowDef[]
  /** The Dispatch toggle (spec 2026-09-10-dispatch): `{}` is the bare toggle — split it, engine
   *  defaults — and the keys are the limits from its settings. `null`/absent = off, and the key
   *  stays off the wire: its PRESENCE is what makes the server compose the dispatch-mode prompt
   *  and force the worktree. */
  dispatch?: DispatchIntent | null
  /** A read-only Ask task (spec 2026-10-20-trunk-based-projects) — single runs only. */
  readOnly?: boolean
  /** The project defaults to in-place, so an isolated worktree must be asked for explicitly. */
  inPlaceByDefault?: boolean
  /** Task tag ids (spec 2026-11-23-task-tags); sent only when there are some. */
  tagIds?: readonly string[]
}): CreateRunInput {
  const {
    task,
    source,
    model,
    reasoningEffort,
    modelsLocked,
    runner,
    runnerExplicit,
    defaultRunner,
    agentProfile,
    variants,
    images,
    worktree,
    newBranch,
    branch,
    autonomous,
    generateFollowups,
    todoId,
    harnessRoles,
    harnessIssueId,
    harnessSkillProfile,
    harnessBaseAcknowledgement,
    workflows,
    dispatch,
    readOnly,
    inPlaceByDefault,
    tagIds,
  } = opts
  const asking = readOnly === true && variants <= 1 && !dispatch
  const inPlace = worktree === false && variants <= 1 && !dispatch && !asking
  return {
    task,
    ...(source?.source === 'skill'
      ? { steps: [{ id: 'task', name: source.ref, skill: source.ref, prompt: '{{task}}' }] }
      : { workflow: source?.ref ?? QUICK_TASK }),
    model: modelsLocked ? undefined : model || undefined,
    ...(modelsLocked || !reasoningEffort ? {} : { reasoningEffort }),
    runner: runnerOverride(runner, defaultRunner, runnerExplicit),
    // Sent only when the user picked one — an absent key is "follow the project", which is what
    // every launch that never touched the control means.
    agentProfile: agentProfile || undefined,
    variants: variants > 1 ? variants : undefined,
    images: images.length > 0 ? [...images] : undefined,
    // Off only matters for a single run — variants always isolate. On is sent only against an
    // in-place project default, which would otherwise win.
    worktree: asking
      ? undefined
      : worktree === false && variants <= 1
        ? false
        : inPlaceByDefault && worktree !== false && variants <= 1
          ? true
          : undefined,
    ...(asking ? { readOnly: true } : {}),
    ...(inPlace && newBranch ? { newBranch: true, ...(branch?.trim() ? { branch: branch.trim() } : {}) } : {}),
    autonomous: autonomous === true ? true : undefined,
    generateFollowups: generateFollowups === false ? false : undefined,
    todoId: todoId || undefined,
    harness:
      harnessWorkflowName(source, workflows) !== null
        ? {
            skillProfile: harnessSkillProfile ?? 'generic',
            ...(harnessRoles ? { roles: harnessRoles } : {}),
            ...(source?.ref === 'harness-fix-issue' && harnessIssueId ? { issueId: harnessIssueId } : {}),
            ...(harnessBaseAcknowledgement
              ? { baseAcknowledgement: harnessBaseAcknowledgement }
              : {}),
          }
        : undefined,
    dispatch: dispatch ?? undefined,
    ...(tagIds && tagIds.length > 0 ? { tags: tagIds.map((id) => ({ id })) } : {}),
  }
}

/**
 * The project's preselected skill (spec 2026-10-20-trunk-based-projects): its Ask skill for a
 * read-only task, else its default skill — only when that skill exists in the catalog. `null`
 * skills means the catalog failed to load: keep the configured name and let the server judge it.
 */
export function projectDefaultSource(
  config: { defaultSkill?: string | null; askSkill?: string | null } | undefined,
  readOnly: boolean,
  skills: readonly Skill[] | null,
): TaskSource | null {
  const name = (readOnly ? config?.askSkill : config?.defaultSkill) ?? null
  return name && (skills === null || skills.some((skill) => skill.name === name)) ? { source: 'skill', ref: name } : null
}

/** A trunk-based project asks by default when the message reads as a question. */
export function looksLikeQuestion(text: string): boolean {
  return /\?\s*$/.test(text.trim())
}

/** The automation editor persists the exact New task serialization, with only the transport-
 * specific `task` key renamed to `prompt`. Images and inbox provenance are deliberately absent:
 * an automation is a reusable template, not one browser submission. */
export function buildAutomationTask(
  opts: Parameters<typeof buildCreateRunBody>[0],
): Omit<CreateRunInput, 'task' | 'images' | 'todoId'> & { prompt: string } {
  // A reusable template has no per-launch branch: an automation always runs with its own policy.
  const { task, images: _images, todoId: _todoId, newBranch: _nb, branch: _b, ...body } = buildCreateRunBody(opts)
  return { prompt: task, ...body }
}

/** Where a successful POST navigates: the run's thread — for ×2/×3 the FIRST variant's thread,
 *  exactly what legacy `handleStarted` selects. */
export function startedRunPath(response: CreateRunResponse): string {
  const first = 'runs' in response ? response.runs[0] : response
  return first ? `/tasks/${first.id}` : '/'
}
