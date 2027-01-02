import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, fsyncSync, mkdirSync, promises as fsp, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import { openSyncWithRetry, openWithRetry, readFileWithRetry, renameSyncWithRetry, renameWithRetry } from '../fs-rename.ts';
// Contract VALUES, like `workspaceUiStateSchema` in workspace/migrations.ts: the tag bounds this
// file must not `.catch` away are the same constants the PATCH route validates against, so they
// are imported rather than repeated.
import { DEFAULT_TASK_FINISH, PROJECT_TAGS_MAX, PROJECT_TAG_MAX_LENGTH, perRunner, taskFinishSchema } from '@open-mercato/cezar-contract';
import { PROVIDER_IDS, type ProviderId } from '../core/provider-auth.ts';
import { assertCezarHomeWriteIsSandboxed, isAbsolutePath, workspaceConfigPath } from '../paths.ts';
import { RUNS_KEPT_MAX } from '../runs/history-pools.ts';

/**
 * `~/.cezar/config.json` — the per-user workspace config + project registry
 * (spec 2026-07-20-multi-project-workspace). House rules from the spec's Data
 * Model, applied verbatim:
 *
 * - every field optional/defaulted with `.catch`, so a bad value degrades
 *   per-key instead of discarding the file;
 * - `.passthrough()` at every object level, so keys a *newer* cezar wrote
 *   survive a round-trip through an older one;
 * - `.max()` bounds on strings (this file is parsed on every boot);
 * - atomic tmp+rename writes with mode `0600` (dir `0700`);
 * - a corrupt file degrades to in-memory defaults plus ONE warning line, and
 *   is left in place until the next successful merge-write replaces it. What
 *   makes that survivable is the `config.json.bak` snapshot below, which the
 *   load path restores from before degrading. A normal serve launch can
 *   re-register its eligible project; headless/non-serve callers retain the
 *   seed-once `shouldAutoRegisterProject` rule, and any remaining roots can be
 *   restored with `cezar projects add <dir>` (or the cockpit's Add project).
 *   Nothing inside any repo is ever at stake.
 */

/** `id` slug rule — mirrors the spec: `^[a-z0-9][a-z0-9-]{0,63}$`. */
export const PROJECT_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

/**
 * One registry entry. `id` + `root` are load-bearing (an entry without them is
 * useless and gets dropped by the per-entry salvage below); the display fields
 * degrade per-key so one bad value never evicts the project.
 */
const workspaceProjectSchema = z
  .object({
    /** Unique slug — URL segment, sidebar key, worktree namespace. */
    id: z.string().regex(PROJECT_ID_RE),
    /** Absolute, realpath-normalized repo root (normalization is the writer's
     *  job — `registerProject` in step 1.3; the schema only demands absolute,
     *  on THIS platform: `C:\repo` on Windows — see `isAbsolutePath`). */
    root: z.string().min(1).max(4096).refine((p) => isAbsolutePath(p), 'root must be absolute'),
    /** Display name (basename by default). `''` = caller derives a fallback. */
    name: z.string().max(200).catch(''),
    addedAt: z.string().max(64).catch(''),
    lastOpenedAt: z.string().max(64).catch(''),
    source: z.enum(['local', 'checkout']).catch('local'),
    /** Per-project cap on concurrently running tasks. Absent = inherit the
     *  workspace `resources.maxParallel`. Bounded like the workspace cap; a bad
     *  value degrades to "inherit" (`.catch(undefined)`) rather than a hard
     *  default, and `.passthrough()` preserves the key across cezar round-trips. */
    maxParallel: z.number().int().min(1).max(16).optional().catch(undefined),
    /** Free-form labels grouping connected repositories (`storefront`, `infra`), used by the
     *  global Tasks page to filter and group across projects. Absent = untagged; the writers
     *  (`PATCH /api/projects/:id`, `cezar projects tag`) delete the key rather than storing `[]`,
     *  so an untagged project costs nothing in the file. Bounds mirror the PATCH schema exactly,
     *  so a value that route accepts can never be degraded away by the next load's `.catch`. */
    tags: z
      .array(z.string().trim().min(1).max(PROJECT_TAG_MAX_LENGTH))
      .max(PROJECT_TAGS_MAX)
      .optional()
      .catch(undefined),
    /** The user's code host, when it differs from the detected one. Checked where it is read
     *  (`forgeSettingOf`), not here, so a kind a newer cezar wrote survives this one. */
    forge: z.unknown().optional(),
  })
  .passthrough();

export type WorkspaceProject = z.infer<typeof workspaceProjectSchema>;

/**
 * Zero-config cadence, in minutes, for re-checking a run parked with
 * `CEZ:MONITORING` (#810). The single source of truth for that default — the
 * schema below and `WorkspaceSemaphore`'s fallback both read it, so an install
 * with no `~/.cezar/config.json` and a semaphore built without boot wiring
 * agree. `null` (explicit park) is a user choice and is never replaced by it.
 */
export const DEFAULT_MONITORING_WAKE_MINUTES = 5;

/** Plain user-wait sessions retain a bounded liveness safeguard by default (#992). */
export const DEFAULT_IDLE_TIMEOUT_MINUTES = 15;
export const DEFAULT_STALL_TIMEOUT_MINUTES = 10;

/** Days without activity before a non-active task's worktree is reclaimed (age retention). */
export const DEFAULT_WORKTREE_IDLE_DAYS = 7;

/** Hours a task's worktree waits after the task ends before automatic removal (0 = immediate). */
export const DEFAULT_WORKTREE_REMOVE_GRACE_HOURS = 24;

/** Days an archived task is kept before it is deleted. */
export const DEFAULT_ARCHIVED_TASK_DELETE_DAYS = 90;

/** Machine-wide cap on task worktrees with a live agent session (spec 2026-12-04-machine-resource-caps). */
export const DEFAULT_MAX_ACTIVE_WORKTREES = 6;

/** Machine-wide cap on concurrent heavy runs — workflow check steps (spec 2026-12-04-machine-resource-caps). */
export const DEFAULT_MAX_HEAVY_RUNS = 2;

/** The disk guard's shipped thresholds: act when free space drops below the SMALLER of
 *  `minFreePercent` of the volume and `minFreeGb`, or when task worktrees exceed `maxWorktreesGb`. */
export const DEFAULT_DISK_GUARD = { minFreePercent: 10, minFreeGb: 5, maxWorktreesGb: 20 } as const;

const diskGuardSchema = z
  .object({
    minFreePercent: z.number().min(0).max(50).default(DEFAULT_DISK_GUARD.minFreePercent).catch(DEFAULT_DISK_GUARD.minFreePercent),
    minFreeGb: z.number().min(0).max(10_000).default(DEFAULT_DISK_GUARD.minFreeGb).catch(DEFAULT_DISK_GUARD.minFreeGb),
    maxWorktreesGb: z.number().min(0).max(100_000).default(DEFAULT_DISK_GUARD.maxWorktreesGb).catch(DEFAULT_DISK_GUARD.maxWorktreesGb),
  })
  .passthrough();

const resourcesSchema = z
  .object({
    /** Workspace-wide parallel-task cap (moved from per-repo config.json). */
    maxParallel: z.number().int().min(1).max(16).default(2).catch(2),
    /** Extra durable `CEZ:MONITORING` sessions exempt from the active-task cap. */
    maxMonitoringSessions: z.number().int().min(0).max(16).default(2).catch(2),
    /** Task worktrees with a live session, across every project; a fresh start beyond it queues. */
    maxActiveWorktrees: z.number().int().min(1).max(64).default(DEFAULT_MAX_ACTIVE_WORKTREES).catch(DEFAULT_MAX_ACTIVE_WORKTREES),
    /** Check steps running at once on this machine (every cezar process sharing `~/.cezar`). */
    maxHeavyRuns: z.number().int().min(1).max(16).default(DEFAULT_MAX_HEAVY_RUNS).catch(DEFAULT_MAX_HEAVY_RUNS),
    /** Plain `waiting`/`CEZ:ASK` session idle timeout; null or 0 disables this safeguard. */
    idleTimeoutMinutes: z.number().int().min(0).max(1440).nullable().default(DEFAULT_IDLE_TIMEOUT_MINUTES).catch(DEFAULT_IDLE_TIMEOUT_MINUTES),
    /** Silence after which a `running` turn with no children is stalled and restarted once (the stall
     *  watchdog, `workflows/stall-watchdog.ts`); null or 0 disables it. */
    stallTimeoutMinutes: z.number().int().min(0).max(1440).nullable().default(DEFAULT_STALL_TIMEOUT_MINUTES).catch(DEFAULT_STALL_TIMEOUT_MINUTES),
    /**
     * Cadence for re-checking monitored work; `null` parks at zero model cost until a
     * user (or an external integration) resumes the session.
     *
     * Default-ON at 5 minutes (#810). It shipped as `null` and that made monitoring a
     * dead end: #661 removed the 15-minute idle timer that used to bound a parked
     * monitor, so with no wake timer a `CEZ:MONITORING` run has NO timer at all — and
     * cezar has no other resume path (no process-exit callback, no CI webhook, no
     * sub-agent-completion event). Tasks sat in `monitoring` for hours until a human
     * typed something. Same reasoning as `autoResumeOnUsageLimit` below: it spends
     * nothing while the downstream work is genuinely pending and it finishes the work
     * the user already asked for. `MAX_AUTO_CONTINUES` still caps a forgotten loop, and
     * an explicit `null` (Settings → Resources → "Park until resumed") is preserved.
     */
    monitoringWakeIntervalMinutes: z
      .number()
      .int()
      .min(1)
      .max(60)
      .nullable()
      .default(DEFAULT_MONITORING_WAKE_MINUTES)
      .catch(DEFAULT_MONITORING_WAKE_MINUTES),
    /**
     * Resume a task the provider's usage limit stopped, once that limit resets
     * (spec 2026-08-03-auto-resume-after-usage-limit). ON by default, which is the one
     * cost-bearing automation in this file that is: it spends nothing while it waits, and it
     * finishes the work the user already asked for rather than starting any of its own. Switching
     * it off leaves the run `failed` with its Continue button, exactly as before the feature.
     */
    autoResumeOnUsageLimit: z.boolean().default(true).catch(true),
    /** Reclaim finished tasks' worktrees (branches kept) when the disk runs low, before a task is
     *  refused for it, and retry the tasks it refused. Default `true`; Settings → Behaviour → Worktrees. */
    autoReclaimOnLowDisk: z.boolean().default(true).catch(true),
    /** Per-task memory ceiling in MiB; null = no limit (matches the file's
     *  literal `"memoryLimitMb": null` in the spec's Data Model). */
    memoryLimitMb: z.number().int().min(0).max(1_048_576).nullable().default(null).catch(null),
    /** Default worktree retention for projects that don't override it. */
    worktreeRetentionDefault: z.number().int().min(0).max(1000).default(10).catch(10),
    /** Reclaim a non-active task's worktree after this many days without activity (branch kept,
     *  Continue restores it); 0 = off. Seeds projects that set no `worktreeIdleDays`. */
    worktreeIdleDaysDefault: z.number().int().min(0).max(365).default(DEFAULT_WORKTREE_IDLE_DAYS).catch(DEFAULT_WORKTREE_IDLE_DAYS),
    /** Hours after a task ends before any automatic pass may remove its worktree; 0 = immediate.
     *  Slimming regenerable output keeps its own shorter delay. */
    worktreeRemoveGraceHours: z.number().int().min(0).max(720).default(DEFAULT_WORKTREE_REMOVE_GRACE_HOURS).catch(DEFAULT_WORKTREE_REMOVE_GRACE_HOURS),
    /** Delete archived tasks after this many days (record, files, worktree and a branch holding
     *  nothing unique); 0 = never. Seeds projects that set no `archivedTaskDeleteDays`. */
    archivedTaskDeleteDaysDefault: z.number().int().min(0).max(3650).default(DEFAULT_ARCHIVED_TASK_DELETE_DAYS).catch(DEFAULT_ARCHIVED_TASK_DELETE_DAYS),
    /** "When a task finishes" for projects that set no `taskFinish` (spec 2026-12-11 §3). */
    taskFinishDefault: taskFinishSchema.default(DEFAULT_TASK_FINISH).catch(DEFAULT_TASK_FINISH),
    /** Settled tasks each project's index keeps, per origin (runs/history-pools.ts). Absent =
     *  `CEZ_RUNS_KEEP` / `CEZ_AUTOMATION_RUNS_KEEP`, else 300. */
    runsKept: z.number().int().min(1).max(RUNS_KEPT_MAX).optional().catch(undefined),
    automationRunsKept: z.number().int().min(1).max(RUNS_KEPT_MAX).optional().catch(undefined),
    /** Disk guard thresholds (runs/disk-guard.ts); each 0 = that trigger off. */
    diskGuard: diskGuardSchema.prefault(() => ({})).catch(() => diskGuardSchema.parse({})),
  })
  .passthrough();

const composerDefaultsSchema = z
  .object({
    autonomous: z.boolean().optional().catch(undefined),
    worktree: z.boolean().optional().catch(undefined),
  })
  .passthrough();

/**
 * What a repo that has said nothing runs (spec 2026-07-29-agent-profiles).
 *
 * The point is not to configure every checkout: a repo's own `.ai/cezar/config.json` still wins
 * key by key, and this is only consulted where that file is SILENT. Which is why every key here is
 * optional with no default — an absent `runner` has to stay distinguishable from one someone chose,
 * or "fall back to the machine default" collapses into "always claude".
 *
 * Personal and per-machine, like everything else in this file. The repo config is the team's; this
 * is yours.
 */
const agentDefaultsSchema = z
  .object({
    runner: z.enum(PROVIDER_IDS).optional().catch(undefined),
    models: perRunner(z.string().trim().min(1).max(200).optional().catch(undefined))
      .passthrough()
      .optional()
      .catch(undefined),
  })
  .passthrough();

const workspacePathSchema = (envName: 'CEZ_BROWSE_ROOT' | 'CEZ_PROJECTS_DIR', fallback: string) => {
  const defaultValue = () => process.env[envName]?.trim() || fallback;
  return z.string().min(1).max(4096).default(defaultValue).catch(defaultValue);
};

const providerIdSet = new Set<string>(PROVIDER_IDS);

const disabledProvidersSchema = z
  .array(z.unknown())
  .default(() => [])
  .catch(() => [])
  .transform((values): ProviderId[] => {
    const seen = new Set<ProviderId>();
    for (const value of values) {
      if (typeof value !== 'string' || !providerIdSet.has(value)) continue;
      seen.add(value as ProviderId);
    }
    return PROVIDER_IDS.filter((provider) => seen.has(provider));
  });

const MAX_ORG_SKILLS_REPOS = 20;
const orgSkillsRepoSchema = z
  .object({ repo: z.string().min(1).max(500), ref: z.string().min(1).max(200).default('main') })
  .passthrough();

export const workspaceConfigSchema = z
  .object({
    /** Optional instance name shown in the cockpit; absent keeps the product default. */
    branding: z.object({
      name: z.string().trim().min(1).max(80).optional().catch(undefined),
    }).passthrough().default(() => ({})).catch(() => ({})),
    /** Migration cursor (src/workspace/migrations.ts). Absent/bad → 0, which
     *  means "run every migration" — each one is idempotent, so that is safe. */
    schemaVersion: z.number().int().min(0).default(0).catch(0),
    /** Root exposed by the Add project folder browser. Environment supplies
     *  the zero-config default; an explicit workspace value wins thereafter. */
    browseRoot: workspacePathSchema('CEZ_BROWSE_ROOT', '~/'),
    /** Checkout root for GUI-cloned projects. Stored as written (a literal
     *  `~` is expanded by the checkout flow, not here); validated writable
     *  when *changed*, never at load. */
    projectsDir: workspacePathSchema('CEZ_PROJECTS_DIR', '~/cezar/projects'),
    /** Optional auto-update override. Absence inherits the environment/default
     *  and must stay absent on unrelated merge-writes. */
    skillsAutoUpdate: z.boolean().optional().catch(undefined),
    /** The user's own skills repos (e.g. an organisation's), merged into every project's team
     *  skills after the project's own `skillsRepos`. Absent = none. */
    orgSkillsRepos: z
      .array(z.unknown())
      .optional()
      .catch(undefined)
      // Same bounds as the PUT schema, applied per entry so one bad row never evicts the rest.
      .transform((entries) =>
        entries === undefined
          ? undefined
          : entries
              .flatMap((entry) => {
                const parsed = orgSkillsRepoSchema.safeParse(entry);
                return parsed.success ? [parsed.data] : [];
              })
              .slice(0, MAX_ORG_SKILLS_REPOS),
      ),
    /** Release channel the self-updater follows (`stable` → npm `latest`, `nightly` → `nightly`,
     *  `development` → none: a worktree or PR preview picked by hand). Absent inherits
     *  `CEZ_UPDATE_CHANNEL`, then stable. */
    updateChannel: z.enum(['stable', 'nightly', 'development']).optional().catch(undefined),
    /** Installed versions kept under `~/.cezar/versions` by the automatic prune, the running one
     *  included (`self-update/versions-prune.ts`). Absent = 3; 0 = never prune automatically. */
    versionRetention: z.number().int().min(0).max(100).optional().catch(undefined),
    /** The telemetry install id (random UUIDv7). Written on the first send after consent;
     *  removed when consent is withdrawn. */
    cezarId: z.string().uuid().optional().catch(undefined),
    /** The user's telemetry answer (opt-in, `src/telemetry.ts`). Absent = never asked = nothing
     *  sent; a `policyVersion` older than the current one asks again. */
    telemetry: z
      .object({
        consent: z.enum(['granted', 'denied']),
        policyVersion: z.number().int().min(0),
        decidedAt: z.string(),
      })
      .passthrough()
      .optional()
      .catch(undefined),
    /** Last UTC day (YYYY-MM-DD) cezar checked in — what keeps the daily ping to one a day. */
    lastActiveOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().catch(undefined),
    /** Global instructions: read by every agent step in every project and take precedence over
     *  repository, project and workflow instructions (`resolveExtraSystemPrompt`). */
    systemPrompt: z.string().trim().min(1).max(20_000).optional().catch(undefined),
    /** Response style for every agent (`core/global-instructions.ts`); absent = `short`. */
    responseStyle: z.enum(['short', 'native']).optional().catch(undefined),
    /** Work style for every agent (`core/global-instructions.ts`); absent = `lean`. */
    workStyle: z.enum(['lean', 'native']).optional().catch(undefined),
    /** A custom phone relay, from Settings. Absent means the default, so a new default reaches
     *  whoever never chose. `CEZ_RELAY_URL` wins over it. Checked where it is
     *  read (`resolveRelayAddress`), not here, so a form a newer cezar accepts survives this one. */
    relayAddress: z.string().max(300).optional().catch(undefined),
    /** Global opt-in model policy. The native coding-agent model becomes
     * authoritative while runner choice remains available. */
    modelsLocked: z.boolean().optional().catch(undefined),
    // Function-form default/catch: mutators (step 1.3's registerProject) edit
    // these objects in place, so parses must never share one reference.
    resources: resourcesSchema.prefault(() => ({})).catch(() => resourcesSchema.parse({})),
    /** Optional New Task policy. Missing keys inherit exact 0/1 environment seeds. */
    composerDefaults: composerDefaultsSchema.default(() => ({})).catch(() => ({})),
    /** Host-wide provider preferences; absent means every provider is enabled. */
    disabledProviders: disabledProvidersSchema,
    /** Machine-wide agent/model defaults for repos that set none of their own. */
    agentDefaults: agentDefaultsSchema.default(() => ({})).catch(() => ({})),
    /** Per-entry salvage: a corrupt entry is dropped, the rest of the registry
     *  survives (a whole-array `.catch([])` would evict every project over one
     *  bad row). */
    projects: z
      .array(z.unknown())
      .default(() => [])
      .catch(() => [])
      .transform((entries) =>
        entries.flatMap((entry) => {
          const parsed = workspaceProjectSchema.safeParse(entry);
          return parsed.success ? [parsed.data] : [];
        }),
      ),
  })
  .passthrough();

export type WorkspaceConfig = z.infer<typeof workspaceConfigSchema>;

/** Resolve the auto-update preference without mutating or materializing it. */
export function effectiveSkillsAutoUpdate(
  config: Pick<WorkspaceConfig, 'skillsAutoUpdate'>,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (config.skillsAutoUpdate !== undefined) return config.skillsAutoUpdate;
  if (env.CEZ_SKILLS_AUTO_UPDATE === '0') return false;
  if (env.CEZ_SKILLS_AUTO_UPDATE === '1') return true;
  return true;
}

export function effectiveComposerDefault(
  stored: boolean | undefined,
  envValue: string | undefined,
  fallback: boolean,
): boolean {
  if (stored !== undefined) return stored;
  if (envValue === '0') return false;
  if (envValue === '1') return true;
  return fallback;
}

/** The in-memory default — what a missing/corrupt file behaves like. */
export function defaultWorkspaceConfig(): WorkspaceConfig {
  return workspaceConfigSchema.parse({});
}

/**
 * The last-known-good copy of a NON-EMPTY registry, written beside the config
 * by every successful merge-write. The registry is cheap to rebuild in theory
 * ("open the project again"), but in practice it is a hand-curated list, and a
 * single bad write — a crash between `writeFileSync` and `rename`, a full
 * disk, a stray process — costs the user every entry. One extra file, no
 * configuration, and `loadWorkspaceConfig` falls back to it.
 *
 * Removing `~/.cezar` still resets cezar completely; removing only
 * `config.json` no longer does, because this snapshot restores it.
 *
 * A cezar older than this change does not refresh the snapshot, so on a machine
 * that alternates between versions it can lag behind the registry — which only
 * shows if the config file is also lost, and the worst case is a project the
 * user unregistered reappearing. Cheap next to losing the whole list.
 */
export function workspaceConfigBackupPath(path: string = workspaceConfigPath()): string {
  return `${path}.bak`;
}

function parseWorkspaceConfig(raw: string): WorkspaceConfig | null {
  try {
    const parsed = workspaceConfigSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** The file's text, or null when it does not exist. Any other failure (a
 *  Windows sharing violation that outlived the retries, EACCES) is thrown:
 *  "unreadable" must never be mistaken for "absent". */
async function readConfigText(path: string): Promise<string | null> {
  try {
    return await readFileWithRetry(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

/** The snapshot is only worth restoring while it still holds projects — an
 *  empty one carries no information the defaults do not already have. */
async function loadWorkspaceConfigBackup(path: string): Promise<WorkspaceConfig | null> {
  const raw = await readConfigText(workspaceConfigBackupPath(path));
  if (raw === null) return null;
  const parsed = parseWorkspaceConfig(raw);
  return parsed && parsed.projects.length > 0 ? parsed : null;
}

/** Thrown by a merge-write that could not read the file it was about to replace. */
export class WorkspaceConfigUnreadableError extends Error {}

/**
 * Read `~/.cezar/config.json` on demand — never cached, never throws. A
 * missing file is the zero-config default (silent); an unreadable or
 * malformed one degrades to the same default with a one-line warning and is
 * left on disk untouched (the next successful merge-write replaces it).
 *
 * Before degrading, a missing, empty, or corrupt file is restored from the
 * `config.json.bak` snapshot when that still holds projects. The restore is
 * read-only: the recovered registry is handed back in memory and lands on disk
 * again through the next merge-write, so a read never writes. A file that
 * parses and simply has no projects is NOT restored — that is a user who
 * removed their last project, not a lost registry.
 *
 * `path` defaults to the current `workspaceConfigPath()`, but a caller that
 * will also WRITE passes the path it resolved itself — see
 * `mergeWriteWorkspaceConfig` for why resolving it twice is a data-loss bug.
 */
export async function loadWorkspaceConfig(path: string = workspaceConfigPath()): Promise<WorkspaceConfig> {
  return readWorkspaceConfig(path, false);
}

/** For a caller that must tell "not set" from "could not tell": a file that exists but
 *  neither reads, parses nor restores throws, while a missing one is still the default. */
export async function loadWorkspaceConfigOrThrow(path: string = workspaceConfigPath()): Promise<WorkspaceConfig> {
  return readWorkspaceConfig(path, true, true);
}

/** `strict` (merge-writes): a file that exists but cannot be read throws
 *  instead of degrading to defaults, which the write would then persist over
 *  both the config and its snapshot — the Windows registry wipe this guards.
 *  `refuseCorrupt` throws for a malformed file too; a merge-write replaces one. */
async function readWorkspaceConfig(path: string, strict: boolean, refuseCorrupt = false): Promise<WorkspaceConfig> {
  let raw: string | null = null;
  let unreadable: { path: string; error: unknown } | undefined;
  try {
    raw = await readConfigText(path);
  } catch (error) {
    unreadable = { path, error }; // the backup below is the next chance
  }
  if (raw !== null && raw.trim() !== '') {
    const parsed = parseWorkspaceConfig(raw);
    if (parsed) return parsed;
  }
  const backupPath = workspaceConfigBackupPath(path);
  const restored = await loadWorkspaceConfigBackup(path).catch((error: unknown) => {
    unreadable ??= { path: backupPath, error };
    return null;
  });
  if (restored) {
    const cause = unreadable !== undefined ? 'is unreadable' : raw === null ? 'is missing' : 'is empty or corrupt';
    console.warn(
      `[cez] workspace config ${path} ${cause} — restored ${restored.projects.length} project(s) from ${backupPath}`,
    );
    return restored;
  }
  if (unreadable !== undefined) {
    const code = (unreadable.error as NodeJS.ErrnoException).code ?? 'error';
    if (strict) {
      throw new WorkspaceConfigUnreadableError(`[cez] cannot read ${unreadable.path} (${code}) — refusing to overwrite it`, {
        cause: unreadable.error,
      });
    }
    console.warn(`[cez] workspace config ${unreadable.path} is unreadable (${code}) — using defaults for now`);
    return defaultWorkspaceConfig();
  }
  if (raw === null) return defaultWorkspaceConfig();
  if (refuseCorrupt) throw new WorkspaceConfigUnreadableError(`[cez] ${path} is corrupt`);
  console.warn(
    `[cez] workspace config ${path} is corrupt — using defaults (re-add projects with \`cezar projects add\`)`,
  );
  return defaultWorkspaceConfig();
}

/**
 * The tmp path an atomic write stages through — UNIQUE PER WRITE, never a
 * fixed `${path}.tmp`. `~/.cezar/` is shared by every cezar process on the
 * machine (a `serve` per repo, `cezar run`s, a settings PUT), and two writers
 * staging through the same tmp name interleave: writer B's `O_TRUNC` open can
 * empty the file between writer A's write and rename, so A renames a
 * truncated/half-written file into place — and B's own rename then throws
 * `ENOENT` on the name A consumed. The pid + random suffix gives every writer
 * its own staging file, so the only cross-process contention left is the
 * rename itself, which is atomic.
 */
export function atomicTmpPath(path: string): string {
  return `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
}

/** Atomic JSON write (`0600`, dir `0700`) via a per-writer tmp + rename —
 *  shared by the workspace config and ui-state writers. Throws on write
 *  failure (e.g. a read-only home) — degrading is the caller's policy. */
export function atomicWriteJsonSync(path: string, value: unknown): void {
  assertCezarHomeWriteIsSandboxed(path);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = atomicTmpPath(path);
  let fd = -1;
  try {
    fd = openSyncWithRetry(tmp, 'w', 0o600);
    writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8' });
    fsyncSync(fd);
    closeSync(fd);
    fd = -1;
    renameSyncWithRetry(tmp, path);
  } catch (error) {
    if (fd !== -1) {
      try {
        closeSync(fd);
      } catch {
        // Preserve the original write/fsync/rename error.
      }
    }
    try {
      rmSync(tmp, { force: true });
    } catch {
      // Preserve the original write/fsync/rename error.
    }
    throw error;
  }
  try {
    chmodSync(path, 0o600); // best-effort — ignored on some filesystems
  } catch {
    // non-fatal
  }
}

/** Async twin of {@link atomicWriteJsonSync} for files a request may be READING concurrently: the
 *  sync retry blocks the event loop, so a reader's open handle — which is what makes a win32
 *  rename fail EPERM — can never close until the budget is spent (telemetry 4a7c9f6c). */
export async function atomicWriteJson(path: string, value: unknown): Promise<void> {
  assertCezarHomeWriteIsSandboxed(path);
  await fsp.mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = atomicTmpPath(path);
  try {
    const handle = await openWithRetry(tmp, 'w', 0o600);
    try {
      await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, { encoding: 'utf8' });
      await handle.sync();
    } finally {
      await handle.close();
    }
    await renameWithRetry(tmp, path);
  } catch (error) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw error;
  }
  await fsp.chmod(path, 0o600).catch(() => {});
}

const pathQueues = new Map<string, Promise<unknown>>();

/** Runs `task` after every earlier one queued for `path` in this process has settled, so one
 *  request's read-modify-write never reads the file while another's rename replaces it. */
export function serializedByPath<T>(path: string, task: () => Promise<T>): Promise<T> {
  const previous = pathQueues.get(path) ?? Promise.resolve();
  const next = previous.then(task, task);
  const settled = next.catch(() => {});
  pathQueues.set(path, settled);
  void settled.then(() => {
    if (pathQueues.get(path) === settled) pathQueues.delete(path);
  });
  return next;
}

/**
 * Read-modify-write merge: re-read the file, apply `mutator`, atomic-rename
 * write (`0600`, dir `0700`). Because every writer re-reads immediately before
 * writing, two processes registering different projects converge instead of
 * dropping each other's entries (last-writer-wins only within the tiny
 * read→rename window — acceptable for a registry that self-heals on next
 * boot). The mutator may mutate its argument in place or return a replacement.
 * Returns the config that was written. Throws on write failure (e.g. a
 * read-only home) and on a file that exists but cannot be read
 * (`WorkspaceConfigUnreadableError`) — degrading is the caller's policy.
 *
 * The path is resolved ONCE, before the `await`, and the same value feeds the
 * read and the write. Resolving it twice used to lose the whole registry:
 * `workspaceConfigPath()` re-reads `CEZ_HOME` on every call, so if the variable
 * changed while the read was in flight — a test's `afterEach` dropping its pin
 * after a timeout is the way this happens in practice — the read came from one
 * home and the write landed in another, replacing that file's registry with a
 * config it never held. One resolution keeps a merge-write inside exactly one
 * file, whatever the environment does mid-flight.
 */
export async function mergeWriteWorkspaceConfig(
  mutator: (config: WorkspaceConfig) => WorkspaceConfig | void,
): Promise<WorkspaceConfig> {
  const path = workspaceConfigPath();
  return serializedByPath(path, async () => {
    const current = await readWorkspaceConfig(path, true);
    const next = mutator(current) ?? current;
    await atomicWriteJson(path, next);
    // Refresh the snapshot after EVERY successful write, including an emptied
    // registry (#731). Skipping the empty case left a stale non-empty backup:
    // removing the last project, then losing config.json, resurrected the project
    // the user had deliberately unregistered. An empty snapshot is not restored on
    // load (see loadWorkspaceConfigBackup), so recovery now settles on the empty
    // registry the user intended rather than the old projects.
    try {
      await atomicWriteJson(workspaceConfigBackupPath(path), next);
    } catch {
      // Best-effort: the registry itself is already safely on disk, and a
      // failed snapshot must never turn a successful write into an error.
    }
    return next;
  });
}
