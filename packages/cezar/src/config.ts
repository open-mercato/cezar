import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { perRunner } from '@open-mercato/cezar-contract';
import { worktreeLifecycleConfigSchema } from '@open-mercato/cezar-contract';
import { DEFAULT_ARCHIVED_TASK_DELETE_DAYS, DEFAULT_WORKTREE_IDLE_DAYS, DEFAULT_WORKTREE_REMOVE_GRACE_HOURS, loadWorkspaceConfig, type WorkspaceConfig } from './workspace/config.ts';
import { RUNNER_IDS } from './core/agent-runner.ts';

/**
 * Optional advanced config at `.ai/cezar/config.json`. Zero-config rule:
 * a missing file behaves exactly like the default below, an unreadable or
 * invalid file degrades to the default too (never blocks startup). The key
 * can be overridden or emptied (`"skillsRepos": []` disables team skills).
 */
const skillsRepoSchema = z.object({
  /** `owner/name` (GitHub shorthand), a full git URL, or a local/file:// path. */
  repo: z.string().min(1),
  ref: z.string().min(1).default('main'),
});

export type SkillsRepoSource = z.infer<typeof skillsRepoSchema>;

export const DEFAULT_SKILLS_REPOS: SkillsRepoSource[] = [
  { repo: 'open-mercato/skills', ref: 'main' },
];

/** Last-resort retention when neither the repo nor the workspace says anything. */
export const DEFAULT_WORKTREE_RETENTION = 10;

/** Bounds for `worktreeRetention` — shared with the presence probe below, so the
 *  "does this repo set its own?" question is answered by the same rule the
 *  schema enforces (and mirrors the workspace default's bounds). */
const worktreeRetentionSchema = z.number().int().min(0).max(1000);

export const configSchema = z.object({
  // Runtime lifecycle gates use the strict reader, never this boot-safe fallback.
  worktreeLifecycle: worktreeLifecycleConfigSchema.optional().catch(undefined),
  skillsRepos: z.array(skillsRepoSchema).default(DEFAULT_SKILLS_REPOS),
  /** How many tasks may run at once (spec 006). Non-git dirs always run 1. */
  maxParallel: z.number().int().min(1).max(16).default(2),
  /**
   * Count-based worktree retention (#483): keep the last N *finished*
   * worktrees materialized on disk; reclaim older ones (directory only — the
   * `cez/<id8>` branch is kept, so the work stays recoverable). 0 = unlimited
   * (never auto-reclaim). Default 10. `.catch(10)` keeps it additive-safe: a
   * bad value degrades to the default instead of discarding the rest.
   */
  worktreeRetention: worktreeRetentionSchema.default(DEFAULT_WORKTREE_RETENTION).catch(DEFAULT_WORKTREE_RETENTION),
  /** Age retention: reclaim a non-active task's worktree after N days without activity (branch
   *  kept); 0 = off. Absent = the workspace's `resources.worktreeIdleDaysDefault` (7). */
  worktreeIdleDays: z.number().int().min(0).max(365).optional().catch(undefined),
  /** Delete archived tasks after N days; 0 = never. Absent = the workspace's
   *  `resources.archivedTaskDeleteDaysDefault` (90). */
  archivedTaskDeleteDays: z.number().int().min(0).max(3650).optional().catch(undefined),
  /**
   * Per-task memory ceiling in MiB (whole process tree). When a running task's
   * RSS crosses this the engine pauses it with a warning and lets the queue
   * advance (#memory-guard). 0 / unset = no limit. `.catch(undefined)` keeps
   * the key additive-safe: a bad value degrades to "no limit".
   */
  memoryLimitMb: z.number().int().min(0).max(1_048_576).optional().catch(undefined),
  /**
   * Which agent backend a task uses unless overridden per task (GUI) or per
   * step (workflow). The GUI only offers runners actually installed; this is
   * the preselected default. Also the runner the chain planner uses.
   */
  defaultRunner: z.enum(RUNNER_IDS).default('claude'),
  /** Model for the chain planner (spec 008) — cheap but reliable at JSON. */
  plannerModel: z.string().min(1).default('sonnet'),
  /** Model for the task namer (spec 2026-07-17-task-auto-naming) — the cheapest
   *  alias that answers strict JSON; naming is fire-and-forget and never blocks. */
  namerModel: z.string().min(1).default('haiku'),
  /** Per-runner namer model (#2012). Unset for a runner = discovery's cheapest tier, else a
   *  static default, else no LLM naming on that runner (`runs/namer-model.ts`). */
  namerModels: perRunner(z.string().trim().min(1).max(200).optional())
    .optional()
    .catch(undefined),
  /** Live title updates: refresh the display title through the namer on each
   *  turn end. Absent = the `CEZ_TITLE_UPDATES` env decides (default ON — owner
   *  decision on PR #479). */
  liveTitleUpdates: z.boolean().optional(),
  /** Optional diff-first review gate (#489): when a successful run with changes
   *  should park at `review` for a human. Absent = the `CEZ_REVIEW_GATE` env
   *  decides (default OFF — the deliberate inverse of `liveTitleUpdates`).
   *  Autonomous runs always skip the gate regardless of this. */
  reviewGate: z.boolean().optional(),
  /**
   * Branch task worktrees fork from and draft PRs target (e.g. `develop`).
   * Unset = the branch currently checked out. Settable from the Repo tab.
   */
  baseBranch: z.string().trim().min(1).optional(),
  /**
   * Default extra system prompt applied to every run's agent steps (claude:
   * `--append-system-prompt`; codex/opencode: prepended to the opening user
   * message — the AgentRunSpec seam handles the per-backend delivery).
   * Settings is the single edit place; `POST /api/runs` can override it per
   * run (`systemPrompt`). `.catch(undefined)` keeps the key additive-safe: a
   * bad value degrades to unset without discarding the rest of the config.
   */
  systemPrompt: z.string().trim().min(1).max(20_000).optional().catch(undefined),
  /**
   * Free-text branch naming instructions (spec 2026-10-11-branch-naming-instructions): the
   * creation-time namer derives the task branch from the first prompt under these rules.
   * Absent = `cez/<id8>`. `.catch(undefined)` keeps it additive-safe like `systemPrompt`.
   */
  branchNaming: z.string().trim().min(1).max(4_000).optional().catch(undefined),
  /**
   * Per-runner default model preset (Settings → Agents, redesign R6 1.5): the
   * model id the composer preselects for that runner. Missing = auto (the
   * runner decides). A capability (`model`), never a vendor config format.
   * `.catch(undefined)` keeps the key additive-safe like `systemPrompt`: a
   * bad value degrades to unset without discarding the rest of the config.
   */
  defaultModels: perRunner(z.string().trim().min(1).max(200).optional())
    .optional()
    .catch(undefined),
  /**
   * Per-runner "auto is the default" override (#906). Additive and independent
   * of `defaultModels` on purpose: absence of a preset cannot express an
   * explicit auto, because the answer then falls through to the coding agent's
   * OWN settings file — so a user whose `~/.claude/settings.json` names a model
   * had no way to say "ignore that, run with no `--model` flag" short of
   * editing the vendor's file by hand.
   *
   * A separate boolean rather than an `"auto"` sentinel inside `defaultModels`
   * because an older cezar reading this file would pass such a sentinel
   * straight to `--model`; a key it has never heard of it simply ignores.
   * `true` means auto; anything else is no opinion, and the writers delete the
   * key rather than storing `false`.
   */
  defaultModelsAuto: perRunner(z.boolean().optional())
    .optional()
    .catch(undefined),
  /**
   * Make each coding agent's native model setting authoritative. This is an
   * optional repo-level counterpart to `CEZ_AGENT_MODELS_LOCKED=1`; absent or
   * false preserves the ordinary per-runner model selector.
   */
  modelsLocked: z.boolean().optional().catch(undefined),
  /**
   * Trunk-based projects (spec 2026-10-20-trunk-based-projects). Every key is optional and
   * absent = today's branch-per-task behavior. `profile` only labels the preset the cockpit applied;
   * the behavior comes from the individual keys below.
   */
  profile: z.enum(['branches', 'trunk']).optional().catch(undefined),
  /** Where a task works unless the composer says otherwise: `in-place` = the repo checkout. */
  taskWorkspace: z.enum(['worktree', 'in-place']).optional().catch(undefined),
  /** How an in-place task's finished changes reach the base branch. `auto` commits, rebases,
   *  runs `requiredChecks` and pushes; a git-tracked config.json cannot grant it. */
  landing: z.enum(['review', 'auto']).optional().catch(undefined),
  /** Shell commands every auto-land must pass, run in the checkout after the rebase. */
  requiredChecks: z.array(z.string().trim().min(1).max(2_000)).max(10).optional().catch(undefined),
  /** Skill the composer preselects for a new task, and for a read-only (Ask) task. */
  defaultSkill: z.string().trim().min(1).max(200).optional().catch(undefined),
  askSkill: z.string().trim().min(1).max(200).optional().catch(undefined),
  /** Claude Code tasks skip every permission prompt (`--permission-mode bypassPermissions`).
   *  Off by default; see `bypassPermissionsBlocked` for where it is not honored. */
  bypassPermissions: z.boolean().optional().catch(undefined),
  /** Claude Code asks instead of denying a tool outside the step's allow list, and the cockpit answers
   *  the prompt (`--permission-prompt-tool stdio`). Absent = today's `dontAsk`. Read-only tasks and
   *  `bypassPermissions` win. `acceptEdits` is capped by the runner to steps that already allow edits.
   *
   *  The RAW key also accepts `'off'` (this repo opts out of the machine default) and falls back to
   *  `~/.cezar/config.json` `agentDefaults.claudePermissionMode` when absent — both resolved by
   *  `withMachineDefaults` BEFORE parsing, so the parsed value is only ever `manual | acceptEdits | undefined`
   *  and `'off'` never reaches a run. An older cezar's enum refuses `'off'` and degrades to the default. */
  claudePermissionMode: z.enum(['manual', 'acceptEdits']).optional().catch(undefined),
});

export type CezConfig = z.infer<typeof configSchema>;

/** What a repo's own `claudePermissionMode` may say; `'off'` = "no prompts here, whatever the machine default is". */
const projectPermissionModeSchema = z.enum(['manual', 'acceptEdits', 'off']);
export type ProjectClaudePermissionMode = z.infer<typeof projectPermissionModeSchema>;

/** A repo's own raw value, or `undefined` for "no opinion" — absent and invalid look the same, like `ownWorktreeRetention`. */
function ownPermissionMode(value: unknown): ProjectClaudePermissionMode | undefined {
  const parsed = projectPermissionModeSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Fold the machine-wide agent defaults under a repo's own config (spec 2026-07-29-agent-profiles).
 *
 * Applied to the RAW object, before parsing, for the reason `ownWorktreeRetention` documents just
 * below: `defaultRunner`'s `.default('claude')` materializes the key, so after a parse there is no
 * telling "the user chose claude" from "the user said nothing". Merging first keeps the wire shape
 * exactly as it has always been — `defaultRunner` and the model presets stay always-present — while
 * making an absent key mean "ask the machine".
 *
 * A repo key always wins, and `models` merges per RUNNER rather than wholesale: pinning claude's
 * model in one repo must not silently discard the machine's codex preset.
 *
 * `claudePermissionMode` follows the same rule with one twist: the repo's `'off'` is an opinion that
 * RESOLVES TO NO MODE, so it beats the machine default and then disappears here — nothing downstream
 * (`ActiveRun`, `AgentRunSpec`, `buildClaudeArgs`) ever sees it. An invalid own value is no opinion.
 */
function withMachineDefaults(raw: unknown, machine: WorkspaceConfig['agentDefaults']): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = {};
  const own = raw as Record<string, unknown>;
  const ownModels = own.defaultModels && typeof own.defaultModels === 'object'
    ? own.defaultModels as Record<string, unknown>
    : undefined;
  const models = { ...machine.models, ...ownModels };
  const rest = { ...own };
  delete rest.claudePermissionMode;
  const permissionMode = ownPermissionMode(own.claudePermissionMode) ?? machine.claudePermissionMode;
  return {
    ...rest,
    ...(permissionMode === 'manual' || permissionMode === 'acceptEdits' ? { claudePermissionMode: permissionMode } : {}),
    ...(own.defaultRunner === undefined && machine.runner !== undefined
      ? { defaultRunner: machine.runner }
      : {}),
    ...(Object.keys(models).length > 0 ? { defaultModels: models } : {}),
  };
}

/**
 * Read `.ai/cezar/config.json` on demand — never cached, never throws.
 *
 * Also reads the machine-wide defaults, which is one more small JSON read and deliberately not
 * cached for the same reason this one is not: `~/.cezar/` is shared by every cezar process on the
 * machine, so a snapshot is a staleness bug.
 */
export async function loadConfig(repoRoot: string): Promise<CezConfig> {
  const machine = (await loadWorkspaceConfig()).agentDefaults;
  let raw: string;
  try {
    raw = await readFile(join(repoRoot, '.ai/cezar', 'config.json'), 'utf8');
  } catch {
    return configSchema.parse(withMachineDefaults({}, machine));
  }
  try {
    const parsed = configSchema.safeParse(withMachineDefaults(JSON.parse(raw), machine));
    if (parsed.success) return parsed.data;
  } catch {
    // fall through — malformed JSON degrades to the default
  }
  return configSchema.parse(withMachineDefaults({}, machine));
}

/**
 * The repo's OWN `claudePermissionMode` (`'off'` included), or `undefined` when its file holds none
 * (absent, invalid, no file, malformed JSON). `loadConfig` cannot answer this: it folds the machine
 * default in, so a parsed config cannot tell "this repo chose manual" from "this repo said nothing".
 */
export async function readOwnClaudePermissionMode(repoRoot: string): Promise<ProjectClaudePermissionMode | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(join(repoRoot, '.ai/cezar', 'config.json'), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    return ownPermissionMode((parsed as Record<string, unknown>).claudePermissionMode);
  } catch {
    return undefined;
  }
}

/**
 * The repo's OWN `worktreeRetention`, or `undefined` when it doesn't set one.
 *
 * `loadConfig` cannot answer this: the schema's `.default(10).catch(10)`
 * materializes the key, so a parsed config can't tell "the user chose 10" from
 * "the user said nothing". So we probe the raw file — a key that is absent (or
 * carries a value the schema would refuse) means the repo has no opinion, and
 * the workspace default gets to seed it.
 */
async function ownWorktreeRetention(repoRoot: string): Promise<number | undefined> {
  let raw: string;
  try {
    raw = await readFile(join(repoRoot, '.ai/cezar', 'config.json'), 'utf8');
  } catch {
    return undefined; // no file — nothing set
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return undefined;
    const value = (parsed as Record<string, unknown>).worktreeRetention;
    if (value === undefined) return undefined;
    const field = worktreeRetentionSchema.safeParse(value);
    return field.success ? field.data : undefined;
  } catch {
    return undefined; // malformed JSON — same as unset
  }
}

/**
 * The default skills repos that are *opt-in per skill* (the "import OM skills"
 * flow): the set of repo identifiers a user must explicitly import from before
 * their skills join the catalog. This is exactly `DEFAULT_SKILLS_REPOS` when the
 * repo has NOT configured its own `skillsRepos` — the zero-config majority — and
 * empty once a repo takes control by setting `skillsRepos` (then everything it
 * lists auto-loads, unchanged).
 *
 * `loadConfig` cannot answer this: the schema's `.default(DEFAULT_SKILLS_REPOS)`
 * materializes the key, so a parsed config can't tell "the user chose these" from
 * "the user said nothing". So we probe the raw file for the key's presence — the
 * same reason `ownWorktreeRetention` below reads the raw JSON.
 */
export async function projectGatedSkillsRepos(repoRoot: string): Promise<Set<string>> {
  const none = new Set<string>();
  let raw: string;
  try {
    raw = await readFile(join(repoRoot, '.ai/cezar', 'config.json'), 'utf8');
  } catch {
    // No file — the defaults are in effect, so they are the opt-in set.
    return new Set(DEFAULT_SKILLS_REPOS.map((r) => r.repo));
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') {
      return new Set(DEFAULT_SKILLS_REPOS.map((r) => r.repo));
    }
    // The user took control of the source list — nothing is gated; a value the
    // schema would refuse degrades to the default too (same as `loadConfig`).
    if ((parsed as Record<string, unknown>).skillsRepos !== undefined && configSchema.safeParse(parsed).success) {
      return none;
    }
    return new Set(DEFAULT_SKILLS_REPOS.map((r) => r.repo));
  } catch {
    // Malformed JSON degrades to the default (which loadConfig also does).
    return new Set(DEFAULT_SKILLS_REPOS.map((r) => r.repo));
  }
}

/** A repo the user added in Global settings is an explicit choice — never gated, whatever the project says. */
export async function gatedSkillsRepos(repoRoot: string): Promise<Set<string>> {
  const gated = await projectGatedSkillsRepos(repoRoot);
  const org = (await loadWorkspaceConfig().catch(() => null))?.orgSkillsRepos ?? [];
  for (const src of org) gated.delete(src.repo);
  return gated;
}

/**
 * Effective worktree retention for a repo (#483 + spec
 * 2026-07-20-multi-project-workspace). Precedence, exactly what Settings →
 * Worktrees promises: the repo's own `worktreeRetention` wins whenever it sets
 * one; otherwise the workspace's `resources.worktreeRetentionDefault` seeds it;
 * an absent/unreadable workspace config keeps the historical 10. Every
 * enforcement site (boot sweeps, terminal transitions, the reclaim route) must
 * go through here so the setting can never be a lie.
 */
export async function resolveWorktreeRetention(repoRoot: string): Promise<number> {
  const own = await ownWorktreeRetention(repoRoot);
  if (own !== undefined) return own;
  const workspace = await loadWorkspaceConfig().catch(() => null);
  return workspace?.resources.worktreeRetentionDefault ?? DEFAULT_WORKTREE_RETENTION;
}

/**
 * Effective age retention in days for a repo, same precedence as `resolveWorktreeRetention`: the
 * repo's own `worktreeIdleDays`, else the workspace's `resources.worktreeIdleDaysDefault`, else 7.
 * 0 = off.
 */
export async function resolveWorktreeIdleDays(repoRoot: string): Promise<number> {
  const own = (await loadConfig(repoRoot).catch(() => null))?.worktreeIdleDays;
  if (own !== undefined) return own;
  const workspace = await loadWorkspaceConfig().catch(() => null);
  return workspace?.resources.worktreeIdleDaysDefault ?? DEFAULT_WORKTREE_IDLE_DAYS;
}

/** How long (ms) a task's worktree waits after the task ends before automatic removal: the
 *  workspace's `resources.worktreeRemoveGraceHours` (default 24; 0 = immediate). */
export async function resolveWorktreeRemoveGraceMs(): Promise<number> {
  const workspace = await loadWorkspaceConfig().catch(() => null);
  return (workspace?.resources.worktreeRemoveGraceHours ?? DEFAULT_WORKTREE_REMOVE_GRACE_HOURS) * 3_600_000;
}

/** Effective archived-task lifetime in days for a repo (0 = never), same precedence as
 *  `resolveWorktreeIdleDays`. */
export async function resolveArchivedTaskDeleteDays(repoRoot: string): Promise<number> {
  const own = (await loadConfig(repoRoot).catch(() => null))?.archivedTaskDeleteDays;
  if (own !== undefined) return own;
  const workspace = await loadWorkspaceConfig().catch(() => null);
  return workspace?.resources.archivedTaskDeleteDaysDefault ?? DEFAULT_ARCHIVED_TASK_DELETE_DAYS;
}
