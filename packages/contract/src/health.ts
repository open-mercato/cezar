import { z } from 'zod';
import { forgeKindSchema } from './forge.ts';

/** The agent backends a run can be dispatched to. */
export const runnerSchema = z.enum(['claude', 'codex', 'opencode', 'cursor', 'pi', 'junie', 'copilot', 'omp', 'antigravity', 'gemini', 'kimi']);
export type Runner = z.infer<typeof runnerSchema>;

/** Git facts about the project root, or `null` when it is not a repository. */
export const repoInfoSchema = z.object({
  root: z.string(),
  branch: z.string(),
  remote: z.string().optional(),
});
export type RepoInfo = z.infer<typeof repoInfoSchema>;

/** One probed CLI behind the Tools menu. */
export const backendCheckSchema = z.object({
  name: z.enum([...runnerSchema.options, 'gh', 'git']),
  available: z.boolean(),
  version: z.string().optional(),
  hint: z.string().optional(),
});
export type BackendCheck = z.infer<typeof backendCheckSchema>;

export const forgeInfoSchema = z.object({
  kind: forgeKindSchema,
  /**
   * Whether the forge is reachable — **absent until the availability probe has warmed**.
   *
   * Health must never pay a `gh` shell-out, so it serves whatever the cache holds. Absent means
   * "not determined yet", which is not the same as `false`, and the cockpit renders the two
   * differently. Declaring it required is what made an earlier hand-written mirror wrong.
   */
  available: z.boolean().optional(),
  reason: z.string().optional(),
});
export type ForgeInfo = z.infer<typeof forgeInfoSchema>;

/** Server-side feature switches the cockpit reads once at boot. */
export const capabilitiesSchema = z.object({
  localHandoff: z.boolean(),
  /** May this cockpit open an interactive terminal in a task worktree? Policy, not availability:
   *  the terminal family's own endpoint says whether the optional PTY binding loaded. */
  terminal: z.boolean(),
  /**
   * `true` means the task's Preview tab may offer Design Mode (spec
   * `.ai/specs/2026-10-09-design-mode.md`): click an element of the task's app and send a note
   * about it to the agent. It needs a second loopback listener that re-serves the app with a picker
   * injected, so it exists on a LOCAL cockpit (or a hosted one that opted in with `CEZ_DESIGN_MODE=hosted`),
   * and `CEZ_DESIGN_MODE=0` turns it off.
   */
  designMode: z.boolean(),
  /**
   * How Design Mode's picker reaches the app (spec `.ai/specs/2026-11-28-hosted-design-mode.md`):
   * `mirror` is the local loopback re-serve; `host` means the hosting ingress injects it. Absent
   * when `designMode` is false, and optional so an older server still parses.
   */
  designPicker: z.enum(['mirror', 'host']).optional(),
  followups: z.boolean(),
  /**
   * `true` means this cockpit has the project workspace (#1608): `/p/:id/workspace?preview=<url>`
   * opens an app in the Preview beside a project-checkout terminal with no task. Lets a launcher
   * (cezar-run's `--preview-url`, an integration) detect support without a launch attempt.
   */
  projectWorkspace: z.boolean().optional(),
  /**
   * `true` means Settings offers Connect a phone: `CEZ_RELAY=0` is not set. The relay address is a
   * setting, reported by `GET /workspace/phones` (spec `.ai/specs/2026-11-01-relay-qr-pairing.md`).
   * Always false in a relay scope, so a phone cannot pair another phone.
   */
  phonePairing: z.boolean(),
  singleProject: z.boolean(),
  /**
   * `true` means `CEZ_AUTOMATIONS=1` opted this server into GitHub automations (#801). Off — the
   * default — the whole feature is absent: no `Automations` nav item anywhere it is rendered, the
   * `/api/v1/…/automations*` family answers `409`, and the workspace scheduler never polls GitHub.
   *
   * REQUIRED for the same reason as `tokenMetrics` below: this server always sends it.
   */
  automations: z.boolean(),
  /** Managers (spec 2026-10-31-managers): default-on, `CEZ_MANAGERS=0` off. */
  managers: z.boolean().optional(),
  /** The server can raise an OS notification here, so a manager's browser one would be a double. */
  managerSystemNotifications: z.boolean().optional(),
  /** Project lifecycle notifications; independent of graph notify steps. */
  webhooks: z.boolean(),
  /** Present on unsupported server platforms, regardless of the opt-in flag. */
  webhooksUnavailableReason: z.literal('unsupported_platform').optional(),
  /**
   * `true` means task dispatch is on — the default; `CEZ_DISPATCH=0` turns it off (spec
   * `.ai/specs/2026-09-10-dispatch.md`): every task learns the `cez task` CLI in its system
   * prompt and the `/runs/:id/{dispatch,report}` routes answer. Off, those routes answer 409 and
   * no prompt mentions dispatching.
   */
  dispatch: z.boolean(),
  /**
   * `true` means a task's worktree files may be edited from the Files tab (spec
   * `2026-07-20-worktree-file-editing`, #530): the same local-machine predicate as `localHandoff`,
   * and `CEZ_NO_FILE_EDIT=1` turns it off. The `PUT /runs/:id/files` route re-checks it.
   */
  fileEdit: z.boolean(),
  /**
   * `false` means `CEZ_HIDE_TOKEN_METRICS=1` asks the browser to omit token counts and monetary
   * cost (#481). The telemetry itself still rides in run/event payloads — this is presentation
   * only.
   *
   * REQUIRED, because this server always sends it (`capabilities.ts` computes it from the env on
   * every read) and this contract describes THIS server's wire. The DTO it replaces declared it
   * optional so a newer cockpit could read an OLDER server, which is version skew a contract
   * versioned in lockstep with the server cannot model. That tolerance lives where it belongs, in
   * `web/src/lib/token-metrics.ts`, whose `!== false` read still treats an absent field as
   * visible.
   */
  tokenMetrics: z.boolean(),
  /** Current token-count presentation policy. Required on current servers;
   * older payload tolerance belongs in the browser resolver. */
  tokenUsageMetrics: z.boolean(),
  /** Current backend-reported-cost presentation policy. */
  costMetrics: z.boolean(),
  /** `CEZ_TRIAL=1`: this cockpit runs on a throwaway copy of the user's data (TRY-ON-MY-DATA.md);
   *  the cockpit shows a trial banner. Sent only when true. */
  trial: z.literal(true).optional(),
});
export type Capabilities = z.infer<typeof capabilitiesSchema>;

/**
 * Free space on the volume holding the boot project's task worktrees (telemetry 9cdcedc3). No
 * path: health is CORS-open (#431). `critical` is the floor below which agents are refused at
 * spawn; `low` only warns. `worktreesBytes` is a cached `du` estimate, sent only once known.
 */
export const diskInfoSchema = z.object({
  freeBytes: z.number(),
  totalBytes: z.number(),
  level: z.enum(['ok', 'low', 'critical']),
  worktreesBytes: z.number().optional(),
  /**
   * The disk guard's warning (spec 2026-11-19-worktree-disk-usage, decision 3): set while a guard
   * threshold is still crossed after it reclaimed every idle tree it could, e.g. "Disk almost
   * full — 17.0 GB in task worktrees". Independent of `level`.
   */
  guardWarning: z.string().optional(),
});
export type DiskInfo = z.infer<typeof diskInfoSchema>;

export const diskGuardReclaimStepSchema = z.enum(['scanning', 'agent-exec', 'worktrees', 'orphans', 'slimming']);
export type DiskGuardReclaimStep = z.infer<typeof diskGuardReclaimStepSchema>;

export const diskGuardReclaimLastResultSchema = z.object({
  at: z.string(),
  reclaimed: z.number().int().nonnegative(),
  orphans: z.number().int().nonnegative(),
  slimmed: z.number().int().nonnegative(),
  agentExecPruned: z.number().int().nonnegative(),
  freedBytes: z.number().optional(),
  error: z.string().optional(),
});
export type DiskGuardReclaimLastResult = z.infer<typeof diskGuardReclaimLastResultSchema>;

export const diskGuardReclaimStateSchema = z.object({
  state: z.enum(['idle', 'running']),
  startedAt: z.string().optional(),
  currentProject: z.string().optional(),
  step: diskGuardReclaimStepSchema.optional(),
  reclaimed: z.number().int().nonnegative().optional(),
  orphans: z.number().int().nonnegative().optional(),
  slimmed: z.number().int().nonnegative().optional(),
  agentExecPruned: z.number().int().nonnegative().optional(),
  freedBytes: z.number().optional(),
  lastResult: diskGuardReclaimLastResultSchema.optional(),
});
export type DiskGuardReclaimState = z.infer<typeof diskGuardReclaimStateSchema>;

/** `GET /api/v1/workspace/disk-guard` — the guard's thresholds and its last pass. Every field but
 *  `thresholds` is absent until the first pass has answered (or where `statfs` cannot). */
export const diskGuardStatusSchema = z.object({
  thresholds: z.object({ minFreePercent: z.number(), minFreeGb: z.number(), maxWorktreesGb: z.number() }),
  checkedAt: z.string().optional(),
  /** Free and total bytes of the tightest volume holding task worktrees. */
  freeBytes: z.number().optional(),
  totalBytes: z.number().optional(),
  /** Every project's task worktrees, from cached `du` sizes. */
  worktreesBytes: z.number().optional(),
  /** The last pass that reclaimed anything. */
  lastAction: z.object({ at: z.string(), reclaimed: z.number().int().nonnegative(), freedBytes: z.number().optional() }).optional(),
  warning: z.string().optional(),
  /** Live state and last result of a user-triggered workspace-wide reclaim. */
  reclaim: diskGuardReclaimStateSchema.optional(),
});
export type DiskGuardStatusResponse = z.infer<typeof diskGuardStatusSchema>;

/** `POST /api/v1/workspace/disk-guard/reclaim` — starts (or reports already-running) workspace-wide reclaim. */
export const diskGuardReclaimResponseSchema = z.object({
  started: z.boolean(),
  status: diskGuardStatusSchema,
});
export type DiskGuardReclaimResponse = z.infer<typeof diskGuardReclaimResponseSchema>;

/**
 * `GET /api/v1/health` — the CORS-open discovery endpoint (BACKWARD_COMPATIBILITY.md §2).
 *
 * Additive fields only: this is the most externally-depended-on JSON in the app.
 */
export const healthResponseSchema = z.object({
  version: z.string(),
  /** Random identity of this exact server process; stable until the process restarts. */
  runtimeId: z.string().uuid(),
  latestVersion: z.string().optional(),
  repoRoot: z.string(),
  repo: repoInfoSchema.nullable(),
  checks: z.array(backendCheckSchema),
  defaultRunner: runnerSchema,
  forge: forgeInfoSchema.nullable(),
  capabilities: capabilitiesSchema,
  // Always sent: `workspaceSummary()` returns both unconditionally, and an unreadable workspace
  // degrades to `projects: []` rather than to an absent key. The hand-written DTO declared them
  // optional, which was wider than the server has ever been.
  projects: z.array(z.object({ id: z.string(), name: z.string() })),
  bootProject: z.string(),
  /** Random identity of the installed service, when server-install supplied one. */
  instanceId: z.string().optional(),
  /** Absent where `statfs` is unavailable or fails. */
  disk: diskInfoSchema.optional(),
  /**
   * The builds behind this process and on disk now (item-c8c69a), so the health push can raise
   * "New version ready" / "Restart to update" on an idle cockpit. Mirrors the `x-cezar-build`,
   * `x-cezar-disk-build` and `x-cezar-server-disk` headers. Absent when none is known (tsx dev).
   */
  build: z.object({
    web: z.string().nullable(),
    diskWeb: z.string().nullable(),
    server: z.enum(['same', 'changed']).nullable(),
  }).optional(),
  /**
   * What waits on the user, counts only — sent to an authenticated reader alone (a phone through
   * the relay, or a hosted cockpit) and absent in local mode, where health is CORS-open. Absent
   * means "unknown". `waiting` is the push badge's own total; `failed` the cockpit's failed rows.
   */
  attention: z.object({
    waiting: z.number().int().nonnegative(),
    failed: z.number().int().nonnegative(),
  }).optional(),
});
export type HealthResponse = z.infer<typeof healthResponseSchema>;
